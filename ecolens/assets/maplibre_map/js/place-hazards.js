/* ============================================================
   EcoLens place hazards — what matters here, not the same map everywhere.

   For a place it reads:
     - the country's disaster record on GDACS for the last three years
       (every alert level: what the country actually goes through, and
       when in the year);
     - what is going on there now: inside a current drought area, a
       storm's wind area, flood or fire events this month, fire hot
       spots near the place in the last two days;
   and turns them into findings in the same form as RegionWatch's, each
   with the map that shows it. The week's weather stays one finding
   among them: rain leads only when the rain is the story.
   No impact is claimed that GDACS does not publish.
   ============================================================ */

const PlaceHazards = (() => {
    'use strict';

    const GDACS = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH';

    // ReliefWeb (UN OCHA): the disasters it records for a country, and the latest reports on them,
    // in the words of the agencies on the ground. Read through the EcoLens function reliefweb_country,
    // which holds the ReliefWeb-approved appname (functions/.env RELIEFWEB_APPNAME) and keeps a 12-hour
    // copy in the public archive; the map reads that copy first. Until the appname is set the function
    // answers { disabled: true } and nothing is shown for ReliefWeb.
    const RW_COPY = 'https://storage.googleapis.com/ecolens-archive-ecolens-ad854/archive/v1/reliefweb/';
    const RW_FN = 'https://us-central1-ecolens-ad854.cloudfunctions.net/reliefweb_country';
    const rwSlug = (c) => c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    const KIND = { DR: 'drought', FL: 'flood', TC: 'tropical cyclone', EQ: 'earthquake', WF: 'wildfire', VO: 'volcano', TS: 'tsunami' };
    const KINDS = { DR: 'droughts', FL: 'floods', TC: 'tropical cyclones', EQ: 'earthquakes', WF: 'wildfires', VO: 'volcanic eruptions', TS: 'tsunamis' };
    // the map that shows each kind of hazard for a place
    const LAYER = { WF: 'burnt', FL: 'floodzone', DR: 'dryground', EQ: 'faults' };
    // Nominatim (English) and GDACS spell some countries differently
    // Country names as GDACS writes them, keyed by the English name Nominatim gives
    // (checked against GDACS for every UN member state, 10 Nov 2026).
    const ALIAS = { 'Turkey': 'Türkiye', 'Türkiye': 'Türkiye', 'Democratic Republic of the Congo': 'Democratic Republic of Congo', 'Congo-Brazzaville': 'Republic of Congo',
        'Republic of the Congo': 'Republic of Congo', 'Congo': 'Republic of Congo', 'Czechia': 'Czech Republic', 'Ivory Coast': 'Cote d\'Ivoire', 'Côte d\'Ivoire': 'Cote d\'Ivoire',
        'United States of America': 'United States', 'Viet Nam': 'Vietnam', 'Lao People\'s Democratic Republic': 'Laos', 'East Timor': 'Timor-Leste',
        'Federated States of Micronesia': 'Micronesia', 'Saint Lucia': 'St. Lucia', 'The Gambia': 'Gambia' };
    // GDACS matches part of a name: asking for "Sudan" also returns South Sudan. An event is kept
    // only when one of its countries is this country, not a longer name that contains it.
    const LONGER = { 'Republic of Congo': ['Democratic Republic of Congo', 'Democratic Republic of the Congo'], 'Sudan': ['South Sudan'], 'Guinea': ['Equatorial Guinea', 'Papua New Guinea', 'Guinea-Bissau', 'Guinea Bissau'],
        'Niger': ['Nigeria'], 'Dominica': ['Dominican Republic'], 'Samoa': ['American Samoa'], 'Ireland': ['Northern Ireland'], 'Korea': ['North Korea', 'South Korea'] };
    const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    const ofCountry = (e, name) => {
        const n = norm(name), longer = (LONGER[name] || []).map(norm);
        return String(e.countries || '').split(',').map(norm).filter(Boolean).some(t => !longer.some(l => t.includes(l)) && (t === n || new RegExp('(^|[^a-z])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z]|$)').test(t)));
    };

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const iso = (d) => d.toISOString().slice(0, 10);
    const monthYear = (s) => { const d = new Date(String(s).slice(0, 10) + 'T12:00:00Z'); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }); };
    const store = {
        get(k, maxH) { try { const o = JSON.parse(localStorage.getItem(k) || 'null'); return o && Date.now() - o.t < maxH * 3600e3 ? o.v : null; } catch (e) { return null; } },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), v })); } catch (e) { /* full or private */ } },
    };
    const kmBetween = (a, b) => { const R = 6371, t = Math.PI / 180, dLa = (b[1] - a[1]) * t, dLo = (b[0] - a[0]) * t; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
    const inRing = (ring, x, y) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
    const inGeom = (g, x, y) => !g ? false : g.type === 'Polygon' ? inRing(g.coordinates[0], x, y) && !g.coordinates.slice(1).some(h => inRing(h, x, y))
        : g.type === 'MultiPolygon' ? g.coordinates.some(p => inRing(p[0], x, y) && !p.slice(1).some(h => inRing(h, x, y))) : false;

    // ---------------------------------------------------------------- the country's record

    const cache = new Map();
    const toEvent = (f) => {
        const q = f.properties || {};
        return { type: q.eventtype, id: String(q.eventid), episode: String(q.episodeid || ''), alert: q.alertlevel || 'Green', name: q.eventname || '', title: q.name || '',
            from: String(q.fromdate || '').slice(0, 10), to: String(q.todate || '').slice(0, 10), countries: String(q.country || ''),
            severity: String((q.severitydata && q.severitydata.severitytext) || '').replace(/^\s*Magnitude 0\s*$/, '').trim(), at: f.geometry && f.geometry.type === 'Point' ? f.geometry.coordinates : null };
    };
    // GDACS answers 100 events a page, newest first: read pages until one comes back short
    const pages = async (name, levels, from, maxPages) => {
        const out = [];
        let full = false;
        for (let pg = 1; pg <= maxPages; pg++) {
            const r = await fetch(GDACS + '?country=' + encodeURIComponent(name) + '&fromDate=' + iso(from) + '&toDate=' + iso(new Date()) + '&alertlevel=' + levels + '&pagenumber=' + pg, { signal: AbortSignal.timeout(45000) });
            if (r.status === 204) break;
            if (!r.ok) throw new Error('GDACS ' + r.status);
            const fs = ((await r.json()).features || []);
            fs.forEach(f => out.push(toEvent(f)));
            if (fs.length < 100) break;
            if (pg === maxPages) full = true;
        }
        return { events: out, full };
    };
    const history = (country) => {
        if (!country) return Promise.resolve(null);
        const name = ALIAS[country] || country;
        if (cache.has(name)) return cache.get(name);
        const p = (async () => {
            const k = 'ecolens-ph-hist4:' + name;
            const hit = store.get(k, 12);
            if (hit) return hit;
            const from3 = new Date(Date.now() - 3 * 365 * 864e5), from1 = new Date(Date.now() - 365 * 864e5);
            const keep = (list) => list.filter(e => KIND[e.type] && ofCountry(e, name));
            // a quiet country: its whole three years fit in one page
            const first = await pages(name, 'Green;Orange;Red', from3, 1);
            let events, fromAll, allCapped = false;
            if (!first.full) { events = keep(first.events); fromAll = iso(from3); }
            else {
                // a busy one: every alert for 12 months, and the serious ones for three years
                const [serious, all] = await Promise.all([pages(name, 'Orange;Red', from3, 3), pages(name, 'Green;Orange;Red', from1, 5)]);
                const year = keep(all.events);
                allCapped = all.full && year.length >= 300;
                events = keep(serious.events).concat(year);
                fromAll = iso(from1);
            }
            const seen = new Map();
            events.forEach(e => seen.set(e.type + e.id, e));
            const v = { country: name, from: iso(from3), fromAll, allCapped, events: Array.from(seen.values()).sort((a, b) => b.from.localeCompare(a.from)) };
            store.set(k, v);
            return v;
        })().catch((e) => { cache.delete(name); return { country: name, error: e.message, events: [] }; });
        cache.set(name, p);
        return p;
    };

    const rwCache = new Map();
    /** reliefweb(countryName) → { disasters:[...], latest:{ disaster, reports } } | null (switched off) | { error } */
    const reliefweb = (country) => {
        if (!country) return Promise.resolve(null);
        if (rwCache.has(country)) return rwCache.get(country);
        const p = (async () => {
            const k = 'ecolens-ph-rw2:' + country;
            const hit = store.get(k, 6);
            if (hit) return hit;
            const fresh = (v) => v && v.at && Date.now() - new Date(v.at).getTime() < 12 * 3600e3;
            let v = null;
            try { const r = await fetch(RW_COPY + rwSlug(country) + '.json', { signal: AbortSignal.timeout(8000) }); if (r.ok) v = await r.json(); } catch (e) { /* no copy yet */ }
            if (!fresh(v)) {
                const r = await fetch(RW_FN + '?country=' + encodeURIComponent(country), { signal: AbortSignal.timeout(40000) });
                const j = await r.json().catch(() => null);
                if (j && j.disabled) { console.info('[PlaceHazards] ReliefWeb is switched off: ' + (j.why || '')); return null; }
                if (!r.ok || !j || j.error) { if (v) return v; throw new Error((j && j.error) || 'HTTP ' + r.status); }
                v = j;
            }
            store.set(k, v);
            return v;
        })().catch((e) => { rwCache.delete(country); console.warn('[PlaceHazards] ReliefWeb:', e.message); return { error: e.message, disasters: [] }; });
        rwCache.set(country, p);
        return p;
    };

    // ---------------------------------------------------------------- now, at the place

    const firesNear = (map, c, km) => {
        const src = map && map.getSource('fires-source');
        const fs = (src && src._data && src._data.features) || [];
        if (!fs.length) return null;
        let n = 0;
        fs.forEach(f => { const g = f.geometry && f.geometry.coordinates; if (g && Math.abs(g[1] - c[1]) < km / 100 && kmBetween(c, g) <= km) n++; });
        return n;
    };

    /** profile(st, map) → { country, hist, items:[finding], usual:{type,layer,n} | null, stories:[...] } */
    const profile = async (st, map) => {
        const c = st.center;
        const R = st.region && !st.region.error ? st.region : null;
        const country = R && R.country;
        const [hist, rw] = await Promise.all([history(country), reliefweb(country)]);
        const items = [];
        const today = iso(new Date());
        const daysAgo = (d) => (Date.now() - new Date(d + 'T12:00:00Z').getTime()) / 864e5;
        const evs = (hist && hist.events) || [];
        const place = st.place;

        // a drought area the place is inside, from the world layer
        const wh = window.WorldHazards && window.WorldHazards.data();
        const dr = wh && wh.drought.features.find(f => inGeom(f.geometry, c[0], c[1]));
        if (dr) {
            const p = dr.properties;
            items.push({ key: 'drought-now', score: p.alert === 'Red' ? 82 : p.alert === 'Orange' ? 72 : 52,
                title: 'Inside a drought area: ' + (p.alert === 'Green' ? 'crops under some stress' : 'crops under stress'),
                text: esc(place) + ' lies inside the area GDACS publishes for the drought "' + esc(p.name) + '" (' + esc(p.alert.toLowerCase()) + ' alert), running since ' + esc(monthYear(p.from)) + (p.severity ? ': ' + esc(p.severity.replace(/km2/, 'km²')) : '') + '. It comes from the Copernicus drought model of rain, soil moisture and plant health; it says nothing about water supply in town.',
                chip: 'Model', layer: 'dryground', ev: { type: 'DR', id: p.id, episode: p.episode } });
        }

        // a storm's wind area over the place, or one within 400 km
        const tc = wh && wh.tc.features.filter(f => f.properties.part === 'swath');
        const hitTc = tc && tc.find(f => inGeom(f.geometry, c[0], c[1]));
        if (hitTc) {
            const p = hitTc.properties;
            items.push({ key: 'storm-now', score: 92, title: 'In the path of ' + (p.name || 'a tropical cyclone') + ': winds of ' + p.zone + ' km/h or more forecast',
                text: 'GDACS places ' + esc(place) + ' inside the ' + p.zone + ' km/h wind area of ' + esc(p.name || 'the storm') + '. Open the storm for its track, timing and the towns in it.',
                chip: 'Forecast', layer: null, ev: { type: 'TC', id: p.id, episode: p.episode } });
        }

        // floods in the country now (an event updated in the last 5 days)
        const floodsNow = evs.filter(e => e.type === 'FL' && daysAgo(e.to) <= 5).sort((a, b) => (b.alert === 'Orange' || b.alert === 'Red') - (a.alert === 'Orange' || a.alert === 'Red'));
        if (floodsNow.length) {
            const f = floodsNow[0];
            const near = f.at ? kmBetween(c, f.at) : null;
            const base = f.alert === 'Red' ? 80 : f.alert === 'Orange' ? 66 : 48;
            // a low-alert flood far across the country is a line, not the lead
            items.push({ key: 'flood-now', score: near != null && near > 300 && f.alert === 'Green' ? 34 : base + (near != null && near < 150 ? 10 : 0),
                title: 'Flooding in ' + hist.country + ' now' + (near != null && near < 150 ? ', ' + Math.round(near) + ' km away' : ''),
                text: 'GDACS lists ' + (floodsNow.length === 1 ? 'a flood' : floodsNow.length + ' floods') + ' in ' + esc(hist.country) + ' this week' + (f.countries && f.countries !== hist.country ? ' (' + esc(f.countries) + ')' : '') + ', ' + esc(f.alert.toLowerCase()) + ' alert. Water seen by satellite is on the map; cloud can hide it.',
                chip: 'Reported', layer: 'floodwater', ev: { type: 'FL', id: f.id, episode: f.episode } });
        }

        // fire: hot spots near the place and fire events in the country this month
        const near = firesNear(map, c, 50);
        const wfMonth = evs.filter(e => e.type === 'WF' && daysAgo(e.to) <= 30 && (!e.at || kmBetween(c, e.at) <= 500));
        if ((near != null && near >= 5) || wfMonth.length >= 3) {
            const sameMonths = evs.filter(e => e.type === 'WF' && e.from >= (hist.fromAll || '')).map(e => new Date(e.from + 'T12:00:00Z').getUTCMonth());
            const thisM = new Date().getUTCMonth();
            const share = sameMonths.length ? sameMonths.filter(m => Math.abs(m - thisM) <= 1 || Math.abs(m - thisM) === 11).length / sameMonths.length : 0;
            items.push({ key: 'fire-now', score: 40 + Math.min(18, (near || 0) / 2) + Math.min(10, wfMonth.length),
                title: share >= 0.4 && sameMonths.length >= 6 ? 'Fire season around ' + place : 'Fires around ' + place,
                text: (near != null ? (near ? near + ' fire hot spot' + (near === 1 ? '' : 's') + ' within 50 km in the last two days (NASA FIRMS)' : 'No fire hot spots within 50 km in the last two days') + '. ' : '') +
                    (wfMonth.length ? 'GDACS lists ' + wfMonth.length + ' wildfire event' + (wfMonth.length === 1 ? '' : 's') + ' within 500 km in the last 30 days' + (share >= 0.4 && sameMonths.length >= 6 ? '; ' + Math.round(share * 100) + '% of its wildfire alerts ' + (hist.fromAll === hist.from ? 'since ' + esc(monthYear(hist.from)) : 'in the last 12 months') + ' came at this time of year' : '') + '. ' : '') +
                    'The map shows ground burnt this month.',
                chip: 'Observed', layer: 'burnt' });
        }

        // an ongoing disaster ReliefWeb records for the country (drought declarations, floods, epidemics...)
        const rwNow = rw && !rw.error ? rw.disasters.filter(x => x.status === 'current' || x.status === 'alert') : [];
        if (rwNow.length) {
            const x = rwNow.find(d => d.hazard) || rwNow[0];
            const layer = { DR: 'dryground', FL: 'floodwater', WF: 'burnt', EQ: 'faults' }[x.hazard] || null;
            items.push({ key: 'rw-now', score: x.hazard ? (x.status === 'alert' ? 58 : 50) : 38,
                title: (x.status === 'alert' ? 'Disaster alert for ' : 'Ongoing in ') + (hist && hist.country || country) + ': ' + x.name.replace(/\s*-\s*\d{4}(-\d{4})?$/, ''),
                text: 'ReliefWeb (UN OCHA) records "' + esc(x.name) + '" (' + esc(x.type.toLowerCase() || 'disaster') + ') as ' + (x.status === 'alert' ? 'an alert' : 'ongoing') + (x.date ? ', since ' + esc(monthYear(x.date)) : '') + '. The latest reports from agencies on the ground are below.',
                chip: 'Reported', layer, link: x.url });
        }

        // what the country goes through most: the map to show when nothing else leads
        const counts = {};
        // disasters ReliefWeb recorded count for more: they were serious enough for agencies to respond
        ((rw && !rw.error && rw.disasters) || []).forEach(x => { if (x.hazard) counts[x.hazard] = (counts[x.hazard] || 0) + 3; });
        // GDACS sends a green alert for every quake of M4.5 or more and for many small fires: those weigh less
        // ...weighted by how close it was (a country can be a continent wide) and, for seasonal hazards,
        // whether it came at this time of year: Canada's summer wildfires say nothing about Toronto in November
        const thisM = new Date().getUTCMonth();
        const nearW = (e) => { if (!e.at) return 0.3; const k = kmBetween(c, e.at); return k <= 300 ? 1 : k <= 600 ? 0.4 : 0.03; };
        const inSeason = (e) => { if (e.type === 'EQ' || e.type === 'VO') return 1; const m = new Date(e.from + 'T12:00:00Z').getUTCMonth(); const d = Math.min(Math.abs(m - thisM), 12 - Math.abs(m - thisM)); return d <= 1 ? 1 : 0.3; };
        evs.forEach(e => { counts[e.type] = (counts[e.type] || 0) + (e.alert === 'Red' ? 6 : e.alert === 'Orange' ? 3 : e.type === 'EQ' ? 0.3 : e.type === 'WF' ? 0.5 : 1) * nearW(e) * inSeason(e); });
        const usualType = Object.keys(counts).filter(t => LAYER[t] && counts[t] >= 1.5).sort((a, b) => counts[b] - counts[a])[0];
        const usual = usualType ? { type: usualType, layer: LAYER[usualType], n: evs.filter(e => e.type === usualType).length, weight: Math.round(counts[usualType] * 10) / 10 } : null;

        // the record, worst first, then the most recent: what to tell
        const big = evs.filter(e => e.alert === 'Orange' || e.alert === 'Red').sort((a, b) => (b.alert === 'Red') - (a.alert === 'Red') || b.from.localeCompare(a.from));
        const tally = Object.entries(evs.filter(e => e.from >= ((hist && hist.fromAll) || '')).reduce((m, e) => { m[e.type] = (m[e.type] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
        return { country: hist && hist.country, hist, rw, items, usual, big, tally, error: hist && hist.error, at: Date.now(), today };
    };

    /** Bars of GDACS events by month for the country: when in the year its hazards come. */
    const monthsHtml = (pf) => {
        const evs = ((pf && pf.hist && pf.hist.events) || []).filter(e => e.from >= (pf.hist.fromAll || ''));
        if (evs.length < 4) return '';
        const types = pf.tally.map(t => t[0]).slice(0, 4);
        const COL = { WF: '#E8590C', FL: '#1C7ED6', DR: '#B35C00', TC: '#862E9C', EQ: '#5F3DC4', VO: '#C2255C', TS: '#0B7285' };
        const by = Array.from({ length: 12 }, () => ({}));
        evs.forEach(e => { const m = new Date(e.from + 'T12:00:00Z').getUTCMonth(); if (types.includes(e.type)) by[m][e.type] = (by[m][e.type] || 0) + 1; });
        const max = Math.max(1, ...by.map(o => Object.values(o).reduce((a, b) => a + b, 0)));
        const W = 292, H = 70, bw = (W - 4) / 12;
        const now = new Date().getUTCMonth();
        let svg = '<svg class="ry-chart" viewBox="0 0 ' + W + ' ' + (H + 12) + '" role="img" aria-label="GDACS alerts by month">';
        by.forEach((o, m) => {
            let y = H;
            types.forEach(t => { const v = o[t] || 0; if (!v) return; const h = (H - 6) * v / max; y -= h; svg += '<rect x="' + (2 + m * bw + 1).toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + (bw - 2).toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + COL[t] + '"><title>' + v + ' ' + (v === 1 ? KIND[t] : KINDS[t]) + '</title></rect>'; });
            svg += '<text x="' + (2 + m * bw + bw / 2).toFixed(1) + '" y="' + (H + 10) + '" font-size="8" text-anchor="middle" fill="' + (m === now ? '#1F5B34' : '#8A96A3') + '"' + (m === now ? ' font-weight="700"' : '') + '>' + 'JFMAMJJASOND'[m] + '</text>';
        });
        svg += '</svg>';
        return svg + '<div class="ph-leg">' + types.map(t => '<span><i style="background:' + COL[t] + '"></i>' + esc(KINDS[t]) + '</span>').join('') + '</div>';
    };

    /** ReliefWeb: the disasters recorded for the country and the latest reports on the main one. */
    const rwHtml = (pf) => {
        const rw = pf && pf.rw;
        if (!rw || rw.error || !rw.disasters.length) return '';
        const chip = (st) => st === 'alert' ? '<span class="u-badge" style="--c:#C92A2A">Alert</span>' : st === 'current' ? '<span class="u-badge" style="--c:#E8590C">Ongoing</span>' : '<span class="u-badge" style="--c:#868E96">Past</span>';
        const list = rw.disasters.slice(0, 6).map(x => '<a class="u-else-r" href="' + esc(x.url) + '" target="_blank" rel="noopener">' + chip(x.status) + '<span><b>' + esc(x.name) + '</b><small>' + esc([x.type, x.date ? monthYear(x.date) : '', x.countries.length > 1 ? x.countries.length + ' countries' : ''].filter(Boolean).join(' · ')) + '</small></span><i>↗</i></a>').join('');
        const L = rw.latest;
        const reps = L && L.reports.length ? '<div class="ph-k">Latest on ' + esc(L.disaster.name) + '</div>' + L.reports.map(r =>
            '<div class="ph-rep"><a href="' + esc(r.url) + '" target="_blank" rel="noopener"><b>' + esc(r.title) + '</b></a><small>' + esc([r.source, r.format, r.date ? monthYear(r.date) : ''].filter(Boolean).join(' · ')) + '</small>' +
            (r.excerpt ? '<p>"' + esc(r.excerpt) + '"</p>' : '') + '</div>').join('') : '';
        return '<div class="ph-k">Disasters ReliefWeb records for ' + esc(pf.country) + '</div>' + list + reps +
            '<small class="u-wording">ReliefWeb (UN OCHA). Report text belongs to each source, quoted with a link.</small>';
    };

    /** The panel block: what the country has faced recently. */
    const html = (pf) => {
        if (!pf || !pf.country) return '';
        if (pf.error) return '<section class="u-ph"><h3>What ' + esc(pf.country) + ' has faced recently</h3><p class="u-muted">The GDACS disaster record did not answer (' + esc(pf.error) + ').</p></section>';
        const evs = pf.hist.events;
        if (!evs.length) return '<section class="u-ph"><h3>What ' + esc(pf.country) + ' has faced recently</h3><p>GDACS lists no disaster alerts for ' + esc(pf.country) + ' since ' + esc(monthYear(pf.hist.from)) + '. GDACS covers large events only (floods, storms, quakes, droughts, big fires, eruptions).</p></section>';
        const tally = pf.tally.map(([t, n]) => n + ' ' + (n === 1 ? KIND[t] : KINDS[t])).join(', ');
        const rows = pf.big.slice(0, 5).map(e => {
            const label = e.type === 'TC' ? 'Cyclone ' + e.name.replace(/-\d+$/, '') : (KIND[e.type].charAt(0).toUpperCase() + KIND[e.type].slice(1));
            const where = e.countries && e.countries !== pf.country ? e.countries.replace(/\s*,\s*$/, '') : '';
            return '<button type="button" class="u-else-r" data-big-event="' + esc(JSON.stringify({ type: e.type, id: e.id, episode: e.episode || undefined })) + '"><span class="u-badge" style="--c:' + (e.alert === 'Red' ? '#C92A2A' : '#E8590C') + '">' + esc(e.alert) + '</span><span><b>' + esc(label) + ' · ' + esc(monthYear(e.from)) + '</b><small>' + esc((where ? where + '. ' : '') + (e.severity || '')) + '</small></span><i>›</i></button>';
        }).join('');
        return '<section class="u-ph"><h3>What ' + esc(pf.country) + ' has faced recently</h3>' +
            '<p>' + (tally ? (pf.hist.fromAll === pf.hist.from ? 'Since ' + esc(monthYear(pf.hist.from)) : 'In the last 12 months') + ', GDACS sent alerts for <b>' + (pf.hist.allCapped ? 'at least ' : '') + esc(tally) + '</b> touching ' + esc(pf.country) + '. ' : 'GDACS sent no alerts for ' + esc(pf.country) + ' since ' + esc(monthYear(pf.hist.fromAll || pf.hist.from)) + '. ') + (pf.big.length ? 'The serious ones (orange or red) since ' + esc(monthYear(pf.hist.from)) + ':' : 'None reached orange or red since ' + esc(monthYear(pf.hist.from)) + '.') + '</p>' +
            rows + (monthsHtml(pf) ? '<div class="ph-k">' + (pf.hist.fromAll === pf.hist.from ? 'When in the year they came' : 'When in the last 12 months they came') + '</div>' + monthsHtml(pf) : '') + rwHtml(pf) +
            '<small class="u-wording">GDACS (UN and European Commission) alerts for large events, at every alert level. Green means low expected impact, not none. GDACS models impact; reported damage is in each event\'s record.</small></section>';
    };

    return { profile, history, html, LAYER };
})();

window.PlaceHazards = PlaceHazards;
