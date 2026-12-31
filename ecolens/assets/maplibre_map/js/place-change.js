/* ============================================================
   EcoLens place change — how one place changed since 1984, measured.

   Everything here is computed by the Planetary Computer's tiler from
   Landsat Collection 2 Level-2 (30 m, 1984 onward) and returned as
   numbers or tiles; nothing is interpolated, and a year the archive
   cannot see stays a gap.

     greenSeries   one green-ground reading per summer since 1984:
                   share of clear pixels with NDVI 0.5 or more in a
                   square as wide as the searched place (8.7 km when its
                   size is not known, 30 km at most), the median of up to
                   three clear passes
     decades       the first ten summers and the last ten as single
                   pictures (each pixel's median over every clear pass),
                   so cloud, Landsat 7 stripes and odd days drop out
     gapFill       a year flown only by striped Landsat 7: its passes
                   combined until the stripes close
     lastingChange where the ground was green in most early summers and
                   not in most recent ones, or the reverse
     landCover     Impact Observatory 10 m land cover, first and last year
     heatTrees     ground temperature under dense plants against bare and
                   built ground, from one clear summer Landsat 8/9 pass

   Collection 2 reflectance is DN × 0.0000275 − 0.2. The offset does not
   cancel in a ratio, so indices are written on the DN with the offset
   folded in: (n − r) / (n + r − 2 × 0.2 / 0.0000275).
   ============================================================ */

const PlaceChange = (() => {
    'use strict';

    const PC = 'https://planetarycomputer.microsoft.com/api';
    const STAC = PC + '/stac/v1/search';
    const DATA = PC + '/data/v1';
    const SOURCE = 'Microsoft Planetary Computer';
    const K = '14545.45';
    const NDVI = '(nir08-red)/(nir08+red-' + K + ')';
    const MNDWI = '(green-swir16)/(green+swir16-' + K + ')';
    // qa_pixel of a clear pixel (no fill, cloud, shadow or snow), land and
    // water, Landsat 8/9 then Landsat 4–7 (USGS Collection 2 QA tables).
    const CLEAR = '((qa_pixel==21824)|(qa_pixel==21952)|(qa_pixel==5440)|(qa_pixel==5504))';
    const CLEAR_LAND_89 = '(qa_pixel==21824)';
    // Surface temperature band: kelvin = DN × 0.00341802 + 149.0
    const LST_C = '(lwir11*0.00341802-124.15)';
    const GREEN = 0.5;             // NDVI at or above: plants growing densely
    const BARE = 0.35;             // under: built, bare or water
    const WIN_KM = 8.7;            // the square for a place whose size is not known (a town picked on the map)
    const NUM_KM = 12;             // the square the Then & now numbers are counted in, for the same place
    // A searched place is counted in a square as wide as the place itself, so "Beijing" is not
    // an 8.7 km box. Every pass used here is one that covers the centre point, and a Landsat
    // track is about 185 km wide, so a square wider than 30 km is often not held whole by any
    // pass. A bigger place is counted on its central 30 km, and the words say so.
    const MAX_KM = 30;
    const EXT_KEY = 'ecolens-pc-extent';
    const extents = new Map();     // centre → how wide the searched place is, km
    try { Object.entries(JSON.parse(localStorage.getItem(EXT_KEY) || '{}')).forEach(([k, v]) => { if (isFinite(v) && v > 0) extents.set(k, v); }); } catch (e) { /* private mode */ }
    const baseKey = (center) => center[1].toFixed(2) + ',' + center[0].toFixed(2);
    /** setExtent(center, [w, s, e, n]) — the searched place's own bounding box, as its geocoder published it. */
    const setExtent = (center, bbox) => {
        if (!bbox || bbox.length < 4 || !bbox.every(v => isFinite(v))) return;
        let w = bbox[2] - bbox[0]; if (w < 0) w += 360;   // a place across the 180th meridian
        const k = Math.max(w * 111.32 * Math.cos(center[1] * Math.PI / 180), (bbox[3] - bbox[1]) * 110.574);
        if (!(k > 0)) return;
        extents.delete(baseKey(center)); extents.set(baseKey(center), Math.round(k * 10) / 10);
        try { localStorage.setItem(EXT_KEY, JSON.stringify(Object.fromEntries(Array.from(extents.entries()).slice(-60)))); } catch (e) { /* full or private */ }
    };
    // how wide the square for a searched place is: the place's own width, 30 km at most; null when unknown
    const spanOf = (center) => { const e = extents.get(baseKey(center)); return e ? Math.min(MAX_KM, e) : null; };
    // before any other listener, so the square is sized before the place opens
    if (typeof document !== 'undefined') document.addEventListener('ecolens:place-searched', (e) => { const p = e.detail; if (p && isFinite(p.lon) && isFinite(p.lat)) setExtent([p.lon, p.lat], p.bbox); }, true);
    const KEEP_MS = 30 * 86400000;
    const VERSION = 'v2';   // v2: the tropics read the same clear months every year
    const TRUECOLOR = 'gamma RGB 2.7, saturation 1.5, sigmoidal RGB 15 0.55';
    const FALSECOLOR = 'gamma RGB 2.2, saturation 1.2, sigmoidal RGB 12 0.5';   // near infrared, red, green: plants red

    const memo = new Map();
    // a wider square is a different count: it is remembered apart from the 8.7 km one
    const keyOf = (center) => { const s = spanOf(center); return baseKey(center) + (s && s > WIN_KM ? '@' + Math.round(s * 10) : ''); };
    const striped = (s) => s.platform === 'landsat-7' && s.datetime > '2003-05-31';
    const thisYear = () => new Date().getUTCFullYear();
    const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const round1 = (v) => Math.round(v * 10) / 10;

    const postJSON = async (url, body, ms = 45000) => {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    };
    const once = (k, fn) => {
        if (memo.has(k)) return memo.get(k);
        const p = fn();
        memo.set(k, p);
        p.catch(() => memo.delete(k));
        return p;
    };
    const stored = (k) => {
        try { const j = JSON.parse(localStorage.getItem('ecolens-change:' + VERSION + ':' + k) || 'null'); return j && Date.now() - j.at < KEEP_MS ? j.v : null; } catch (e) { return null; }
    };
    const store = (k, v) => { try { localStorage.setItem('ecolens-change:' + VERSION + ':' + k, JSON.stringify({ at: Date.now(), v })); } catch (e) { /* full or private */ } };

    // ---------- the season and the square ----------

    /** The months compared every year: local summer outside the tropics, the clearest passes inside. */
    const season = (lat) => lat >= 23.5
        ? { months: [6, 7, 8, 9], word: 'summer', label: 'June to September', yearOf: (d) => +d.slice(0, 4), widen: [3, 10] }
        : lat <= -23.5
            ? { months: [12, 1, 2, 3], word: 'summer', label: 'December to March', yearOf: (d) => +d.slice(0, 4) + (+d.slice(5, 7) === 12 ? 1 : 0), widen: [9, 4] }
            : { months: null, word: 'year', label: 'the clearest passes of each year (the tropics have no summer)', yearOf: (d) => +d.slice(0, 4), widen: null };

    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    // Inside the tropics there is no summer, and the clearest pass of a year can
    // fall in the wet season one year and the dry the next. So every year is read
    // in the same four months: the run with the most clear passes here since 1984.
    const seasonFrom = (center, list) => {
        const lat = center[1];
        if (Math.abs(lat) >= 23.5) return Object.assign(season(lat), { tropics: false });
        const n = new Array(12).fill(0);
        list.forEach(s => { if (!s.striped && s.cloud < 20) n[+s.date.slice(5, 7) - 1]++; });
        let best = -1, bi = 0;
        for (let i = 0; i < 12; i++) { const c = n[i] + n[(i + 1) % 12] + n[(i + 2) % 12] + n[(i + 3) % 12]; if (c > best) { best = c; bi = i; } }
        const months = [0, 1, 2, 3].map(k => (bi + k) % 12 + 1);
        const wraps = months[0] > months[3];
        return { months, tropics: true, word: 'clear season',
            label: MONTHS[months[0] - 1] + ' to ' + MONTHS[months[3] - 1] + ', the months with the clearest skies here (the tropics have no summer)',
            yearOf: (d) => +d.slice(0, 4) + (wraps && +d.slice(5, 7) >= months[0] ? 1 : 0),
            widen: [(months[0] + 9) % 12 + 1, (months[3] + 1) % 12 + 1] };
    };
    const seasonFor = async (center) => seasonFrom(center, await landsatList(center));

    // The season of year y as date intervals: [from, to] ISO pairs.
    const intervals = (sea, y, wide) => {
        const m = wide ? sea.widen : sea.months && [sea.months[0], sea.months[sea.months.length - 1]];
        if (!m) return [[y + '-01-01T00:00:00Z', y + '-12-31T23:59:59Z']];
        const last = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
        const pad = (n) => String(n).padStart(2, '0');
        if (m[0] <= m[1]) return [[y + '-' + pad(m[0]) + '-01T00:00:00Z', y + '-' + pad(m[1]) + '-' + last(y, m[1]) + 'T23:59:59Z']];
        return [[(y - 1) + '-' + pad(m[0]) + '-01T00:00:00Z', y + '-' + pad(m[1]) + '-' + last(y, m[1]) + 'T23:59:59Z']];
    };

    /** The square every number is counted in, as a bbox and a GeoJSON feature. */
    const windowFor = (center, base = WIN_KM) => {
        const [lon, lat] = center;
        // km: as wide as the searched place, never under the width asked for and never over 30 km.
        // placeKm: how wide that place is (null when unknown). capped: the place is wider than
        // the square, so the square is its centre only.
        const placeKm = extents.get(baseKey(center)) || null, span = spanOf(center), km = Math.round(Math.max(base, span || 0) * 10) / 10;
        const dy = km / 2 / 110.574, dx = km / 2 / (111.32 * Math.cos(lat * Math.PI / 180));
        const b = [lon - dx, lat - dy, lon + dx, lat + dy];
        const ring = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]];
        return { bbox: b, km, placeKm, capped: !!placeKm && placeKm > MAX_KM, areaKm2: Math.round(km * km * 10) / 10, feature: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } } };
    };

    // ---------- the Landsat record over a point ----------

    const landsatList = (center) => once('list:' + keyOf(center), async () => {
        const parts = [['1982-01-01', '1999-12-31'], ['2000-01-01', '2012-12-31'], ['2013-01-01', new Date().toISOString().slice(0, 10)]];
        const page = async (start, end) => {
            let out = [], url = STAC;
            let body = { collections: ['landsat-c2-l2'], intersects: { type: 'Point', coordinates: center },
                datetime: start + 'T00:00:00Z/' + end + 'T23:59:59Z', query: { 'eo:cloud_cover': { lt: 40 } }, limit: 1000,
                fields: { include: ['id', 'bbox', 'properties.datetime', 'properties.platform', 'properties.eo:cloud_cover'], exclude: ['assets', 'links', 'geometry'] } };
            for (let i = 0; i < 4 && body; i++) {
                const d = await postJSON(url, body, 60000);
                out = out.concat(d.features || []);
                const nx = (d.links || []).find(l => l.rel === 'next');
                if (!nx || !nx.body) break;
                url = nx.href; body = nx.body;
            }
            return out;
        };
        const lists = await Promise.all(parts.map(p => page(p[0], p[1])));
        return lists.flat().map(f => {
            const p = f.properties || {};
            const s = { id: f.id, datetime: p.datetime, date: (p.datetime || '').slice(0, 10), platform: p.platform, cloud: Math.round(p['eo:cloud_cover'] || 0), bbox: f.bbox };
            s.striped = striped(s);
            return s;
        }).sort((a, b) => a.datetime.localeCompare(b.datetime));
    });

    const statsUrl = (id, expr, extra) => DATA + '/item/statistics?' + new URLSearchParams(Object.assign({
        collection: 'landsat-c2-l2', item: id, expression: expr, asset_as_band: 'true', max_size: '1024' }, extra || {})).toString();

    // A histogram of the expression over the square: masked pixels carry -99
    // and fall outside the range, so the counts are clear pixels only.
    const histogram = async (id, expr, win, range, bins) => {
        const j = await postJSON(statsUrl(id, expr, { histogram_bins: String(bins), histogram_range: range.join(',') }), win.feature, 60000);
        const st = Object.values((j.properties || {}).statistics || {})[0];
        if (!st) throw new Error('no statistics');
        const [counts, edges] = st.histogram;
        return { counts, edges, total: st.count, valid: counts.reduce((a, c) => a + c, 0) };
    };
    const histMean = (h) => {
        let s = 0, n = 0;
        for (let i = 0; i < h.counts.length; i++) { s += h.counts[i] * (h.edges[i] + h.edges[i + 1]) / 2; n += h.counts[i]; }
        return n ? s / n : null;
    };
    const histPct = (h, p) => {
        let n = 0; const want = h.valid * p;
        for (let i = 0; i < h.counts.length; i++) { n += h.counts[i]; if (n >= want) return (h.edges[i] + h.edges[i + 1]) / 2; }
        return null;
    };

    const greenOf = async (scene, win) => {
        const h = await histogram(scene.id, 'where(' + CLEAR + ', ' + NDVI + ', -99)', win, [-1, 1], 20);
        let green = 0;
        for (let i = 0; i < h.counts.length; i++) if (h.edges[i] >= GREEN - 1e-6) green += h.counts[i];
        return { clearShare: h.total ? h.valid / h.total : 0, pct: h.valid ? 100 * green / h.valid : null };
    };

    // Run tasks n at a time.
    const pool = async (tasks, n) => {
        let i = 0;
        const run = async () => { while (i < tasks.length) { const t = tasks[i++]; try { await t(); } catch (e) { /* one pass failing leaves a gap */ } } };
        await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, run));
    };

    /**
     * greenSeries(center, { onUpdate }) → { ok, years:[{year, pct, n, dates, platforms, striped}], gaps,
     *   early:{from,to,median,n}, late:{...}, season, window, min, max, source, computedAt }
     * onUpdate(partial) is called as each year arrives.
     */
    const greenSeries = (center, opts = {}) => {
        const k = 'green:' + keyOf(center);
        const hit = stored(k);
        if (hit) { if (opts.onUpdate) opts.onUpdate(hit); return Promise.resolve(hit); }
        if (memo.has(k)) {
            const listeners = memo.get(k + ':listeners');
            if (opts.onUpdate) {
                if (listeners) listeners.push(opts.onUpdate);
                memo.get(k).then(r => opts.onUpdate(r)).catch(() => { /* reported by the caller */ });
            }
            return memo.get(k);
        }
        const listeners = opts.onUpdate ? [opts.onUpdate] : [];
        memo.set(k + ':listeners', listeners);
        return once(k, async () => {
            const win = windowFor(center);
            const list = await landsatList(center);
            const sea = seasonFrom(center, list);
            const y1 = thisYear();
            const byYear = new Map();
            for (const s of list) {
                if (sea.months && !sea.months.includes(+s.date.slice(5, 7))) continue;
                const y = sea.yearOf(s.date);
                if (y < 1984 || y > y1) continue;
                if (!byYear.has(y)) byYear.set(y, []);
                byYear.get(y).push(s);
            }
            const per = sea.months ? 3 : 5;
            const firstYear = Math.max(1984, Math.min(...Array.from(byYear.keys()).concat([y1])));
            const years = new Map();
            for (let y = firstYear; y <= y1; y++) years.set(y, { year: y, pct: null, n: 0, dates: [], platforms: [], striped: false, state: byYear.has(y) ? 'pending' : 'none' });
            const build = () => {
                const arr = Array.from(years.values());
                const done = arr.filter(r => r.pct != null);
                const span = (from, to) => { const v = done.filter(r => r.year >= from && r.year <= to).map(r => r.pct); return v.length >= 4 ? { from, to, median: round1(median(v)), n: v.length } : null; };
                const vals = done.map(r => r.pct);
                return { ok: true, partial: arr.some(r => r.state === 'pending'), years: arr, gaps: arr.filter(r => r.state === 'none' || r.state === 'cloud').map(r => r.year),
                    early: span(firstYear, firstYear + 9), late: span(y1 - 9, y1), min: vals.length ? round1(Math.min(...vals)) : null, max: vals.length ? round1(Math.max(...vals)) : null,
                    season: { word: sea.word, label: sea.label, months: sea.months, tropics: sea.tropics }, window: { bbox: win.bbox, km: win.km, areaKm2: win.areaKm2, placeKm: win.placeKm, capped: win.capped }, firstYear, lastYear: y1,
                    method: 'Share of clear pixels with NDVI ' + GREEN + ' or more in a square ' + win.km + ' km wide, from Landsat Collection 2 Level-2 surface reflectance (scale and offset applied). Clear means the USGS QA band marks no cloud, shadow, snow or fill. Each ' + sea.word + ' is the median of up to ' + per + ' of its clearest passes; Landsat 7 after May 2003 is used only when no other Landsat flew that year, with its stripe gaps left out of the count.',
                    source: 'USGS Landsat Collection 2 Level-2 via ' + SOURCE + ' (statistics computed by its tiler)', computedAt: new Date().toISOString() };
            };
            const emit = () => { const r = build(); listeners.forEach(f => { try { f(r); } catch (e) { /* listener */ } }); };
            // the first and last ten years first, so the answer lands early
            const order = Array.from(byYear.keys()).sort((a, b) => {
                const pri = (y) => (y <= firstYear + 9 || y >= y1 - 9) ? 0 : 1;
                return pri(a) - pri(b) || (a % 2) - (b % 2) || a - b;
            });
            const tasks = order.map(y => async () => {
                const arr = byYear.get(y);
                const clean = arr.filter(s => !s.striped).sort((a, b) => a.cloud - b.cloud);
                const pick = (clean.length ? clean : arr.slice().sort((a, b) => a.cloud - b.cloud)).slice(0, per);
                const reads = await Promise.all(pick.map(s => greenOf(s, win).then(r => Object.assign(r, { s })).catch(() => null)));
                const ok = reads.filter(r => r && r.pct != null && r.clearShare >= 0.4);
                const row = years.get(y);
                if (ok.length) {
                    row.pct = round1(median(ok.map(r => r.pct)));
                    row.n = ok.length; row.dates = ok.map(r => r.s.date); row.platforms = Array.from(new Set(ok.map(r => r.s.platform)));
                    row.striped = ok.every(r => r.s.striped);
                    row.state = 'done';
                } else row.state = 'cloud';
                emit();
            });
            await pool(tasks, 5);
            const res = build();
            if (res.years.some(r => r.pct != null)) store(k, res);
            emit();
            return res;
        });
    };

    // ---------- the first and last ten summers as single pictures ----------

    // whole: only passes that hold the entire counted square, so a neighbouring track's edge cannot use up the places
    const register = async (center, ints, platforms, cloud, whole) => {
        const [lon, lat] = center;
        const b = [lon - 0.6, lat - 0.4, lon + 0.6, lat + 0.4];
        const poly = { type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] };
        const filter = { op: 'and', args: [
            { op: '=', args: [{ property: 'collection' }, 'landsat-c2-l2'] },
            whole ? { op: 's_contains', args: [{ property: 'geometry' }, windowFor(center, NUM_KM).feature.geometry] } : { op: 's_intersects', args: [{ property: 'geometry' }, poly] },
            { op: '<', args: [{ property: 'eo:cloud_cover' }, cloud] },
            { op: 'in', args: [{ property: 'platform' }, platforms] },
            ints.length === 1
                ? { op: 'anyinteracts', args: [{ property: 'datetime' }, { interval: ints[0] }] }
                : { op: 'or', args: ints.map(iv => ({ op: 'anyinteracts', args: [{ property: 'datetime' }, { interval: iv }] })) },
        ] };
        const j = await postJSON(DATA + '/mosaic/register', { 'filter-lang': 'cql2-json', filter, sortby: [{ field: 'eo:cloud_cover', direction: 'asc' }] });
        if (!j.searchid) throw new Error('mosaic not registered');
        return j.searchid;
    };

    /** Tile template for a registered Landsat mosaic: truecolor, ndvi or mndwi; median of the clearest passes. */
    const mosaicTiles = (searchid, product, items = 5) => {
        const q = new URLSearchParams({ collection: 'landsat-c2-l2', nodata: '0', pixel_selection: 'median', exitwhenfull: 'false', skipcovered: 'false', items_limit: String(items), format: 'webp' });
        if (product === 'ndvi') { q.set('expression', NDVI); q.set('asset_as_band', 'true'); q.set('rescale', '0,0.8'); q.set('colormap_name', 'ylgn'); }
        else if (product === 'mndwi') { q.set('expression', MNDWI); q.set('asset_as_band', 'true'); q.set('rescale', '-0.5,0.5'); q.set('colormap_name', 'blues'); }
        else if (product === 'falsecolor') { ['nir08', 'red', 'green'].forEach(b => q.append('assets', b)); q.set('color_formula', FALSECOLOR); }
        else { ['red', 'green', 'blue'].forEach(b => q.append('assets', b)); q.set('color_formula', TRUECOLOR); }
        return DATA + '/mosaic/' + searchid + '/tiles/WebMercatorQuad/{z}/{x}/{y}@1x?' + q.toString();
    };

    /** The same mosaic, fast: each pixel from the clearest pass that saw it (about a second a tile), shown while the median loads. */
    const mosaicFast = (searchid, product) => mosaicTiles(searchid, product, 3)
        .replace('pixel_selection=median', 'pixel_selection=first').replace('exitwhenfull=false', 'exitwhenfull=true').replace('skipcovered=false', 'skipcovered=true');

    const cleanPlatforms =(y) => y <= 2002 ? ['landsat-4', 'landsat-5', 'landsat-7'] : y <= 2012 ? ['landsat-4', 'landsat-5'] : ['landsat-8', 'landsat-9'];

    /**
     * decades(center) → { early:{from,to,searchid,passes,platforms,label}, late:{...}, season }
     * The first ten seasons with a clear pass and the last ten, each one picture.
     */
    const decades = (center) => once('dec:' + keyOf(center), async () => {
        const list = await landsatList(center);
        const sea = seasonFrom(center, list);
        const y1 = thisYear();
        const inSeason = (s) => !sea.months || sea.months.includes(+s.date.slice(5, 7));
        const usable = list.filter(s => !s.striped && s.cloud < 20 && inSeason(s));
        if (!usable.length) throw new Error('no clear Landsat pass in the ' + sea.word + ' here');
        const first = Math.max(1984, sea.yearOf(usable[0].date));
        const make = async (from, to) => {
            const passes = usable.filter(s => { const y = sea.yearOf(s.date); return y >= from && y <= to; });
            if (passes.length < 2) return null;
            const plats = Array.from(new Set(passes.map(s => s.platform))).sort();
            const ints = [];
            for (let y = from; y <= to; y++) ints.push(...intervals(sea, y));
            const searchid = await register(center, ints, plats, 20);
            const names = plats.map(p => 'Landsat ' + p.split('-')[1]).join(' and ').replace(/ and (?=.* and )/g, ', ');
            return { from, to, searchid, whole: () => register(center, ints, plats, 20, true), passes: passes.length, platforms: plats, names,
                label: (sea.months ? sea.word.charAt(0).toUpperCase() + sea.word.slice(1) + 's ' : '') + from + '–' + to,
                first: passes[0].date, last: passes[passes.length - 1].date };
        };
        const [early, late] = await Promise.all([make(first, first + 9), make(y1 - 9, y1)]);
        if (!early || !late || early.to >= late.from) throw new Error('too few clear passes to compare decades here');
        return { early, late, season: { word: sea.word, label: sea.label, months: sea.months, tropics: sea.tropics } };
    });

    /**
     * What can be compared here: the years with a picture (local summer) and the
     * months with one in the last eight years. Nothing is fetched beyond the list.
     */
    const choices = (center) => once('ch:' + keyOf(center), async () => {
        const list = await landsatList(center), sea = seasonFrom(center, list), y1 = thisYear(), by = new Map(), mon = new Array(12).fill(0);
        list.forEach(s => {
            const m = +s.date.slice(5, 7), y = sea.yearOf(s.date);
            if (s.cloud < 30 && (!sea.months || sea.months.includes(m)) && y >= 1984 && y <= y1) { if (!by.has(y)) by.set(y, []); by.get(y).push(s); }
            if (s.cloud < 40 && /landsat-[89]/.test(s.platform) && +s.date.slice(0, 4) >= y1 - 7) mon[m - 1]++;
        });
        return { years: Array.from(by.keys()).sort((a, b) => a - b), by, months: mon, sea, from: y1 - 7, to: y1 };
    });
    /** One year's summer as a picture: each spot from the clearest pass that saw it. */
    const yearPic = (center, y) => once('yp:' + keyOf(center) + ':' + y, async () => {
        const c = await choices(center), all = c.by.get(y) || [], clean = all.filter(s => !s.striped), use = clean.length ? clean : all;
        if (!use.length) throw new Error('no clear picture');
        const plats = Array.from(new Set(use.map(s => s.platform)));
        return { searchid: await register(center, intervals(c.sea, y), plats, 30), whole: () => register(center, intervals(c.sea, y), plats, 30, true), names: plats.map(p => 'Landsat ' + p.split('-')[1]).join(', '), passes: use.length, striped: !clean.length };
    });
    /** One month of the year, from the clearest pass in the last eight years. */
    const monthPic = (center, m) => once('mp:' + keyOf(center) + ':' + m, async () => {
        const c = await choices(center), ints = [], two = (n) => String(n).padStart(2, '0');
        for (let y = c.from; y <= c.to; y++) ints.push([y + '-' + two(m) + '-01T00:00:00Z', y + '-' + two(m) + '-' + new Date(Date.UTC(y, m, 0)).getUTCDate() + 'T23:59:59Z']);
        return { searchid: await register(center, ints, ['landsat-8', 'landsat-9'], 40), whole: () => register(center, ints, ['landsat-8', 'landsat-9'], 40, true), names: 'Landsat 8, 9', passes: c.months[m - 1], from: c.from, to: c.to };
    });

    /** A year flown only by striped Landsat 7: its passes over a wider season, combined. */
    const gapFill = (center, year) => once('fill:' + keyOf(center) + ':' + year, async () => {
        const list = await landsatList(center);
        const sea = seasonFrom(center, list);
        const searchid = await register(center, intervals(sea, year, !!sea.widen), ['landsat-7'], 30);
        const n = list.filter(s => s.platform === 'landsat-7' && sea.yearOf(s.date) === year && s.cloud < 30).length;
        return { year, searchid, passes: n, label: (sea.months ? sea.word.charAt(0).toUpperCase() + sea.word.slice(1) + ' ' : '') + year + ' · Landsat 7, ' + n + ' passes combined to close its stripes' };
    });

    // ---------- lasting change between the two decade pictures ----------

    const lonToX = (lon, z) => (lon + 180) / 360 * Math.pow(2, z);
    const latToY = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z); };
    const xToLon = (x, z) => x / Math.pow(2, z) * 360 - 180;
    const yToLat = (y, z) => { const n = Math.PI - 2 * Math.PI * y / Math.pow(2, z); return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); };

    // NDVI as an 8-bit grey tile (−0.2 → 0, 1.0 → 255) with transparency where nothing was seen.
    const greyTile = async (searchid, z, x, y) => {
        const q = new URLSearchParams({ collection: 'landsat-c2-l2', nodata: '0', pixel_selection: 'median', exitwhenfull: 'false', skipcovered: 'false', items_limit: '8',
            expression: NDVI, asset_as_band: 'true', rescale: '-0.2,1', format: 'png' });
        const r = await fetch(DATA + '/mosaic/' + searchid + '/tiles/WebMercatorQuad/' + z + '/' + x + '/' + y + '@1x?' + q.toString(), { signal: AbortSignal.timeout(90000) });
        if (!r.ok) throw new Error('tile ' + r.status);
        const bmp = await createImageBitmap(await r.blob());
        const c = document.createElement('canvas'); c.width = 256; c.height = 256;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, 256, 256).data;
    };

    /**
     * lastingChange(center, { onProgress }) → { ok, lostKm2, gainedKm2, hiddenPct, url, coordinates, window, early, late }
     * Lost: green (NDVI ≥ 0.5) in the early decade picture and under 0.35 in the late one; gained, the reverse.
     */
    const lastingChange = (center, opts = {}) => once('last:' + keyOf(center), async () => {
        const dec = await decades(center);
        const win = windowFor(center);
        const z = win.km > 18 ? 11 : 12;   // a wide square is read one zoom out, so it stays a handful of tiles
        const b = win.bbox;
        const x0 = Math.floor(lonToX(b[0], z)), x1 = Math.floor(lonToX(b[2], z));
        const y0 = Math.floor(latToY(b[3], z)), y1 = Math.floor(latToY(b[1], z));
        const nx = x1 - x0 + 1, ny = y1 - y0 + 1;
        const W = nx * 256, H = ny * 256;
        const A = new Uint8ClampedArray(W * H * 4), B = new Uint8ClampedArray(W * H * 4);
        const jobs = [];
        for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
            jobs.push([dec.early.searchid, A, tx, ty]);
            jobs.push([dec.late.searchid, B, tx, ty]);
        }
        let done = 0;
        await pool(jobs.map(([sid, dst, tx, ty]) => async () => {
            const d = await greyTile(sid, z, tx, ty);
            const ox = (tx - x0) * 256, oy = (ty - y0) * 256;
            for (let r = 0; r < 256; r++) dst.set(d.subarray(r * 1024, r * 1024 + 1024), ((oy + r) * W + ox) * 4);
            done++;
            if (opts.onProgress) opts.onProgress(done, jobs.length);
        }), 8);
        if (done < jobs.length) throw new Error((jobs.length - done) + ' of ' + jobs.length + ' picture tiles did not load');
        const c = document.createElement('canvas'); c.width = W + 1; c.height = H;   // one spare column: MapLibre 5.1 draws a square 512 or 1024 image black
        const g = c.getContext('2d');
        const out = g.createImageData(W, H);
        const o = out.data;
        const v = (d, i) => d[i] / 255 * 1.2 - 0.2;
        let lost = 0, gained = 0, hidden = 0, inside = 0;
        for (let py = 0; py < H; py++) {
            const lat = yToLat(y0 + (py + 0.5) / 256, z);
            const pxKm2 = Math.pow(156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z) / 1000, 2);
            const inLat = lat >= b[1] && lat <= b[3];
            for (let px = 0; px < W; px++) {
                const i = (py * W + px) * 4;
                const lon = xToLon(x0 + (px + 0.5) / 256, z);
                const inWin = inLat && lon >= b[0] && lon <= b[2];
                if (inWin) inside += pxKm2;
                if (A[i + 3] < 128 || B[i + 3] < 128) { if (inWin) hidden += pxKm2; continue; }
                const a = v(A, i), bb = v(B, i);
                if (a >= GREEN && bb < BARE) { o[i] = 214; o[i + 1] = 51; o[i + 2] = 108; o[i + 3] = 225; if (inWin) lost += pxKm2; }
                else if (a < BARE && bb >= GREEN) { o[i] = 43; o[i + 1] = 138; o[i + 2] = 62; o[i + 3] = 225; if (inWin) gained += pxKm2; }
            }
        }
        /** Lost and regrown green within km of a point, in km². */
        const near = (lon, lat, rad) => {
            const X = (lonToX(lon, z) - x0) * 256, Y = (latToY(lat, z) - y0) * 256, m = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z) / 1000, R = rad / m, r = { lost: 0, gained: 0 };
            for (let py = Math.max(0, Math.floor(Y - R)); py < Math.min(H, Y + R); py++) for (let px = Math.max(0, Math.floor(X - R)); px < Math.min(W, X + R); px++) {
                if ((px - X) ** 2 + (py - Y) ** 2 > R * R) continue; const i = (py * W + px) * 4;
                if (o[i + 3]) r[o[i] > 128 ? 'lost' : 'gained'] += m * m;
            }
            return r;
        };
        g.putImageData(out, 0, 0);
        const w = xToLon(x0, z), e = xToLon(x1 + 1 + 1 / 256, z), n = yToLat(y0, z), s = yToLat(y1 + 1, z);
        return { ok: true, near, lostKm2: round1(lost), gainedKm2: round1(gained), hiddenPct: inside ? Math.round(100 * hidden / inside) : 0,
            url: c.toDataURL('image/png'), coordinates: [[w, n], [e, n], [e, s], [w, s]], window: { bbox: b, km: win.km, areaKm2: win.areaKm2, placeKm: win.placeKm, capped: win.capped },
            early: dec.early, late: dec.late, pixelMetres: Math.round(156543.03392 * Math.cos(center[1] * Math.PI / 180) / Math.pow(2, z)),
            method: 'Each decade picture is the per-pixel median NDVI of up to 8 of its clearest Landsat passes. Lost: NDVI ' + GREEN + ' or more in ' + dec.early.from + '–' + dec.early.to + ' and under ' + BARE + ' in ' + dec.late.from + '–' + dec.late.to + '; gained, the reverse. Ground between the two cuts is left out, so small swings do not count.',
            computedAt: new Date().toISOString() };
    });

    // ---------- any two pictures, counted spot by spot ----------

    const CLASS = { green: 1, thin: 2, hard: 3, water: 4 };

    // One picture as three numbers a spot: how green, how wet, and whether most passes saw it clearly.
    const reading = (searchid, center, items) => once('rd:' + searchid + ':' + keyOf(center), async () => {
        // same spot size either way; the heavier ten-summer pictures come in smaller tiles
        // the zoom is the same for every square width, so the spot size never changes; a 30 km square is
        // up to 9 tiles a picture at mid latitudes and more towards the poles, where tiles are narrower
        const win = windowFor(center, NUM_KM), z = items > 5 ? 11 : 10, S = items > 5 ? 256 : 512, b = win.bbox;
        const x0 = Math.floor(lonToX(b[0], z)), x1 = Math.floor(lonToX(b[2], z)), y0 = Math.floor(latToY(b[3], z)), y1 = Math.floor(latToY(b[1], z));
        const W = (x1 - x0 + 1) * S, d = new Uint8ClampedArray(W * (y1 - y0 + 1) * S * 4);
        const q = new URLSearchParams({ collection: 'landsat-c2-l2', nodata: '0', pixel_selection: 'median', exitwhenfull: 'false', skipcovered: 'false', items_limit: String(items),
            expression: [NDVI, MNDWI, 'where(' + CLEAR.replace(/^\(|\)$/g, '') + ',1,0)'].join(';'), asset_as_band: 'true', format: 'png' });
        ['-0.2,1', '-1,1', '0,1'].forEach(r => q.append('rescale', r));
        const one = async (x, y, left) => {
            try {
                const r = await fetch(DATA + '/mosaic/' + searchid + '/tiles/WebMercatorQuad/' + z + '/' + x + '/' + y + (S === 512 ? '@2x?' : '@1x?') + q.toString(), { signal: AbortSignal.timeout(60000) });
                if (r.status === 204) return;              // no pass covers this tile: stays unseen
                if (!r.ok) throw new Error('tile ' + r.status);
                const c = document.createElement('canvas'); c.width = c.height = S;
                const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(await createImageBitmap(await r.blob()), 0, 0);
                const t = g.getImageData(0, 0, S, S).data;
                for (let r2 = 0; r2 < S; r2++) d.set(t.subarray(r2 * S * 4, (r2 + 1) * S * 4), (((y - y0) * S + r2) * W + (x - x0) * S) * 4);
            } catch (e) { if (left) { await new Promise(z2 => setTimeout(z2, 1200)); return one(x, y, left - 1); } throw e; }
        };
        const jobs = []; for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push(one(x, y, 2));
        await Promise.all(jobs);
        let n = 0, t = 0;
        for (let py = 0; py < d.length / 4 / W; py += 4) for (let px = 0; px < W; px += 4) { const lon = xToLon(x0 + px / S, z), lat = yToLat(y0 + py / S, z); if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue; t++; if (d[(py * W + px) * 4 + 3] > 127) n++; }
        return { filled: t ? n / t : 0, d, W, H: (y1 - y0 + 1) * S, S, z, x0, x1, y0, y1, win };
    });

    /**
     * changeBetween(center, a, b) — a, b: { pic, items }, pic from yearPic, monthPic or decades — the same spots counted in both pictures.
     * Every spot seen clearly in both is thick green (NDVI ≥ 0.5), thin or dry plants (0.25–0.5), no plants
     * (under 0.25) or water. Lost: thick green that left that group and fell by 0.15 or more; gained, the reverse.
     */
    const changeBetween = (center, a, b) => once('cb:' + a.pic.searchid + ':' + b.pic.searchid + ':' + keyOf(center), async () => {
        const [A, B] = await Promise.all([a, b].map(async (s) => {
            const full = await s.pic.whole().then(id => reading(id, center, s.items)).catch(() => null);
            return full && full.filled >= 0.6 ? full : reading(s.pic.searchid, center, s.items);   // no pass holds the whole square
        }));
        const { W, H, S, z, x0, y0, win } = A, bb = win.bbox;
        const c = document.createElement('canvas'); c.width = W + 1; c.height = H;   // one spare column: MapLibre 5.1 draws a square 512 or 1024 image black
        const g = c.getContext('2d'), out = g.createImageData(W, H), o = out.data;
        const nd = (d, i) => d[i] / 255 * 1.2 - 0.2;
        const cls = (d, i) => { const v = nd(d, i); return d[i + 1] / 255 * 2 - 1 > 0.1 && v < 0.3 ? 4 : v >= GREEN ? 1 : v >= 0.25 ? 2 : 3; };
        const zero = () => ({ 1: 0, 2: 0, 3: 0, 4: 0 }), was = zero(), now = zero(), to = zero(), from = zero();
        let lost = 0, gained = 0, seen = 0, all = 0, land = 0, landA = 0, landB = 0;
        const code = new Uint8Array(W * H);   // each spot: group before × 8 + group after, 64 lost its green, 128 turned green
        for (let py = 0; py < H; py++) {
            const lat = yToLat(y0 + (py + 0.5) / S, z); if (lat < bb[1] || lat > bb[3]) continue;
            const k = Math.pow(156543.03392 * 256 / S * Math.cos(lat * Math.PI / 180) / Math.pow(2, z) / 1000, 2);
            for (let px = 0; px < W; px++) {
                const lon = xToLon(x0 + (px + 0.5) / S, z); if (lon < bb[0] || lon > bb[2]) continue;
                const i = (py * W + px) * 4; all += k;
                if (A.d[i + 3] < 128 || B.d[i + 3] < 128 || A.d[i + 2] < 128 || B.d[i + 2] < 128) continue;
                const p = cls(A.d, i), q = cls(B.d, i), dv = nd(B.d, i) - nd(A.d, i);
                seen += k; was[p] += k; now[q] += k; code[i >> 2] = p << 3 | q;
                if (p !== 4 && q !== 4) { land += k; if (p === 1) landA += k; if (q === 1) landB += k; }
                if (p === 1 && q !== 1 && dv <= -0.15) { lost += k; to[q] += k; code[i >> 2] |= 64; o[i] = 255; o[i + 1] = 196; o[i + 2] = 0; o[i + 3] = 235; }
                else if (q === 1 && p !== 1 && dv >= 0.15) { gained += k; from[p] += k; code[i >> 2] |= 128; o[i] = 0; o[i + 1] = 200; o[i + 2] = 215; o[i + 3] = 235; }
            }
        }
        if (!all || seen / all < 0.4) return { ok: false, why: 'cloud', hiddenPct: all ? Math.round(100 - 100 * seen / all) : 100, bbox: bb };
        g.putImageData(out, 0, 0);
        const w = xToLon(x0, z), e = xToLon(A.x1 + 1 + 1 / S, z), n = yToLat(y0, z), s = yToLat(A.y1 + 1, z);
        return { ok: true, was, now, lost, gained, to, from, seen, hiddenPct: Math.round(100 - 100 * seen / all), land,
            greenA: land ? 100 * landA / land : 0, greenB: land ? 100 * landB / land : 0, km: win.km, placeKm: win.placeKm, capped: win.capped, bbox: bb,
            spotM: Math.round(156543.03392 * 256 / S * Math.cos(center[1] * Math.PI / 180) / Math.pow(2, z) / 10) * 10,   // how wide one counted spot is, metres
            grid: { code, W, H, px: Math.pow(156543.03392 * 256 / S * Math.cos(center[1] * Math.PI / 180) / Math.pow(2, z) / 1000, 2), ll: (i) => [xToLon(x0 + (i % W + 0.5) / S, z), yToLat(y0 + (((i / W) | 0) + 0.5) / S, z)] },
            url: c.toDataURL('image/png'), coordinates: [[w, n], [e, n], [e, s], [w, s]] };
    });

    /** One 30 m spot, its plant score (NDVI) in every summer since 1984, from the clearest pass that saw it: [{ y, v }]. */
    const spotYears = (center, lon, lat) => once('spot:' + lon.toFixed(4) + ',' + lat.toFixed(4), async () => {
        const c = await choices(center), out = [];
        const read = async (s) => {
            const q = new URLSearchParams({ collection: 'landsat-c2-l2', item: s.id }); ['nir08', 'red', 'qa_pixel'].forEach(a => q.append('assets', a));
            const r = await fetch(DATA + '/item/point/' + lon.toFixed(5) + ',' + lat.toFixed(5) + '?' + q, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('point ' + r.status);
            const [n, d, f] = (await r.json()).values; return n > 0 && d > 0 && [21824, 21952, 5440, 5504].includes(f) ? (n - d) / (n + d - 2 * 0.2 / 0.0000275) : null;
        };
        await pool(c.years.map(y => async () => {
            const l = c.by.get(y).slice().sort((a, b) => (a.striped - b.striped) || a.cloud - b.cloud);
            for (const s of l.slice(0, 3)) { const v = await read(s).catch(() => null); if (v != null) { out.push({ y, v: Math.max(-0.2, Math.min(1, v)) }); return; } }
        }), 10);
        return out.sort((a, b) => a.y - b.y);
    });

    /** Rain (mm) and the average daily high (°C) in the compared months of one year: ERA5 through Open-Meteo. */
    const weather = (center, y, nasa) => nasa ? nasaWeather(center, y) : eraWeather(center, y).catch(e => /not over/.test(e.message) ? Promise.reject(e) : nasaWeather(center, y));
    // second choice, coarser (about 50 km): NASA POWER
    const nasaWeather = (center, y) => once('nx:' + keyOf(center) + ':' + y, async () => {
        const c = await choices(center), iv = intervals(c.sea, y)[0].map(t => t.slice(0, 10)), d = (t) => t.replace(/-/g, '');
        const r = await fetch('https://power.larc.nasa.gov/api/temporal/daily/point?parameters=PRECTOTCORR,T2M_MAX&community=AG&longitude=' + center[0].toFixed(2) + '&latitude=' + center[1].toFixed(2) + '&start=' + d(iv[0]) + '&end=' + d(iv[1]) + '&format=JSON', { signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error('weather ' + r.status);
        const j = (await r.json()).properties.parameter, ok = (o) => Object.values(o).filter(v => v > -900), p = ok(j.PRECTOTCORR), t = ok(j.T2M_MAX), n = Object.keys(j.T2M_MAX).length;
        if (p.length < n * 0.95 || t.length < n * 0.95) throw new Error('weather gaps');
        const sum = (a) => a.reduce((x, v) => x + v, 0);
        return { rain: sum(p), high: sum(t) / t.length, months: MONTHS[+iv[0].slice(5, 7) - 1] + ' to ' + MONTHS[+iv[1].slice(5, 7) - 1], src: 'nasa' };
    });
    const eraWeather = (center, y) => once('wx:' + keyOf(center) + ':' + y, async () => {
        const c = await choices(center), iv = intervals(c.sea, y)[0].map(t => t.slice(0, 10));
        const lastDay = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10); if (iv[1] > lastDay) throw new Error('season not over');
        const url = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + center[1].toFixed(2) + '&longitude=' + center[0].toFixed(2) + '&start_date=' + iv[0] + '&end_date=' + iv[1] + '&daily=precipitation_sum,temperature_2m_max&timezone=UTC', get = () => fetch(url, { signal: AbortSignal.timeout(20000) });
        let r = await get().catch(() => null);
        if (!r || !r.ok) { await new Promise(z => setTimeout(z, 3000)); r = await get(); }
        if (!r.ok) throw new Error('weather ' + r.status);
        const d = (await r.json()).daily, ok = (a) => a.filter(v => v != null), p = ok(d.precipitation_sum), t = ok(d.temperature_2m_max);
        if (p.length < d.time.length * 0.95 || t.length < d.time.length * 0.95) throw new Error('weather gaps');
        const sum = (a) => a.reduce((x, v) => x + v, 0);
        return { rain: sum(p), high: sum(t) / t.length, months: MONTHS[+iv[0].slice(5, 7) - 1] + ' to ' + MONTHS[+iv[1].slice(5, 7) - 1] };
    });

    // ---------- land cover, first and last year ----------

    const IO = { 1: 'Water', 2: 'Trees', 4: 'Flooded plants', 5: 'Crops', 7: 'Buildings and roads', 8: 'Bare ground', 9: 'Snow and ice', 11: 'Grass and shrubs' };

    const landCover = (center, km = WIN_KM) => once('lc2:' + keyOf(center) + (km === WIN_KM ? '' : ':' + km), async () => {
        const k = 'lc2:' + keyOf(center) + (km === WIN_KM ? '' : ':' + km);
        const hit = stored(k);
        if (hit) return hit;
        const win = windowFor(center, km);
        const d = await postJSON(STAC, { collections: ['io-lulc-annual-v02'], intersects: { type: 'Point', coordinates: center }, limit: 20,
            fields: { include: ['id', 'properties.start_datetime'], exclude: ['assets', 'links', 'geometry'] } });
        // Near a zone edge two map sheets overlap (30U and 31U over London), and one of
        // them can be empty here. Both years must come from the same sheet.
        const zone = Math.floor((center[0] + 180) / 6) + 1;
        const all = (d.features || []).map(f => ({ id: f.id, sheet: String(f.id).split('-')[0], year: +String(f.properties.start_datetime || '').slice(0, 4) })).filter(x => x.year);
        const own = all.find(x => parseInt(x.sheet, 10) === zone) || all[0];
        const items = all.filter(x => own && x.sheet === own.sheet).sort((a, b) => a.year - b.year);
        if (items.length < 2) throw new Error('no yearly land-cover maps here');
        const read = async (it) => {
            const q = new URLSearchParams({ collection: 'io-lulc-annual-v02', item: it.id, assets: 'data', categorical: 'true', max_size: '1024' });
            const j = await postJSON(DATA + '/item/statistics?' + q.toString(), win.feature, 60000);
            const st = Object.values((j.properties || {}).statistics || {})[0];
            const [counts, classes] = st.histogram;
            const valid = counts.reduce((a, c, i) => a + (IO[classes[i]] ? c : 0), 0);
            if (!valid) throw new Error('the ' + it.year + ' land-cover map is empty here');   // empty is not "nothing built"
            const out = {};
            classes.forEach((c, i) => { if (IO[c]) out[c] = valid ? win.areaKm2 * counts[i] / valid : 0; });
            return out;
        };
        const a = items[0], b = items[items.length - 1];
        const [A, B] = await Promise.all([read(a), read(b)]);
        const rows = Object.keys(IO).map(c => ({ cls: +c, name: IO[c], a: round1(A[c] || 0), b: round1(B[c] || 0) }))
            .map(r => Object.assign(r, { d: round1(r.b - r.a) })).filter(r => r.a || r.b);
        const res = { ok: true, from: a.year, to: b.year, rows, window: { km: win.km, areaKm2: win.areaKm2 },
            source: 'Impact Observatory / Esri 10 m annual land use and land cover (v2), via ' + SOURCE,
            caveat: 'Each yearly map is a model trained on Sentinel-2 and gets some pixels wrong; a change of a few tenths of a km² can be the model, not the ground.' };
        store(k, res);
        return res;
    });

    // ---------- ground heat under plants and under hard ground ----------

    const heatTrees = (center) => once('heat2:' + keyOf(center), async () => {
        const k = 'heat2:' + keyOf(center);
        const hit = stored(k);
        if (hit) return hit;
        const sea = await seasonFor(center);
        const win = windowFor(center);
        const y1 = thisYear();
        const d = await postJSON(STAC, { collections: ['landsat-c2-l2'], intersects: { type: 'Point', coordinates: center },
            datetime: (y1 - 4) + '-01-01T00:00:00Z/' + new Date().toISOString().slice(0, 10) + 'T23:59:59Z',
            query: { 'eo:cloud_cover': { lt: 30 }, platform: { in: ['landsat-8', 'landsat-9'] } }, sortby: [{ field: 'properties.datetime', direction: 'desc' }], limit: 100,
            fields: { include: ['id', 'properties.datetime', 'properties.platform', 'properties.eo:cloud_cover'], exclude: ['assets', 'links', 'geometry'] } });
        const list = (d.features || []).map(f => ({ id: f.id, date: f.properties.datetime.slice(0, 10), platform: f.properties.platform, cloud: f.properties['eo:cloud_cover'] }));
        // clear passes of the warm (or clear) months first, then the clearest pass of any month
        // inside the tropics the clear months can be the cool ones, so the hot months before the rains are asked for first
        const lat = center[1], warm = lat > 8 && lat < 23.5 ? [3, 4, 5] : lat < -8 && lat > -23.5 ? [9, 10, 11] : sea.months ? sea.months.slice(0, 3) : null;
        const first = list.filter(s => (!warm || warm.includes(+s.date.slice(5, 7))) && s.cloud < 15).slice(0, 5), then = list.filter(s => !first.includes(s)).sort((a, b) => a.cloud - b.cloud).slice(0, 7);
        const read = async (s) => {
            const lst = (cond) => 'where(' + CLEAR_LAND_89 + ' & (' + cond + '), ' + LST_C + ', -99)';
            const [g, bare, all, sky] = await Promise.all([
                histogram(s.id, lst(NDVI + '>=' + GREEN), win, [-10, 80], 180),
                histogram(s.id, lst(NDVI + '<0.2'), win, [-10, 80], 180),
                histogram(s.id, lst(NDVI + '>-2'), win, [-10, 80], 180),
                histogram(s.id, 'where(' + CLEAR + ', 1, -99)', win, [0, 2], 2),
            ]);
            // most of the square must be clear; how much of it is sea does not matter
            if (!all.total || sky.valid / sky.total < 0.6 || all.valid < 3000) return null;
            const gC = g.valid < 200 ? null : histMean(g), bC = bare.valid < 200 ? null : histMean(bare), r1 = (v) => v == null ? null : round1(v);
            const lo = Math.floor(histPct(all, 0.02)), hi = Math.ceil(histPct(all, 0.98));
            const dn = (c) => Math.round((c + 124.15) / 0.00341802);
            const res = { ok: true, id: s.id, date: s.date, platform: s.platform, greenC: r1(gC), bareC: r1(bC), diff: gC == null || bC == null ? null : round1(bC - gC),
                greenShare: Math.round(100 * g.valid / all.valid), bareShare: Math.round(100 * bare.valid / all.valid), range: [lo, hi],
                tiles: DATA + '/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.png?' + new URLSearchParams({ collection: 'landsat-c2-l2', item: s.id, assets: 'lwir11', rescale: dn(lo) + ',' + dn(hi), colormap_name: 'inferno', nodata: '0' }).toString(),
                window: { km: win.km },
                method: 'Landsat ' + s.platform.split('-')[1] + ' surface temperature (band 10, Collection 2 Level-2) on ' + s.date + ', clear land pixels only, in the ' + win.km + ' km square. Dense plants: NDVI ' + GREEN + ' or more; hard and bare ground: NDVI under 0.2. Ground temperature is the surface the satellite sees (roofs, roads, canopy), not the air.',
                source: 'USGS Landsat Collection 2 Level-2 via ' + SOURCE };
            return res;
        };
        const all = first.concat(then);
        for (let i = 0; i < all.length; i += 2) {
            const got = (await Promise.all(all.slice(i, i + 2).map(s => read(s).catch(e => { console.warn('[PlaceChange] heat ' + s.id + ':', e.message); return null; })))).find(Boolean);
            if (got) { store(k, got); return got; }
        }
        throw new Error('No clear picture from the heat sensor was found here in the last four years.');
    });

    /**
     * How hot the ground was in each named part of a town, in the same picture
     * heatTrees drew: the mean over clear land within 600 m of the name, and
     * how much of that land was thick plants. spots: [{ name, lon, lat }].
     */
    const heatPlaces = (center, heat, spots) => once('hp:' + keyOf(center) + heat.id, async () => {
        const R = 0.6, ring = (p) => Array.from({ length: 17 }, (_, i) => { const a = (i % 16) / 8 * Math.PI; return [p.lon + R / (111.32 * Math.cos(p.lat * Math.PI / 180)) * Math.cos(a), p.lat + R / 110.574 * Math.sin(a)]; });
        const M = '(' + CLEAR_LAND_89 + ' & (lwir11>0))', url = statsUrl(heat.id, 'where(' + M + ', ' + LST_C + ', 0);where(' + M + ' & (' + NDVI + '>=' + GREEN + '), 1, 0);where(' + M + ', 1, 0)', { max_size: '256' });
        const parts = []; for (let i = 0; i < spots.length; i += 6) parts.push(spots.slice(i, i + 6));
        const got = await Promise.all(parts.map(async (l) => {
            try {
                const j = await postJSON(url, { type: 'FeatureCollection', features: l.map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring(p)] } })) }, 60000);
                return (j.features || []).map((f, i) => { const s = Object.values((f.properties || {}).statistics || {}); return s.length === 3 && s[2].mean >= 0.5 ? Object.assign({}, l[i], { c: round1(s[0].mean / s[2].mean), green: Math.round(100 * s[1].mean / s[2].mean) }) : null; });
            } catch (e) { console.warn('[PlaceChange] heat by name:', e.message); return []; }
        }));
        const list = got.flat().filter(Boolean).sort((a, b) => b.c - a.c);
        if (list.length < 2) throw new Error('too few named places could be read');
        return list;
    });

    /** What is already computed for a place, without starting anything. */
    const peek = (center) => {
        const k = keyOf(center);
        return { green: stored('green:' + k), landCover: stored('lc2:' + k), heat: stored('heat2:' + k) };
    };

    return { changeBetween, spotYears, weather, NUM_KM, WIN_KM, MAX_KM, setExtent, choices, yearPic, monthPic, greenSeries, decades, mosaicTiles, mosaicFast, gapFill, lastingChange, landCover, heatTrees, heatPlaces, peek, season, seasonFor, windowFor, GREEN, BARE };
})();

window.PlaceChange = PlaceChange;
