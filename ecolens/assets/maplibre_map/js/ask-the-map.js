// ============================================================
// EcoLens AskTheMap — natural-language questions on the map screen
//
// "In my area, show me the regions with wildfires, where smoke is
//  thickest, evacuation routes that can be used, and current measures
//  being implemented."
//
// Tiered answering:
//   Tier 1 (always, instant, client-side): a rule-based parser detects
//     hazard topics + area scope, switches the right layers on, flies
//     to the area, and composes an editorial answer card from the data
//     already in the map's sources — with per-claim provenance and
//     honest "no data" statements.
//   Tier 2 (when the local Atlas engine is up): one tap forwards an
//     enriched, viewport-scoped prompt to AtlasBridge for the
//     evidence-gated deep analysis.
//
// Honesty notes baked into answers:
//   - "Smoke" is answered with PM2.5 (Open-Meteo) as a proxy — thick
//     smoke shows up as high PM2.5, but the grid is coarse.
//   - Evacuation info is extracted from *official alerts* (NWS/GDACS
//     text). Neither EcoLens nor Atlas computes road routing; we never
//     invent routes. [GEMINI SEAM] If richer narrative synthesis is
//     wanted later, composeAnswer() is the single place a Gemini call
//     would slot in — the structured `findings` object is its input.
// ============================================================

const AskTheMap = (function () {
    'use strict';

    const DEFAULT_RADIUS_KM = 150;

    const esc = (v) => String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    function haversineKm(lat1, lon1, lat2, lon2) {
        const rad = Math.PI / 180;
        const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
        return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function bearingLabel(lat1, lon1, lat2, lon2) {
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const y = Math.sin(dLon) * Math.cos(lat2 * Math.PI / 180);
        const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) -
            Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos(dLon);
        const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
        return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
    }

    // ---------- Intent parsing (rule-based, hazard vocabulary) ----------

    const TOPIC_PATTERNS = {
        fires: /\b(wild)?fires?\b|\bburn(ing|s)?\b|\bblaze/i,
        smoke: /\bsmoke\b|\bair quality\b|\bhaze\b|\bpm2\.?5\b|\bbreath/i,
        evacuation: /\bevacuat|\bescape route|\bget out\b|\bsafe(ty)? route|\bshelter/i,
        measures: /\bmeasures?\b|\bresponse\b|\bofficial|\balerts?\b|\bwarnings?\b|\borders?\b|being (done|implemented)/i,
        earthquakes: /\bearthquakes?\b|\bquakes?\b|\bseismic|\btremor/i,
        floods: /\bfloods?(ing)?\b|\binundat/i,
        drought: /\bdroughts?\b|\bdry (conditions|spell)/i,
        cyclone: /\bcyclones?\b|\btyphoons?\b|\bhurricanes?\b|\btropical storms?\b/i,
        volcano: /\bvolcano(es)?\b|\beruptions?\b|\bvolcanic\b/i,
        tsunami: /\btsunamis?\b/i,
        // "What is going on" questions are answered from the GDACS wire.
        wire: /\blatest\b|\bmost recent\b|\brecent\b|\bhappening\b|\bgoing on\b|\bon the wire\b|\bright now\b|\btoday\b|\bthis week\b/i,
    };

    // Hazards whose bare question (no place, no "near me") is answered
    // from the whole wire rather than the current view.
    const WORLD_BY_DEFAULT = ['floods', 'drought', 'cyclone', 'volcano', 'tsunami', 'earthquakes'];

    const DEEP_PATTERNS = /\bwhy\b|\bcorrelat|\bcompare|\bcluster|\bstatistic|\btrend\b|\bdriv(ing|er)|\bexposure\b|\brisk analysis\b/i;
    const NEAR_ME_PATTERNS = /\bmy area\b|\bnear me\b|\baround me\b|\bmy region\b|\bhere\b|\bnearby\b/i;

    // A wire question with one of these and no place is answered for the
    // whole feed, not for whatever the camera happens to be pointing at.
    const GLOBAL_CUES = /\bworld(wide)?\b|\bglobal(ly)?\b|\bglobe\b|\bplanet\b|\banywhere\b|\beverywhere\b|\bon the wire\b|\bmost recent\b|\blatest\b|\brecent(ly)?\b/i;
    // "in the world" / "across the globe" name the planet, not a place.
    const GLOBAL_WORDS = /^(the\s+)?(world|globe|planet|earth|anywhere|everywhere)$/i;

    /**
     * Pull the place phrase(s) out of the question: the LAST
     * "in/near/around/at/for/across/over <place>" clause wins, unless the
     * question compares places ("Canada and the US", "California vs
     * Oregon"), in which case every named place is kept, two at most.
     * "wildfires and evacuations in BC" → "BC". No alias tables —
     * disambiguation is the geocoder ranking's job (see rankGeocode).
     */
    /**
     * Words that cannot be part of a place name, and therefore end one.
     *
     * The old extractor assumed the place ended the sentence, so "what areas
     * in BC are experiencing the worst fires" geocoded "BC are experiencing
     * the worst fires", found nothing, silently dropped the study area, and
     * took the whole investigation down with it. A place phrase actually runs
     * from the preposition to the first word that cannot belong to a name.
     */
    const STOP_WORDS = new Set([
        'are', 'is', 'was', 'were', 'be', 'been', 'being', 'am',
        'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'can',
        'could', 'should', 'may', 'might', 'must', 'shall',
        'experiencing', 'experience', 'experienced', 'showing', 'show', 'shows',
        'burning', 'burn', 'happening', 'happen', 'going', 'seeing', 'see',
        'get', 'getting', 'spreading', 'spread',
        'right', 'now', 'today', 'tonight', 'currently', 'recently', 'lately',
        'presently',
        'that', 'which', 'what', 'where', 'when', 'who', 'why', 'how', 'whose',
        'and', 'but', 'or', 'so', 'because', 'if', 'then', 'than', 'though',
        'although',
        'during', 'over', 'under', 'with', 'without', 'since', 'until', 'while',
        'after', 'before',
        'this', 'these', 'those', 'there', 'their', 'they', 'it', 'its',
        'worst', 'best', 'most', 'least', 'biggest', 'largest', 'smallest',
        'highest', 'lowest',
        'active', 'recent', 'latest', 'current', 'ongoing', 'live',
        'fire', 'fires', 'wildfire', 'wildfires', 'flood', 'floods', 'quake',
        'quakes', 'earthquake', 'earthquakes', 'drought', 'smoke', 'hazard',
        'hazards', 'risk', 'risks',
        'season', 'year', 'week', 'month', 'day', 'days', 'weeks', 'months',
        'years',
        'please', 'thanks', 'thank', 'me', 'us', 'you', 'them',
        // Added 2026-10-13: never part of a place name, capitalised or not.
        'my', 'our', 'your', 'ok', 'okay', 'hi', 'hey', 'hello',
        'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
        'sunday', 'january', 'february', 'march', 'april', 'june', 'july',
        'august', 'september', 'october', 'november', 'december',
        // prepositions and comparison words: a new clause, not more name
        'in', 'near', 'around', 'across', 'throughout', 'within', 'for', 'at',
        'from', 'to', 'by', 'about', 'between', 'into', 'like', 'as',
        'inside', 'outside', 'versus', 'vs', 'v', 'against', 'than',
        'compare', 'compares', 'compared', 'comparing',
    ]);

    /**
     * Words that end a place phrase only when written in lowercase: "Kelowna
     * bad today", "over the last week", "Oregon evacuation orders". Written
     * with a capital inside a name they belong to it: "Lower Mainland",
     * "Greater Vancouver", "Mountain View".
     */
    const SOFT_STOP_WORDS = new Set([
        'any', 'anything', 'some', 'all', 'every', 'much', 'many', 'more',
        'less', 'fewer', 'very', 'too', 'also', 'still', 'again', 'not', 'no',
        'yes', 'his', 'her',
        'worse', 'better', 'bigger', 'smaller', 'higher', 'lower', 'larger',
        'greater', 'hotter', 'drier', 'wetter', 'safer', 'bad', 'good', 'safe',
        'last', 'past', 'next', 'previous', 'few', 'couple', 'coming',
        'yesterday', 'tomorrow', 'hour', 'hours', 'minutes', 'night',
        'morning', 'evening', 'afternoon', 'weekend', 'usual', 'normal',
        'average',
        // imperatives that open a question
        'tell', 'list', 'give', 'find', 'display', 'check', 'explain',
        'describe', 'look', 'search', 'zoom', 'map', 'view',
        // hazard nouns that follow a place
        'warnings', 'warning', 'alerts', 'orders', 'evacuation', 'evacuations',
        'measures', 'conditions', 'activity', 'situation', 'news', 'updates',
        'status', 'detections', 'hotspots', 'cyclone', 'cyclones',
        'hurricane', 'hurricanes', 'typhoon', 'typhoons', 'volcano',
        'volcanoes', 'eruption', 'eruptions', 'tsunami', 'tsunamis',
        'droughts', 'flooding', 'haze', 'quality', 'emergency', 'pollution',
    ]);

    function isStop(bare, mode) {
        const lower = String(bare || '').toLowerCase().replace(/\.$/, '');
        if (STOP_WORDS.has(lower)) return true;
        return SOFT_STOP_WORDS.has(lower) && !(mode.caps && startsUpper(bare));
    }

    // Lowercase words that legitimately sit inside a place name — but only
    // when a name word follows: "Isle of Man", "Rio de Janeiro",
    // "Republic of the Congo". "and" is not here: "Canada and the US" is two
    // places, and "Trinidad and Tobago" is settled by the geocoder (see
    // resolveAreas), not by guessing.
    const CONNECTORS = new Set(['of', 'de', 'del', 'da', 'du', 'la', 'le',
        'los', 'las', 'upon', 'on', 'the', 'di', 'van', 'von']);
    // The ones that can also START a name in lowercase text: "los angeles".
    const PARTICLES = new Set(['de', 'del', 'da', 'du', 'la', 'le', 'los',
        'las', 'di', 'van', 'von']);
    const ARTICLES = new Set(['the', 'a', 'an']);

    // A place phrase that is only these words is not a place: "the area",
    // "the north". "Bay Area" and "North Vancouver" still are.
    const GENERIC_WORDS = new Set(['area', 'areas', 'region', 'regions', 'zone',
        'zones', 'place', 'places', 'vicinity', 'neighbourhood', 'neighborhood',
        'city', 'town', 'province', 'state', 'country', 'county', 'district',
        'community', 'location', 'spot', 'north', 'south', 'east', 'west',
        'northern', 'southern', 'eastern', 'western', 'central', 'interior',
        'coast', 'border', 'downtown', 'suburbs', 'outskirts']);

    // Capitalised words a question carries that are not places: the data
    // sources and the app itself. Vocabulary, not a place list — it only
    // stops "What's on the GDACS wire" from being geocoded.
    const NOT_PLACE_NAMES = new Set(['ok', 'okay', 'hi', 'hey', 'hello', 'fyi',
        'asap', 'ps', 'pm', 'am', 'aqi', 'nasa', 'gdacs', 'firms', 'usgs', 'nws',
        'noaa', 'viirs', 'modis', 'esa', 'goes', 'gis', 'tv', 'lol', 'ecolens',
        'atlas', 'open-meteo', 'meteo', 'getis', 'ord', 'copernicus',
        'sentinel', 'landsat', 'himawari']);

    const bareWord = (w) => String(w || '').replace(/[^A-Za-zÀ-ÿ'’.-]/g, '');
    const startsUpper = (w) => /^[A-ZÀ-Þ]/.test(w || '');

    // "US", "LA", "BC", "U.S." — but not in a question typed in capitals.
    function isAcronym(bare, mode) {
        if (!mode.acronyms) return false;
        const plain = bare.replace(/\./g, '');
        return /^[A-Z]{2,5}$/.test(plain) && !NOT_PLACE_NAMES.has(plain.toLowerCase());
    }

    /**
     * How capitals are read. In a mixed-case question ("Smoke in Los Angeles
     * today") the reader's own capitals mark the name, so a place phrase is
     * the run of capitalised words — "Kelowna", never "Kelowna bad". A
     * question typed all lowercase or in Title Case carries no such marks,
     * and the phrase runs to the first stop word instead.
     */
    function caseMode(words) {
        const bares = words.map(bareWord).filter(Boolean);
        const hasLower = bares.some(b => /^[a-zß-ÿ]/.test(b));
        const capsAfterFirst = bares.slice(1).some(b => startsUpper(b));
        return {
            caps: hasLower && capsAfterFirst,
            acronyms: /[a-z]/.test(words.join(' ')),
        };
    }

    // Is the next word after this connector run part of the name?
    function connectorBridges(words, i, mode) {
        for (let j = i + 1; j < words.length && j < i + 4; j++) {
            const b = bareWord(words[j]);
            if (!b) return false;
            const lower = b.toLowerCase();
            if (CONNECTORS.has(lower) && !startsUpper(b)) continue;
            if (isAcronym(b, mode)) return true;
            return (!mode.caps || startsUpper(b)) && !isStop(b, mode);
        }
        return false;
    }

    /**
     * Walk one place name forward from words[i0]. Returns the name, where it
     * started and where it stopped, so the caller can look for a second
     * place after "and"/"vs" and skip the words it has already used.
     */
    function walkPlace(words, i0, mode) {
        const out = [];
        let i = i0, start = -1, terminal = false;
        for (; i < words.length && out.length < 6; i++) {
            const raw = words[i];
            const bare = bareWord(raw);
            if (!bare) break;
            const lower = bare.toLowerCase().replace(/\.$/, '');
            const acr = isAcronym(bare, mode);
            if (!out.length && !acr && ARTICLES.has(lower)) continue; // "in the Okanagan"
            let take;
            if (acr) {
                take = true;
            } else if (mode.caps) {
                if (startsUpper(bare)) {
                    take = !isStop(bare, mode);
                } else if (CONNECTORS.has(lower)) {
                    take = out.length > 0 && connectorBridges(words, i, mode);
                } else if (!out.length && !isStop(bare, mode) &&
                    startsUpper(bareWord(words[i + 1]))) {
                    continue; // "in northern California": the name is the capitalised word
                } else {
                    take = false;
                }
            } else if (CONNECTORS.has(lower)) {
                take = (out.length > 0 || PARTICLES.has(lower)) &&
                    connectorBridges(words, i, mode);
            } else if (lower === 'us' && i > i0 &&
                ARTICLES.has(bareWord(words[i - 1]).toLowerCase())) {
                take = true; // "the us" is the country, not the pronoun
            } else {
                take = !isStop(bare, mode);
            }
            if (!take) break;
            if (start < 0) start = i;
            // "Canada's fires": the possessive ends the name — unless the
            // name carries on ("King's Lynn") or ends there ("St. John's").
            const nextBare = bareWord(words[i + 1]);
            const nextIsName = !!nextBare && (isAcronym(nextBare, mode) ||
                ((!mode.caps || startsUpper(nextBare)) && !isStop(nextBare, mode)));
            const possessive = (nextBare && !nextIsName) ? /^(.{2,})['’]s$/i.exec(bare) : null;
            let word = possessive ? possessive[1]
                : raw.replace(/^[^A-Za-zÀ-ÿ]+/, '').replace(/[?!;:"”)\]]+$/, '');
            if (acr) word = bare.replace(/\./g, ''); // "U.S." → "US"
            out.push(word);
            // A sentence ends at ?, !, ; or : — and at a full stop after a
            // whole word ("Oregon.") but not an abbreviation ("St.").
            if (/[?!;:]$/.test(raw) ||
                (!acr && /\.$/.test(raw) && bare.replace(/\.$/, '').length > 3)) {
                terminal = true;
            }
            if (possessive || terminal) { i++; break; }
        }
        const text = out.join(' ').replace(/[\s,.\-]+$/, '').trim();
        return { text, start, end: i, terminal };
    }

    // "and" may join two places or sit inside one name; the strong ones
    // always separate two places.
    const STRONG_SEPARATORS = new Set(['vs', 'vs.', 'v', 'v.', 'versus', 'or',
        'against', 'than']);

    /**
     * Walk a list of places: "Canada and the US", "California vs Oregon",
     * "BC compared to Alberta", "Oregon, Washington and Idaho".
     */
    function walkList(words, i0, mode, compare) {
        const items = [];
        let i = i0, sep = null;
        for (let guard = 0; guard < 4; guard++) {
            const r = walkPlace(words, i, mode);
            if (!r.text) break;
            items.push({ raw: r.text, start: r.start, end: r.end, sep });
            i = r.end;
            if (r.terminal) break;
            const w = bareWord(words[i]).toLowerCase();
            let width = 1;
            if (w === 'and' || words[i] === '&') sep = 'and';
            else if (STRONG_SEPARATORS.has(w)) sep = 'strong';
            else if (w === 'compared' && /^(to|with)$/i.test(bareWord(words[i + 1]))) {
                sep = 'strong'; width = 2;
            } else if (compare && w === 'with') sep = 'strong';
            else break;
            let j = i + width;
            // "than in Alberta", "and near Kamloops": skip a preposition
            if (PLACE_PREPS.has(bareWord(words[j]).toLowerCase())) j++;
            if (!walkPlace(words, j, mode).text) break; // "fires and smoke": not a list
            i = j;
        }
        // "Oregon, Washington and Idaho": before an "and", commas list places
        // too. "Darwin, Australia" on its own stays one place.
        if (items.length > 1) {
            const split = [];
            for (const it of items) {
                const parts = it.raw.split(/\s*,\s*/).filter(Boolean);
                parts.forEach((p, k) => split.push(Object.assign({}, it,
                    { raw: p, sep: k ? 'comma' : it.sep })));
            }
            return { items: split, end: i };
        }
        return { items, end: i };
    }

    /**
     * Walk back from a comparison word for the place before it:
     * "California vs Oregon", "Is BC worse than Alberta?". Skips up to two
     * words like "fires" or "worse" between the name and the comparison.
     */
    function walkBack(words, k, mode) {
        let i = k - 1, skipped = 0;
        const nameWord = (b) => isAcronym(b, mode) ||
            ((!mode.caps || startsUpper(b)) && !isStop(b, mode));
        while (i >= 0 && skipped < 2) {
            const b = bareWord(words[i]);
            if (!b || nameWord(b)) break;
            if (!isStop(b, mode) && !(mode.caps && !startsUpper(b))) break;
            i--; skipped++;
        }
        let first = -1;
        for (let n = 0; i >= 0 && n < 4; i--, n++) {
            const b = bareWord(words[i]);
            if (!b) break;
            if (nameWord(b)) { first = i; continue; }
            // "Rio de Janeiro": a connector between two name words
            if (first >= 0 && CONNECTORS.has(b.toLowerCase()) && !startsUpper(b) &&
                i > 0 && nameWord(bareWord(words[i - 1]))) continue;
            break;
        }
        if (first < 0) return null;
        const r = walkPlace(words, first, mode);
        return r.text ? { raw: r.text, start: r.start, end: r.end, sep: null } : null;
    }

    // Words that open a place phrase.
    const PLACE_PREPS = new Set(['in', 'near', 'around', 'across', 'throughout',
        'within', 'for', 'at', 'of', 'over', 'about', 'between', 'inside']);
    // A question that sets places side by side.
    const COMPARE_CUE = /\bcompar(e|es|ed|ing|ison)\b|\bvs\b\.?|\bversus\b|\bagainst\b|\bthan\b|\bdifference between\b/i;
    // Openers that only introduce a place in a comparison.
    const COMPARE_OPENERS = new Set(['compare', 'compares', 'comparing', 'vs',
        'vs.', 'v.', 'versus', 'against', 'than', 'with', 'to']);
    const MAX_PLACES = 2;

    // Is this word part of the question's hazard vocabulary?
    function isVocab(raw) {
        return Object.keys(TOPIC_PATTERNS).some(k => TOPIC_PATTERNS[k].test(raw)) ||
            DEEP_PATTERNS.test(raw) || GLOBAL_CUES.test(raw) || NEAR_ME_PATTERNS.test(raw);
    }

    /**
     * Province and territory abbreviations, expanded before geocoding.
     * Nominatim does not reliably resolve a bare "BC" to the province — it
     * returned a point in the Fraser Valley, which then got scanned as a
     * 150 km circle around Vancouver for a question about the whole province.
     */
    const ADMIN_ABBREV = {
        bc: 'British Columbia, Canada', ab: 'Alberta, Canada',
        sk: 'Saskatchewan, Canada', mb: 'Manitoba, Canada',
        on: 'Ontario, Canada', qc: 'Quebec, Canada',
        ns: 'Nova Scotia, Canada', nb: 'New Brunswick, Canada',
        nl: 'Newfoundland and Labrador, Canada',
        pe: 'Prince Edward Island, Canada', pei: 'Prince Edward Island, Canada',
        yt: 'Yukon, Canada', nt: 'Northwest Territories, Canada',
        nwt: 'Northwest Territories, Canada', nu: 'Nunavut, Canada',
    };

    function expandAbbrev(place) {
        const key = place.toLowerCase().replace(/[.\s]/g, '');
        return ADMIN_ABBREV[key] || place;
    }

    /**
     * Every place phrase in the question, in reading order.
     *
     * The old extractor matched "<preposition> <rest of sentence>" with one
     * greedy regex, so in "measures … for fires in Oregon" the "for" clause
     * swallowed "in Oregon" and the place was never seen; "Los" (a name
     * particle) ended "Los Angeles" before it began; and "the US" stopped on
     * the pronoun "us". All three answered for the current map view without
     * a word. Now each preposition is tried in turn, the walk knows where it
     * stopped, and a comparison keeps both of its places.
     */
    function findPlacePhrases(words, mode, compare) {
        const found = [];
        for (let i = 0; i < words.length; i++) {
            const w = bareWord(words[i]).toLowerCase();
            if (!(PLACE_PREPS.has(w) || (compare && COMPARE_OPENERS.has(w)))) continue;
            const r = walkList(words, i + 1, mode, compare);
            if (r.items.length) {
                found.push(r.items);
                i = r.end - 1; // "Isle of Man": don't re-read "of Man"
            }
        }
        if (compare) {
            // "California vs Oregon": the place before the comparison word
            for (let k = 1; k < words.length; k++) {
                const w = bareWord(words[k]).toLowerCase();
                const strong = STRONG_SEPARATORS.has(w) ||
                    (/^compar/.test(w) && /^(to|with|against)$/i.test(bareWord(words[k + 1])));
                if (!strong) continue;
                const left = walkBack(words, k, mode);
                if (left) found.push([left]);
            }
        }
        return found;
    }

    /**
     * Names with no preposition in front of them: "Is Oregon on fire?",
     * "BC wildfires". Only a capitalised word inside a mixed-case sentence,
     * or an acronym, counts — the first word of a sentence is capitalised
     * for grammar ("Major earthquakes", "Forest fires"), not because it is a
     * place. These are geocoded strictly (see strictHits).
     */
    function findBareNames(words, mode, compare) {
        const found = [];
        for (let i = 0; i < words.length; i++) {
            const b = bareWord(words[i]);
            if (!b || /\d/.test(words[i])) continue;
            const acr = isAcronym(b, mode);
            const title = mode.caps && i > 0 && startsUpper(b);
            const leadPair = mode.caps && i === 0 && startsUpper(b) &&
                startsUpper(bareWord(words[1])) &&
                !isStop(bareWord(words[1]), mode); // "Los Angeles smoke"
            if (!(acr || title || leadPair)) continue;
            const lower = b.toLowerCase().replace(/\.$/, '');
            if (NOT_PLACE_NAMES.has(lower) || isVocab(words[i])) continue;
            if (!acr && isStop(b, mode)) continue;
            const r = walkList(words, i, mode, compare);
            if (r.items.length) {
                found.push(r.items.map(it => Object.assign(it, { weak: true })));
                i = r.end - 1;
            }
        }
        return found;
    }

    function normName(s) {
        return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    }
    const NAME_FILLER = new Set(['and', 'the', 'of']);

    /** Every word the reader typed appears in the candidate's own name. */
    function nameMatches(hitName, phrase) {
        const have = new Set(normName(String(hitName || '').split(',')[0]));
        const want = normName(String(phrase || '').split(',')[0])
            .filter(w => !NAME_FILLER.has(w));
        return want.length > 0 && want.every(w => have.has(w));
    }

    /** The candidate's own name is exactly the words typed, nothing more. */
    function sameName(hitName, phrase) {
        const have = normName(String(hitName || '').split(',')[0]).filter(w => !NAME_FILLER.has(w));
        return nameMatches(hitName, phrase) &&
            have.every(w => normName(String(phrase || '').split(',')[0]).includes(w));
    }

    function extractPlaces(text) {
        const cleaned = text.replace(/[?.!]+\s*$/, '').trim();
        const words = cleaned.split(/\s+/).filter(Boolean);
        const compare = COMPARE_CUE.test(cleaned);
        let mode = caseMode(words);
        let phrases = findPlacePhrases(words, mode, compare);
        // A capitalised word elsewhere ("What does EcoLens say about fires
        // in kelowna") must not make a lowercase name invisible.
        if (!phrases.length && mode.caps) {
            mode = { caps: false, acronyms: mode.acronyms };
            phrases = findPlacePhrases(words, mode, compare);
            mode = caseMode(words);
        }
        if (!phrases.length) phrases = findBareNames(words, mode, compare);
        if (!phrases.length) return null;

        // One place unless the question compares: then all of them, in
        // the order they were written.
        let items = compare ? [].concat.apply([], phrases) : phrases[phrases.length - 1];
        const seen = new Set();
        // (A stop word can only be a whole phrase when the walk accepted it
        // on purpose: "the US", "the us".)
        items = items
            .filter(it => it.raw.length >= 2)
            .filter(it => !NEAR_ME_PATTERNS.test(it.raw))
            .filter(it => !GLOBAL_WORDS.test(it.raw)) // the planet is not a place
            .filter(it => normName(it.raw).some(w => !GENERIC_WORDS.has(w) && !NAME_FILLER.has(w)))
            .sort((a, b) => a.start - b.start)
            .filter(it => {
                const key = normName(it.raw).join(' ');
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
        if (!items.length) return null;

        const places = items.slice(0, MAX_PLACES).map(it => ({
            raw: it.raw, query: expandAbbrev(it.raw), weak: !!it.weak,
        }));
        const dropped = items.slice(MAX_PLACES).map(it => it.raw);
        // "Trinidad and Tobago" or "Canada and Mexico"? Outside a comparison,
        // two names joined by "and" are first looked up as one name; the
        // geocoder decides (resolveAreas), not a list of countries.
        let joined = null;
        if (!compare && items.length === 2 && items[1].sep === 'and' &&
            items[0].end <= items[1].start) {
            const raw = words.slice(items[0].start, items[1].end).join(' ')
                .replace(/[?!;:"”)\]]+$/, '').replace(/[\s,.\-]+$/, '');
            joined = { raw, query: raw, weak: !!items[0].weak };
        }
        return { places, dropped, joined, compare: compare && places.length > 1 };
    }

    /**
     * Pick the best geocode candidate without any hardcoded knowledge:
     * - administrative regions beat POIs (someone asking a hazard
     *   question about "BC" means the province, not a bar named BC)
     * - Nominatim's own importance score carries most of the weight
     * - mild bias toward candidates nearer the current view, so
     *   ambiguous names resolve to the user's part of the world. Nearness
     *   settles a shared NAME (Victoria BC vs Victoria, Australia); it gets
     *   a third of the weight when the candidate only shares a CODE with
     *   what was typed — "LA" is Los Angeles' nickname but also Laos' ISO
     *   code and Ladakh's state code, and a map left over India should not
     *   turn "near LA" into Ladakh.
     */
    function rankGeocode(results, viewCenter, query) {
        if (!results || !results.length) return null;
        let best = null, bestScore = -Infinity;
        for (const r of results) {
            let score = (r.importance || 0) * 10;
            if (r.cls === 'boundary' || r.type === 'administrative' ||
                r.type === 'state' || r.type === 'province') score += 5;
            if (viewCenter) {
                const km = haversineKm(viewCenter.lat, viewCenter.lon, r.lat, r.lng);
                const weight = (!query || nameMatches(r.name, query)) ? 3 : 1;
                score += weight * Math.max(0, 1 - km / 9000); // fading over ~9000 km
            }
            if (score > bestScore) { bestScore = score; best = r; }
        }
        return best;
    }

    /**
     * For a name found without a preposition ("Is Oregon on fire?") only a
     * populated place or an administrative area whose own name is the word
     * typed will do — never a street, a shop or a forest that happens to
     * contain it. Acronyms ("BC", "LA") are matched by code, so they need
     * the place or boundary class only.
     */
    function strictHits(results, place) {
        const acronym = /^[A-Z.]{2,6}$/.test(place.raw);
        return (results || []).filter(r =>
            (r.cls === 'boundary' || r.cls === 'place') &&
            (acronym || nameMatches(r.name, place.query)));
    }

    function parseIntent(text) {
        const topics = Object.keys(TOPIC_PATTERNS)
            .filter(k => TOPIC_PATTERNS[k].test(text));
        // A bare "what's happening" style question gets the full sweep:
        // fires, official measures, and the whole GDACS wire for the view.
        const sweep = topics.length === 0;
        if (sweep) topics.push('fires', 'measures', 'wire');
        const found = extractPlaces(text);
        const places = found ? found.places : [];
        const nearMe = NEAR_ME_PATTERNS.test(text);
        // Only the wire can be answered for the whole planet. "Near me"
        // pins the question to somewhere, and so does a named place — even
        // one that fails to geocode, since the reader asked about it.
        const worldwideNoPlace = !nearMe &&
            (GLOBAL_CUES.test(text) || topics.some(k => WORLD_BY_DEFAULT.includes(k)));
        return {
            topics,
            sweep,
            deep: DEEP_PATTERNS.test(text),
            nearMe,
            place: places[0] || null,
            places,
            placesDropped: found ? found.dropped : [],
            placeJoined: found ? found.joined : null,
            compare: !!(found && found.compare),
            worldwide: !places.length && worldwideNoPlace,
            worldwideNoPlace,
            raw: text,
        };
    }

    // ---------- Area resolution ----------

    function viewportCenter() {
        const map = window.ecoMap;
        if (!map) return null;
        const c = map.getCenter();
        return { lat: c.lat, lon: c.lng, label: 'the current map view', radiusKm: DEFAULT_RADIUS_KM };
    }

    function havKm(lat1, lon1, lat2, lon2) { return haversineKm(lat1, lon1, lat2, lon2); }

    // ---------- Nominatim etiquette ----------
    //
    // Nominatim allows one request a second. A comparison needs up to four
    // lookups (two names, two boundaries), so this module spaces its own
    // calls and remembers answers for the session.

    const NOMINATIM_GAP_MS = 1100;
    let nominatimNextAt = 0;

    function nominatimTurn() {
        const now = Date.now();
        const at = Math.max(now, nominatimNextAt);
        nominatimNextAt = at + NOMINATIM_GAP_MS;
        return at > now ? new Promise(r => setTimeout(r, at - now)) : Promise.resolve();
    }

    function remember(cache, key, value, max) {
        cache.set(key, value);
        while (cache.size > max) cache.delete(cache.keys().next().value);
    }

    const geocodeCache = new Map();

    async function geocodeQuery(query) {
        const key = String(query).trim().toLowerCase();
        if (geocodeCache.has(key)) return geocodeCache.get(key);
        await nominatimTurn();
        const results = (await window.MapCore.geocode(query)) || [];
        if (results.length) remember(geocodeCache, key, results, 50); // never cache a failure
        return results;
    }

    /**
     * What the camera frames when the boundary's shape is known: the ring
     * that holds the place's own centre point, plus any big ring right
     * beside it (at least a third of its size, touching a box half again as
     * large). The bounding box alone counts every far-off island: Chile's
     * reaches Easter Island, Spain's the Canaries, and Tokyo's boundary in
     * OpenStreetMap draws rings over the sea around the Izu and Ogasawara
     * islands, bigger than the city itself, so "largest ring" missed too —
     * the camera ended up over open sea. When no ring holds the point (an
     * archipelago's centre can fall in the sea), the largest ring and any at
     * least a seventh of its size are framed. A box wider than half the
     * globe would frame the whole world. Without a shape, the bounding box.
     */
    function cameraBox(bbox, rings, lon, lat) {
        if (!rings || !rings.length) return (bbox && bbox[2] - bbox[0] <= 180) ? bbox : null;
        const size = r => (r.x1 - r.x0) * (r.y1 - r.y0);
        const core = (lon != null && lat != null) ? rings.find(r =>
            lon >= r.x0 && lon <= r.x1 && lat >= r.y0 && lat <= r.y1 && ringContains(lon, lat, r.poly[0])) : null;
        let keep;
        if (core) {
            const w = (core.x1 - core.x0) / 2, h = (core.y1 - core.y0) / 2;
            keep = rings.filter(r => r === core || (size(r) >= size(core) / 3 &&
                r.x1 >= core.x0 - w && r.x0 <= core.x1 + w && r.y1 >= core.y0 - h && r.y0 <= core.y1 + h));
        } else {
            const biggest = Math.max.apply(null, rings.map(size));
            keep = rings.filter(r => size(r) >= biggest / 7);
        }
        let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
        for (const r of keep) {
            x0 = Math.min(x0, r.x0); y0 = Math.min(y0, r.y0);
            x1 = Math.max(x1, r.x1); y1 = Math.max(y1, r.y1);
        }
        return (x1 - x0 <= 180) ? [x0, y0, x1, y1] : null;
    }

    /**
     * Geocode one place and build its study area, or null when nothing
     * matches. `results` may be passed in when they are already known.
     */
    async function resolvePlace(place, view, results) {
        if (!results) results = await geocodeQuery(place.query);
        // A road is the answer only when it is exactly what was typed:
        // "Highway 97", yes; "Kelwona Way" in Bakersfield for a misspelt
        // "Kelwona", no — that is a place the reader never named.
        const usable = results.filter(r => r.cls !== 'highway' || sameName(r.name, place.query));
        const pool = place.weak ? strictHits(usable, place) : usable;
        const hit = rankGeocode(pool, view, place.query);
        if (!hit) return null;
        let radiusKm = DEFAULT_RADIUS_KM;
        if (hit.bbox) {
            const [w, s, e, n] = hit.bbox;
            radiusKm = Math.min(700, Math.max(DEFAULT_RADIUS_KM,
                Math.round(havKm(s, w, n, e) / 2)));
        }
        const area = {
            lat: hit.lat, lon: hit.lng,
            label: (hit.name || place.raw).split(',')[0],
            // The full name is what Atlas matches jurisdictions
            // against ("British Columbia, Canada"); the short
            // label is only for display.
            fullName: hit.name || place.raw,
            bbox: hit.bbox, radiusKm,
        };
        // Administrative areas get scanned by their real shape.
        const isAdmin = hit.cls === 'boundary' ||
            hit.type === 'administrative' || hit.type === 'state' ||
            hit.type === 'province' || hit.type === 'city' ||
            hit.type === 'town' || hit.type === 'county' ||
            hit.type === 'region';
        if (isAdmin) {
            // The boundary must be the one the ranking chose. Nominatim's
            // first answer to "LA" is Laos and to "Washington" the city of
            // Washington DC; the ranking picks Los Angeles and the state.
            const poly = await fetchAreaPolygon(
                hit === results[0] ? place.query : (hit.name || place.query), hit.name,
                hit === results[0] ? 1 : 5);
            if (poly) {
                area.rings = poly.rings;
                area.boundaryName = poly.name;
            }
        }
        area.camera = cameraBox(hit.bbox, area.rings, hit.lng, hit.lat);
        return area;
    }

    const quoted = (names) => names.map(n => '“' + n + '”');
    function orList(names) {
        const q = quoted(names);
        return q.length > 1 ? q.slice(0, -1).join(', ') + ' or ' + q[q.length - 1] : q[0];
    }
    function andList(names) {
        return names.length > 1
            ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
            : names[0];
    }

    /** "(centred near Delhi, India)" — where the fallback answer actually looks. */
    function viewDescription(view) {
        if (!view) return '';
        const where = (window.AnomalyDesk && window.AnomalyDesk.regionLabel)
            ? window.AnomalyDesk.regionLabel(view.lat, view.lon)
            : 'at ' + view.lat.toFixed(1) + '°, ' + view.lon.toFixed(1) + '°';
        return ' (centred ' + where + ')';
    }

    /**
     * The place named in the question ALWAYS wins. Priority:
     * 1. geocoded place(s) ("…in BC" → British Columbia, scan sized to its
     *    bounding box, capped at 700 km; "Canada and the US" → both,
     *    answered side by side)
     * 2. "near me" → browser geolocation
     * 3. current viewport — and the answer says so explicitly.
     * A place that fails to geocode falls back to the viewport WITH a
     * visible note naming it; it must never silently answer the wrong place.
     *
     * Resolves to { areas: [area, …], worldwide?: true }.
     */
    async function resolveAreas(intent) {
        const places = intent.places || [];
        if (places.length && window.MapCore && window.MapCore.geocode) {
            const view = viewportCenter();
            // "Trinidad and Tobago" is one place, "Canada and Mexico" two:
            // look the pair up as one name first and keep it only when a
            // result's own name holds every word of it.
            if (intent.placeJoined) {
                try {
                    const results = await geocodeQuery(intent.placeJoined.query);
                    const named = results.filter(r =>
                        nameMatches(r.name, intent.placeJoined.query));
                    if (named.length) {
                        const area = await resolvePlace(intent.placeJoined, view, named);
                        if (area) return { areas: [area] };
                    }
                } catch (e) { /* fall through to the two names */ }
            }
            const found = [], missing = [];
            for (const p of places) {
                let area = null;
                try { area = await resolvePlace(p, view); } catch (e) {
                    console.warn('[AskTheMap] place lookup failed:', e.message);
                }
                if (area) found.push(area); else missing.push(p.raw);
            }
            if (found.length) {
                const notes = [];
                if (missing.length) {
                    notes.push('I couldn’t find ' + orList(missing) + ', so this covers ' +
                        andList(found.map(a => a.label)) + ' only.');
                }
                const dropped = intent.placesDropped || [];
                if (dropped.length) {
                    notes.push('I can set ' + MAX_PLACES + ' places side by side at a time, so ' +
                        andList(quoted(dropped)) + (dropped.length > 1 ? ' are' : ' is') +
                        ' left out — ask about ' + (dropped.length > 1 ? 'them' : 'it') +
                        ' on its own.');
                }
                if (notes.length) found[0].warning = notes.join(' ');
                return { areas: found };
            }
            const fallback = viewportCenter();
            if (!fallback) return { areas: [] };
            // A name found only by its capital letters may not have been a
            // place at all: answer as if none were named, and say so.
            if (places.every(p => p.weak) && intent.worldwideNoPlace) {
                fallback.warning = 'I couldn’t find a place called ' + orList(missing) +
                    ', so this is answered as if no place were named.';
                return { areas: [fallback], worldwide: true };
            }
            fallback.warning = 'I couldn’t find ' + orList(missing) +
                ' — showing the current map view' + viewDescription(fallback) + ' instead.';
            return { areas: [fallback] };
        }
        return new Promise((resolve) => {
            const done = (area) => resolve({ areas: area ? [area] : [] });
            if (intent.nearMe && navigator.geolocation) {
                const fallback = setTimeout(() => done(viewportCenter()), 6000);
                navigator.geolocation.getCurrentPosition(
                    (pos) => {
                        clearTimeout(fallback);
                        done({
                            lat: pos.coords.latitude,
                            lon: pos.coords.longitude,
                            label: 'your location',
                            radiusKm: DEFAULT_RADIUS_KM,
                        });
                    },
                    () => { clearTimeout(fallback); done(viewportCenter()); },
                    { timeout: 5000, maximumAge: 300000 }
                );
            } else {
                done(viewportCenter());
            }
        });
    }

    // ---------- Data gathering (from sources already on the map) ----------

    function sourceFeatures(sourceId) {
        const map = window.ecoMap;
        const src = map && map.getSource(sourceId);
        const data = src && src._data;
        return (data && data.features) || [];
    }

    /**
     * How the scan describes itself. Saying "within 150 km" when the scan
     * actually covered a whole province is a lie about the method, and it is
     * the sentence a reader uses to judge whether the answer covers what
     * they asked about.
     */
    function scopePhrase(area, radiusKm) {
        return (area && area.rings)
            ? 'across ' + (area.label || 'the study area')
            : 'within ' + radiusKm + ' km';
    }

    function scanLabel(area, radiusKm) {
        return (area && area.rings)
            ? 'full boundary scan'
            : radiusKm + ' km scan';
    }

    function atlasScope(area, radiusKm) {
        return (area && area.rings)
            ? 'the administrative area of ' + (area.fullName || area.label) + ', centred on'
            : 'within ' + radiusKm + ' km of';
    }

    // ---------- Boundary containment ----------
    //
    // A province is not a circle. Scanning "British Columbia" as a radius
    // around a centroid both misses the north and reaches into Washington
    // and Alberta. When the resolved place is an administrative area we
    // fetch its actual polygon and test containment against it — for EVERY
    // hazard, since `within` is the single choke point all sections use.

    function buildRings(geom) {
        const polys = geom.type === 'MultiPolygon' ? geom.coordinates : [geom.coordinates];
        return polys.map(p => {
            const outer = p[0];
            let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
            for (const c of outer) {
                if (c[0] < x0) x0 = c[0];
                if (c[0] > x1) x1 = c[0];
                if (c[1] < y0) y0 = c[1];
                if (c[1] > y1) y1 = c[1];
            }
            return { x0, y0, x1, y1, poly: p };
        });
    }

    function ringContains(x, y, ring) {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const xi = ring[i][0], yi = ring[i][1];
            const xj = ring[j][0], yj = ring[j][1];
            if ((yi > y) !== (yj > y) &&
                x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }

    function insideRings(x, y, rings) {
        for (const r of rings) {
            if (x < r.x0 || x > r.x1 || y < r.y0 || y > r.y1) continue;
            if (ringContains(x, y, r.poly[0]) &&
                !r.poly.slice(1).some(h => ringContains(x, y, h))) return true;
        }
        return false;
    }

    /**
     * Fetch the administrative polygon for a resolved place. Returns null for
     * anything that isn't a boundary (a POI, a street) so those keep the
     * radius behaviour, which is the right shape for a point of interest.
     */
    const polygonCache = new Map();

    /**
     * `expectName` is the display name of the place the ranking chose. The
     * boundary is only used when Nominatim's answer IS that place — scanning
     * Laos under the heading "Los Angeles" would be worse than a radius.
     * `limit` > 1 when the chosen place is not Nominatim's first answer, so
     * it can be picked out of the list by name.
     */
    async function fetchAreaPolygon(query, expectName, limit) {
        const key = String(expectName || query).toLowerCase();
        if (polygonCache.has(key)) return polygonCache.get(key);
        try {
            await nominatimTurn();
            const resp = await fetch(
                'https://nominatim.openstreetmap.org/search?format=json&limit=' +
                (limit || 1) + '&polygon_geojson=1&q=' + encodeURIComponent(query),
                { headers: { 'Accept': 'application/json' } });
            const results = (await resp.json()) || [];
            const hit = expectName
                ? results.find(r => r.display_name === expectName)
                : results[0];
            const geom = hit && hit.geojson;
            if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) return null;
            const poly = { geom, rings: buildRings(geom), name: hit.display_name };
            remember(polygonCache, key, poly, 6);
            return poly;
        } catch (e) {
            console.warn('[AskTheMap] boundary fetch failed:', e.message);
            return null;
        }
    }

    function within(features, area, radiusKm) {
        const out = [];
        const rings = area && area.rings;
        for (const f of features) {
            const g = f.geometry;
            if (!g) continue;
            let lon, lat;
            if (g.type === 'Point') { [lon, lat] = g.coordinates; }
            else if (f.properties && f.properties.point_lat != null) {
                lon = f.properties.point_lng; lat = f.properties.point_lat;
            } else { continue; }
            if (rings) {
                if (!insideRings(lon, lat, rings)) continue;
                out.push({ f, km: haversineKm(area.lat, area.lon, lat, lon), lat, lon });
            } else {
                const km = haversineKm(area.lat, area.lon, lat, lon);
                if (km <= radiusKm) out.push({ f, km, lat, lon });
            }
        }
        return out;
    }

    /**
     * For sparse networks (air-quality grids, official alert polygons) a
     * boundary scan of a single town can legitimately return nothing. Widen
     * to a radius when that happens — but record it on the area so the answer
     * can SAY it widened, rather than quietly reporting a different scope
     * than the one it claims.
     */
    function withinWider(features, area, radiusKm, floorKm) {
        const hits = within(features, area, Math.max(radiusKm, floorKm));
        if (hits.length || !area || !area.rings) return hits;
        const widened = [];
        for (const f of features) {
            const g = f.geometry;
            if (!g) continue;
            let lon, lat;
            if (g.type === 'Point') { [lon, lat] = g.coordinates; }
            else if (f.properties && f.properties.point_lat != null) {
                lon = f.properties.point_lng; lat = f.properties.point_lat;
            } else { continue; }
            const km = haversineKm(area.lat, area.lon, lat, lon);
            if (km <= floorKm) widened.push({ f, km, lat, lon });
        }
        if (widened.length) area.widenedKm = floorKm;
        return widened;
    }

    // ---------- The GDACS wire ----------
    //
    // The map already carries the GDACS feed as 'intel-gdacs-source', but the
    // layer keeps only what it draws (no impact line, no headline, no story
    // id). The mirror itself is public and ~200 KB, so the wire section reads
    // it directly, keeps it for five minutes, and falls back to the map
    // source only when the mirror cannot be reached.

    const WIRE_MIRROR_URL =
        'https://storage.googleapis.com/ecolens-archive-ecolens-ad854/archive/v1/gdacs/current.geojson';
    const WIRE_TTL_MS = 5 * 60 * 1000;
    const WIRE_FETCH_TIMEOUT_MS = 8000;
    const WIRE_LIMIT = 5;

    // Topic → GDACS event type. The bare wire topic means every type.
    const WIRE_TYPES = {
        floods: 'FL', drought: 'DR', cyclone: 'TC', volcano: 'VO',
        tsunami: 'TS', earthquakes: 'EQ', fires: 'WF',
    };
    // Listing topics the wire answers on its own (fires keep their FIRMS
    // section and their existing escalation rules).
    const WIRE_LISTING_TOPICS = ['floods', 'drought', 'cyclone', 'volcano', 'tsunami', 'earthquakes', 'wire'];
    const WIRE_TYPE_NOUNS = {
        EQ: ['earthquake', 'earthquakes'], TC: ['tropical cyclone', 'tropical cyclones'],
        FL: ['flood', 'floods'], VO: ['volcanic eruption', 'volcanic eruptions'],
        DR: ['drought', 'droughts'], WF: ['wildfire alert', 'wildfire alerts'],
        TS: ['tsunami', 'tsunamis'],
    };
    const WIRE_LEVEL_RANK = { Red: 0, Orange: 1, Green: 2 };
    const WIRE_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    let wireCache = { at: 0, features: null, generatedAt: null };
    let wireInFlight = null;

    function normaliseWire(data) {
        return ((data && data.features) || [])
            .filter(f => f && f.geometry && f.geometry.type === 'Point' &&
                Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.length === 2)
            .map(f => ({
                type: 'Feature',
                geometry: f.geometry,
                properties: Object.assign({}, f.properties || {}, {
                    event_type: String((f.properties || {}).event_type || '').toUpperCase(),
                }),
            }));
    }

    /** Whatever the wire holds right now: the fresh mirror, else the map source. */
    function wireFeatures() {
        if (wireCache.features && Date.now() - wireCache.at < WIRE_TTL_MS) return wireCache.features;
        return sourceFeatures('intel-gdacs-source');
    }

    /** Read the mirror once per five minutes; never throws. */
    function ensureWire() {
        if (wireCache.features && Date.now() - wireCache.at < WIRE_TTL_MS) {
            return Promise.resolve(wireCache.features);
        }
        if (wireInFlight) return wireInFlight;
        wireInFlight = (async () => {
            const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), WIRE_FETCH_TIMEOUT_MS) : null;
            try {
                const resp = await fetch(WIRE_MIRROR_URL, ctrl ? { signal: ctrl.signal } : undefined);
                if (!resp.ok) throw new Error('mirror responded ' + resp.status);
                const data = await resp.json();
                const features = normaliseWire(data);
                if (features.length) {
                    wireCache = { at: Date.now(), features, generatedAt: data.generated_at || null };
                }
                return wireFeatures();
            } catch (e) {
                console.warn('[AskTheMap] GDACS mirror unreachable, using the map source:', e.message);
                return wireFeatures();
            } finally {
                if (timer) clearTimeout(timer);
                wireInFlight = null;
            }
        })();
        return wireInFlight;
    }

    /** "1 Sep 2026" from a published ISO stamp, in UTC to match the stamp. */
    function wireDate(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.getUTCDate() + ' ' + WIRE_MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
    }

    function wireStamp(p) {
        const t = Date.parse(p.to_date || p.from_date || '');
        return isNaN(t) ? 0 : t;
    }

    function wireTypesFor(intent) {
        if (intent.sweep) return null; // the whole wire for the view
        const types = [];
        for (const k of intent.topics) {
            if (WIRE_TYPES[k] && !types.includes(WIRE_TYPES[k])) types.push(WIRE_TYPES[k]);
        }
        return types.length ? types : null; // bare "latest" → every type
    }

    /**
     * The wire section. Pure: features in, section out. Every figure in it
     * is either a count of the listed events or a value GDACS published
     * (alert level, population statement, impact report, dates).
     *
     * opts: { types: string[]|null, area, radiusKm, worldwide: bool }
     */
    function buildWireSection(features, opts) {
        const types = opts.types || null;
        const worldwide = !!opts.worldwide;
        const area = opts.area;
        const radiusKm = opts.radiusKm || DEFAULT_RADIUS_KM;
        const nounFor = (n) => {
            if (types && types.length === 1) return WIRE_TYPE_NOUNS[types[0]][n === 1 ? 0 : 1];
            return n === 1 ? 'event' : 'events';
        };
        const title = (types && types.length === 1)
            ? WIRE_TYPE_NOUNS[types[0]][1].replace(/^./, c => c.toUpperCase()) + ' on the wire'
            : 'On the wire';
        const scopeLabel = worldwide ? 'the GDACS wire, worldwide' : scopePhrase(area, radiusKm);
        const scopeText = worldwide ? 'worldwide' : scopePhrase(area, radiusKm);
        const section = {
            key: 'wire', title, scopeLabel, worldwide, items: [], count: 0,
            answered: false,
            source: 'GDACS alert wire, mirrored server-side every 15 minutes',
            layers: [], intelLayers: ['gdacs'],
        };

        if (!features || !features.length) {
            section.body = 'The GDACS wire could not be read just now, so this is unknown, ' +
                'not clear. Retry in a minute.';
            return section;
        }

        const typed = types
            ? features.filter(f => types.includes(((f.properties || {}).event_type || '').toUpperCase()))
            : features;
        const hits = worldwide
            ? typed.map(f => ({ f }))
            : within(typed, area, radiusKm);

        hits.sort((a, b) => {
            const pa = a.f.properties || {}, pb = b.f.properties || {};
            const ra = WIRE_LEVEL_RANK[pa.alert_level] != null ? WIRE_LEVEL_RANK[pa.alert_level] : 3;
            const rb = WIRE_LEVEL_RANK[pb.alert_level] != null ? WIRE_LEVEL_RANK[pb.alert_level] : 3;
            if (ra !== rb) return ra - rb;
            return wireStamp(pb) - wireStamp(pa);
        });

        section.count = hits.length;
        section.answered = true;
        if (!hits.length) {
            section.body = 'No ' + nounFor(2) + ' on the GDACS wire ' + scopeText +
                ' at the moment. The wire lists events GDACS has issued an alert for, so ' +
                'a small local event may not appear on it.';
            return section;
        }

        const levels = { Red: 0, Orange: 0, Green: 0 };
        const byType = {};
        let closed = 0;
        for (const h of hits) {
            const p = h.f.properties || {};
            if (levels[p.alert_level] != null) levels[p.alert_level]++;
            byType[p.event_type] = (byType[p.event_type] || 0) + 1;
            if (p.is_current === false) closed++;
        }
        const n = hits.length;
        let body = n + ' ' + nounFor(n) + ' on the GDACS wire ' + scopeText;
        if (!(types && types.length === 1)) {
            const parts = Object.keys(byType)
                .sort((a, b) => byType[b] - byType[a])
                .map(t => byType[t] + ' ' + (WIRE_TYPE_NOUNS[t]
                    ? WIRE_TYPE_NOUNS[t][byType[t] === 1 ? 0 : 1] : t));
            body += ' (' + parts.join(', ') + ')';
        }
        // "all green" is only true when every listed event carries that
        // level; an event without a published level is said to be one.
        const unrated = n - levels.Red - levels.Orange - levels.Green;
        const levelBits = [];
        if (levels.Red) levelBits.push(levels.Red + ' red');
        if (levels.Orange) levelBits.push(levels.Orange + ' orange');
        if (!levelBits.length && levels.Green === n) levelBits.push('all green');
        if (unrated) levelBits.push(unrated + ' with no published level');
        body += (levelBits.length ? ', ' + levelBits.join(', ') : '') + '.';
        if (closed) body += ' ' + (n - closed) + ' current, ' + closed + ' closed.';
        if (n > WIRE_LIMIT) {
            body += ' Showing the ' + WIRE_LIMIT + ' highest-level, most recent.';
        }
        body += ' Alert levels, population and impact figures are as published by GDACS; ' +
            'EcoLens adds nothing to them.';
        section.body = body;

        section.items = hits.slice(0, WIRE_LIMIT).map(h => {
            const p = h.f.properties || {};
            const impact = (p.impact || '').trim();
            const affected = (p.affected || '').trim();
            return {
                id: p.id || null,
                url: p.url || '',
                type: p.event_type || '',
                headline: p.headline || p.event_name || 'GDACS event',
                level: p.alert_level || '',
                country: p.country || '',
                detail: impact || affected || '',
                detailKind: impact ? 'Impact' : (affected ? 'Affected' : ''),
                // "updated" is the published to_date; an event that only
                // carries a from_date is dated from it, and labelled so.
                updated: wireDate(p.to_date),
                from: wireDate(p.from_date),
                status: p.is_current === false ? 'closed' : 'current',
            };
        });
        return section;
    }

    /**
     * Group in-range detections into spatial concentrations and name each one.
     *
     * Greedy: seed on the strongest remaining detection, absorb everything
     * within CLUSTER_KM, repeat. Coarse on purpose — the point is to say
     * "near Prince George" and "near Fort Nelson" rather than to produce a
     * defensible cluster boundary, which is what the Gi* layer is for.
     */
    const CLUSTER_KM = 120;

    function namedConcentrations(hits, limit) {
        if (!hits || !hits.length) return [];
        const pool = hits.slice().sort((a, b) =>
            (b.f.properties.frp || 0) - (a.f.properties.frp || 0));
        const used = new Array(pool.length).fill(false);
        const out = [];
        for (let i = 0; i < pool.length && out.length < (limit || 4); i++) {
            if (used[i]) continue;
            const seed = pool[i];
            let count = 0, frp = 0, latSum = 0, lonSum = 0;
            for (let j = i; j < pool.length; j++) {
                if (used[j]) continue;
                if (havKm(seed.lat, seed.lon, pool[j].lat, pool[j].lon) <= CLUSTER_KM) {
                    used[j] = true;
                    count++;
                    frp += pool[j].f.properties.frp || 0;
                    latSum += pool[j].lat;
                    lonSum += pool[j].lon;
                }
            }
            if (count < 2) continue; // a lone pixel is not a concentration
            const lat = latSum / count, lon = lonSum / count;
            const label = (window.AnomalyDesk && window.AnomalyDesk.regionLabel)
                ? window.AnomalyDesk.regionLabel(lat, lon)
                : lat.toFixed(1) + '°, ' + lon.toFixed(1) + '°';
            out.push({ label, count, frp, lat, lon });
        }
        return out.sort((a, b) => b.count - a.count);
    }

    function gatherFindings(intent, area) {
        const radiusKm = area.radiusKm || DEFAULT_RADIUS_KM;
        const findings = { area, radiusKm, generated: new Date(), sections: [] };

        // --- Wildfires + significance ---
        if (intent.topics.includes('fires') || intent.topics.includes('smoke') ||
            intent.topics.includes('evacuation')) {
            const fires = within(sourceFeatures('fires-source'), area, radiusKm);
            const hotCells = within(
                sourceFeatures('hotspots-source').filter(f =>
                    f.properties && (f.properties.p_bucket === 'hot99' || f.properties.p_bucket === 'hot95')
                ).map(f => {
                    // use polygon's first vertex as an anchor point
                    const ring = f.geometry && f.geometry.coordinates && f.geometry.coordinates[0];
                    return ring && ring.length ? {
                        type: 'Feature',
                        geometry: { type: 'Point', coordinates: ring[0] },
                        properties: f.properties,
                    } : null;
                }).filter(Boolean),
                area, radiusKm
            );
            let body;
            if (!fires.length) {
                body = 'No satellite fire detections ' + scopePhrase(area, radiusKm) +
                    ' in the current data window.';
            } else {
                fires.sort((a, b) => a.km - b.km);
                const nearest = fires[0];
                const strongest = fires.reduce((m, x) =>
                    ((x.f.properties.frp || 0) > (m.f.properties.frp || 0) ? x : m), fires[0]);
                body = fires.length + ' active detection' + (fires.length === 1 ? '' : 's') +
                    ' ' + scopePhrase(area, radiusKm) + '. Nearest is ' + Math.round(nearest.km) +
                    ' km ' + bearingLabel(area.lat, area.lon, nearest.lat, nearest.lon) +
                    '; strongest is ' + (strongest.f.properties.frp || 0).toFixed(0) +
                    ' MW fire power.';
                // "Which areas are worst" is a question about PLACES. A count
                // and a bearing does not answer it — name the concentrations.
                const named = namedConcentrations(fires, 4);
                if (named.length) {
                    body += ' The heaviest concentrations are ' +
                        named.map(c => c.label + ' (' + c.count +
                            (c.count === 1 ? ' detection' : ' detections') +
                            (c.frp ? ', ' + Math.round(c.frp) + ' MW' : '') + ')')
                            .join(', ') + '.';
                }
                if (hotCells.length) {
                    body += ' ' + hotCells.length + ' zone' + (hotCells.length === 1 ? '' : 's') +
                        ' in range are statistically significant clusters (Getis-Ord Gi*), not scattered noise.';
                } else if (sourceFeatures('hotspots-source').length) {
                    body += ' None of the in-range activity forms a statistically significant cluster.';
                }
            }
            findings.sections.push({
                key: 'fires', title: 'Wildfires', body,
                source: 'NASA FIRMS (VIIRS) + client-side Gi* statistics',
                layers: ['fires', 'hotspots'],
                count: fires.length,
            });
        }

        // --- Smoke (PM2.5 proxy) ---
        if (intent.topics.includes('smoke')) {
            const aq = withinWider(sourceFeatures('airquality-source'), area, radiusKm, 300);
            let body;
            if (!aq.length) {
                body = 'No air-quality grid points loaded for this area yet — toggle the ' +
                    'Air Quality layer and retry, or treat this as unknown, not as "clear".';
            } else {
                const worst = aq.reduce((m, x) =>
                    ((x.f.properties.pm25 || 0) > (m.f.properties.pm25 || 0) ? x : m), aq[0]);
                const pm = worst.f.properties.pm25;
                const sev = pm > 150 ? 'hazardous' : pm > 55 ? 'unhealthy' :
                    pm > 35 ? 'unhealthy for sensitive groups' : pm > 12 ? 'moderate' : 'good';
                body = 'Densest smoke signal is ' + Math.round(worst.km) + ' km ' +
                    bearingLabel(area.lat, area.lon, worst.lat, worst.lon) +
                    ': PM2.5 ' + Math.round(pm) + ' µg/m³ (' + sev + '). ' +
                    'PM2.5 is a proxy for smoke — the grid is coarse, so between-point ' +
                    'conditions are interpolated by eye, not measured.';
            }
            findings.sections.push({
                key: 'smoke', title: 'Smoke / air quality', body,
                source: 'Open-Meteo air-quality grid (PM2.5 as smoke proxy)',
                layers: ['airquality'],
                count: aq.length,
            });
        }

        // --- Evacuations & official measures (from official alert text) ---
        if (intent.topics.includes('evacuation') || intent.topics.includes('measures')) {
            const alertSources = ['intel-nwsalerts-source', 'intel-gdacs-source'];
            let alerts = [];
            for (const sid of alertSources) {
                alerts = alerts.concat(withinWider(sourceFeatures(sid), area, radiusKm, 250));
            }
            const texts = alerts.map(a => {
                const p = a.f.properties || {};
                return {
                    km: a.km,
                    title: p.headline || p.event || p.title || p.name || 'Official alert',
                    text: [p.headline, p.description, p.instruction, p.summary]
                        .filter(Boolean).join(' '),
                };
            });
            const evac = texts.filter(t => /evacuat|shelter in place|leave the area/i.test(t.text));
            let body;
            if (!texts.length) {
                body = 'I found no alert in the two lists I read here: US weather alerts and the world disaster list. ' +
                    'This is not an all-clear. I do not read Canadian or other national weather warnings: search the place on the map for those, and check your local authority.';
            } else {
                body = texts.length + ' official alert' + (texts.length === 1 ? '' : 's') +
                    ' in range.';
                if (evac.length) {
                    const first = evac[0];
                    body += ' ' + evac.length + ' mention evacuation or shelter instructions — nearest: “' +
                        first.title.slice(0, 90) + '” (' + Math.round(first.km) + ' km away). ' +
                        'Open the alert on the map for the full official instructions.';
                } else {
                    body += ' None currently carries an evacuation order.';
                }
                body += ' EcoLens does not compute road routes — evacuation directions ' +
                    'must come from the official instructions themselves.';
            }
            findings.sections.push({
                key: 'measures', title: 'Evacuations & official measures', body,
                source: 'NWS alerts + GDACS (official text, quoted not paraphrased)',
                layers: [],
                intelLayers: ['nwsalerts', 'gdacs'],
                count: texts.length,
            });
        }

        // --- Other hazards on request ---
        if (intent.topics.includes('earthquakes')) {
            const q = within(sourceFeatures('earthquakes-source'), area, radiusKm);
            const maxMag = q.reduce((m, x) => Math.max(m, x.f.properties.magnitude || 0), 0);
            findings.sections.push({
                key: 'earthquakes', title: 'Earthquakes',
                body: q.length
                    ? q.length + ' event(s) ' + scopePhrase(area, radiusKm) + ' in window; strongest M' + maxMag.toFixed(1) + '.'
                    : 'No M2.5+ earthquakes ' + scopePhrase(area, radiusKm) + ' in the current window.',
                source: 'USGS', layers: ['earthquakes'], count: q.length,
            });
        }

        // --- The GDACS wire: floods, drought, cyclones, volcanoes, tsunamis,
        //     earthquakes, and "what is going on" ---
        if (intent.topics.some(k => WIRE_LISTING_TOPICS.includes(k))) {
            findings.sections.push(buildWireSection(wireFeatures(), {
                types: wireTypesFor(intent),
                area, radiusKm,
                worldwide: !!intent.worldwide,
            }));
        }

        // A worldwide wire answer is about the feed, not about the view —
        // the head line and the camera both need to know.
        findings.worldwide = findings.sections.length > 0 &&
            findings.sections.every(s => s.key === 'wire' && s.worldwide);

        return findings;
    }

    // ---------- Acting on the map ----------

    function activateLayers(findings) {
        for (const s of findings.sections) {
            for (const l of (s.layers || [])) {
                if (window.HazardLayers) {
                    window.HazardLayers.setLayerVisibility(l, true);
                    const cb = document.getElementById('toggle-' + l);
                    if (cb) cb.checked = true;
                    const wrap = document.querySelector('.layer-toggle-wrap[data-layer="' + l + '"]');
                    if (wrap) wrap.classList.add('is-on');
                }
            }
            for (const l of (s.intelLayers || [])) {
                if (window.IntelligenceLayers) {
                    window.IntelligenceLayers.setLayerVisibility(l, true);
                    // Sync the pill: a layer the answer turned on must show
                    // as ON, or the reader can neither explain nor kill it.
                    const cb = document.getElementById('toggle-' + l);
                    if (cb) cb.checked = true;
                    const wrap = document.querySelector('.layer-toggle-wrap[data-intel="' + l + '"]');
                    if (wrap) wrap.classList.add('is-on');
                }
            }
        }
        // A worldwide wire answer leaves the camera alone: zooming in on
        // wherever the map happened to be would contradict the head line.
        if (window.ecoMap && findings.area && !findings.worldwide) {
            const areas = findings.areas || [findings.area];
            // Frame every named region (a comparison frames both), not an
            // arbitrary zoom on one centroid.
            let box = null;
            for (const a of areas) {
                const b = a.camera !== undefined ? a.camera : a.bbox;
                const ab = b || (a.bbox ? null : [a.lon, a.lat, a.lon, a.lat]);
                if (!ab) { box = null; break; } // a world-spanning place with no outline
                box = box ? [Math.min(box[0], ab[0]), Math.min(box[1], ab[1]),
                    Math.max(box[2], ab[2]), Math.max(box[3], ab[3])] : ab.slice();
            }
            if (box && (areas.length > 1 || areas[0].bbox)) {
                const [w, s, e, n] = box;
                window.ecoMap.fitBounds([[w, s], [e, n]], { padding: 90, duration: 1200, maxZoom: 9 });
            } else {
                const a = areas[0];
                window.ecoMap.flyTo({
                    center: [a.lon, a.lat],
                    // a country-sized place whose outline did not load
                    zoom: a.bbox ? 3 : Math.max(window.ecoMap.getZoom(), 6.5),
                    duration: 1200,
                });
            }
        }
    }

    // ---------- Answer composition ----------
    // [GEMINI SEAM] `findings` is fully structured: if narrative synthesis
    // via Gemini is added later, it replaces ONLY this template, receiving
    // `findings` as input and returning prose — the data gathering and
    // provenance lines above stay deterministic either way.

    /** A published country list, tidied for one line: blanks and repeats
     *  dropped, four or more names folded into a count. */
    function foldCountries(text) {
        const names = [];
        String(text || '').split(',').forEach(part => {
            const t = part.trim();
            if (t && !names.includes(t)) names.push(t);
        });
        if (!names.length) return '';
        return names.length >= 4 ? names.length + ' countries' : names.join(', ');
    }

    /** "Drought in A, B, C, D, E: fact" reads as "Drought across 5 countries: fact". */
    function foldHeadline(text) {
        const h = String(text || '');
        const inAt = h.indexOf(' in ');
        if (inAt < 0) return h;
        const colon = h.indexOf(':', inAt);
        const list = colon < 0 ? h.slice(inAt + 4) : h.slice(inAt + 4, colon);
        const names = list.split(',').map(t => t.trim()).filter(Boolean);
        if (names.length < 4) return h;
        return h.slice(0, inAt) + ' across ' + names.length + ' countries' + (colon < 0 ? '' : h.slice(colon));
    }

    function wireItemsHtml(section, sectionIndex) {
        let html = '';
        (section.items || []).forEach((it, i) => {
            // The plain wire headline is "Type: event name, country list";
            // fold the list the same way the meta line does.
            const country = String(it.country || '');
            let headline = String(it.headline || '');
            if (country && headline.endsWith(', ' + country)) {
                headline = headline.slice(0, headline.length - country.length) + foldCountries(country);
            }
            headline = foldHeadline(headline);
            html += '<div class="atm-wire-item">' +
                '<div class="atm-wire-head">' +
                (it.level ? '<span class="atm-wire-level">' + esc(it.level) + ' alert</span> ' : '') +
                '<span class="atm-wire-headline">' + esc(headline) + '</span></div>' +
                '<div class="atm-wire-meta">' +
                esc([foldCountries(it.country), it.status,
                    it.updated ? 'updated ' + it.updated : (it.from ? 'from ' + it.from : '')]
                    .filter(Boolean).join(' · ')) + '</div>' +
                (it.detail
                    ? '<div class="atm-wire-detail">' + esc(it.detailKind) + ': ' + esc(it.detail) + '</div>'
                    : '') +
                '<button type="button" class="atm-story" data-wire="' + sectionIndex + ':' + i + '">' +
                'What we know →</button>' +
                '</div>';
        });
        return html;
    }

    function composeAnswer(findings, intent) {
        const when = findings.generated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const areas = findings.areas || [findings.area];
        let head;
        if (findings.worldwide) {
            head = 'On the GDACS wire · worldwide';
        } else if (areas.length > 1) {
            // Two places side by side: one head naming both, and each
            // section titled with the place it covers.
            const scans = areas.map(a => scanLabel(a, a.radiusKm || DEFAULT_RADIUS_KM));
            head = scans.every(l => l === scans[0])
                ? 'Around ' + andList(areas.map(a => a.label)) + ' · ' + scans[0]
                : 'Around ' + andList(areas.map((a, i) => a.label + ' (' + scans[i] + ')'));
        } else {
            head = 'Around ' + findings.area.label + ' · ' +
                scanLabel(findings.area, findings.radiusKm);
        }
        let html = '<div class="atm-head">' + esc(head) + '</div>';
        areas.forEach(a => {
            if (a.warning) {
                // Falling back to the map view is a normal outcome, not a fault.
                // Red reads as "something broke" and makes a working answer look
                // like an error report.
                html += '<div class="atm-note">' + esc(a.warning) + '</div>';
            }
        });
        findings.sections.forEach((s, si) => {
            html += '<div class="atm-section">' +
                '<div class="atm-title">' + esc(s.title) +
                // A worldwide wire listing inside a view-scoped answer (e.g.
                // "latest earthquakes" also gets the USGS section) says so
                // in its title, since the head line describes the view.
                (s.key === 'wire' && s.worldwide && !findings.worldwide ? ' · worldwide' : '') +
                (s.placeLabel ? ' · ' + esc(s.placeLabel) : '') +
                '</div>' +
                '<div class="atm-body">' + esc(s.body) + '</div>' +
                (s.key === 'wire' ? wireItemsHtml(s, si) : '') +
                '<div class="atm-source">Source: ' + esc(s.source) + '</div>' +
                '</div>';
        });
        areas.forEach(a => {
            if (a.widenedKm) {
                html += '<div class="atm-note">Some networks (air quality, official ' +
                    'alerts) have no station or polygon inside ' +
                    esc(a.label) + ' itself, so those figures come from a ' +
                    a.widenedKm + ' km radius instead. Fire and earthquake ' +
                    'counts are scanned against the real boundary.</div>';
            }
        });
        html += '<div class="atm-prov">Computed in your browser at ' + when +
            ' from the live data window. Nothing here is modeled or generated — ' +
            'counts and distances come straight from the mapped features' +
            (findings.sections.some(s => s.key === 'wire')
                ? ', and wire figures are quoted from GDACS as published' : '') + '.</div>';
        if (window.AtlasBridge && window.AtlasBridge.isHealthy && window.AtlasBridge.isHealthy()) {
            html += '<button class="atm-deep" id="atm-deep-btn">Run deeper Atlas analysis</button>';
        } else if (intent.deep) {
            html += '<div class="atm-source">Deeper statistical analysis needs the local ' +
                'Atlas engine (currently offline).</div>';
        }
        return html;
    }

    /**
     * What Atlas receives. The question stays the question; the resolved
     * place and the live figures ride alongside as structured fields so the
     * interpreter never has to parse "124 detections within 150 km" out of
     * the sentence. Only a geocoded place carries a name Atlas can resolve —
     * "the current map view" and "your location" are labels, not places.
     */
    function atlasPrompt(findings, intent) {
        const a = findings.area;
        const areas = findings.areas || [a];
        // A comparison names every place in the scope line and tags each
        // finding with its place; the engine takes one jurisdiction, so the
        // first place named is the study area.
        const scope = areas.map(x => atlasScope(x, x.radiusKm || findings.radiusKm) +
            ' latitude ' + x.lat.toFixed(3) + ', longitude ' + x.lon.toFixed(3)).join('; and ');
        return {
            prompt: intent.raw,
            studyArea: a.fullName || null,
            context: (areas.length > 1 ? 'Comparison. ' : '') + 'Scope: ' + scope + '. ' +
                findings.sections.map(s => s.title + (s.placeLabel ? ' (' + s.placeLabel + ')' : '') +
                    ': ' + s.body).join(' | '),
        };
    }

    function askAtlas(findings, intent) {
        const q = atlasPrompt(findings, intent);
        return window.AtlasBridge.ask(q.prompt, { studyArea: q.studyArea, context: q.context });
    }

    /**
     * "What we know →" opens the wire item's own page on the map. Items are
     * looked up by index, never by attribute text, so nothing published ends
     * up inside markup.
     */
    function bindStoryButtons(content, findings) {
        content.querySelectorAll('.atm-story').forEach((btn) => {
            btn.onclick = () => {
                const ref = String(btn.getAttribute('data-wire') || '').split(':');
                const section = findings.sections[Number(ref[0])];
                const item = section && section.items && section.items[Number(ref[1])];
                if (!item) return;
                window.IntelligenceLayers.openWireEvent({ id: item.id, url: item.url });
            };
        });
    }

    // ---------- UI (self-injected: one omnibox + one answer panel) ----------

    function injectUI() {
        if (document.getElementById('atm-bar')) return;
        const style = document.createElement('style');
        style.textContent = `
            /* Floating over the map, top-left beside the icon rail — where a
               map search belongs; the masthead keeps brand + status only. */
            #atm-bar { position: fixed;
                top: calc(var(--masthead-h, 48px) + 12px);
                left: calc(var(--rail-w, 46px) + 14px);
                z-index: 260; width: min(460px, calc(100vw - 140px)); display: flex; gap: 8px;
                background: var(--paper, #F1F8EB);
                border: 1px solid var(--ink, #1A2B1F); border-radius: 3px; padding: 5px 5px 5px 8px;
                box-shadow: 3px 3px 0 rgba(35,32,25,0.14); font-family: system-ui, sans-serif; }
            #atm-bar:focus-within { border-color: var(--survey, #2B6B45); }
            /* The layers flyout slides over this spot — hide the bar while open */
            body.flyout-open #atm-bar, body.flyout-open #atm-panel { display: none; }
            #atm-input { flex: 1; background: transparent; border: none; outline: none;
                color: var(--ink, #1A2B1F); font-size: 13px; padding: 6px 8px; }
            #atm-input::placeholder { color: var(--ink-faint, #6C8072);
                font-family: var(--serif, Georgia, serif); font-style: italic; }
            #atm-go { background: var(--ink, #1A2B1F); color: var(--paper, #F1F8EB);
                border: 1px solid var(--ink, #1A2B1F);
                border-radius: 3px; padding: 6px 16px; font-size: 12px; font-weight: 700; cursor: pointer; }
            #atm-go:hover { background: var(--survey, #2B6B45); border-color: var(--survey, #2B6B45); }
            #atm-panel { position: fixed;
                top: calc(var(--masthead-h, 48px) + 62px);
                left: calc(var(--rail-w, 46px) + 14px);
                z-index: 259; width: min(460px, calc(100vw - 140px)); max-height: 55vh; overflow-y: auto;
                background: var(--paper, #F1F8EB);
                border: 1px solid var(--ink, #1A2B1F); border-radius: 3px; padding: 14px 16px;
                box-shadow: 4px 4px 0 rgba(35,32,25,0.14); color: var(--ink, #1A2B1F); display: none;
                font-family: system-ui, sans-serif; }
            .atm-scope .atm-live { margin-top: 11px; padding: 9px 11px;
                background: var(--paper-deep, #EAE6D6);
                border-left: 3px solid var(--survey, #2B6B45); border-radius: 3px; }
            .atm-scope .atm-live-head { font-size: 11px; font-weight: 700;
                text-transform: uppercase; letter-spacing: 1.1px;
                color: var(--survey, #2B6B45); display: flex; align-items: center; gap: 7px; }
            .atm-scope .atm-live-step { font-size: 11.5px; line-height: 1.45;
                color: var(--ink-soft, #4F6454); margin-top: 5px; }
            .atm-scope .atm-spin { width: 9px; height: 9px; border-radius: 50%;
                border: 2px solid var(--survey, #2B6B45); border-top-color: transparent;
                display: inline-block; animation: atm-spin 0.9s linear infinite; }
            @keyframes atm-spin { to { transform: rotate(360deg); } }
            @media (prefers-reduced-motion: reduce) {
                .atm-scope .atm-spin { animation: none; }
            }
            .atm-scope .atm-answer { margin-top: 12px; padding: 12px 13px;
                background: var(--paper-raised, #F8FCF5);
                border: 1px solid var(--rule, #CFE0C6);
                border-left: 3px solid var(--survey, #2B6B45); border-radius: 3px; }
            .atm-scope .atm-answer-kicker { font-size: 8.5px; font-weight: 800;
                letter-spacing: 1.4px; text-transform: uppercase;
                color: var(--survey, #2B6B45); margin-bottom: 7px; }
            .atm-scope .atm-answer p { font-family: var(--serif, Georgia, serif);
                font-size: 13px; line-height: 1.55; color: var(--ink, #1A2B1F);
                margin: 0 0 8px; }
            .atm-scope .atm-answer .atlas-answer-row { display: flex;
                justify-content: space-between; padding: 3px 0;
                border-top: 1px solid var(--rule, #CFE0C6); font-size: 11.5px;
                color: var(--ink-soft, #4F6454); }
            .atm-scope .atm-jump { display: block; width: 100%; margin-top: 10px;
                padding: 8px 11px; background: var(--survey, #2B6B45);
                color: var(--paper-raised, #F8FCF5); border: none; border-radius: 3px;
                cursor: pointer; font-size: 11.5px; font-weight: 600; text-align: left; }
            .atm-scope .atm-jump:hover { background: var(--ink, #1A2B1F); }
            .atm-scope .atm-note { font-size: 11.5px; line-height: 1.45;
                color: var(--ink-soft, #4F6454); background: var(--paper-deep, #EAE6D6);
                border-left: 2px solid var(--ink-faint, #6C8072); border-radius: 2px;
                padding: 7px 9px; margin-bottom: 11px; }
            .atm-scope .atm-head { font-size: 9px; font-weight: 700; text-transform: uppercase;
                letter-spacing: 1.4px; color: var(--ink-faint, #6C8072); margin-bottom: 10px; }
            .atm-scope .atm-section { margin-bottom: 12px; }
            .atm-scope .atm-title { font-size: 14px; font-weight: 700; margin-bottom: 3px;
                font-family: var(--serif, Georgia, serif); }
            .atm-scope .atm-body { font-size: 12.5px; line-height: 1.5; color: var(--ink-soft, #4F6454); }
            .atm-scope .atm-source { font-size: 10px; color: var(--ink-faint, #6C8072); margin-top: 3px; }
            .atm-scope .atm-prov { font-size: 10.5px; color: var(--ink-soft, #4F6454);
                border-top: 1px solid var(--rule, #CFE0C6);
                padding-top: 8px; margin-top: 4px; line-height: 1.45; }
            .atm-scope .atm-deep { margin-top: 10px; width: auto; display: inline-block; background: var(--survey-wash, #E3EAEA);
                color: var(--survey, #2B6B45); border: 1px solid var(--survey, #2B6B45); border-radius: 3px;
                padding: 6px 12px; font-size: 11px; font-weight: 700; cursor: pointer; }
            .atm-scope .atm-deep:hover { background: var(--survey, #2B6B45); color: var(--paper, #F1F8EB); }
            .atm-scope .atm-wire-item { border-top: 1px solid var(--rule, #CFE0C6);
                padding: 7px 0 8px; margin-top: 6px; }
            .atm-scope .atm-wire-head { font-size: 12.5px; line-height: 1.4; color: var(--ink, #1A2B1F); }
            .atm-scope .atm-wire-level { font-size: 9px; font-weight: 700; text-transform: uppercase;
                letter-spacing: 1.1px; color: var(--survey, #2B6B45); margin-right: 4px; }
            .atm-scope .atm-wire-headline { font-family: var(--serif, Georgia, serif); font-weight: 700; }
            .atm-scope .atm-wire-meta { font-family: var(--mono-data, Consolas, monospace);
                font-size: 10.5px; color: var(--ink-faint, #6C8072); margin-top: 2px; }
            .atm-scope .atm-wire-detail { font-size: 12px; line-height: 1.45;
                color: var(--ink-soft, #4F6454); margin-top: 3px; }
            .atm-scope .atm-story { margin-top: 5px; background: transparent;
                color: var(--survey, #2B6B45); border: 1px solid var(--survey, #2B6B45);
                border-radius: 3px; padding: 3px 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
            .atm-scope .atm-story:hover { background: var(--survey, #2B6B45); color: var(--paper, #F1F8EB); }
            .atm-scope .atm-answer-plain { margin-top: 12px; padding: 10px 13px;
                font-family: var(--serif, Georgia, serif); font-size: 13px; line-height: 1.5;
                color: var(--ink, #1A2B1F); background: var(--paper-raised, #F8FCF5);
                border: 1px solid var(--rule, #CFE0C6); border-radius: 3px; }
            #atm-close { position: absolute; top: 8px; right: 10px; background: none; border: none;
                color: var(--ink-faint, #6C8072); font-size: 15px; cursor: pointer; }
            #atm-close:hover { color: var(--ink, #1A2B1F); }
        `;
        document.head.appendChild(style);

        const bar = document.createElement('form');
        bar.id = 'atm-bar';
        bar.innerHTML =
            '<input id="atm-input" type="text" autocomplete="off" ' +
            'placeholder="Ask the map — e.g. wildfires, smoke and evacuations near me" />' +
            '<button id="atm-go" type="submit">Ask</button>';
        // Always floats over the map (top-left, beside the rail) — moved out
        // of the masthead 2026-07-28 for reach + to give live status room.
        document.body.appendChild(bar);

        const panel = document.createElement('div');
        panel.id = 'atm-panel';
        panel.className = 'atm-scope';
        panel.innerHTML = '<button id="atm-close" type="button">✕</button><div id="atm-content"></div>';
        document.body.appendChild(panel);

        bar.addEventListener('submit', (e) => {
            e.preventDefault();
            const q = document.getElementById('atm-input').value;
            if (q && q.trim()) answer(q.trim());
        });
        panel.querySelector('#atm-close').addEventListener('click', () => {
            panel.style.display = 'none';
        });
    }

    // ---------- Main flow ----------

    /**
     * What the map can answer itself, and what it cannot.
     *
     * The map is authoritative on presence and place: what is here, how many,
     * how far, in which direction. It cannot rank one measure against another,
     * establish a cause, or state its own limitations — those need the full
     * investigation, and they belong on the finding page where there is room to show
     * the comparison, the sources and the caveats.
     */
    const ESCALATE_PATTERNS = [
        /\bwhy\b|caus|driver|reason|because|behind\b/i,           // causal
        /most active|worst|hottest|burning hardest|intens|severe|priority|dangerous/i,
        /compare|versus|\bvs\b|rank|which .*(worst|biggest|most)|relative/i,
        /trend|over time|since|getting worse|compared to (last|previous)/i,
        /how bad|how serious|what does (this|it) mean|so what/i,
    ];

    // A listing question the wire has answered stays on the map unless it
    // also asks for a cause, a comparison, a ranking or a trend.
    const CAUSAL_OR_RANKING = /\bwhy\b|caus|compare|versus|\bvs\b|rank|trend/i;

    function needsDeepAnswer(intent, findings) {
        const t = intent.raw || '';
        const sections = findings.sections || [];
        const wireAnswered = sections.some(s => s.key === 'wire' && s.answered);
        const listing = !intent.sweep && !intent.topics.includes('fires') &&
            intent.topics.some(k => WIRE_LISTING_TOPICS.includes(k));
        if (wireAnswered && listing && !CAUSAL_OR_RANKING.test(t)) return false;
        // parseIntent already flags statistical asks; honour that too.
        if (intent.deep) return true;
        if (ESCALATE_PATTERNS.some(re => re.test(t))) return true;
        // The map found nothing to show — escalating beats an empty panel.
        if (!findings.sections || !findings.sections.length) return true;
        return false;
    }

    /**
     * Two places, one answer: the same sections for each, interleaved so
     * each topic reads side by side ("Wildfires · Canada", then
     * "Wildfires · United States"). Each section keeps its own source line.
     */
    function mergeFindings(list) {
        const first = list[0];
        const merged = {
            area: first.area,
            areas: list.map(f => f.area),
            radiusKm: first.radiusKm,
            generated: first.generated,
            sections: [],
            worldwide: false,
        };
        const n = Math.max.apply(null, list.map(f => f.sections.length));
        for (let k = 0; k < n; k++) {
            for (const f of list) {
                const s = f.sections[k];
                if (s) merged.sections.push(Object.assign({}, s, { placeLabel: f.area.label }));
            }
        }
        return merged;
    }

    let askSeq = 0;

    /** opts.place answers for that exact spot instead of looking its name up again. */
    async function answer(text, opts) {
        const seq = ++askSeq;
        let intent = parseIntent(text);
        // The wire read runs alongside the geocode; it never throws and
        // gives up after a few seconds in favour of the map source.
        const pl = opts && opts.place;
        const given = pl && isFinite(pl.lat) && isFinite(pl.lon)
            ? { lat: pl.lat, lon: pl.lon, label: pl.label, fullName: pl.fullName || pl.label, radiusKm: DEFAULT_RADIUS_KM } : null;
        const wantsWire = intent.topics.some(k => WIRE_LISTING_TOPICS.includes(k));
        const [resolved] = await Promise.all([
            given ? Promise.resolve({ areas: [given] }) : resolveAreas(intent),
            wantsWire ? ensureWire() : Promise.resolve(null),
        ]);
        // A newer question was asked while this one was being looked up.
        if (seq !== askSeq) return;
        const areas = (resolved && resolved.areas) || [];
        if (!areas.length) return;
        if (resolved.worldwide) intent = Object.assign({}, intent, { worldwide: true });
        const gather = () => {
            const list = areas.map(a => gatherFindings(intent, a));
            return list.length === 1 ? list[0] : mergeFindings(list);
        };
        const findings = gather();
        activateLayers(findings);
        // Give the fly-to + hotspot recompute a beat, then re-gather so the
        // answer reflects what's actually on screen now.
        setTimeout(() => {
            if (seq !== askSeq) return;
            const fresh = gather();
            const panel = document.getElementById('atm-panel');
            const content = document.getElementById('atm-content');
            if (!panel || !content) return;
            content.innerHTML = composeAnswer(fresh, intent);
            bindStoryButtons(content, fresh);
            panel.style.display = 'block';

            const atlasUp = window.AtlasBridge && window.AtlasBridge.isHealthy &&
                window.AtlasBridge.isHealthy();
            const deep = needsDeepAnswer(intent, fresh);

            const deepBtn = document.getElementById('atm-deep-btn');
            if (deepBtn) {
                deepBtn.onclick = () => {
                    deepBtn.disabled = true;
                    deepBtn.textContent = 'Atlas is working — see the Atlas tab in the right panel';
                    askAtlas(fresh, intent);
                };
            }

            // Escalation: the map has said what it can. If the question needs
            // a ranking, a cause or a stated limitation, start the full
            // investigation now rather than making the reader find a button.
            if (deep && atlasUp && window.AtlasBridge.isBusy()) {
                const note = document.createElement('div');
                note.className = 'atm-escalate';
                note.textContent = 'The deeper analysis is still working on your last question. Ask this one again when it has finished.';
                content.appendChild(note);
                if (deepBtn) deepBtn.remove();
            } else if (deep && atlasUp) {
                // One conversation, one place. The reader asked here, so the
                // investigation reports back here — the right-hand tab keeps
                // the full audit trail for anyone who wants to inspect it.
                const live = document.createElement('div');
                live.className = 'atm-live';
                live.id = 'atm-live';
                live.innerHTML =
                    '<div class="atm-live-head"><span class="atm-spin"></span>' +
                    'Running the full investigation…</div>' +
                    '<div class="atm-live-step" id="atm-live-step">' +
                    (fresh.sections && fresh.sections.length
                        ? 'That needs more than the map can show.'
                        : 'Nothing on the map answers that directly.') +
                    '</div>';
                content.appendChild(live);
                if (deepBtn) deepBtn.remove();

                // Hand the resolved place over BEFORE asking, so the engine
                // knows the jurisdiction while it decides what evidence to
                // attach rather than discovering it half-way through.
                if (window.AtlasBridge.setStudyArea && fresh.area.fullName) {
                    window.AtlasBridge.setStudyArea(fresh.area.fullName);
                }
                askAtlas(fresh, intent);
            } else if (deep && !atlasUp) {
                const note = document.createElement('div');
                note.className = 'atm-escalate';
                note.textContent = 'That question needs the full investigation engine, ' +
                    'which is offline right now. The map figures above are still live.';
                content.appendChild(note);
            }
        }, 1400);
    }

    /**
     * Mirror the investigation back into the panel the question was asked in.
     *
     * The bridge emits these as DOM events so the two surfaces stay decoupled:
     * the right-hand Atlas tab remains the full audit trail, while the reader
     * who typed a question never has to look somewhere else to get the answer.
     */
    function bindAtlasMirror() {
        window.addEventListener('ecolens-atlas-progress', (e) => {
            const step = document.getElementById('atm-live-step');
            if (step && e.detail && e.detail.message) step.textContent = e.detail.message;
        });

        window.addEventListener('ecolens-atlas-answer', (e) => {
            const content = document.getElementById('atm-content');
            const panel = document.getElementById('atm-panel');
            if (!content || !e.detail) return;
            const live = document.getElementById('atm-live');
            const existing = document.getElementById('atm-answer');
            // The panel has moved on to another question: this answer is not for it
            if (!live && !existing) return;
            if (live) live.remove();
            if (existing) {
                // A line written while the run was paused for data gives way
                // to the answer the resumed run produces; a final answer stays.
                if (existing.getAttribute('data-provisional') !== '1') return;
                existing.remove();
            }

            // The engine ran and reported nothing: no finding, no measured
            // correlation, no lead. Say so in one line — a template card
            // dressed as an answer would be a lie about what was found.
            if (e.detail.hasSubstance === false) {
                const line = document.createElement('div');
                line.className = 'atm-answer-plain';
                line.id = 'atm-answer';
                if (e.detail.paused) line.setAttribute('data-provisional', '1');
                line.textContent = e.detail.paused
                    ? 'Atlas paused for more data and has found no measurable relationships ' +
                      'in the attached evidence so far.'
                    : e.detail.failed
                    ? 'Atlas stopped before completing the investigation, so there is no ' +
                      'answer to report.'
                    : 'Atlas ran the full investigation and found no measurable relationships ' +
                      'in the attached evidence.';
                content.appendChild(line);
                if (panel) panel.style.display = 'block';
                return;
            }

            const card = document.createElement('div');
            card.className = 'atm-answer';
            card.id = 'atm-answer';
            // an answer written while the run is paused for data gives way to the resumed run's answer
            if (e.detail.paused) card.setAttribute('data-provisional', '1');
            card.innerHTML =
                '<div class="atm-answer-kicker">The answer · from evidence only</div>' +
                (e.detail.html || '');
            if (e.detail.hasFinding) {
                const jump = document.createElement('button');
                jump.type = 'button';
                jump.className = 'atm-jump';
                jump.textContent = 'Read the full finding →';
                jump.onclick = () => {
                    if (window.EcoLensBridge && window.EcoLensBridge.sendToFlutter) {
                        window.EcoLensBridge.sendToFlutter('atlasFinding',
                            { finding: e.detail.finding, navigate: true });
                    }
                };
                card.appendChild(jump);
            }
            content.appendChild(card);
            if (panel) panel.style.display = 'block';
        });
    }

    function init() {
        injectUI();
        bindAtlasMirror();
        console.log('[AskTheMap] Ready');
    }

    return { init, answer, parseIntent };
})();

window.AskTheMap = AskTheMap;
