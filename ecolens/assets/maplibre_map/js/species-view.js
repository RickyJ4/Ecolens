/* ============================================================
   EcoEyes species view — where one species travels through the year,
   and how its records here have changed.

   - The map: every GBIF record of the species in one calendar month,
     all years since 2000, drawn by GBIF's own map service (adhoc tiles,
     filtered by month). Step through the months, or play them: a
     migrating bird moves across the map; a resident one stays put.
     Observed · records.
   - When it is here: the species' records in the ~25 km box around the
     place, per calendar month, as a share of all records of its class
     (birds, mammals…) that month, so busy birding months do not inflate it.
   - Over the years: the same share per year since 2001. A record is a
     sighting someone uploaded, not a count of animals: a change can be
     watchers' habits as well as the species. Said every time.
   ============================================================ */

const SpeciesView = (() => {
    'use strict';

    const GBIF = 'https://api.gbif.org/v1';
    const TILES = 'https://api.gbif.org/v2/map/occurrence/adhoc/{z}/{x}/{y}@1x.png';
    const BOX = 0.25;                       // the wildlife lens' box around the place
    const FROM = 2000;
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const CLASS_WORDS = { Aves: 'bird', Mammalia: 'mammal', Reptilia: 'reptile', Amphibia: 'amphibian', Insecta: 'insect', Actinopterygii: 'fish', Magnoliopsida: 'plant', Liliopsida: 'plant', Pinopsida: 'plant' };

    let map = null, sp = null, month = 0, playing = null, camera = null, local = null, onClose = null, token = 0;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const getJSON = async (url, ms = 20000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
    const el = (id) => document.getElementById(id);
    const thisYear = new Date().getUTCFullYear();

    const tileUrl = (m) => TILES + '?taxonKey=' + sp.key + '&month=' + (m + 1) + '&year=' + FROM + ',' + thisYear +
        '&basisOfRecord=HUMAN_OBSERVATION&basisOfRecord=MACHINE_OBSERVATION&style=scaled.circles&mode=GEO_CENTROID&srs=EPSG:3857';

    // ---------- the records here ----------

    const facet = (d, f) => {
        const out = {};
        (((d.facets || []).find(x => x.field === f) || {}).counts || []).forEach(c => { out[c.name] = c.count; });
        return out;
    };
    const readLocal = async (center) => {
        const [lon, lat] = center;
        const box = '&decimalLatitude=' + (lat - BOX).toFixed(3) + ',' + (lat + BOX).toFixed(3) + '&decimalLongitude=' + (lon - BOX).toFixed(3) + ',' + (lon + BOX).toFixed(3) + '&hasCoordinate=true&hasGeospatialIssue=false';
        const yrs = '&year=' + (FROM + 1) + ',' + (thisYear - 1);
        const cls = sp.classKey ? '&classKey=' + sp.classKey : '';
        const q = (who, f, extra) => getJSON(GBIF + '/occurrence/search?limit=0' + who + box + (extra || '') + '&facet=' + f + '&facetLimit=40');
        const [sm, cm, sy, cy] = await Promise.all([
            q('&taxonKey=' + sp.key, 'month', yrs), cls ? q(cls, 'month', yrs) : null,
            q('&taxonKey=' + sp.key, 'year', yrs), cls ? q(cls, 'year', yrs) : null]);
        const spM = facet(sm, 'MONTH'), clM = cm ? facet(cm, 'MONTH') : null;
        const spY = facet(sy, 'YEAR'), clY = cy ? facet(cy, 'YEAR') : null;
        const months = MONTHS.map((_, i) => { const n = spM[i + 1] || 0, all = clM ? clM[i + 1] || 0 : null; return { n, all, share: all ? n / all : null }; });
        const years = [];
        for (let y = FROM + 1; y <= thisYear - 1; y++) { const n = spY[y] || 0, all = clY ? clY[y] || 0 : null; years.push({ y, n, all, share: all && all >= 200 ? n / all : null }); }
        return { total: sm.count || 0, months, years, classWord: CLASS_WORDS[sp.cls] || 'record', boxKm: Math.round(BOX * 111) };
    };

    // "most in Aug–Sep, few in Dec–Feb", from the monthly shares
    const seasonWords = (months) => {
        const v = months.map(m => m.share != null ? m.share : m.n);
        const max = Math.max(...v);
        if (!max) return null;
        const hi = v.map((x, i) => x >= max * 0.6 ? i : -1).filter(i => i >= 0);
        const lo = v.map((x, i) => x <= max * 0.15 ? i : -1).filter(i => i >= 0);
        const runs = (idx) => {
            const set = new Set(idx), out = [];
            for (let i = 0; i < 12; i++) {
                if (!set.has(i) || set.has((i + 11) % 12) && idx.length < 12) continue;
                let j = i; while (set.has((j + 1) % 12) && (j + 1) % 12 !== i) j = (j + 1) % 12;
                out.push(i === j ? MONTHS[i].slice(0, 3) : MONTHS[i].slice(0, 3) + '–' + MONTHS[j].slice(0, 3));
            }
            return out.join(', ');
        };
        if (lo.length === 0 && hi.length >= 8) return 'seen here all year';
        return 'most in ' + runs(hi) + (lo.length ? '; few or none in ' + runs(lo) : '');
    };

    // ---------- drawing ----------

    const firstSymbol = () => { const l = (map.getStyle().layers || []).find(x => x.type === 'symbol'); return l && l.id; };
    const addLayers = () => {
        if (!map.getSource('sv-month')) map.addSource('sv-month', { type: 'raster', tiles: [tileUrl(month)], tileSize: 512, maxzoom: 8, attribution: 'Species records: GBIF.org' });
        if (!map.getLayer('sv-month')) map.addLayer({ id: 'sv-month', type: 'raster', source: 'sv-month', paint: { 'raster-opacity': 0.95, 'raster-fade-duration': 250 } }, firstSymbol());
        if (!map.getSource('sv-place')) map.addSource('sv-place', { type: 'geojson', data: { type: 'Feature', properties: { name: sp.placeName }, geometry: { type: 'Point', coordinates: sp.center } } });
        if (!map.getLayer('sv-place')) map.addLayer({ id: 'sv-place', type: 'circle', source: 'sv-place', paint: { 'circle-radius': 7, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#1F5B34', 'circle-stroke-width': 3 } });
        if (!map.getLayer('sv-place-label')) map.addLayer({ id: 'sv-place-label', type: 'symbol', source: 'sv-place',
            layout: { 'text-field': ['get', 'name'], 'text-size': 12, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 1.2], 'text-anchor': 'top' },
            paint: { 'text-color': '#1F5B34', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } });
    };
    // While open, only the basemap and the species show: fire dots are orange too,
    // and at world zoom every other layer crowds the circles. Put back on close.
    let hiddenByUs = [];
    const quiet = () => {
        hiddenByUs = [];
        const isBase = window.Basemap && window.Basemap.isBase ? window.Basemap.isBase : (l) => l.source === 'openmaptiles';
        (map.getStyle().layers || []).forEach(l => {
            if (isBase(l) || /^sv-/.test(l.id)) return;
            if (map.getLayoutProperty(l.id, 'visibility') === 'none') return;
            try { map.setLayoutProperty(l.id, 'visibility', 'none'); hiddenByUs.push(l.id); } catch (e) { /* layer gone */ }
        });
    };
    const unquiet = () => {
        hiddenByUs.forEach(id => { try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); } catch (e) { /* layer gone */ } });
        hiddenByUs = [];
    };
    const removeLayers = () => {
        if (!map) return;
        unquiet();
        ['sv-place-label', 'sv-place', 'sv-month'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        ['sv-place', 'sv-month'].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
    };
    const prefetch = (m) => {
        // warm the next month's tiles in the view so playing does not stall
        try {
            const z = Math.max(0, Math.min(8, Math.floor(map.getZoom() + 0.5) - 1)), b = map.getBounds(), n = 2 ** z;
            const tx = (lon) => Math.floor((lon + 180) / 360 * n), ty = (lat) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
            const x0 = tx(b.getWest()), x1 = tx(b.getEast()), y0 = Math.max(0, ty(Math.min(85, b.getNorth()))), y1 = Math.min(n - 1, ty(Math.max(-85, b.getSouth())));
            let k = 0;
            for (let x = x0; x <= x1 && k < 16; x++) for (let y = y0; y <= y1 && k < 16; y++, k++) {
                const img = new Image(); img.crossOrigin = 'anonymous';
                img.src = tileUrl(m).replace('{z}', z).replace('{x}', ((x % n) + n) % n).replace('{y}', y);
            }
        } catch (e) { /* only a warm-up */ }
    };
    const setMonth = (m) => {
        month = (m + 12) % 12;
        const s = map && map.getSource('sv-month');
        if (s && s.setTiles) s.setTiles([tileUrl(month)]);
        prefetch((month + 1) % 12);
        render();
    };

    // ---------- the card and the month bar ----------

    const bars = (months) => {
        const v = months.map(m => m.share != null ? m.share : m.n), max = Math.max(...v, 1e-9);
        return '<div class="sv-bars" role="img" aria-label="Records here by month">' + months.map((m, i) =>
            '<button type="button" class="sv-bar' + (i === month ? ' on' : '') + '" data-sv-month="' + i + '" title="' + MONTHS[i] + ': ' + m.n.toLocaleString('en-GB') + ' records here">' +
            '<i style="height:' + Math.max(2, Math.round(100 * v[i] / max)) + '%"></i><span>' + MONTHS[i][0] + '</span></button>').join('') + '</div>';
    };
    const spark = (years) => {
        const pts = years.filter(y => y.share != null);
        if (pts.length < 8) return '';
        const W = 260, H = 54, x0 = pts[0].y, x1 = pts[pts.length - 1].y, max = Math.max(...pts.map(p => p.share)) || 1;
        const X = (y) => 4 + (W - 8) * (y - x0) / Math.max(1, x1 - x0), Y = (s) => H - 6 - (H - 14) * s / max;
        const path = pts.map((p, i) => (i ? 'L' : 'M') + X(p.y).toFixed(1) + ' ' + Y(p.share).toFixed(1)).join(' ');
        return '<svg class="sv-spark" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Share of records by year"><path d="' + path + '" fill="none" stroke="#1F5B34" stroke-width="1.8"/>' +
            pts.map(p => '<circle cx="' + X(p.y).toFixed(1) + '" cy="' + Y(p.share).toFixed(1) + '" r="1.8" fill="#1F5B34"/>').join('') +
            '<text x="4" y="' + (H - 0) + '" font-size="9" fill="#5C677D">' + x0 + '</text><text x="' + (W - 4) + '" y="' + H + '" font-size="9" fill="#5C677D" text-anchor="end">' + x1 + '</text></svg>';
    };
    const trendWords = (years, word) => {
        const span = (a, b) => { const s = years.filter(y => y.y >= a && y.y <= b && y.share != null); if (s.length < 3) return null; const n = s.reduce((t, y) => t + y.n, 0), all = s.reduce((t, y) => t + y.all, 0); return all ? n / all : null; };
        const early = span(FROM + 1, FROM + 10), late = span(thisYear - 5, thisYear - 1);
        if (early == null || late == null) return null;
        const pct = (v) => v >= 0.01 ? (Math.round(v * 1000) / 10) + '%' : (Math.round(v * 10000) / 100) + '%';
        const r = late / Math.max(early, 1e-9);
        const how = r > 1.5 ? 'a larger share of ' + word + ' records here now' : r < 0.67 ? 'a smaller share of ' + word + ' records here now' : 'about the same share of ' + word + ' records here';
        return { text: pct(early) + ' of ' + word + ' records here in ' + (FROM + 1) + '–' + (FROM + 10) + ', ' + pct(late) + ' in ' + (thisYear - 5) + '–' + (thisYear - 1) + ': ' + how + '.', r };
    };

    const render = () => {
        if (!sp) return;
        let card = el('sv-card');
        if (!card) { card = document.createElement('div'); card.id = 'sv-card'; document.body.appendChild(card); }
        const L = local && !local.pending && !local.error ? local : null;
        const sw = L ? seasonWords(L.months) : null;
        const tr = L ? trendWords(L.years, L.classWord) : null;
        card.innerHTML =
            '<div class="sv-top"><b>Where it travels</b><button type="button" class="sv-x" data-sv-close aria-label="Close">×</button></div>' +
            '<div class="sv-name">' + esc(sp.name) + (sp.sci && sp.sci !== sp.name ? ' <em>' + esc(sp.sci) + '</em>' : '') + (sp.code ? ' <i class="u-iucn u-iucn-' + esc(sp.code) + '">' + esc(sp.category || sp.code) + '</i>' : '') + '</div>' +
            '<p class="sv-see">The orange circles are every record of it in <b>' + MONTHS[month] + '</b>, all years since ' + FROM + ', uploaded to GBIF by birdwatchers, scientists and camera traps. Bigger, darker circles: more records in that spot. Play the months: if it migrates, the circles move.</p>' +
            '<div class="sv-key"><span><i class="sv-dot s1"></i>a few records</span><span><i class="sv-dot s2"></i>many</span><span><i class="sv-ring"></i>' + esc(sp.placeName) + '</span></div>' +
            '<h4>When it is here, ' + esc(sp.placeName) + '</h4>' +
            (!local || local.pending ? '<p class="sv-muted">Reading the records around ' + esc(sp.placeName) + '…</p>'
                : local.error ? '<p class="sv-muted">GBIF did not answer (' + esc(local.error) + ').</p>'
                : (L.total ? bars(L.months) + '<p class="sv-note">' + (sw ? esc(sw.charAt(0).toUpperCase() + sw.slice(1)) + '. ' : '') + L.total.toLocaleString('en-GB') + ' records within about ' + L.boxKm + ' km since ' + (FROM + 1) + '. Bars: its share of all ' + esc(L.classWord) + ' records that month, so busy months for watchers do not inflate it. Tap a month to map it.</p>'
                    : '<p class="sv-muted">No record of it within about ' + L.boxKm + ' km since ' + (FROM + 1) + '.</p>')) +
            (L && L.total ? '<h4>Over the years, here</h4>' + spark(L.years) +
                '<p class="sv-note">' + (tr ? esc(tr.text) + ' ' : '') + 'A record is a sighting someone uploaded, not a count of animals: a change can come from how people watch as well as from the ' + esc(L.classWord) + ' itself. Whether its numbers are falling is in its <a href="https://www.iucnredlist.org/search?query=' + encodeURIComponent(sp.sci || sp.name) + '" target="_blank" rel="noopener">Red List assessment</a>.</p>' : '') +
            '<p class="sv-src">GBIF occurrence records (human and machine observations) · <a href="https://www.gbif.org/species/' + esc(sp.key) + '" target="_blank" rel="noopener">species page</a></p>';
        card.querySelector('[data-sv-close]').addEventListener('click', () => close());
        card.querySelectorAll('[data-sv-month]').forEach(b => b.addEventListener('click', () => { stop(); setMonth(+b.dataset.svMonth); }));

        let bar = el('sv-bar');
        if (!bar) { bar = document.createElement('div'); bar.id = 'sv-bar'; document.body.appendChild(bar); }
        bar.innerHTML = '<button type="button" class="sv-play" data-sv-play aria-label="' + (playing ? 'Pause' : 'Play the months') + '">' + (playing ? '❚❚' : '▶') + '</button>' +
            '<div class="sv-months">' + MONTHS.map((m, i) => '<button type="button" class="sv-m' + (i === month ? ' on' : '') + '" data-sv-m="' + i + '">' + m.slice(0, 3) + '</button>').join('') + '</div>' +
            '<span class="sv-now">' + esc(sp.name) + ' in <b>' + MONTHS[month] + '</b></span>';
        bar.querySelector('[data-sv-play]').addEventListener('click', () => playing ? stop() : play());
        bar.querySelectorAll('[data-sv-m]').forEach(b => b.addEventListener('click', () => { stop(); setMonth(+b.dataset.svM); }));
        document.body.classList.add('species-on');
    };

    const play = () => {
        stop();
        playing = setInterval(() => setMonth(month + 1), 1700);
        render();
    };
    const stop = () => { if (playing) { clearInterval(playing); playing = null; render(); } };

    // ---------- public ----------

    /** open({ key, name, sci, code, category, cls, classKey }, { center, name }, onClose) */
    const open = async (species, place, closed) => {
        if (!map || !species || !species.key) return;
        if (sp) close(true);
        const tok = ++token;
        sp = Object.assign({}, species, { center: place.center, placeName: place.name });
        onClose = closed || null;
        month = new Date().getUTCMonth();
        local = { pending: true };
        camera = { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
        quiet();
        addLayers();
        render();
        const narrow = window.innerWidth < 760;
        const lat = Math.max(-25, Math.min(35, place.center[1]));
        const right = window.innerWidth > 1100 ? 440 : 0;
        map.easeTo({ center: [place.center[0], lat], zoom: narrow ? 1.2 : 2, pitch: 0, bearing: 0, duration: 1400, offset: narrow ? [0, -90] : [(340 - right) / 2, 0] });
        prefetch((month + 1) % 12);
        try { local = await readLocal(place.center); } catch (e) { local = { error: e.message }; }
        if (tok !== token) return;
        render();
    };
    const close = (quiet) => {
        token++;
        if (playing) { clearInterval(playing); playing = null; }
        removeLayers();
        ['sv-card', 'sv-bar'].forEach(id => { const n = el(id); if (n) n.remove(); });
        document.body.classList.remove('species-on');
        const cb = onClose;
        if (!quiet && camera && map) map.easeTo(Object.assign({ duration: 1200 }, camera));
        sp = null; local = null; camera = null; onClose = null;
        if (!quiet && cb) cb();
    };

    const init = (m) => { map = m; };
    return { init, open, close, isOpen: () => !!sp, current: () => sp && { key: sp.key, name: sp.name, month: MONTHS[month] } };
})();

window.SpeciesView = SpeciesView;
