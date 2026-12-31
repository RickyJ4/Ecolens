/* ============================================================
   EcoLens Explain — an event, a place or a country told in short
   chapters, each with its own map and the evidence behind it.

   Every chapter says three things: what the map shows, what it means
   for people (towns, farmers), and what the evidence cannot show. The
   third part is the critical-GIS half: who drew the map, what was
   counted, and who is missing from it.

   Evidence, all read live:
     Sentinel-2     true colour, false colour and shortwave bands; burnt
                    ground measured as dNBR; plants as NDVI (EOChange)
     Sentinel-1     radar before and after a flood, water that is new
     Landsat        false-colour pictures of the first and last decade,
                    lasting loss of green, ground heat (PlaceChange)
     ESA WorldCover what the burnt or flooded ground was used for
     GDACS, ECCC, NWS   what is happening now
     World Bank     people displaced by disasters each year (IDMC),
                    harvest per hectare, share of people in farming
   A number appears only when it has been read or counted; a source that
   does not answer is said to have not answered.
   ============================================================ */

const Explain = (() => {
    'use strict';

    let map = null;
    let story = null;      // { key, title, chapters, i, view, token }
    const hidden = new Set();

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const big = (n) => n >= 1e6 ? (Math.round(n / 1e5) / 10) + ' million' : num(n);
    const DAY = 864e5;
    const iso = (d) => new Date(d).toISOString().slice(0, 10);
    const day = (d) => { const t = new Date(d); return isNaN(t) ? '' : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }); };
    const dayYear = (d) => { const t = new Date(d); return isNaN(t) ? '' : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); };
    const km = (a, b) => window.EventRecord.km(a[1], a[0], b[1], b[0]);
    const rest = (t) => new Promise(z => setTimeout(z, t));
    // "too many questions" (429) is worth waiting out, twice
    const getJSON = async (u, ms = 25000) => { let r; for (const t of [3000, 7000, 0]) { r = await fetch(u, { signal: AbortSignal.timeout(ms) }); if (r.status !== 429 || !t) break; await rest(t); } if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
    // 73.4 km² → words a person can picture (a football pitch is about 0.7 hectare)
    const area = (k2) => k2 >= 1 ? num(k2) + ' km²' : k2 > 0 ? num(k2 * 100) + (Math.round(k2 * 100) === 1 ? ' hectare' : ' hectares') : 'none';
    const pitches = (k2) => k2 * 100 / 0.714;
    const memo = new Map();
    const once = (k, fn) => { if (!memo.has(k)) { const p = Promise.resolve().then(fn); memo.set(k, p); p.catch(() => memo.delete(k)); } return memo.get(k); };
    const within6 = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('slow')), 6000))]);   // a side fact never holds up a chapter
    const soft = (p) => Promise.resolve(p).catch((e) => ({ error: e && e.message || 'no answer' }));

    // ============================================================
    //  The map
    // ============================================================

    const LAYER = 'xp-scene';   // not "event-…": the event panel clears every layer with that name
    const clearMap = () => {
        if (!map) return;
        if (window.EOSwipe && window.EOSwipe.isActive()) window.EOSwipe.stop();
        if (window.EOLayers) window.EOLayers.hide(LAYER);
        for (let i = 1; i < 6; i++) window.EOLayers && window.EOLayers.hide(LAYER + i);
        ['xp-img', 'xp-shape', 'xp-shape-line', 'xp-shape-case', 'xp-lines', 'xp-pins', 'xp-pins-label'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        ['xp-img', 'xp-shape', 'xp-lines', 'xp-pins'].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
    };
    /** Named dots: [{ lon, lat, name, color, r }]. */
    const pins = (list) => {
        ['xp-pins', 'xp-pins-label'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        if (map.getSource('xp-pins')) map.removeSource('xp-pins');
        map.addSource('xp-pins', { type: 'geojson', data: { type: 'FeatureCollection', features: list.map(p => ({ type: 'Feature', properties: { name: p.name || '', color: p.color || '#1F5B34', r: p.r || 6, z: -(p.r || 6) }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) } });
        map.addLayer({ id: 'xp-pins', type: 'circle', source: 'xp-pins', layout: { 'circle-sort-key': ['get', 'r'] }, paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'color'], 'circle-opacity': 0.88, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
        map.addLayer({ id: 'xp-pins-label', type: 'symbol', source: 'xp-pins', filter: ['!=', ['get', 'name'], ''], layout: { 'symbol-sort-key': ['get', 'z'], 'text-field': ['get', 'name'], 'text-size': 12.5, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-max-width': 11 }, paint: { 'text-color': '#14241A', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    };
    const townPins = (list, color) => list.slice(0, 60).map(t => ({ lon: t.lon, lat: t.lat, name: t.name, color: color || '#1F5B34', r: 4 + 1.6 * (t.pop || 0) }));
    /** An outline only, so the satellite picture inside it stays visible. */
    const edge = (r) => {
        const g = r.geometry && r.geometry.area; if (!g || map.getSource('xp-shape')) return;
        map.addSource('xp-shape', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: g } });
        map.addLayer({ id: 'xp-shape-case', type: 'line', source: 'xp-shape', paint: { 'line-color': '#fff', 'line-width': 4.5, 'line-opacity': 0.9 } }, label());
        map.addLayer({ id: 'xp-shape-line', type: 'line', source: 'xp-shape', paint: { 'line-color': '#C92A2A', 'line-width': 2 } }, label());
    };
    // A picture takes seconds to arrive. The card says so until it is there,
    // and never describes one that did not come.
    const watch = () => {
        const s = story; if (!s) return;
        const my = s.token, v = s.view, t0 = Date.now(), sid = 'eo-' + LAYER + '-src', still = () => story === s && s.token === my && s.view === v && s.pic === 'wait';
        let bad = 0, calm = 0;
        const oops = (e) => { if (e && e.sourceId === sid) bad++; };
        map.on('error', oops);
        const end = (x) => { map.off('error', oops); if (still()) { s.pic = x; tell(); } };
        const look = () => {
            if (!still()) return end();
            if (s.swipe) { calm = window.EOSwipe.settled() ? calm + 1 : 0; if (calm > 3 && Date.now() - t0 > 2000) return end(null); if (Date.now() - t0 > 60000) return end('slow'); return void setTimeout(look, 300); }
            let done = false; try { done = !!map.getSource(sid) && !map.isMoving() && map.isSourceLoaded(sid); } catch (e) { /* being replaced */ }
            calm = done ? calm + 1 : 0;   // "loaded" is briefly true before the first tile is asked for
            if (calm > 3 && Date.now() - t0 > 1800) return end(bad > 3 ? 'part' : null);
            if (Date.now() - t0 > 60000) return end('slow');
            setTimeout(look, 300);
        };
        setTimeout(look, 300);
    };
    const label = () => { const l = (map.getStyle().layers || []).find(x => x.type === 'symbol' && x.layout && x.layout['text-field']); return l && l.id; };
    const tiles = (spec) => { if (!window.EOLayers) return; window.EOLayers.show(LAYER, Object.assign({ where: 'labels' }, spec)); if (story) { story.pic = 'wait'; tell(); watch(); } };
    const scene = async (s, product) => {
        const st = story, my = st && st.token;
        if (st && st.pic !== 'wait') { st.pic = 'wait'; tell(); }
        const m = await window.EOCatalog.dayMosaic(s, product).catch(() => null);
        // the reader pressed Next meanwhile: this picture must not land on the next step
        if (story !== st || (st && st.token !== my)) throw new Error('moved on');
        return { tiles: [m ? m.tiles : window.EOCatalog.tileUrl(s, product)], bounds: m ? m.bounds : s.bbox, maxzoom: 15, label: window.EOCatalog.describe(s, product), attribution: s.sensorLabel + ' ' + s.date + ' · ' + s.source };
    };
    // Two dates on one map with a line to drag between them.
    const EDGE = { type: 'line', paint: { 'line-color': '#C92A2A', 'line-width': 2 } };
    const both = (left, right, area) => {
        const S = window.EOSwipe, s = story; if (!s) return;
        if (S.isActive() && s.left === left.label) S.update('right', right); else S.start({ left, right });
        s.left = left.label; s.swipe = true; s.pic = 'wait';
        if (area) S.overlay('xp-edge', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: area } }, EDGE);
        tell(); watch();
    };
    const dated = async (s, product, words) => Object.assign(await scene(s, product), { label: words, short: words.split(':')[0] });
    const twoDays = async (d, product, area) => { const [a, b] = await Promise.all([dated(d.before, product, 'Before: ' + day(d.before.datetime)), dated(d.after, product, 'After: ' + day(d.after.datetime))]); both(a, b, area); };
    const shape = (geojson, colour) => {
        map.addSource('xp-shape', { type: 'geojson', data: geojson });
        const c = colour || ['match', ['get', 'colour'], 'red', '#C92A2A', 'orange', '#E8590C', '#F2B705'];
        map.addLayer({ id: 'xp-shape', type: 'fill', source: 'xp-shape', paint: { 'fill-color': c, 'fill-opacity': 0.3 } }, label());
        map.addLayer({ id: 'xp-shape-line', type: 'line', source: 'xp-shape', paint: { 'line-color': c, 'line-width': 1.6 } }, label());
    };
    /** Classified pixels as a picture: { flag, w, h, corners } painted in one colour. */
    const paint = (g, rgb) => {
        const c = document.createElement('canvas'); c.width = g.w; c.height = g.h;
        const x = c.getContext('2d'), im = x.createImageData(g.w, g.h);
        for (let i = 0; i < g.flag.length; i++) if (g.flag[i]) { im.data[i * 4] = rgb[0]; im.data[i * 4 + 1] = rgb[1]; im.data[i * 4 + 2] = rgb[2]; im.data[i * 4 + 3] = 215; }
        x.putImageData(im, 0, 0);
        map.addSource('xp-img', { type: 'image', url: c.toDataURL('image/png'), coordinates: g.corners });
        map.addLayer({ id: 'xp-img', type: 'raster', source: 'xp-img', paint: { 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, label());
    };
    /** New water blue, water that left orange. */
    const changes = (x) => {
        const f = x.g.flag, q = x.gone.flag, c = document.createElement('canvas'); c.width = x.g.w; c.height = x.g.h;
        const k = c.getContext('2d'), im = k.createImageData(x.g.w, x.g.h);
        for (let i = 0; i < f.length; i++) { const p = f[i] ? [30, 120, 255] : q[i] ? [255, 140, 0] : null; if (p) im.data.set([p[0], p[1], p[2], 235], i * 4); }
        k.putImageData(im, 0, 0);
        map.addSource('xp-img', { type: 'image', url: c.toDataURL('image/png'), coordinates: x.g.corners });
        map.addLayer({ id: 'xp-img', type: 'raster', source: 'xp-img', paint: { 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, label());
    };
    /** The biggest patches of new water, numbered as in the text, on both sides of the line. */
    const spotPins = (x) => {
        if (!x.spots || !x.spots.length) return;
        const list = x.spots.map((s, i) => ({ lon: s.lon, lat: s.lat, name: String(i + 1), color: 'rgba(30,120,255,0.12)', r: 17 }));
        pins(list); map.setPaintProperty('xp-pins', 'circle-stroke-color', '#1E78FF'); map.setPaintProperty('xp-pins', 'circle-stroke-width', 3);
        map.setLayoutProperty('xp-pins-label', 'text-offset', [0, 1.35]);
        if (window.EOSwipe && window.EOSwipe.isActive()) window.EOSwipe.overlay('xp-pins', { type: 'geojson', data: { type: 'FeatureCollection', features: list.map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) } }, { type: 'circle', paint: { 'circle-radius': 17, 'circle-color': '#1E78FF', 'circle-opacity': 0.12, 'circle-stroke-color': '#1E78FF', 'circle-stroke-width': 3 } });
        if (window.EOSwipe && window.EOSwipe.isActive()) window.EOSwipe.overlay('xp-pins-label', { type: 'geojson', data: { type: 'FeatureCollection', features: list.map(p => ({ type: 'Feature', properties: { name: p.name }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) } }, { type: 'symbol', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'text-offset': [0, 1.35], 'text-anchor': 'top', 'text-allow-overlap': true }, paint: { 'text-color': '#14241A', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    };
    // Satellite pictures are the evidence: the hazard dots step aside for them.
    const DOTS = /^(fires-|hotspots-|fireperimeters-|wh-|floods-|earthquakes-|drought-|volcanoes-|annotation-|intel-|space-|u-|ev-|eo-ev-|qk-)/;
    const dots = (show) => {
        if (!map || !map.getStyle()) return;
        if (show) { hidden.forEach(id => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); }); hidden.clear(); return; }
        map.getStyle().layers.forEach(l => { if (DOTS.test(l.id) && map.getLayoutProperty(l.id, 'visibility') !== 'none') { hidden.add(l.id); map.setLayoutProperty(l.id, 'visibility', 'none'); } });
    };
    const pad = () => window.innerWidth < 760 ? { top: 66, bottom: 20, left: 16, right: 16 } : { top: 80, bottom: 60, left: 60, right: 60 };
    const fit = (b, maxZoom) => map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: pad(), maxZoom: maxZoom || 13, pitch: 0, bearing: 0, duration: 1300, essential: true });
    const box = (c, k) => { const dy = k / 111, dx = k / (111 * Math.max(0.2, Math.cos(c[1] * Math.PI / 180))); return [c[0] - dx, c[1] - dy, c[0] + dx, c[1] + dy]; };

    // ============================================================
    //  Evidence
    // ============================================================

    const within = (inner, outer) => outer && inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
    const tileOf = (s) => String(s.id).split('_')[1];

    // What the ground is used for (ESA WorldCover 2021), one code per lon/lat.
    const USE = { 10: 'trees', 20: 'bush', 30: 'grass', 40: 'crops', 50: 'town', 60: 'bare', 70: 'snow', 80: 'water', 90: 'wetland', 95: 'mangrove', 100: 'bare' };
    const landUse = async (bbox) => {
        const C = window.EOCatalog, mid = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
        const items = await C.search({ sensor: 'worldcover', bbox: [mid[0] - 0.01, mid[1] - 0.01, mid[0] + 0.01, mid[1] + 0.01], limit: 2, withAssets: true, extraQuery: { 'esa_worldcover:product_version': { eq: '2.0.0' } } });
        const it = items[0]; if (!it) throw new Error('no land-cover map here');
        const b = it.bbox, w = [Math.max(bbox[0], b[0]), Math.max(bbox[1], b[1]), Math.min(bbox[2], b[2]), Math.min(bbox[3], b[3])];
        const W = Math.min(1000, Math.ceil((w[2] - w[0]) / 0.0003)), H = Math.min(1000, Math.ceil((w[3] - w[1]) / 0.0003));
        const r = await window.EOChange.readWindow(await C.signHref(it.assets.map.href, 'esa-worldcover'), w, 0.0003, W, H);
        return { at: (lon, lat) => { const x = Math.floor((lon - w[0]) / (w[2] - w[0]) * W), y = Math.floor((w[3] - lat) / (w[3] - w[1]) * H); return x < 0 || y < 0 || x >= W || y >= H ? 0 : r.data[y * W + x]; }, data: r.data };
    };
    /** How often each spot was water, 1984 to 2020, in per cent (JRC Global Surface Water). */
    const waterMap = async (bbox) => {
        const mid = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2], j = await getJSON('https://planetarycomputer.microsoft.com/api/stac/v1/search?collections=jrc-gsw&limit=1&bbox=' + [mid[0] - 0.001, mid[1] - 0.001, mid[0] + 0.001, mid[1] + 0.001].join(','));
        const it = j.features && j.features[0]; if (!it) throw new Error('no water map here');
        const b = it.bbox, w = [Math.max(bbox[0], b[0]), Math.max(bbox[1], b[1]), Math.min(bbox[2], b[2]), Math.min(bbox[3], b[3])], W = Math.ceil((w[2] - w[0]) / 0.0003), H = Math.ceil((w[3] - w[1]) / 0.0003);
        const r = await window.EOChange.readWindow(await window.EOCatalog.signHref(it.assets.occurrence.href, 'jrc-gsw'), w, 0.0003, W, H);
        return { at: (lon, lat) => { const x = Math.floor((lon - w[0]) / (w[2] - w[0]) * W), y = Math.floor((w[3] - lat) / (w[3] - w[1]) * H), v = x < 0 || y < 0 || x >= W || y >= H ? 0 : r.data[y * W + x]; return v > 100 ? 0 : v; } };
    };
    /** Flagged pixels split by what the ground was used for, in km². */
    const splitByUse = (g, use) => {
        const [a, b, c, d] = g.corners, out = {}; // NW NE SE SW
        for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
            if (!g.flag[y * g.w + x]) continue;
            const u = (x + 0.5) / g.w, v = (y + 0.5) / g.h;
            const lon = (a[0] * (1 - u) + b[0] * u) * (1 - v) + (d[0] * (1 - u) + c[0] * u) * v, lat = (a[1] * (1 - u) + b[1] * u) * (1 - v) + (d[1] * (1 - u) + c[1] * u) * v;
            const k = USE[use.at(lon, lat)] || 'unknown'; out[k] = (out[k] || 0) + g.px;
        }
        return out;
    };

    /** Two clear Sentinel-2 passes of the same tile, before and after a date. */
    const pair = async (center, bbox, beforeEnd, afterStart, opt = {}) => {
        const C = window.EOCatalog;
        const [B, A] = await Promise.all([
            C.searchS2Cogs({ coversPoint: center, start: iso(new Date(beforeEnd) - (opt.back || 75) * DAY), end: iso(beforeEnd), maxCloud: opt.cloud || 30, limit: 60 }),
            C.searchS2Cogs({ coversPoint: center, start: iso(afterStart), end: iso(opt.afterEnd || Date.now()), maxCloud: opt.cloud || 40, limit: 60 }),
        ]);
        for (const shrink of [1, 0.6, 0.3]) {
            const mid = center, b = [mid[0] + (bbox[0] - mid[0]) * shrink, mid[1] + (bbox[1] - mid[1]) * shrink, mid[0] + (bbox[2] - mid[0]) * shrink, mid[1] + (bbox[3] - mid[1]) * shrink];
            for (const a of A.filter(s => within(b, s.bbox))) { const f = B.filter(s => tileOf(s) === tileOf(a) && s.id !== a.id && within(b, s.bbox))[0]; if (f) return { before: f, after: a, bbox: b }; }
        }
        return null;
    };
    // the same pass in the catalogue the map tiles come from
    const twin = async (s, center) => {
        const l = await window.EOCatalog.search({ sensor: 'sentinel2', coversPoint: center, start: s.date, end: s.date, limit: 10 });
        return l.find(x => x.id.includes('_T' + tileOf(s) + '_')) || l[0] || null;
    };
    const measured = async (indicator, p) => {
        const wide = (p.bbox[2] - p.bbox[0]) * 111000 * Math.cos(p.bbox[1] * Math.PI / 180);
        const m = await window.EOChange.measure({ indicator, bbox: p.bbox, before: p.before, after: p.after, res: Math.max(navigator.maxTouchPoints > 1 ? 40 : 20, Math.ceil(wide / 900)) });
        const want = indicator === 'burn' ? 4 : 3;
        const g = { w: m.width, h: m.height, flag: Uint8Array.from(m.cls, v => v === want ? 1 : 0), corners: m.aoi.cornersLL, px: m.aoi.pixelMetres ** 2 / 1e6 };
        return { m, g, km2: want === 4 ? m.gainKm2 : m.lossKm2, hiddenPct: Math.round(100 * (1 - m.aoi.validKm2 / m.aoi.areaKm2)) };
    };

    const boxOf = (geom, center, k, max) => {
        if (!geom) return box(center, k);
        const b = window.EventRecord.bboxOf(geom), px = (b[2] - b[0]) * 0.12 + 0.01, py = (b[3] - b[1]) * 0.12 + 0.01, m = max || 0.5;
        const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], hx = Math.min(m / 2, (b[2] - b[0]) / 2 + px), hy = Math.min(m / 2, (b[3] - b[1]) / 2 + py);
        return [c[0] - hx, c[1] - hy, c[0] + hx, c[1] + hy];
    };
    const midOf = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

    const fireData = (r) => once('fire' + r.id + (r.wire ? 'w' : ''), async () => {
        const bbox = boxOf(r.geometry && r.geometry.area, r.centroid, 8), c = midOf(bbox);
        const p = await pair(c, bbox, new Date(new Date(r.from) - 3 * DAY), r.from);
        if (!p) return { none: true, bbox };
        const [b, a] = await Promise.all([twin(p.before, c), twin(p.after, c)]);
        return { p, bbox: p.bbox, before: b, after: a, center: c };
    });
    const fireBurn = (r) => once('burn' + r.id + (r.wire ? 'w' : ''), async () => {
        const d = await fireData(r); if (d.none) return d;
        const [x, use] = await Promise.all([measured('burn', d.p), soft(landUse(d.bbox))]);
        return Object.assign({}, d, x, { use: use.error ? null : splitByUse(x.g, use) });
    });

    // One radar pass (VV): its signed address and the part of its grid that holds the box.
    const radarRead = async (s, bbox, epsg) => {
        const it = await window.EOCatalog.item('sentinel1', s.id), href = await window.EOCatalog.signHref(it.assets.vv.href, 'sentinel-1-rtc');
        const im = await (await window.GeoTIFF.fromUrl(href)).getImage(), code = im.getGeoKeys().ProjectedCSTypeGeoKey;
        if (epsg && code !== epsg) throw new Error('the two passes use different grids');
        const zone = code % 100, south = String(code).startsWith('327'), U = window.EOChange;
        const cs = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[2], bbox[3]], [bbox[0], bbox[3]]].map(c => U.toUTM(c[0], c[1], zone, south));
        const o = im.getOrigin(), rs = im.getResolution(), W0 = im.getWidth() * rs[0], H0 = im.getHeight() * Math.abs(rs[1]);
        const win = [Math.max(o[0], Math.min(...cs.map(c => c[0]))), Math.max(o[1] - H0, Math.min(...cs.map(c => c[1]))), Math.min(o[0] + W0, Math.max(...cs.map(c => c[0]))), Math.min(o[1], Math.max(...cs.map(c => c[1])))];
        return { href, epsg: code, win, zone, south };
    };
    const floodData = (r) => once('flood' + r.id + (r.wire ? 'w' : ''), async () => {
        const c = r.centroid, from = new Date(r.from), bbox = box(c, 12);
        const l = await window.EOCatalog.search({ sensor: 'sentinel1', coversPoint: c, start: iso(from - 60 * DAY), end: iso(Math.min(Date.now(), +from + 20 * DAY)), limit: 150 }).then(q => q.filter(s => /_1S[SD]V_/.test(s.id)));   // some tracks fly another band (HH) that cannot be read the same way
        // the first pass once the flood began, on a track that also flew before it
        const past = (a) => l.filter(s => s.relOrbit === a.relOrbit && s.orbit === a.orbit && s.date !== a.date && new Date(s.datetime) < from);
        const since = l.filter(s => new Date(s.datetime) >= from).reverse(), after = since.find(s => past(s).length) || since[0];
        if (!after) {
            // the same track flies again after its usual gap
            const same = l.filter(s => l[0] && s.relOrbit === l[0].relOrbit && s.orbit === l[0].orbit), gap = same[1] ? Math.round((new Date(same[0].datetime) - new Date(same[1].datetime)) / DAY) : null;
            return { nopass: true, last: l[0] || null, next: l[0] && gap ? new Date(new Date(l[0].datetime).getTime() + gap * DAY) : null, bbox, center: c };
        }
        const before = past(after)[0] || null, earlier = before && past(after).find(s => s.date !== before.date);
        // two more passes, in case the water came or spread after the first one
        const later = []; since.forEach(s => { if (s.date > after.date && later.length < 2 && !later.some(o => o.after.date === s.date) && past(s).length) { const p = past(s); later.push({ after: s, before: p[0], earlier: p.find(q => q.date !== p[0].date) || null }); } });
        return { after, before, earlier: earlier || null, later, bbox, center: c };
    });
    const floodWater = (r) => once('water' + r.id + (r.wire ? 'w' : ''), async () => {
        const d = await floodData(r); if (d.nopass || !d.before) return d;
        const H = { open: radarRead, landUse, waterMap, split: splitByUse, towns }, read = async (p) => Object.assign({}, p, await window.RadarRead.measure(p, H), { area });
        const x = await read(d); if (x.verdict === 'yes' || !d.later.length) return x;
        const more = (await Promise.all(d.later.map(o => soft(read(Object.assign({}, d, o)))))).filter(q => !q.error && q.verdict !== 'no' && q.seenKm2 >= x.seenKm2 * 0.7).sort((a, b) => b.km2 - a.km2)[0];
        return more && more.km2 > x.km2 * 1.5 ? Object.assign(more, { first: d.after.datetime }) : x;
    });

    // A drought is too big for one picture: look closely at one listed farming region.
    const dryData = (r) => once('dry' + r.id + (r.wire ? 'w' : ''), async () => {
        const list = await once('regions' + r.id, async () => {
            for (let i = 0; i < 16; i++) { const f = window.WorldHazards && window.WorldHazards.data().regions; if (f && f.features && f.features.length) return f.features.map(x => x.properties); await new Promise(z => setTimeout(z, 1000)); }
            return [];
        });
        const hot = list.filter(x => x.alert === 'RED').concat(list.filter(x => x.alert === 'ORANGE'));
        const tried = await Promise.all((hot.length ? hot : list).slice(0, 5).map(async (x) => { const u = await soft(landUse(box([x.lon, x.lat], 7))); if (u.error) return null; let c = 0, n = 0; u.data.forEach(v => { if (v) { n++; if (v === 40) c++; } }); return { x, crops: n ? c / n : 0, use: u }; }));
        const best = tried.filter(Boolean).sort((a, b) => b.crops - a.crops)[0];
        const at = best ? [best.x.lon, best.x.lat] : r.centroid, bbox = box(at, 7), out = { list, hot, site: best && best.x, crops: best ? Math.round(best.crops * 100) : null, bbox, center: at };
        const now = Date.now(), yr = 365 * DAY;
        const p = await pair(at, bbox, new Date(now - yr + 20 * DAY), new Date(now - 45 * DAY), { back: 65, cloud: 35 });
        if (!p) return Object.assign(out, { none: true });
        const [b, a, x] = await Promise.all([twin(p.before, at), twin(p.after, at), measured('vegetation', p)]);
        return Object.assign(out, { p, before: b, after: a, bbox: p.bbox }, x, { use: best ? splitByUse(x.g, best.use) : null, gain: x.m.gainKm2 });
    });

    // ---------- the country over the years ----------

    const wb = (iso2, code) => once('wb' + iso2 + code, async () => {
        const u = 'https://api.worldbank.org/v2/country/' + encodeURIComponent(iso2) + '/indicator/' + code + '?format=json&per_page=80';
        const j = await getJSON(u, 12000).catch(() => new Promise(z => setTimeout(z, 1500)).then(() => getJSON(u, 20000)));
        const v = ((j && j[1]) || []).filter(x => x.value != null).map(x => ({ y: Number(x.date), v: x.value })).sort((a, b) => a.y - b.y);
        if (!v.length) throw new Error('no figures published');
        return v;
    });
    const fared = (iso2) => once('fared' + iso2, async () => {
        setTimeout(() => { const k = 'fared' + iso2, p = memo.get(k); if (p) p.then(d => { if (d.quiet.moved || d.quiet.crop) memo.delete(k); }, () => 0); }, 0);
        const [moved, crop, farm] = await Promise.all([soft(wb(iso2, 'VC.IDP.NWDS')), soft(wb(iso2, 'AG.YLD.CREL.KG')), soft(wb(iso2, 'SL.AGR.EMPL.ZS'))]);
        const quiet = (x) => !!x.error && !/published/.test(x.error);
        return { quiet: { moved: quiet(moved), crop: quiet(crop) }, moved: moved.error ? null : moved, crop: crop.error ? null : crop.filter(x => x.y >= 1990), farm: farm.error ? null : farm[farm.length - 1] };
    });
    /** One bar per year, the highest or lowest named. A year with no figure stays empty. */
    const bars = (rows, unit, pick) => {
        const y0 = rows[0].y, y1 = rows[rows.length - 1].y, n = y1 - y0 + 1, W = 320, H = 96, top = 16, bot = 16, max = Math.max(...rows.map(r => r.v)), step = W / n, w = Math.max(2, Math.min(22, step - 2));
        const mark = rows.reduce((a, b) => (pick === 'low' ? b.v < a.v : b.v > a.v) ? b : a);
        const x = (y) => (y - y0) * step + (step - w) / 2, hh = (v) => Math.max(1.5, v / max * (H - top - bot));
        return '<svg class="xp-bars" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(unit) + ' by year, ' + y0 + ' to ' + y1 + '">' +
            rows.map(r => '<g><title>' + r.y + ': ' + big(r.v) + ' ' + esc(unit) + '</title><rect x="' + ((r.y - y0) * step) + '" y="0" width="' + step + '" height="' + (H - bot) + '" fill="transparent"/><rect x="' + x(r.y) + '" y="' + (H - bot - hh(r.v)) + '" width="' + w + '" height="' + hh(r.v) + '" rx="' + Math.min(3, w / 3) + '" class="' + (r === mark ? 'top' : '') + '"/></g>').join('') +
            '<line x1="0" x2="' + W + '" y1="' + (H - bot) + '" y2="' + (H - bot) + '"/>' +
            '<text x="0" y="' + (H - 3) + '">' + y0 + '</text><text x="' + W + '" y="' + (H - 3) + '" text-anchor="end">' + y1 + '</text>' +
            '<text class="b" x="' + Math.max(48, Math.min(W - 48, x(mark.y) + w / 2)) + '" y="' + Math.max(11, H - bot - hh(mark.v) - 4) + '" text-anchor="middle">' + mark.y + ': ' + big(mark.v) + '</text></svg>' +
            '<details class="xp-table"><summary>See every year</summary><table>' + rows.slice().reverse().map(r => '<tr><td>' + r.y + '</td><td>' + num(r.v) + '</td></tr>').join('') + '</table></details>';
    };

    const towns = (c, k) => (window.Gazetteer ? window.Gazetteer.within(box(c, k)) : []).map(t => Object.assign({ km: km(c, [t.lon, t.lat]) }, t)).filter(t => t.km <= k).sort((a, b) => (b.pop - a.pop) || (a.km - b.km));
    const air = (t) => once('air' + t.name + t.lat, async () => { const j = await getJSON('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + t.lat + '&longitude=' + t.lon + '&hourly=pm2_5&past_days=1&forecast_days=1&timezone=UTC'); const v = j.hourly.pm2_5.slice(0, 24).filter(x => x != null); if (!v.length) throw new Error('no reading'); return v.reduce((a, b) => a + b, 0) / v.length; });
    const rain10 = (c) => once('rain' + c.join(), async () => { const j = await getJSON('https://api.open-meteo.com/v1/forecast?latitude=' + c[1].toFixed(3) + '&longitude=' + c[0].toFixed(3) + '&daily=precipitation_sum&past_days=10&forecast_days=1&timezone=UTC'); const v = j.daily.precipitation_sum.map((x, i) => ({ d: j.daily.time[i], v: x || 0 })); return { sum: v.reduce((a, b) => a + b.v, 0), top: v.reduce((a, b) => b.v > a.v ? b : a) }; });
    // NASA POWER gives every day since 1991 in one quick answer; the Open-Meteo
    // archive, with its hourly allowance, is the second choice.
    const nasaRain = async (c) => {
        const end = new Date(Date.now() - 4 * DAY), ymd = (d) => iso(d).replace(/-/g, '');
        const j = await getJSON('https://power.larc.nasa.gov/api/temporal/daily/point?parameters=PRECTOTCORR&community=AG&longitude=' + c[0].toFixed(3) + '&latitude=' + c[1].toFixed(3) + '&start=19910101&end=' + ymd(end) + '&format=JSON', 40000);
        const v = j.properties.parameter.PRECTOTCORR, sum = (to) => { let t = 0, n = 0; for (let i = 0; i < 90; i++) { const x = v[ymd(new Date(to - i * DAY))]; if (x != null && x > -900) { t += x; n++; } } return n >= 80 ? t * 90 / n : null; };
        const last90 = sum(+end), usual = [];
        for (let y = 1992; y <= 2020; y++) { const t = sum(Date.UTC(y, end.getUTCMonth(), end.getUTCDate())); if (t != null) usual.push(t); }
        if (last90 == null || usual.length < 20) throw new Error('no rain record');
        const n90 = usual.reduce((a, b) => a + b, 0) / usual.length;
        return { ok: true, last90: Math.round(last90), normal90: Math.round(n90), ratio: Math.round(100 * last90 / Math.max(1, n90)) };
    };
    const rain90 = (c) => once('r90' + c.join(), async () => { const q = await soft(nasaRain(c)); if (q.ok) return q; const r = (await window.CountryLens.read({ center: c })).rain; if (!r || !r.ok || !r.normal90) throw new Error('no rain record'); return r; });

    // ============================================================
    //  Words shared by the chapters
    // ============================================================

    const useWords = (u, verb) => {
        if (!u) return '<p>The land-use map did not answer, so we cannot say what kind of ground this was.</p>';
        const farm = u.crops || 0, graze = (u.grass || 0) + (u.bush || 0), t = (u.trees || 0) + (u.mangrove || 0), town = u.town || 0;
        const row = (n, k2, why) => '<li><b>' + n + ': ' + area(k2) + '</b>' + (k2 >= 0.01 ? '<span>' + why + '</span>' : '') + '</li>';
        const fire = verb === 'burnt';
        return '<ul class="xp-hit">' +
            row('Farm fields', farm, fire ? 'A burnt crop is a lost harvest. Fields can also be burnt on purpose after harvest.' : 'Crops can drown if water stays for days. Seed and soil can wash away.') +
            row('Grass and bush', graze, fire ? 'Animals lose their food here until the grass grows back.' : 'Grazing animals have to be moved to dry ground.') +
            row('Trees', t, fire ? 'Trees take years to come back, not weeks.' : 'Most trees cope with short floods.') +
            row('Towns and roads', town, fire ? 'Homes, shops and roads may be in here.' : 'Water in homes, shops and roads.') + '</ul>';
    };
    const farmLine = (f, name) => f && f.farm ? 'About <b>' + Math.round(f.farm.v) + ' in every 100 workers</b> in ' + esc(name) + ' work in farming, so lost crops or animals can mean lost pay for them. ' : '';
    const wait = (t) => '<p class="xp-wait"><span></span>' + t + '</p>';
    const err = (t) => '<p>' + t + '</p>';
    const RED = 'Red is living plants. Leaves bounce back a kind of light your eyes cannot see, and satellites draw it as red. Grey and blue are roofs, roads and bare ground.';

    // What the camera frames for a country: its own outline, never the alert dots. GDACS pins each
    // alert at one point, and a storm listed for the Marshall Islands is pinned off the coast of
    // China, so fitting to the dots showed the wrong country. A country that crosses the 180th
    // meridian (Fiji, Kiribati, Russia) is measured from 0 to 360 so its two halves stay together.
    // A country wider than 50 degrees is framed by its largest piece and any at least a seventh of
    // its size, so France is not stretched to its overseas territories.
    const frameOf = (g) => {
        const polys = !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
        const rings = polys.map(p => { const r = { a0: 180, a1: -180, b0: 360, b1: 0, y0: 90, y1: -90 }; (p[0] || []).forEach(([x, y]) => { const s = x < 0 ? x + 360 : x; r.a0 = Math.min(r.a0, x); r.a1 = Math.max(r.a1, x); r.b0 = Math.min(r.b0, s); r.b1 = Math.max(r.b1, s); r.y0 = Math.min(r.y0, y); r.y1 = Math.max(r.y1, y); }); return r; }).filter(r => r.y1 >= r.y0);
        if (!rings.length) return null;
        const span = (rs, far) => rs.reduce((b, r) => [Math.min(b[0], far ? r.b0 : r.a0), Math.min(b[1], r.y0), Math.max(b[2], far ? r.b1 : r.a1), Math.max(b[3], r.y1)], [540, 90, -540, -90]);
        const best = (rs) => { const a = span(rs, false), b = span(rs, true); return b[2] - b[0] < a[2] - a[0] ? b : a; };
        let b = best(rings);
        if (b[2] - b[0] > 50) { const size = (r) => Math.min(r.a1 - r.a0, r.b1 - r.b0) * (r.y1 - r.y0), big = Math.max.apply(null, rings.map(size)); b = best(rings.filter(r => size(r) >= big / 7)); }
        return b[2] - b[0] <= 180 ? b : null;
    };
    const inFrame = (b, at, m) => at[1] >= b[1] - m && at[1] <= b[3] + m && [at[0], at[0] + 360].some(x => x >= b[0] - m && x <= b[2] + m);
    const countryBox = (iso2, name) => once('cbox' + iso2, async () => {
        if (!iso2) return null;
        const k = 'ecolens-xp-cbox1:' + iso2;
        try { const o = JSON.parse(localStorage.getItem(k) || 'null'); if (o && o.v && Date.now() - o.t < 30 * DAY) return o.v; } catch (e) { /* private mode */ }
        let b = null;
        for (const q of [name, iso2]) {
            if (!q) continue;
            const j = await getJSON('https://nominatim.openstreetmap.org/search?format=jsonv2&featureType=country&limit=1&polygon_geojson=1&polygon_threshold=0.05&accept-language=en&countrycodes=' + String(iso2).toLowerCase() + '&q=' + encodeURIComponent(q), 15000);
            b = j && j[0] && frameOf(j[0].geojson);
            if (b) break;
            await rest(1100);
        }
        if (b) { try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), v: b })); } catch (e) { /* full or private */ } }
        return b || null;
    });
    // The country's own record: the last chapters of every story.
    const yearsChapter = (iso2, name) => { return {
        s: 'years', h: 'How ' + name + ' has fared over the years', load: async () => { const [d, h, b] = await Promise.all([fared(iso2), soft(Promise.race([window.PlaceHazards.history(name), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 9000))])), soft(countryBox(iso2, name))]); return Object.assign({}, d, { hist: h && h.events && !h.error ? h : null, box: Array.isArray(b) ? b : null }); }, dots: false,
        draw: (d) => { const l = d.hist ? d.hist.events.filter(e => e.at) : [], RK = { Red: 9, Orange: 7 };
            if (l.length) pins(l.map(e => ({ lon: e.at[0], lat: e.at[1], color: (PAST[e.type] || ['', '#5C5F66'])[1], r: RK[e.alert] || 4.5, name: '' })));
            if (d.box) fit([d.box[0] - 1, d.box[1] - 1, d.box[2] + 1, d.box[3] + 1], 6);
            // no outline came back: stay over the place the story is about and pull back, rather than chase the dots
            else if (l.length) map.easeTo({ zoom: Math.min(map.getZoom(), 4), pitch: 0, bearing: 0, duration: 1300, essential: true }); },
        html: (d) => pastWords(d.hist, name, d.box) + yearsWords(d),
        limit: 'Counting has got better over time, so part of any rise can be better counting. One person who moves twice is counted twice. Empty years have no figure.', src: 'GDACS alerts · World Bank, from the Internal Displacement Monitoring Centre',
    }; function yearsWords(d) {
            if (d.moved && d.moved.length > 2) {
                const m = d.moved, last = m[m.length - 1], worst = m.reduce((a, b) => b.v > a.v ? b : a), half = Math.floor(m.length / 2), avg = (a) => a.reduce((s, x) => s + x.v, 0) / a.length, e = avg(m.slice(0, half)), l = avg(m.slice(half));
                return '<p>Times people had to leave home because of floods, storms, fires and other disasters:</p>' + bars(m, 'moves', 'high') +
                    '<p>The worst year on this list was <b>' + worst.y + '</b>, with <b>' + big(worst.v) + '</b>. In ' + last.y + ' it was ' + big(last.v) + '. ' + (l > e * 1.3 ? 'The later half of these years was worse on average than the earlier half.' : l < e * 0.7 ? 'The later half of these years was lighter on average than the earlier half.' : 'There is no clear rise or fall: bad years come and go.') + '</p>';
            }
            if (d.quiet.moved) return err('The World Bank did not answer just now, so this chart is empty. Come back to it in a minute.');
            return err('No yearly figures on people forced from home are published for ' + esc(name) + '.');
        }
    };
    const PAST = { FL: ['floods', '#1C7ED6'], WF: ['fires', '#E8590C'], TC: ['storms', '#0B7285'], EQ: ['earthquakes', '#7048E8'], DR: ['droughts', '#A15C00'], VO: ['volcanoes', '#B00020'] };
    const pastWords = (h, name, frame) => {
        if (!h || !h.events.length) return ''; const by = {}; h.events.forEach(e => { by[e.type] = (by[e.type] || 0) + 1; });
        const at = h.events.filter(e => e.at), off = frame ? at.filter(e => !inFrame(frame, e.at, 1)).length : 0;
        const away = !off ? '' : ' ' + (off === at.length ? (off === 1 ? 'It is' : 'All ' + off + ' are') : '<b>' + off + '</b> of them ' + (off === 1 ? 'is' : 'are')) + ' pinned outside this view of ' + esc(name) + ': the alert list marks each alert at a single point, and for a storm or an earthquake at sea that point can be far from the country.';
        return '<p>Every dot is a disaster alert for ' + esc(name) + ' since ' + new Date(h.fromAll).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) + '. Bigger dots were more serious.' + away + '</p><ul class="xp-hit">' + Object.keys(PAST).filter(k => by[k]).map(k => '<li><b style="--k:' + PAST[k][1] + '">' + by[k] + ' ' + (by[k] === 1 ? { FL: 'flood', WF: 'fire', TC: 'storm', EQ: 'earthquake', DR: 'drought', VO: 'volcano' }[k] : PAST[k][0]) + '</b></li>').join('') + '</ul>';
    };
    const farmChapter = (iso2, name) => ({
        s: 'years', h: 'How farmers in ' + name + ' have fared', load: () => fared(iso2), dots: true,
        html: (d) => {
            if (d.quiet.crop) return err('The World Bank did not answer just now, so this chart is empty. Come back to it in a minute.');
            if (!d.crop || d.crop.length < 5) return err('No harvest figures are published for ' + esc(name) + '.');
            const c = d.crop, drops = c.slice(1).map((x, i) => ({ y: x.y, p: 100 * (x.v / c[i].v - 1) })).sort((a, b) => a.p - b.p), bad = drops[0], a = c[0], z = c[c.length - 1];
            return '<p>Grain grown on each hectare of land (kilograms):</p>' + bars(c, 'kg per hectare', 'high') +
                '<p>' + (z.v > a.v * 1.1 ? 'Harvests per field are bigger than in ' + a.y + '. ' : z.v < a.v * 0.9 ? 'Harvests per field are smaller than in ' + a.y + '. ' : 'Harvests per field are about the same as in ' + a.y + '. ') + (bad.p < -5 ? 'The worst drop was in <b>' + bad.y + '</b>: down <b>' + Math.round(-bad.p) + '%</b> in one year. ' : '') + farmLine(d, name) + '</p>';
        },
        limit: 'This is a national average. A good year for the country can hide a ruined year for one valley. A drop can come from weather, but also war, prices or pests: this chart does not say which.', src: 'World Bank, from the UN Food and Agriculture Organization and the ILO',
    });

    // False colour, first decade against last, and what was lost for good.
    /** The place names inside one street-map tile (Mapbox vector tile, only its "place" layer). */
    const tileNames = (buf, z, x, y) => {
        const u = new Uint8Array(buf), T = new TextDecoder(), out = [];
        const reader = (at, end) => ({ at, end, int() { let v = 0, m = 1, b; do { b = u[this.at++]; v += (b & 127) * m; m *= 128; } while (b > 127); return v; },
            each(fn) { while (this.at < this.end) { const k = this.int(), t = k & 7; if (t === 2) { const n = this.int(), s = this.at; this.at += n; fn(k >> 3, reader(s, s + n)); } else if (t === 0) fn(k >> 3, this.int()); else this.at += t === 5 ? 4 : 8; } } });
        const text = (q) => T.decode(u.subarray(q.at, q.end)), list = (q) => { const a = []; while (q.at < q.end) a.push(q.int()); return a; }, zig = (n) => n % 2 ? -(n + 1) / 2 : n / 2;
        reader(0, u.length).each((f, layer) => {
            if (f !== 3) return;
            let name = '', ext = 4096; const keys = [], vals = [], feats = [];
            layer.each((g, q) => { if (g === 1) name = text(q); else if (g === 2) feats.push(q); else if (g === 3) keys.push(text(q)); else if (g === 4) { let v = null; q.each((h, w) => { v = h === 1 ? text(w) : w; }); vals.push(v); } else if (g === 5) ext = q; });
            if (name === 'place') feats.forEach(q => { let tags = [], geo = []; q.each((h, w) => { if (h === 2) tags = list(w); if (h === 4) geo = list(w); }); if (geo.length < 3) return; const p = {}; for (let k = 0; k < tags.length; k += 2) p[keys[tags[k]]] = vals[tags[k + 1]];
                const n = Math.pow(2, z), X = (x + zig(geo[1]) / ext) / n, Y = (y + zig(geo[2]) / ext) / n; out.push({ p, lon: X * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * Y))) * 180 / Math.PI }); });
        });
        return out;
    };
    /** The named parts of a town within k km, from the street map's own data, so every screen size gets the same list. Spread out so two never measure the same ground. */
    const allNames = (c) => once('names' + c.join(), async () => {
        const url = (await once('omt', () => getJSON('https://tiles.openfreemap.org/planet'))).tiles[0], z = 12, n = Math.pow(2, z), b = box(c, 5.6);
        const tx = (lon) => Math.floor((lon + 180) / 360 * n), ty = (lat) => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n), jobs = [];
        for (let x = tx(b[0]); x <= tx(b[2]); x++) for (let y = ty(b[3]); y <= ty(b[1]); y++) jobs.push(fetch(url.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal: AbortSignal.timeout(20000) }).then(async q => { if (!q.ok) throw new Error('names ' + q.status); return tileNames(await q.arrayBuffer(), z, x, y); }));
        return (await Promise.all(jobs)).flat();
    });
    const namesNear = async (c, k) => {
        const RANK = { suburb: 0, borough: 0, quarter: 1, neighbourhood: 2, town: 1, village: 2, hamlet: 3, city: 4 }, out = [];
        (await allNames(c)).filter(f => f.p.class in RANK && Math.abs(f.lon - c[0]) * 111.32 * Math.cos(c[1] * Math.PI / 180) < k && Math.abs(f.lat - c[1]) * 110.6 < k)
            .map(f => ({ name: String(f.p['name:en'] || f.p['name:latin'] || f.p.name || '').split(', ')[0], r: RANK[f.p.class] * 100 + (+f.p.rank || 50), lon: f.lon, lat: f.lat })).filter(p => p.name)
            .sort((a, b) => a.r - b.r).forEach(p => { if (out.length < 24 && !out.some(q => q.name === p.name || km([q.lon, q.lat], [p.lon, p.lat]) < 1)) out.push(p); });
        return out;
    };
    /** Two short lists of named parts, each a button that flies there. n of x.spots belong to the first list. */
    const rank = (x, heads, val, note, foot, colors) => { const li = (p, i) => '<li><button type="button" data-rr="' + i + '"><i style="background:' + colors[i < x.n ? 0 : 1] + '"></i><b>' + esc(p.name) + '</b><span>' + val(p, i < x.n) + '</span>' + (note ? '<small>' + note(p) + '</small>' : '') + '</button></li>', a = x.spots.map(li);
        return '<div class="xp-rank">' + (x.n ? '<h5>' + heads[0] + '</h5><ul>' + a.slice(0, x.n).join('') + '</ul>' : '') + (a.length > x.n ? '<h5>' + heads[1] + '</h5><ul>' + a.slice(x.n).join('') + '</ul>' : '') + '<p class="xp-small">Press a name to go there. ' + foot + '</p></div>'; };
    const ends = (l) => { const n = Math.min(3, l.length >> 1); return { spots: l.slice(0, n).concat(l.slice(-n).reverse()).map(p => Object.assign({ km2: 1.1 }, p)), n, all: l.length }; };
    const rankPins = (x, val, colors) => pins(x.spots.map((p, i) => ({ lon: p.lon, lat: p.lat, name: p.name + ' ' + val(p, i < x.n), color: colors[i < x.n ? 0 : 1], r: 8 })));
    const HOTCOOL = ['#B00020', '#2166AC'], pct0 = (v) => v < 1 ? 'almost none' : Math.round(v) + '%';
    const landChapter = (c, name) => ({
        s: 'years', h: 'What people have changed here since the 1980s',
        load: () => once('land' + c.join(), async () => {
            const d = await window.PlaceChange.decades(c), lc = await soft(window.PlaceChange.landCover(c));
            return { d, lc };
        }),
        later: async () => {
            // the open water in the same two ten-summer pictures, counted alongside: the green count is taken on land only
            const P = window.PlaceChange, wat = P.decades(c).then(q => P.changeBetween(c, { pic: q.early, items: 8 }, { pic: q.late, items: 8 }).then(r => r && r.ok ? { a: r.was[4], b: r.now[4], km: r.km, from: q.early.from + '–' + q.early.to, to: q.late.from + '–' + q.late.to } : null)).catch(() => null);
            // names are looked for inside the counted square, whatever its size
            const x = await window.PlaceChange.lastingChange(c), l = (await namesNear(c, x.window.km / 2 - 0.15)).map(p => Object.assign({ km2: 1.1 }, p, x.near(p.lon, p.lat, 0.6)));
            const lost = l.filter(p => p.lost >= 0.03).sort((a, b) => b.lost - a.lost).slice(0, 3), back = l.filter(p => p.gained >= 0.03 && !lost.includes(p)).sort((a, b) => b.gained - a.gained).slice(0, 3);
            return Object.assign({}, x, { spots: lost.concat(back), n: lost.length, wat: await wat });
        },
        html: (d, v, x) => {
            const rows = d.lc && d.lc.rows ? d.lc.rows : [], town = rows.find(r => r.cls === 7), tree = rows.find(r => r.cls === 2), crop = rows.find(r => r.cls === 5);
            const say = (r, n) => r && Math.abs(r.d) >= 0.5 ? n + (r.d > 0 ? ' grew by ' : ' shrank by ') + '<b>' + Math.abs(r.d) + ' km²</b>. ' : '';
            const lately = say(town, 'Buildings and roads') + say(tree, 'Trees') + say(crop, 'Farm fields');
            const w = x && x.ok && x.spots.length ? x.spots : null, L = w && x.n ? w[0] : null, G = w && w.length > x.n ? w[x.n] : null;
            // the words say how much ground was counted: a big place is counted on its centre only
            const W = x && x.ok && x.window, here = !W ? 'Around ' + esc(name) : W.capped ? 'In the ' + Math.round(W.km) + ' km square at the centre of ' + esc(name) + ' (the place is about ' + num(Math.round(W.placeKm)) + ' km across, so this is not all of it)' : 'In the ' + (W.km < 10 ? W.km : Math.round(W.km)) + ' km square around ' + esc(name);
            // Open water: from the same two ten-summer Landsat pictures when they were counted, else from the
            // yearly land-cover maps. A change counts at half a km² and a fifth of the water there was (or is).
            const moved = (a, b) => Math.abs(b - a) >= 0.5 && Math.abs(b - a) >= 0.2 * Math.max(a, b), r1 = (v) => Math.round(v * 10) / 10;
            const lw = x && x.wat && moved(x.wat.a, x.wat.b) ? x.wat : null, cw0 = rows.find(r => r.cls === 1), cw = !lw && cw0 && moved(cw0.a, cw0.b) ? cw0 : null, wet = !!(lw || cw);
            const blind = ' The green count cannot show this: water that dries to bare ground was never green.</p>';
            const water = lw ? '<p><b>Open water ' + (lw.b < lw.a ? 'shrank' : 'grew') + '</b> from ' + r1(lw.a) + ' to ' + r1(lw.b) + ' km² between ' + lw.from + ' and ' + lw.to + ' (Landsat, counted in a ' + lw.km + ' km square).' + blind
                : cw ? '<p><b>Open water ' + (cw.d < 0 ? 'shrank' : 'grew') + '</b> from ' + cw.a + ' to ' + cw.b + ' km² between ' + d.lc.from + ' and ' + d.lc.to + ' (yearly land-cover maps).' + blind : '';
            return                 (x && x.ok && x.lostKm2 < 0.05 && x.gainedKm2 < 0.05 ? '<p>' + here + (wet ? ' almost no ground went from green to bare for good, or the other way. That is the plants only.' : ' almost no ground went from green to bare for good, or the other way.') + '</p>' + water : x && x.ok ? '<p>' + here + ', ' + (x.lostKm2 < 0.05 ? 'almost no ground went from green to bare for good.' : '<b>' + area(x.lostKm2) + '</b> that was green in the first years is not green now. That is about ' + num(pitches(x.lostKm2)) + ' football pitches.') + (x.gainedKm2 < 0.05 ? ' Almost none went the other way.' : ' <b>' + area(x.gainedKm2) + '</b> went from bare to green.') + '</p>' + (L ? '<p>Of the parts with a name on the map, <b>' + esc(L.name) + '</b> lost the most green: ' + area(L.lost) + '.' + (G ? ' <b>' + esc(G.name) + '</b> gained the most: ' + area(G.gained) + '.' : '') + '</p>' : '') + water : x && x.error ? '' : wait('Measuring what stayed changed. This can take a minute.')) +
                (rows.length ? '<p>' + (lately ? 'From ' + d.lc.from + ' to ' + d.lc.to + ': ' + lately : 'From ' + d.lc.from + ' to ' + d.lc.to + ' the mix of buildings, trees and fields barely moved. ') + (town && town.d > 8 ? 'A jump that big in so few years is probably partly the computer mislabelling ground, so treat it as rough. ' : '') + (town && town.d >= 0.5 ? 'Every new roof and road is land that no longer soaks up rain, cools the air or feeds an animal.' : '') + '</p>' : '') +
                (w ? rank(x, ['Lost the most green', 'Gained the most green'], (p, a) => area(a ? p.lost : p.gained), null, 'Counted within 600 m of each name.', ['#B00020', '#238443']) : '') +
                '<p><b>How to read it:</b> ' + RED + ' Drag the line and look for red that went away.</p>';
        },
        draw: (d) => { fit(box(c, Math.max(9, window.PlaceChange.windowFor(c).km * 0.6)), 12); const s = (p) => ({ tiles: [window.PlaceChange.mosaicFast(p.searchid, 'falsecolor')], maxzoom: 13, label: p.label, short: p.from + '–' + p.to, attribution: p.names + ' · USGS via Microsoft Planetary Computer' }); both(s(d.d.early), s(d.d.late)); },
        limit: 'The satellite shows that land changed. It cannot show who decided it, who gained, or who had to leave. Look for who owned this land and who lives on it now.', src: 'Landsat, near-infrared, red, green and short-wave infrared bands · ' + 'land use: Impact Observatory, from Sentinel-2',
    });


    // ---------- animals: who lives here, how they travel, how they fare ----------

    const GBIF = 'https://api.gbif.org/';
    const wild = (c) => once('wild' + c.join(), async () => { let g; for (const t of [0, 4000, 9000]) { await rest(t); g = (await window.WildlifeLens.read({ center: c })).gbif; if (g && g.ok && g.threatenedOk !== false) break; } if (!g || !g.ok) throw new Error('no answer from GBIF'); if (g.threatenedOk === false) setTimeout(() => memo.delete('wild' + c.join()), 0); /* a partial read is not remembered */ return g; });
    const called = (t) => t.vernacular || t.sci;
    const RISK = { CR: 'very close to dying out', EN: 'in danger of dying out', VU: 'at risk of dying out', NT: 'close to being at risk' };
    // the wild rabbit is rare at home in Spain and a pest where people took it
    const animals = (g) => g.threatened.filter(t => t.sci !== 'Oryctolagus cuniculus' && !/^(Magnoliopsida|Liliopsida|Pinopsida|Polypodiopsida)$/.test(t.cls || ''));
    const dotsOn = (pts) => {
        map.addSource('xp-shape', { type: 'geojson', data: { type: 'FeatureCollection', features: pts.map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) } });
        map.addLayer({ id: 'xp-shape', type: 'circle', source: 'xp-shape', paint: { 'circle-radius': 5, 'circle-color': '#7A3E9D', 'circle-opacity': 0.75, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.2 } });
    };
    /** hit: () => { use, verb } when an event took habitat here. */
    const animalChapter = (c, name, hit) => ({
        s: 'nature', h: 'The animals that live here', load: async () => { const [g, x] = await Promise.all([wild(c), hit ? soft(hit()) : null]); return { g, x: x && !x.error ? x : null }; },
        draw: (d) => { fit(box(c, 28), 11); const names = new Set(animals(d.g).map(t => t.sci)); dotsOn(d.g.points.filter(p => names.has(p.species))); },
        html: (d) => {
            const a = animals(d.g), u = d.x && d.x.use, home = u ? (u.trees || 0) + (u.bush || 0) + (u.grass || 0) + (u.wetland || 0) + (u.mangrove || 0) : 0;
            return (u ? '<p>About <b>' + area(home) + '</b> of the ' + d.x.verb + ' ground was forest, bush, grass or wetland. For animals that is food, shelter and a place to raise young. The fast ones can leave. Nests, young and slow animals often cannot.</p>' : '') +
                (d.g.total < 200 ? '<p>Only <b>' + num(d.g.total) + '</b> animal and plant sightings were ever uploaded near here since ' + d.g.since + '. That does not mean it is empty. It means few people with phones and time have looked.</p>' : '') +
                (a.length ? '<p>Seen near ' + esc(name) + ' and in trouble worldwide:</p><ul class="xp-hit">' + a.slice(0, 4).map(t => '<li><b style="--k:#7A3E9D">' + esc(called(t)) + '</b><span>' + (RISK[t.code] || esc(t.category || 'on the Red List')) + ' · seen ' + (d.g.threatenedFloor ? 'at least ' : '') + num(t.count) + (t.count === 1 ? ' time' : ' times') + ' since ' + d.g.since + '</span></li>').join('') + '</ul>' + (u ? '' : '<p>When woods, wetlands or fields are built on, these are the animals with the fewest places left to go.</p>')
                    : d.g.threatenedOk === false ? '<p><b>We could not read the list of threatened animals here.</b> The wildlife source answered for the totals but not for the Red List part. That is a failed reading, not an empty place. Go to another step and come back to try again.</p>'
                    : '<p>No sighting of a threatened animal is on record here.</p>');
        },
        limit: 'Purple dots are sightings people uploaded, not a count of animals. Places with more birdwatchers show more birds. “In trouble” is worldwide: a few may be common here, or brought here by people.', src: 'GBIF sightings · IUCN Red List' + (hit ? ' · ESA WorldCover' : ''),
    });
    const traveller = (c) => once('trav' + c.join(), async () => {
        const g = await wild(c), t = animals(g).filter(x => x.cls === 'Aves').sort((a, b) => b.count - a.count)[0];
        // no Red List answer is not "too few birds": the step says the source failed, and asks again next time
        if (g.threatenedOk === false) throw new Error('No answer came back from the wildlife source for the Red List species.');
        if (!t || (t.count < 30 && !g.threatenedFloor)) return { none: 1, soft: 1 };
        // months it is seen here, as a share of all bird sightings, so busy months do not count double
        const b = '&decimalLatitude=' + (c[1] - 0.25).toFixed(3) + ',' + (c[1] + 0.25).toFixed(3) + '&decimalLongitude=' + (c[0] - 0.25).toFixed(3) + ',' + (c[0] + 0.25).toFixed(3), y = new Date().getUTCFullYear();
        const q = (k) => getJSON(GBIF + 'v1/occurrence/search?limit=0&taxonKey=' + k + b + '&year=2005,' + (y - 1) + '&facet=month&facet=year&facetLimit=40');
        const [s, all] = await Promise.all([q(t.key), q(t.classKey || 212)]);
        const f = (j, n) => { const o = {}; ((j.facets.find(x => x.field === n) || {}).counts || []).forEach(x => { o[+x.name] = x.count; }); return o; };
        const sm = f(s, 'MONTH'), am = f(all, 'MONTH'), sy = f(s, 'YEAR'), ay = f(all, 'YEAR');
        const months = Array.from({ length: 12 }, (_, i) => am[i + 1] > 100 ? 1e4 * (sm[i + 1] || 0) / am[i + 1] : null);
        const years = Object.keys(ay).map(Number).filter(k => ay[k] >= 1000).sort((a, b2) => a - b2).map(k => ({ y: k, v: Math.round(1e4 * (sy[k] || 0) / ay[k]) }));
        return { t, months, years };
    });
    const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const travelChapter = (c, name) => ({
        s: 'nature', h: 'Follow one of them through the year', load: () => traveller(c), views: (d) => d.none ? [] : [[0, 'January'], [3, 'April'], [6, 'July'], [9, 'October']],
        draw: (d, v) => { if (d.none) return; map.flyTo({ center: [c[0], Math.max(-20, Math.min(35, c[1] - 14))], zoom: 2.2, padding: pad(), duration: 1000, essential: true }); tiles({ tiles: [GBIF + 'v2/map/occurrence/adhoc/{z}/{x}/{y}@1x.png?taxonKey=' + d.t.key + '&month=' + (v + 1) + '&year=2000,' + new Date().getUTCFullYear() + '&style=scaled.circles&mode=GEO_CENTROID&srs=EPSG:3857'], tileSize: 512, maxzoom: 8, label: called(d.t) + ' in ' + MONTH[v], attribution: 'GBIF' }); },
        html: (d) => {
            if (d.none) return '<p>Too few bird sightings are on record here to follow one through the year. That gap matters: we know least about animals in places that few people are paid to watch.</p>';
            const m = d.months, top = Math.max(...m.filter(x => x != null)), here = m.map((x, i) => x != null && x > top * 0.25 ? i : -1).filter(i => i >= 0), most = m.indexOf(top);
            return '<p>This is where people see the <b>' + esc(called(d.t)) + '</b> in each month. Press Play and watch the dots move.</p><p>Around ' + esc(name) + ' it shows up most in <b>' + MONTH[most] + '</b>' + (here.length < 10 ? ', and is rarely seen in ' + (12 - here.length) + ' months of the year. It is somewhere else then' : ', and it is around most of the year') + '.</p><p>A bird that travels needs every stop on the way: food here, rest there, a nest somewhere else. Build over one stop and the whole trip can fail.</p>';
        },
        limit: 'The dots follow people as well as birds. Empty places may just have no one uploading sightings.', src: 'GBIF sightings since 2000',
    });
    const animalYearsChapter = (c, name) => ({
        s: 'nature', h: 'Is it seen more or less than before?', load: () => traveller(c), draw: () => fit(box(c, 28), 11),
        html: (d) => {
            if (d.none || d.years.length < 6) return '<p>Not enough bird sightings were uploaded here in earlier years to say.</p>';
            const y = d.years, k = Math.floor(y.length / 3), av = (a) => a.reduce((s, x) => s + x.v, 0) / a.length, a = av(y.slice(0, k)), b = av(y.slice(-k)), p = Math.round(100 * (b / a - 1));
            return '<p>Out of every 10,000 birds people reported around ' + esc(name) + ', how many were a <b>' + esc(called(d.t)) + '</b>:</p>' + bars(y, 'in 10,000 bird sightings', 'high') + '<p>' + (a < 1 ? 'It was hardly reported in the first years.' : p < -20 ? 'It makes up a <b>' + -p + '% smaller</b> share in the latest years than in the first ones.' : p > 20 ? 'It makes up a <b>' + p + '% bigger</b> share in the latest years than in the first ones.' : 'Its share has stayed about the same.') + '</p>';
        },
        limit: 'This is a hint, not a count. More beginners using bird apps changes which birds get reported.', src: 'GBIF sightings, as a share of all birds reported',
    });

    // ---------- climate goals ----------

    const climateChapter = (iso2, name, kind) => ({
        s: 'years', h: 'How this ties to climate goals, and to you', dots: true, load: async () => {
            const [co, w, pr, re] = await Promise.all([wb(iso2, 'EN.GHG.CO2.PC.CE.AR5'), wb('WLD', 'EN.GHG.CO2.PC.CE.AR5'), wb(iso2, 'ER.LND.PTLD.ZS'), wb(iso2, 'EG.FEC.RNEW.ZS')].map(soft));
            if (co.error && pr.error && re.error) throw new Error('no answer');
            return { co: co.error ? null : co, w: w.error ? null : w, pr: pr.error ? null : pr, re: re.error ? null : re };
        },
        html: (d) => {
            const end = (a) => a[a.length - 1], t1 = (v) => Math.round(v * 10) / 10, W = { fire: 'A hotter world dries plants out faster, so fire weather comes more often.', flood: 'Warm air holds more water, so heavy rain gets heavier.', dry: 'Heat pulls water out of soil and plants, so dry spells bite harder.', TC: 'Warmer seas give storms more fuel and more rain.', place: 'A hotter world means hotter summers and heavier downpours.' }[kind];
            let co = '';
            if (d.co) { const e = end(d.co), g = d.co.find(x => x.y === 1990), w = d.w && end(d.w); co = '<li><b style="--k:#5C5F66">Pollution per person: ' + t1(e.v) + ' tonnes of CO₂</b><span>' + (w ? 'The world average is ' + t1(w.v) + '. ' : '') + (g ? 'In 1990 it was ' + t1(g.v) + '.' : '') + ' The goal is close to zero by around 2050.</span></li>'; }
            const pr = d.pr ? '<li><b style="--k:#2F7D3E">Land kept for nature: ' + t1(end(d.pr).v) + '%</b><span>Countries agreed to protect 30% of the planet’s land by 2030.</span></li>' : '';
            const re = d.re ? '<li><b style="--k:#E0A100">Clean, renewable energy: ' + Math.round(end(d.re).v) + '% in ' + end(d.re).y + '</b><span>' + (d.re[0].y <= 1995 ? 'It was ' + Math.round(d.re[0].v) + '% in ' + d.re[0].y + '. ' : '') + 'The rest is mostly coal, oil and gas.</span></li>' : '';
            const low = d.co && d.w && end(d.co).v < end(d.w).v * 0.5;
            return (W ? '<p>' + W + '</p>' : '<p>This kind of event is not caused by climate change. But a hotter, poorer or badly planned place finds it harder to recover.</p>') + '<p>Where ' + esc(name) + ' stands:</p><ul class="xp-hit">' + co + pr + re + '</ul>' +
                (low ? '<p>People here put out far less pollution than most of the world, yet still live with the damage. That is what people mean by <b>climate justice</b>.</p>' : '') +
                '<p><b>What it has to do with you:</b> the food you buy, the air you breathe and the animals that pass through your area are joined up with places like this one.</p>';
        },
        limit: W0(kind) + 'Country averages hide who pollutes most inside the country.', src: 'World Bank (EDGAR, UNEP-WCMC, IEA) · UN biodiversity goal for 2030',
    });
    function W0(kind) { return /^(fire|flood|dry|TC)$/.test(kind) ? 'We cannot say climate change caused this one event. We can say it makes events like it more likely or stronger. ' : ''; }

    // ---------- what is hitting the country now ----------

    const HITS = [
        [/flood|surge|coastal|rainfall|rain/i, 'Water', 'Water can block roads, spoil drinking water and get into basements and low homes.', 'Fields too wet to work, seed washed away, animals stuck.', 'Salmon eggs, ground nests and burrows can be washed out.'],
        [/snow|blizzard|winter|ice|freezing|squall/i, 'Snow and ice', 'Roads get slippery, power can go out and people get cut off.', 'Animals need extra feed and unfrozen water.', 'Deer, birds and other animals burn energy just to find food under the snow.'],
        [/cold|frost|chill|arctic/i, 'Cold', 'Skin freezes fast. People without a warm home are in the most danger.', 'Newborn animals and winter crops can die.', 'Small birds must eat all day to live through one night.'],
        [/heat|hot/i, 'Heat', 'Older people, babies and people who work outside are in the most danger.', 'Crops wilt and cows give less milk.', 'Streams get too warm for fish.'],
        [/wind|gale|storm|thunder|tornado|hurricane|tropical/i, 'Wind', 'Trees and power lines come down.', 'Barns, greenhouses and fruit can be damaged.', 'Nests and old hollow trees are lost.'],
        [/fire|smoke|air quality/i, 'Fire and smoke', 'Smoke hurts lungs hundreds of kilometres away.', 'Workers cannot stay outside and animals breathe the smoke too.', 'Forest homes are lost for years.'],
        [/fog/i, 'Fog', 'Drivers and boats cannot see far.', 'Little harm to farms.', 'Birds that travel at night can lose their way and hit lit buildings.'],
        [/avalanche/i, 'Avalanche', 'Mountain roads and trails become deadly.', 'Little harm to farms.', 'Animals on steep slopes can be buried.'],
        [/./, 'Weather', 'Check the official page for what to do.', 'It depends on the season.', 'It depends on the season.'],
    ];
    const national = (cc) => once('nat' + cc + Math.floor(Date.now() / 6e5), async () => {
        let list = [];
        if (cc === 'ca') {
            const j = await getJSON('https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=1000');
            list = (j.features || []).filter(f => { const p = f.properties || {}; return f.geometry && !/ended|cancel/i.test(p.status_en || '') && (!p.expiration_datetime || Date.parse(p.expiration_datetime) > Date.now()); }).map(f => ({ name: f.properties.alert_name_en || 'alert', colour: (f.properties.risk_colour_en || 'yellow').toLowerCase(), where: f.properties.province || '', g: f.geometry }));
        } else if (cc === 'us') {
            const s = map.getSource('intel-nwsalerts-source');
            list = ((s && s._data && s._data.features) || []).filter(f => f.geometry && /Polygon/.test(f.geometry.type)).map(f => ({ name: f.properties.event || 'alert', colour: /Extreme/.test(f.properties.severity) ? 'red' : /Severe/.test(f.properties.severity) ? 'orange' : 'yellow', where: '', g: f.geometry }));
        } else return null;
        const by = new Map();
        list.forEach(x => { const k = x.name.toLowerCase(); if (!by.has(k)) by.set(k, { name: x.name.charAt(0).toUpperCase() + x.name.slice(1), n: 0, sev: 0, f: [] }); const e = by.get(k); e.n++; e.sev = Math.max(e.sev, x.colour === 'red' ? 3 : x.colour === 'orange' ? 2 : 1); e.f.push({ type: 'Feature', properties: { colour: x.colour }, geometry: x.g }); });
        return { groups: Array.from(by.values()).sort((a, b) => (/warning/i.test(b.name) - /warning/i.test(a.name)) || b.sev - a.sev || b.n - a.n), by: cc === 'ca' ? 'Environment and Climate Change Canada' : 'US National Weather Service', url: cc === 'ca' ? 'https://weather.gc.ca/' : 'https://www.weather.gov/', all: { type: 'FeatureCollection', features: Array.from(by.values()).flatMap(e => e.f) } };
    });
    const warnStory = (g, C, nat, c) => {
        const h = HITS.find(x => x[0].test(g.name));
        return [
            { s: 'now', h: g.name + ' across ' + C.name, dots: true, load: async () => 1, draw: () => { shape({ type: 'FeatureCollection', features: g.f }); let q = [180, 90, -180, -90]; const walk = (a) => typeof a[0] === 'number' ? (q = [Math.min(q[0], a[0]), Math.min(q[1], a[1]), Math.max(q[2], a[0]), Math.max(q[3], a[1])]) : a.forEach(walk); g.f.forEach(f => walk(f.geometry.coordinates)); fit(q, 7); },
                html: () => '<p>The government has put out this warning for <b>' + g.n + ' area' + (g.n === 1 ? '' : 's') + '</b>. They are the coloured shapes on the map: yellow, then orange, then red for the most serious.</p><p><a href="' + nat.url + '" target="_blank" rel="noopener">What to do: official page</a></p>',
                limit: 'Warning areas follow office borders, not the weather. The line is where the paperwork stops.', src: nat.by },
            { s: 'people', h: 'Who does it hurt?', dots: true, load: () => soft(within6(fared(C.iso2))), draw: () => shape({ type: 'FeatureCollection', features: g.f }),
                html: (d) => '<p><b>People in towns.</b> ' + h[2] + '</p><p><b>Farmers.</b> ' + farmLine(d, C.name) + h[3] + '</p><p><b>Animals.</b> ' + h[4] + '</p>',
                limit: 'This is what this kind of weather usually does. Nobody has counted the damage from this one yet.', src: 'General knowledge · World Bank' },
            animalChapter(c, 'you'), travelChapter(c, 'you'), landChapter(c, 'you'), yearsChapter(C.iso2, C.name), farmChapter(C.iso2, C.name), climateChapter(C.iso2, C.name, /flood|rain|surge/i.test(g.name) ? 'flood' : /heat/i.test(g.name) ? 'place' : 'place'),
        ];
    };
    /** Events the world list holds for a country in the last week, biggest first. */
    const countryNow = (name) => once('cn' + name, async () => {
        const h = await window.PlaceHazards.history(name), rank = { Red: 3, Orange: 2, Green: 1 };
        if (!h || h.error) throw new Error('GDACS did not answer');
        return h.events.filter(e => Date.now() - Date.parse(e.to || e.from) < 8 * DAY).sort((a, b) => (rank[b.alert] - rank[a.alert]) || String(b.from).localeCompare(a.from));
    });

    // ============================================================
    //  The stories
    // ============================================================

    const tail = (C, kind) => C.iso2 ? [yearsChapter(C.iso2, C.name), farmChapter(C.iso2, C.name), climateChapter(C.iso2, C.name, kind)] : [];
    const codeOf = (name) => {
        const n = String(name || '').trim().toLowerCase(); if (!n) return undefined;
        const odd = { 'democratic republic of congo': 'CD', 'congo': 'CG', 'russian federation': 'RU', 'united states of america': 'US', 'viet nam': 'VN', 'myanmar': 'MM', "cote d'ivoire": 'CI', "côte d'ivoire": 'CI', 'türkiye': 'TR', 'turkey': 'TR', 'iran, islamic republic of': 'IR', 'syrian arab republic': 'SY', 'united republic of tanzania': 'TZ', 'czech republic': 'CZ', "lao people's democratic republic": 'LA' };
        if (odd[n]) return odd[n];
        try { const N = new Intl.DisplayNames(['en'], { type: 'region' }); for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) { const k = String.fromCharCode(a, b); if (N.of(k).toLowerCase() === n) return k; } } catch (e) { /* old engines */ }
        return undefined;
    };
    const countryOf = (r) => { const x = countryIn(r); x.iso2 = x.iso2 || codeOf(x.name); return x; };
    const countryIn = (r) => { const f = (r.geometry && r.geometry.features || []).map(x => x.properties && x.properties.affectedcountries).find(x => x && x.length); return { iso2: r.iso2 || (f && f[0].iso2), name: (f && f[0].countryname) || (r.countries || [])[0] || String(r.country || '').split(',')[0], all: f || [] }; };
    const ALERT = { Green: 'a <b>low</b> alert', Orange: 'a <b>middle</b> alert', Red: 'the <b>highest</b> alert' };
    const outline = (r) => { if (r.geometry && r.geometry.area) shape({ type: 'Feature', properties: {}, geometry: r.geometry.area }, '#B23A00'); };
    const townsText = (r, c, k) => { const t = towns(c, k), big3 = t.slice(0, 3); return t.length ? 'Towns within ' + k + ' km: <b>' + esc(big3.map(x => x.name).join(', ')) + '</b>' + (t.length > 3 ? ' and ' + (t.length - 3) + ' more' : '') + '.' : 'No listed town is within ' + k + ' km. That does not mean nobody lives here: small villages, farms and camps are missing from the town list.'; };

    const fire = (r) => {
        const C = countryOf(r), c = r.centroid, ha = Number((String((r.severity && r.severity.value) || '').match(/([\d.,]+)\s*ha/i) || [])[1]?.replace(/,/g, '')) || null;
        return [
            { h: 'What is happening', load: async () => 1, dots: true, draw: () => { outline(r); fit(boxOf(r.geometry && r.geometry.area, c, 20, 3), 10.5); },
                html: () => '<p>A fire has been burning in <b>' + esc(C.name) + '</b> since ' + day(r.from) + '. ' + (ha ? 'The alert says it has burnt about <b>' + num(ha) + ' hectares</b>, about ' + num(pitches(ha / 100)) + ' football pitches.' : '') + '</p><p>The line on the map is the fire area. Red marks are heat a satellite felt from space.</p>',
                limit: 'It is ' + (ALERT[r.alert] || 'on the alert list') + '. That colour is set by how big the fire is and how many people are counted nearby. A small number of people can still lose everything.', src: 'GDACS, the UN and EU alert system · NASA FIRMS' },
            { h: 'See it from space', load: () => fireData(r), draw: async (d) => { fit(d.bbox); edge(r); await twoDays(d, 'truecolor', r.geometry && r.geometry.area); },
                html: () => '<p>This is what you would see from up there. Drag the line between before and after.</p><p>Look for dark patches that were not there before. That is ash and burnt ground. White streaks can be smoke or cloud.</p>',
                limit: 'The satellite passes every few days. Between passes, nobody was looking.', src: 'Sentinel-2, red, green and blue bands' },
            { h: 'See what your eyes cannot', load: () => fireData(r), draw: async (d) => { fit(d.bbox); edge(r); await twoDays(d, 'burnscar', r.geometry && r.geometry.area); },
                html: () => '<p>This picture uses heat-sensing light that eyes cannot see.</p><p><b>Green</b> is living plants. <b>Red or brown</b> is burnt or bare ground, and pale pink is dry sand. <b>Glowing orange</b> is flame. This light also gets through thin smoke.</p>',
                limit: 'Dry bare soil can look a lot like burnt ground. That is why we compare it with the picture from before.', src: 'Sentinel-2, bands B12, B8A and B4' },
            { h: 'How much really burnt?', load: () => fireBurn(r), draw: async (d) => { fit(d.bbox); if (d.after) tiles(await scene(d.after, 'truecolor')); if (d.g) paint(d.g, [255, 60, 30]); edge(r); },
                html: (d) => { const s = d.m.sensitivity, lo = Math.min(s.lower.netKm2, s.upper.netKm2), hi = Math.max(s.lower.netKm2, s.upper.netKm2);
                    return '<p>We compared the two pictures dot by dot. <b>' + num(d.km2 * 100) + ' hectares</b> in this view changed the way burnt ground does (red on the map).</p>' + (ha ? '<p>The alert said ' + num(ha) + '. ' + (d.km2 * 100 > ha * 1.25 ? 'Our count is higher. It also takes in other burns nearby and dry ground that looks burnt.' : d.km2 * 100 < ha * 0.75 ? 'Our count is lower. The alert is drawn from a blurrier satellite, and the fire may have grown since our picture.' : 'The two agree fairly well.') + '</p>' : '') + '<p class="xp-small">With a stricter or looser test it would be ' + num(lo * 100) + ' to ' + num(hi * 100) + ' hectares.' + (d.hiddenPct > 4 ? ' Cloud hid ' + d.hiddenPct + '% of the view.' : '') + '</p>'; },
                limit: 'One number looks certain. It is not: it depends on the satellite, the day and where you draw the line between burnt and not burnt.', src: 'EcoLens count from Sentinel-2 (burn index, dNBR)' },
            { h: 'Who does it hurt?', load: async () => { const [b, w] = await Promise.all([fireBurn(r), soft(C.iso2 ? within6(fared(C.iso2)) : null)]); const t = towns(c, 150).sort((x, y) => x.km - y.km)[0]; const s = t ? await soft(air(t)) : null; return { b, w, t, s }; }, draw: (d) => { fit(d.b.bbox); if (d.b.g) paint(d.b.g, [178, 34, 12]); edge(r); },
                html: (d) => '<p>What the burnt ground was used for:</p>' + useWords(d.b.use, 'burnt') + '<p><b>Farmers and herders.</b> ' + (farmLine(d.w, C.name) || 'The figure for how many people farm here did not arrive.') + '</p><p><b>Towns.</b> ' + (d.t ? esc(d.t.name) + ' is about ' + num(d.t.km) + ' km away. ' + (typeof d.s === 'number' ? 'Fine smoke and dust in its air over the last day: <b>' + Math.round(d.s) + '</b>. ' + (d.s > 15 ? 'The World Health Organization says a day should stay under 15, so this can hurt lungs.' : 'That is under the World Health Organization daily limit of 15.') : 'Its air reading did not answer.') : 'No listed town is within 150 km.') + '</p>',
                limit: 'The land-use map is from 2021. The air number is a computer model and counts all dust and smoke, not only this fire. Nobody has counted homes or animals here.', src: 'Sentinel-2 · ESA WorldCover · Open-Meteo (Copernicus CAMS) · World Bank' },
            { h: 'Why here, why now?', load: () => rain90(c), dots: true, draw: () => { outline(r); fit(box(c, 60), 9); },
                html: (d) => '<p>Fire needs dry plants, a spark and wind.</p><p>In the last 90 days this place got <b>' + d.last90 + ' mm</b> of rain. A usual year brings ' + d.normal90 + ' mm. ' + (d.ratio < 75 ? 'So the plants had <b>less water than usual</b> and dry out faster.' : d.ratio > 125 ? 'So it was <b>wetter than usual</b>. Rain grows more grass, and that grass becomes fuel once it dries.' : 'That is close to normal, so lack of rain alone does not explain this fire.') + '</p>',
                limit: 'A satellite sees the fire, not the spark. People burn grass on purpose to farm, graze animals and care for land. Lightning starts fires too. We do not know which it was.', src: 'Rain: NASA POWER · usual is 1992 to 2020' },
            hotspotChapter(c), animalChapter(c, 'this fire', async () => ({ use: (await fireBurn(r)).use, verb: 'burnt' })), travelChapter(c, 'this fire'), landChapter(c, 'this spot'), ...tail(C, 'fire'),
        ];
    };

    const flood = (r) => {
        const C = countryOf(r), c = r.centroid;
        return [
            { h: 'What is happening', load: async () => 1, dots: true, draw: () => { outline(r); fit(box(c, 30), 10); },
                html: () => '<p>A flood was reported in <b>' + esc(C.name) + '</b> on ' + day(r.from) + '.</p>',
                limit: 'The alert gives this flood ' + (r.geometry && r.geometry.area ? 'a rough area' : 'only one pin, with no shape') + '. The real flood can be many kilometres from the pin.', src: 'GDACS · rain, snow and forecast: Open-Meteo · usual rain: NASA POWER, 1991 to 2020' },
            { h: 'Radar: seeing through the cloud', load: () => floodData(r), open: 'swipe', views: (d) => d.nopass || !d.before ? [] : [['swipe', 'Before and after'], ['change', 'Only what changed']],
                draw: async (d, v) => {
                    fit(d.bbox);
                    if (d.nopass || !d.before) { const s = d.nopass ? d.last : d.after; if (s) tiles(await scene(s, 'vv')); return; }
                    if (v === 'change') { const my = story.token, x = await floodWater(r); if (!story || story.token !== my || story.view !== v) return; clearMap(); story.swipe = false; story.left = null; const pic = await scene(x.after, 'vv'); if (story.view !== v) return; tiles(pic); changes(x); spotPins(x); return; }
                    if (window.EOLayers) window.EOLayers.hide(LAYER);
                    const x = story && story.extra; clearMap(); await twoDays(x && x.after ? x : d, 'vv');
                    if (x && x.spots) spotPins(x);
                },
                later: (d) => d.nopass || !d.before ? Promise.resolve(null) : floodWater(r), drawLater: (x) => { if (story.view !== 'swipe') return; if (x.first) return setView('swipe'); if (story.swipe) spotPins(x); },
                html: (d, v, x) => d.nopass ? '<p>Floods come with cloud, and cloud blocks normal cameras. Radar sends its own signal straight through.</p><p><b>But no radar satellite has passed since this flood began.</b> The last pass was ' + (d.last ? day(d.last.datetime) : 'not found') + ', shown here.' + (d.next ? ' The next is expected around <b>' + day(d.next) + '</b>.' : '') + ' Until then nobody can map this flood from space with it.</p>'
                    : !d.before ? '<p>This is the radar picture from ' + day(d.after.datetime) + '. There is no earlier picture from the same side to compare it with, so we cannot say which water is new.</p>'
                    : !x ? wait('Measuring both pictures, point by point, to see what really changed…') : x.error ? '<p>The pictures are here, but the count did not come back. Smooth water is black: look for black that is only on the right.</p>' : window.RadarRead.html(x, x),
                limit: 'Radar misses water between buildings and under trees. So it can miss floods in the very places where many people live. Smooth sand, tarmac and wet snow can look like water.', src: 'Sentinel-1 radar (VV), 30 m · ground cover: ESA WorldCover 2021 · weather: Open-Meteo' },
            { h: 'Where the new water is', load: () => floodWater(r), draw: async (d) => { fit(d.bbox); if (d.after) tiles(await scene(d.after, 'vv')); if (d.g) { paint(d.g, [30, 120, 255]); spotPins(d); } },
                html: (d) => d.nopass ? '<p>We cannot measure this yet: no radar pass since the flood began.' + (d.next ? ' Come back around ' + day(d.next) + '.' : '') + '</p>' : !d.before ? '<p>There is no earlier pass on the same track to compare with.</p>'
                    : '<p>Blue is ground that was not water on ' + day(d.before.datetime) + ' but looks like water on ' + day(d.after.datetime) + ': <b>' + area(d.km2) + '</b> in a square about 24 km wide.</p>' + (d.verdict === 'yes' ? '' : '<p>' + (d.verdict === 'maybe' ? 'We are not sure about it: ' + (d.snowy ? 'wet snow can look the same.' : 'it is only a little more than changes here without a flood.') : 'That is too little to call a flood. The water may have drained before the satellite came, or it is in town where radar struggles.') + '</p>') + '<p>What that ground is used for:</p>' + useWords(d.use, 'flooded'),
                limit: 'Wet, flat fields and calm sand can look like water to radar. This is a first look, not a survey.', src: 'EcoLens count from Sentinel-1 · land use: ESA WorldCover 2021' },
            { h: 'Who does it hurt?', load: () => soft(C.iso2 ? within6(fared(C.iso2)) : null), dots: true, draw: () => { fit(box(c, 50), 9.5); pins(townPins(towns(c, 50))); }, later: () => window.OSMInfra.read({ center: c, span: 0.2 }), drawLater: (x) => { fit(box(c, 22), 11); pins(townPins(towns(c, 50)).concat(infraPins(x.facilities))); },
                html: (d, v, x) => '<p><b>Towns.</b> ' + townsText(r, c, 50) + ' Floods cut roads, close schools and spoil drinking water even where houses stay dry.</p><p><b>Farmers.</b> ' + farmLine(d, C.name) + 'A flood at planting or harvest time can cost a whole season.</p><p><b>It is not equal.</b> Low land by rivers is often the cheapest land, so people with less money can end up living where it floods.</p>' + infraWords(x, 'near the pin'),
                limit: 'No one has counted the people affected in the data we read. We will not guess a number.', src: 'GeoNames · World Bank' },
            { h: 'Has water been here before?', load: async () => 1, draw: () => { fit(box(c, 14), 12); tiles({ tiles: window.EOCatalog.GSW.tiles('occurrence'), maxzoom: 13, label: 'Where water has stood, 1984 to 2021', attribution: 'JRC Global Surface Water' }); },
                html: () => '<p>Satellites have watched for water here since 1984.</p><p><b>Blue to purple</b> is where water usually is: rivers, lakes, sea. <b>Pink to red</b> is where it only sometimes comes. Homes on the pink have been under water before.</p>',
                limit: 'A short flood under cloud was never recorded. No colour does not mean it never flooded.', src: 'Landsat, 1984 to 2021 (JRC Global Surface Water)' },
            animalChapter(c, 'this flood', async () => ({ use: (await floodWater(r)).use, verb: 'flooded' })), travelChapter(c, 'this flood'), landChapter(c, 'this spot'), ...tail(C, 'flood'),
        ];
    };

    const dry = (r) => {
        const C = countryOf(r), n = (r.countries || []).length;
        const nameOf = (d) => d.site ? d.site.name + (d.site.country && d.site.country !== d.site.name ? ', ' + d.site.country : '') : 'the middle of the area';
        const site = (d) => (d.site && C.all.find(x => x.countryname === d.site.country || x.countryname === d.site.name)) || (d.site && codeOf(d.site.country || d.site.name) && { iso2: codeOf(d.site.country || d.site.name), countryname: d.site.country || d.site.name }) || C.all[0] || { iso2: C.iso2, countryname: C.name };
        return [
            { h: 'What is happening', load: async () => 1, dots: true, draw: () => { if (r.geometry && r.geometry.area) fit(window.EventRecord.bboxOf(r.geometry.area), 7); },
                html: () => '<p>It has been too dry for too long' + (n > 1 ? ' across parts of <b>' + n + ' countries</b>' : ' in <b>' + esc(C.name) + '</b>') + '. It began around <b>' + new Date(r.from).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) + '</b>.</p><p>The brown shape is where crops are likely to be short of water. A drought is slow. There is no bang, so it rarely makes the news.</p>',
                limit: 'The shape comes from a computer model using rain, soil and plants. Real farms do not stop at its edge.', src: 'GDACS · Copernicus Global Drought Observatory' },
            { h: 'Look closer: are the plants dying?', load: () => dryData(r), draw: async (d) => { fit(d.bbox); if (d.none) return; const [a, b] = await Promise.all([dated(d.before, 'falsecolor', 'A year ago: ' + dayYear(d.before.datetime)), dated(d.after, 'falsecolor', 'Now: ' + dayYear(d.after.datetime))]); both(a, b); },
                html: (d) => d.none ? '<p>No clear picture was found for both years: too much cloud over ' + esc(nameOf(d)) + '.</p>' : '<p>This is <b>' + esc(nameOf(d)) + '</b>, a place on the drought list' + (d.crops ? ' where about ' + d.crops + '% of the view is farmland' : '') + '. Same time of year, one year apart.</p><p>' + RED + ' Less red means fewer or weaker plants.</p>',
                limit: 'This is one place, not the whole drought. Farmers may also have harvested or changed crops between the two pictures.', src: 'Sentinel-2, near-infrared, red and green bands' },
            { h: 'How much green was lost?', load: () => dryData(r), draw: async (d) => { fit(d.bbox); if (d.after) tiles(await scene(d.after, 'truecolor')); if (d.g) paint(d.g, [255, 140, 0]); },
                html: (d) => d.none ? '<p>We could not measure it: cloud covered one of the years.</p>' : '<p>We scored every dot for how alive its plants are (this is called NDVI). Orange had healthy plants last year and does not now: <b>' + area(d.km2) + '</b>. <b>' + area(d.gain) + '</b> went the other way and got greener.</p>' + (d.use ? '<p>Of the lost green, <b>' + area(d.use.crops || 0) + '</b> was farm fields and <b>' + area((d.use.grass || 0) + (d.use.bush || 0)) + '</b> was grass or bush that animals eat.</p>' : '') + (d.gain < 1 && d.km2 < 1 ? '<p>That is almost nothing. This place had very little thick green in either year, so there was little left to lose. That is common in dry farming land after harvest.</p>' : d.gain > d.km2 ? '<p>So here the plants look better than last year. A drought alert over a region does not mean every field is dry.</p>' : ''),
                limit: 'Two pictures show a difference, not the cause. ' + 'Rain that fell the week before a picture can change it.', src: 'EcoLens count from Sentinel-2 · land use: ESA WorldCover 2021' },
            { h: 'Why is it so dry?', load: async () => { const d = await dryData(r); return { d, rain: await rain90(d.center) }; }, dots: true, draw: (x) => fit(box(x.d.center, 120), 8),
                html: (x) => '<p>Rain at ' + esc(nameOf(x.d)) + ' in the last 90 days: <b>' + x.rain.last90 + ' mm</b>. Usual for these dates: ' + x.rain.normal90 + ' mm. ' + (x.rain.ratio < 85 ? 'That is only <b>' + x.rain.ratio + '%</b> of normal.' : x.rain.ratio > 115 ? 'That is <b>more</b> than normal. The dry spell may be easing here, but plants and wells take longer to recover.' : 'That is close to normal here lately. The trouble may come from the dry months before.') + '</p><p>Weather is half of it. The other half is who has a well, a pump or savings, and who depends on rain alone.</p>',
                limit: 'Rain here is from a weather model, not a rain gauge.', src: 'NASA POWER · usual is 1992 to 2020' },
            { h: 'Who does it hurt?', load: async () => { const d = await dryData(r), s = site(d); return { d, s, w: await soft(s.iso2 ? within6(fared(s.iso2)) : null) }; }, dots: true, draw: () => { if (r.geometry && r.geometry.area) fit(window.EventRecord.bboxOf(r.geometry.area), 7); },
                html: (x) => '<p><b>Farmers.</b> ' + farmLine(x.w, x.s.countryname) + 'With no rain there is less to sell and less to eat at home.</p><p><b>Herders.</b> Grass runs out, so animals are sold cheap or die.</p><p><b>Cities.</b> Food can cost more and taps can run low. People leave dry farms to look for work in town.</p>' + (x.d.hot.length ? '<p>Hardest-hit areas on the list: <b>' + esc(x.d.hot.slice(0, 4).map(h => h.name).join(', ')) + '</b>.</p>' : ''),
                limit: 'The first three points are what droughts usually do. We have not counted them here. The drought list counts land, not people.', src: 'World Bank · GDACS' },
            { s: 'nature', h: 'The animals that live here', lazy: async () => { const d = await dryData(r); return animalChapter(d.center, nameOf(d)); } },
            { s: 'nature', h: 'Follow one of them through the year', lazy: async () => { const d = await dryData(r); return travelChapter(d.center, nameOf(d)); } },
            { s: 'years', h: 'What people have changed here since the 1980s', lazy: async () => { const d = await dryData(r); return landChapter(d.center, nameOf(d)); } },
            { s: 'years', lazy: async () => { const s = site(await dryData(r)); return yearsChapter(s.iso2, s.countryname); }, h: 'How the country has fared over the years' },
            { s: 'years', lazy: async () => { const s = site(await dryData(r)); return farmChapter(s.iso2, s.countryname); }, h: 'How its farmers have fared' },
            { s: 'years', lazy: async () => { const s = site(await dryData(r)); return climateChapter(s.iso2, s.countryname, 'dry'); }, h: 'How this ties to climate goals, and to you' },
        ];
    };

    const other = (r) => {
        const C = countryOf(r), c = r.type === 'TC' && r.latestObs ? [r.latestObs.lon, r.latestObs.lat] : r.centroid, k = r.type === 'EQ' ? 100 : r.type === 'VO' ? 50 : 300;
        const T = { EQ: ['Why did the ground shake?', 'The Earth’s skin is broken into huge plates that push on each other. When a stuck part slips, the ground jumps. The deeper it starts, the more the shaking fades on the way up.', 'Shaking does not kill most people. Weak buildings do. Two towns with the same shaking can end up very differently if one could afford strong walls.'],
            TC: ['Why does a storm like this form?', 'Warm sea water feeds it like fuel. It spins, grows, and weakens once it moves over land or cold water.', 'Wind is only part of it. Floods from rain and from the sea often do more harm, and they reach places outside the wind lines on this map.'],
            VO: ['Why is it erupting?', 'Hot melted rock and gas push up from below. When the pressure wins, ash, gas or lava comes out.', 'Ash hurts people far away: it covers crops, dirties water, makes animals sick and stops planes.'] }[r.type] || ['Why?', '', ''];
        const faults = (on) => { if (r.type === 'EQ' && window.WorldHazards) window.WorldHazards.setFaults(on); };
        return [
            { h: 'What is happening', load: async () => 1, dots: true, html: () => '<p>' + (story.say || '') + '</p>' + (story.drawn ? '<p>' + esc(story.drawn) + '</p>' : ''), draw: () => 0, limit: 'It is ' + (ALERT[r.alert] || 'on the alert list') + '. That colour is a computer’s first guess at how much help may be needed.', src: 'GDACS, the UN and EU alert system' },
            { h: T[0], load: async () => 1, dots: true, html: () => '<p>' + T[1] + '</p>' + (r.type === 'EQ' ? '<p>Lines on the map are known cracks where this has happened before.</p>' : ''), draw: () => { faults(true); fit(box(c, k * 1.4), 8); }, undraw: () => faults(false), limit: 'We can explain the cause. Nobody can say the day it will happen again.', src: r.type === 'EQ' ? 'GEM Global Active Faults' : 'General science' },
            { h: 'Who does it hurt?', load: () => soft(C.iso2 ? within6(fared(C.iso2)) : null), dots: true, draw: () => { fit(box(c, k), 9); pins(townPins(towns(c, k))); }, html: (d) => '<p><b>Towns.</b> ' + townsText(r, c, k) + '</p><p>' + T[2] + '</p><p><b>Farmers.</b> ' + (farmLine(d, C.name) || 'The figure for how many people farm here did not arrive.') + '</p>', limit: 'We have no count of damage here, so we do not give one.', src: 'GeoNames · World Bank' },
            animalChapter(c, 'here'), travelChapter(c, 'here'), landChapter(c, 'this spot'), ...tail(C, r.type),
        ];
    };

    const heatChapter = (c, name) => ({
        h: 'Where it gets hottest', load: () => window.PlaceChange.heatTrees(c), draw: (d) => { if (d && d.ok) { fit(box(c, 6), 13); tiles({ tiles: [d.tiles], maxzoom: 14, opacity: 0.8, label: 'Ground temperature, ' + d.date, attribution: 'Landsat surface temperature · USGS via Microsoft Planetary Computer' }); } },
        later: async (d) => { const l = await window.PlaceChange.heatPlaces(c, d, await namesNear(c, 5.4)); return ends(l); },
        drawLater: (x) => rankPins(x, (p) => Math.round(p.c) + '°C', HOTCOOL),
        html: (d, v, x) => {
            if (!d || !d.ok) return err('No clear picture was found to measure heat here.');
            const mo = +d.date.slice(5, 7), cool = c[1] > 8 ? [11, 12, 1, 2].includes(mo) : c[1] < -8 ? [5, 6, 7, 8].includes(mo) : false, deg = (q) => Math.round(q) + '°C', nm = (p) => '<b>' + esc(p.name) + '</b>', ok = x && x.spots;
            let t = '<p>This is how hot the <b>ground</b> was on the morning of ' + dayYear(d.date) + '. The brighter the colour, the hotter the ground.' + (cool ? ' <b>This was in the cool season.</b> Cloud hides the hot months here, when the ground gets hotter than this.' : '') + '</p>';
            if (ok) {
                const h = x.spots[0], l = x.spots[x.n], gap = Math.round(h.c) - Math.round(l.c);
                t += gap < 2 ? '<p>The parts of ' + esc(name) + ' were nearly the same: from ' + deg(l.c) + ' in ' + nm(l) + ' to ' + deg(h.c) + ' in ' + nm(h) + '. No part gets much relief.</p>'
                    : '<p>' + nm(h) + ' was the hottest part we measured, at <b>' + deg(h.c) + '</b>. ' + nm(l) + ' was the coolest, at <b>' + deg(l.c) + '</b>. Same place, same morning, <b>' + gap + '°C apart</b>.</p>' +
                    (l.green - h.green >= 8 ? '<p><b>The plants help explain it.</b> Thick plants cover ' + l.green + '% of ' + esc(l.name) + ' but ' + (h.green < 1 ? 'almost none' : 'only ' + h.green + '%') + ' of ' + esc(h.name) + '. Leaves shade and cool the ground. Roofs, roads and bare soil soak up the sun.</p>'
                        : '<p><b>Plants alone do not explain it here.</b> Both have a similar amount of thick green. Other things can matter more: big dark roofs, bare soil or sand, height, or being close to water.</p>');
                t += rank(x, ['Hottest parts', 'Coolest parts'], (p) => deg(p.c), (p) => p.green < 1 ? 'almost no thick plants' : p.green + '% thick plants', 'Each number is the average within 600 m of the name, for ' + x.all + ' named parts.', HOTCOOL);
            } else if (!x) t += wait('Measuring each part of ' + esc(name) + ' by name…');
            else t += '<p>' + (/too few/.test(x.error) ? 'The street map has too few named parts here to compare them one by one' : 'The part-by-part numbers did not arrive') + ', so here is the area as a whole.</p>';
            return t + (d.diff == null ? '<p><b>Across the whole area:</b> ' + (d.greenC == null ? 'there are almost no thick plants here to cool the ground.' : 'almost everything is covered in plants.') + '</p>' : d.diff > 0 ? '<p><b>Across the whole area:</b> bare and hard ground averaged ' + deg(d.bareC) + '. Ground under thick plants averaged ' + deg(d.greenC) + '.</p>' : '<p><b>Across the whole area:</b> ground under thick plants (' + deg(d.greenC) + ') was not cooler than bare and hard ground (' + deg(d.bareC) + ') that morning.</p>') +
                '<p><b>What it means:</b> in a heatwave the bright parts heat up most. It is hardest on older people, small children, people who work outside and anyone in a home without cooling.</p>';
        },
        limit: 'This is how hot the ground was on one morning, not the air you feel. It does not know which homes have cooling. Sea, lakes and rivers look dark because water stays cool.', src: 'Landsat heat sensor · names from OpenStreetMap',
    });
    const placeStory = (p) => {
        const c = [p.lon, p.lat];
        const country = () => once('cc' + c.join(), async () => { for (let i = 0; i < 25; i++) { const q = window.Understand.region && window.Understand.region(); if (q && q.cc) return { iso2: q.cc.toUpperCase(), name: q.country }; await new Promise(z => setTimeout(z, 600)); } throw new Error('country not found'); });
        return [
            Object.assign(landChapter(c, p.name), { s: 'now' }),
            ...groundChapter(c, p.name), heatChapter(c, p.name),
            { s: 'people', h: 'Who feels it here', load: async () => { const u = await landUse(box(c, 9)), n = {}; let t = 0; u.data.forEach(v => { const k = USE[v]; if (k) { n[k] = (n[k] || 0) + 1; t++; } }); const cc = await soft(country()); return { n, t, cc, at: u.at }; },
                later: async (d) => { const l = (await namesNear(c, 5.4)).map(p => { let t = 0, town = 0, tree = 0; for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) if (i * i + j * j <= 36) { const v = USE[d.at(p.lon + i * 0.1 / (111.32 * Math.cos(p.lat * Math.PI / 180)), p.lat + j * 0.1 / 110.574)]; if (v && v !== 'water') { t++; if (v === 'town') town++; if (v === 'trees') tree++; } } return Object.assign({ town: 100 * town / t, tree: 100 * tree / t, land: t }, p); }).filter(p => p.land > 50).sort((a, b) => b.town - a.town); if (l.length < 2) throw new Error('too few names'); return ends(l); },
                drawLater: (x) => rankPins(x, (p) => pct0(p.town), ['#B00020', '#006400']),
                draw: async () => { fit(box(c, 9), 12); const l = await window.EOCatalog.search({ sensor: 'worldcover', bbox: [c[0] - 0.01, c[1] - 0.01, c[0] + 0.01, c[1] + 0.01], limit: 3 }); const s = l.find(x => /2021/.test(x.id)) || l[0]; if (s) tiles({ scene: s, product: 'map', opacity: 0.8, maxzoom: 14 }); },
                html: (d, v, x) => {
                    const land = d.t - (d.n.water || 0), q = (k) => Math.round(100 * (d.n[k] || 0) / land), top = ['town', 'trees', 'crops', 'grass', 'bush', 'bare', 'wetland', 'mangrove', 'snow'].sort((a, b) => (d.n[b] || 0) - (d.n[a] || 0))[0], h = x && x.spots && x.spots[0], l = x && x.spots && x.spots[x.n];
                    const SAY = { town: 'Town covers more of the land than anything else. When heavy rain falls, most of it runs off roofs and roads into drains. When a heatwave comes, there is less shade to hide in.', trees: 'Trees cover more of the land than anything else. They hold the soil, slow the rain and keep streets cooler. The question is who lives far from them.', crops: 'Farm fields cover more of the land than anything else. When rain comes too late or all at once, farm families lose pay first and shop prices follow.', grass: 'Grass covers more of the land than anything else. It soaks up rain better than a road, but gives far less shade than trees.', bush: 'Low bushes cover more of the land than anything else. In dry months they can burn, and they give little shade.', bare: 'Bare ground covers more of the land than anything else. Rain runs off it fast and it heats up quickly in the sun.' };
                    return '<p>Out of every 100 patches of land around ' + esc(p.name) + ', <b>' + q('town') + (q('town') === 1 ? ' is' : ' are') + ' town and roads</b> and <b>' + q('trees') + (q('trees') === 1 ? ' is' : ' are') + ' trees</b>. ' + (SAY[top] || '') + '</p>' +
                        (h && h.town - l.town >= 10 ? '<p><b>' + esc(h.name) + '</b> is the most built-up part we measured (' + pct0(h.town) + ' town, ' + pct0(h.tree) + ' trees). <b>' + esc(l.name) + '</b> is the least (' + pct0(l.town) + ' town, ' + pct0(l.tree) + ' trees). The same storm or heatwave is harder on ' + esc(h.name) + ': less ground to soak up rain, less shade.</p>' : h ? '<p>The named parts are all built up to about the same degree.</p>' : x ? '' : wait('Measuring each part by name…')) +
                        (h ? rank(x, ['Most built-up', 'Least built-up'], (p) => pct0(p.town), (p) => 'trees: ' + pct0(p.tree), 'Share of land that is town, within 600 m of the name.', ['#B00020', '#006400']) : '') +
                        '<p><b>How to read the colours:</b></p><ul class="xp-hit"><li><b style="--k:#FA0000">Town and roads: ' + q('town') + '%</b><span>Rain runs off fast, so drains and low streets flood first.</span></li><li><b style="--k:#F096FF">Farm fields: ' + q('crops') + '%</b><span>Farmers lose out when rain comes too late, too early or all at once.</span></li><li><b style="--k:#006400">Trees: ' + q('trees') + '%</b><span>Shade, cooler air, and roots that hold soil.</span></li><li><b style="--k:#FFFF4C">Grass: ' + q('grass') + '%</b><span>Parks, lawns and grazing.</span></li></ul>'; },
                limit: 'The map knows what covers the ground. It does not know who is poor, old or without a car, and those are the people hit hardest.', src: 'ESA WorldCover 2021, from Sentinel-1 and Sentinel-2' },
            animalChapter(c, p.name), travelChapter(c, p.name), animalYearsChapter(c, p.name),
            greenChapter(c, p.name), ...(c[1] < 48 && c[1] > -45 ? [stormsBefore(c, p.name)] : []), quakesBefore(c, p.name),
            { s: 'years', h: 'How the country has fared over the years', lazy: async () => { const x = await country(); return yearsChapter(x.iso2, x.name); } },
            { s: 'years', h: 'How its farmers have fared', lazy: async () => { const x = await country(); return farmChapter(x.iso2, x.name); } },
            { s: 'years', h: 'How this ties to climate goals, and to you', lazy: async () => { const x = await country(); return climateChapter(x.iso2, x.name, 'place'); } },
        ];
    };

    // ============================================================
    //  Drawn on the map: wind, shaking, what stands inside, the past
    // ============================================================

    // ---------- what stands there (OpenStreetMap) ----------
    const STAND = [['hospital', 'Hospitals', '#C92A2A', 8], ['school', 'Schools', '#7048E8', 5], ['power', 'Power stations and substations', '#E08E00', 7]];
    const infraPins = (f) => STAND.flatMap(k => (f[k[0]] || []).map(x => ({ lon: x.lon, lat: x.lat, name: k[0] === 'hospital' && x.named ? x.name : '', color: k[2], r: k[3] }))).sort((a, b) => a.r - b.r);
    const infraWords = (x, where, f) => !x ? wait('Looking for hospitals, schools and power stations…') : x.error || !x.ok ? '<p>The street map did not answer, so hospitals and schools are not shown.</p>'
        : '<p>On the street map ' + where + ':</p><ul class="xp-hit">' + STAND.map(k => '<li><b style="--k:' + k[2] + '">' + k[1] + ': ' + ((f || x.facilities)[k[0]] || []).length + '</b></li>').join('') + '</ul><p class="xp-small">Volunteers draw this map. Poorer areas are often half empty on it, so the real number can be higher.</p>';

    // ---------- storms ----------
    const WIND = { 60: ['60 km/h', '#F2B705', 'Hard to walk. Branches break and ferries stop.'], 90: ['90 km/h', '#E8590C', 'Trees fall, roof tiles fly and the power often goes out.'], 120: ['120 km/h', '#B00020', 'Hurricane-force wind. Roofs come off and weak walls fall.'] };
    const windShape = (z, on) => {
        const ks = ['60', '90', '120'].filter(k => z[k]);
        map.addSource('xp-shape', { type: 'geojson', data: { type: 'FeatureCollection', features: ks.map(k => ({ type: 'Feature', properties: { c: WIND[k][1], o: k === on ? 0.5 : 0.12, w: k === on ? 3 : 1 }, geometry: z[k].geometry })) } });
        map.addLayer({ id: 'xp-shape', type: 'fill', source: 'xp-shape', paint: { 'fill-color': ['get', 'c'], 'fill-opacity': ['get', 'o'] } }, label());
        map.addLayer({ id: 'xp-shape-line', type: 'line', source: 'xp-shape', paint: { 'line-color': ['get', 'c'], 'line-width': ['get', 'w'] } }, label());
    };
    const redraw = (fn) => { clearMap(); fn(); };
    const storm = (r) => {
        const base = other(r), C = countryOf(r), z = (r.geometry && r.geometry.zones) || {}, ks = ['120', '90', '60'].filter(k => z[k]);
        const at = r.latestObs ? [r.latestObs.lon, r.latestObs.lat] : r.centroid, hit = ks.find(k => (z[k].towns || []).length), town = hit && z[hit].towns[0], exp = r.population && r.population.exposed120 && r.population.exposed120.value;
        const out = [base[0]];
        if (ks.length) out.push({ h: 'Who gets which wind', load: async () => 1, dots: false, views: () => ks.map(k => [k, WIND[k][0]]).reverse(),
            draw: (d, v) => redraw(() => { windShape(z, String(v)); pins(townPins(z[v].towns || [], WIND[v][1])); fit(window.EventRecord.bboxOf(z[v].geometry), 8); }),
            html: (d, v) => { const t = z[v].towns || []; return '<p>The bright shape is the whole path, past and forecast, where wind has reached or may reach <b>' + WIND[v][0] + '</b>.</p><p>' + WIND[v][2] + '</p><p>' + (t.length ? '<b>' + t.length + ' listed town' + (t.length === 1 ? '' : 's') + '</b> inside this band and no stronger one: ' + esc(t.slice(0, 6).map(x => x.name).join(', ')) + (t.length > 6 ? ' and more' : '') + '.' : 'No listed town is in this band. It is mostly over the sea, but small islands and boats are missing from the list.') + '</p>' + (exp > 0 ? '<p>About <b>' + big(exp) + ' people</b> live along the part of the path with wind over 120 km/h.</p>' : ''); },
            limit: 'The part ahead is a forecast, and it moves. Rain and sea flooding reach far outside these shapes.', src: 'GDACS and the Joint Typhoon Warning Center · towns: GeoNames' });
        if (town) out.push({ s: 'people', h: 'What stands in its way', load: async () => 1, draw: () => { windShape(z, hit); pins(townPins([town])); fit(box([town.lon, town.lat], 14), 12); },
            later: () => window.OSMInfra.read({ center: [town.lon, town.lat] }), drawLater: (x) => pins(infraPins(window.OSMInfra.inside(x, z[hit].geometry) || {}).concat(townPins([town]))),
            html: (d, v, x) => '<p>This is <b>' + esc(town.name) + '</b>, the biggest listed town in the strongest wind on land (' + WIND[hit][0] + ').</p>' + infraWords(x, 'inside the wind area here', x && x.ok ? window.OSMInfra.inside(x, z[hit].geometry) : null) + '<p>When power stops, so do water pumps, phones and hospital machines.</p>',
            limit: 'Being inside the wind area does not mean it will break. How it was built matters more.', src: 'OpenStreetMap' });
        out.push({ h: 'Its fuel: warm sea', load: async () => ({ t: await soft(getJSON('https://marine-api.open-meteo.com/v1/marine?latitude=' + at[1].toFixed(2) + '&longitude=' + at[0].toFixed(2) + '&current=sea_surface_temperature')) }),
            draw: () => { const d = iso(Date.now() - 3 * DAY); fit(box(at, 1100), 5); tiles({ tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GHRSST_L4_MUR_Sea_Surface_Temperature/default/' + d + '/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png'], maxzoom: 7, opacity: 0.85, label: 'Sea temperature, ' + d, attribution: 'NASA GIBS, GHRSST MUR' }); pins([{ lon: at[0], lat: at[1], name: 'The storm', color: '#14241A', r: 9 }]); },
            html: (d) => { const t = d.t && d.t.current && d.t.current.sea_surface_temperature; return '<p>The colours show how warm the sea is: <b>red is warm, blue and purple are cold</b>.</p>' + (t != null ? '<p>The water under the storm is about <b>' + Math.round(t * 10) / 10 + '°C</b>. Storms like this usually need about 26.5°C to grow. ' + (t >= 26.5 ? 'So it <b>has fuel</b> here.' : 'So it is <b>running out of fuel</b> here.') + '</p>' : '') + '<p>The sea has soaked up most of the extra heat from burning coal, oil and gas. Warmer water means more fuel and more rain.</p>'; },
            limit: 'Warm water is only one part. Winds high up can still tear a storm apart.', src: 'NASA GHRSST sea temperature · Open-Meteo' });
        const near = town ? [town.lon, town.lat] : at;
        out.push(base[2], stormsBefore(near, town ? town.name : 'this spot', 300), ...base.slice(3));
        return out;
    };
    const stormsBefore = (c, name, k) => ({
        s: 'years', h: 'Storms that came this way since 1980', load: () => once('sb' + c.join() + k, async () => { const n = await window.StormHistory.near({ center: c, radiusKm: k || 200 }); if (!n.ok) throw new Error(n.error); return { n, p: n.storms.length ? await window.StormHistory.paths(n.storms) : [] }; }),
        draw: (d) => {
            fit(box(c, d.n.storms.length ? 900 : 200), 6); const by = new Map(d.n.storms.map(s => [s.sid, s]));
            map.addSource('xp-lines', { type: 'geojson', data: { type: 'FeatureCollection', features: d.p.map(x => { const s = by.get(x.sid); return { type: 'Feature', properties: { strong: s.windKt >= 64 ? 1 : 0 }, geometry: { type: 'LineString', coordinates: unwrap(x.line) } }; }) } });
            map.addLayer({ id: 'xp-lines', type: 'line', source: 'xp-lines', paint: { 'line-color': ['case', ['==', ['get', 'strong'], 1], '#B00020', '#5C7A99'], 'line-width': ['case', ['==', ['get', 'strong'], 1], 2.4, 1.2], 'line-opacity': ['case', ['==', ['get', 'strong'], 1], 0.9, 0.5] } }, label());
            pins([{ lon: c[0], lat: c[1], name: name === 'this spot' ? 'Here' : name, color: '#14241A', r: 8 }]);
        },
        html: (d) => { const s = d.n.storms, strong = s.filter(x => x.windKt >= 64); if (!s.length) return '<p>No tropical storm in the archive has passed within ' + d.n.radiusKm + ' km of ' + esc(name) + ' since 1980. Other kinds of storm are not in this archive.</p>';
            const by = {}; for (let y = 1980; y <= new Date().getUTCFullYear(); y++) by[y] = 0; s.forEach(x => by[x.season]++); const rows = Object.keys(by).map(y => ({ y: +y, v: by[y] })), top = s.filter(x => x.windKt > 0).sort((a, b) => b.windKt - a.windKt)[0];
            return '<p>Each line is the path of one storm that came within ' + d.n.radiusKm + ' km of ' + esc(name) + ': <b>' + s.length + '</b> of them.</p>' + (strong.length ? '<p><b>Red</b> lines were hurricane strength when they were closest: ' + strong.length + '.</p>' : '') + bars(rows, 'storms', 'high') + (top ? '<p>The strongest wind on record passing by: <b>' + Math.round(top.windKt * 1.852) + ' km/h</b>, ' + (top.name && !/UNNAMED/i.test(top.name) ? esc(top.name.charAt(0) + top.name.slice(1).toLowerCase()) + ' in ' : 'in ') + top.season + '.</p>' : ''); },
        limit: 'More lines in one decade can be chance. The archive counts storms, not what they did to people.', src: 'NOAA IBTrACS storm archive',
    });
    const unwrap = (l) => { let o = 0; return l.map((p, i) => { if (i) { const d = p[0] - l[i - 1][0]; if (d > 180) o -= 360; else if (d < -180) o += 360; } return [p[0] + o, p[1]]; }); };

    // ---------- earthquakes ----------
    const USGS = 'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson';
    const MAG = (m) => 3 + Math.pow(Math.max(0, m - 2), 1.75);
    const usgsOf = (r) => once('us' + r.id, async () => {
        const t = Date.parse(r.from), c = r.centroid;
        const j = await getJSON(USGS + '&latitude=' + c[1] + '&longitude=' + c[0] + '&maxradiuskm=200&minmagnitude=4&starttime=' + new Date(t - 20 * 60000).toISOString().slice(0, 19) + '&endtime=' + new Date(t + 20 * 60000).toISOString().slice(0, 19));
        const f = (j.features || []).sort((a, b) => b.properties.mag - a.properties.mag)[0]; if (!f) throw new Error('No matching quake is in the USGS list.');
        return { q: f, p: await window.QuakeDetail.pieces(f.properties.detail) };
    });
    const FELT = [null, '', '', '', 'Light: most people indoors feel it', 'Moderate: everyone feels it, things fall over', 'Strong: walls can crack', 'Very strong: weak buildings are damaged', 'Severe: buildings can partly fall', 'Violent: many buildings damaged', 'Extreme: most weak buildings destroyed'];
    const quake = (r) => {
        const base = other(r), c = r.centroid;
        const bandsOn = (p) => { if (!p.image) return; map.addSource('xp-img', { type: 'image', url: p.image.url, coordinates: p.image.coords }); map.addLayer({ id: 'xp-img', type: 'raster', source: 'xp-img', paint: { 'raster-opacity': 0.55, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, label()); };
        const cityPins = (p) => p.cities.filter(x => x.mmi >= 3.5).sort((a, b) => b.mmi - a.mmi).slice(0, 25).map(x => ({ lon: x.lon, lat: x.lat, name: x.name, color: '#1F5B34', r: 5 }));
        const M = window.QuakeDetail.MMI, star = { lon: c[0], lat: c[1], name: 'It started here', color: '#14241A', r: 9 };
        const strongest = (p) => p.cities.filter(x => x.mmi >= 4.5).sort((a, b) => b.mmi - a.mmi || b.pop - a.pop)[0];
        return [
            base[0],
            { h: 'How hard did the ground shake?', load: () => usgsOf(r), draw: (d) => { bandsOn(d.p); if (!d.p.image && r.geometry && r.geometry.area) shape({ type: 'Feature', properties: {}, geometry: r.geometry.area }, '#7048E8'); pins(cityPins(d.p).concat(star)); fit(d.p.image ? d.p.image.bbox : box(c, 150), 9); },
                html: (d) => { const p = d.p.people, rows = p.map((n, i) => ({ n, i: i + 1 })).filter(x => x.n > 0 && x.i >= 4).reverse(); return (d.p.image && d.p.image.seen.length ? '<p>The colours show how hard the ground shook. Closer and shallower usually means harder, but soft wet soil shakes more than rock.</p>' : '<p>' + (d.p.image ? 'The shaking was too weak to colour in: nobody was shaken harder than a passing truck would do.' : 'No detailed shaking map was made for this quake.' + (r.geometry && r.geometry.area ? ' The purple shape is a first computer guess of where people may have felt it.' : '')) + '</p>') + (rows.length ? '<p>People living in each colour:</p><ul class="xp-hit">' + rows.map(x => '<li><b style="--k:' + M[x.i].c + '">' + d.p.round(x.n) + ' people</b><span>' + FELT[x.i] + '</span></li>').join('') + '</ul>' : ''); },
                limit: 'This is a computer estimate, checked against instruments where there are any. Places with few instruments are guessed more.', src: 'USGS ShakeMap and PAGER' },
            { h: 'Will it shake again?', load: async () => { const u = await usgsOf(r), j = await getJSON(USGS + '&latitude=' + c[1] + '&longitude=' + c[0] + '&maxradiuskm=150&minmagnitude=2.5&limit=400&starttime=' + new Date(u.q.properties.time + 1000).toISOString().slice(0, 19)); return { u, a: j.features || [] }; }, draw: (d) => { pins(d.a.map(f => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], color: '#E8590C', r: MAG(f.properties.mag), name: f.properties.mag >= 4.5 ? 'M' + f.properties.mag.toFixed(1) : '' })).concat(star)); fit(box(c, 110), 9); },
                html: (d) => { const f = d.u.p.forecast, w = f && (f.find(x => x.label === '1 Week' && x.timeEnd > Date.now()) || f.find(x => x.timeEnd > Date.now())), b = w && w.bins.find(x => x.magnitude === 5), pc = (p) => p >= 0.99 ? 'almost certain' : p < 0.01 ? 'less than 1 in 100' : 'about ' + Math.round(p * 100) + ' in 100'; return '<p>After a quake the ground keeps settling. These are aftershocks, and they can bring down buildings the first one cracked.</p><p>' + (d.a.length ? '<b>' + d.a.length + '</b> smaller quake' + (d.a.length === 1 ? ' has' : 's have') + ' been recorded nearby since. They are the orange dots: bigger dot, bigger quake.' : 'None of size 2.5 or more has been listed nearby since. Far from instruments, small ones are missed.') + '</p>' + (b ? '<p>Chance of another strong one (size 5 or more) in the next ' + esc(w.label.toLowerCase().replace(/^1 /, '')) + ': <b>' + pc(b.probability) + '</b>.</p>' : '<p>Scientists have not published a chance for this one.</p>'); },
                limit: 'It is a chance, like a weather forecast. Nobody can say the hour or the place.', src: 'USGS earthquake list and aftershock forecast' },
            base[1], base[2],
            { s: 'people', h: 'What stands where it shook most', load: async () => { const u = await usgsOf(r); return { p: u.p, t: strongest(u.p) }; }, draw: (d) => { bandsOn(d.p); pins([star]); if (d.t) fit(box([d.t.lon, d.t.lat], 14), 12); }, later: (d) => d.t ? window.OSMInfra.read({ center: [d.t.lon, d.t.lat] }) : Promise.resolve({ error: 'none' }), drawLater: (x, d) => pins(infraPins(x.facilities).concat({ lon: d.t.lon, lat: d.t.lat, name: d.t.name, color: '#1F5B34', r: 8 })),
                html: (d, v, x) => !d.p.cities.length ? '<p>Nobody has published how hard each town was shaken, so we cannot say which one to look at first. Small and middle-sized quakes often go uncounted like this, even when homes were damaged.</p>' : !d.t ? '<p>By the estimate, no listed town was shaken hard enough to worry about buildings.</p>' : '<p><b>' + esc(d.t.name) + '</b> is the listed town that shook the most.</p>' + infraWords(x, 'around it') + '<p>Schools and hospitals matter most: they are full of people who cannot run.</p>',
                limit: 'The map shows where these buildings are. It does not know which were built to survive a quake.', src: 'OpenStreetMap · USGS' },
            quakesBefore(c, 'this spot'), ...base.slice(3),
        ];
    };
    const quakesBefore = (c, name) => ({
        s: 'years', h: 'Big earthquakes near here since 1900', load: () => once('qb' + c.join(), async () => (await getJSON(USGS + '&latitude=' + c[1].toFixed(3) + '&longitude=' + c[0].toFixed(3) + '&maxradiuskm=300&minmagnitude=5.5&starttime=1900-01-01&orderby=magnitude&limit=400', 30000)).features || []),
        draw: (d) => { pins(d.map((f, i) => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], color: i < 3 ? '#B00020' : '#8A6BBE', r: MAG(f.properties.mag) * 0.8, name: i < 3 ? 'M' + f.properties.mag.toFixed(1) + ' in ' + new Date(f.properties.time).getUTCFullYear() : '' })).concat({ lon: c[0], lat: c[1], name: name === 'this spot' ? 'Here' : name, color: '#14241A', r: 8 })); fit(box(c, 320), 7); },
        html: (d) => { if (!d.length) return '<p>No earthquake of size 5.5 or more is on record within 300 km of ' + esc(name) + ' since 1900.</p>'; const t = d[0], y = new Date(t.properties.time).getUTCFullYear(); return '<p>Each dot is an earthquake big enough to break buildings (size 5.5 or more) within 300 km: <b>' + num(d.length) + (d.length >= 400 ? ' or more' : '') + '</b> since 1900.</p><p>The biggest was size <b>' + t.properties.mag.toFixed(1) + '</b> in <b>' + y + '</b>, ' + esc(t.properties.place || '') + '.</p><p>They line up because the ground breaks along the same old cracks again and again.</p>'; },
        limit: 'Before about 1960 there were few instruments, so many old quakes are missing. Long gaps are not a promise of safety.', src: 'USGS earthquake catalogue',
    });

    // ---------- fires that crowd together (Getis-Ord Gi*) ----------
    const hotspotChapter = (c) => ({
        s: 'now', h: 'One fire, or part of something bigger?', load: async () => {
            const src = map.getSource('fires-source'), f = src && src._data && src._data.features; if (!f || !f.length) throw new Error('No fire list has loaded yet.');
            const S = window.SpatialStats, cells = S.giStar(S.hexBin(f, { cellKm: 50 })), fc = S.toGeoJSON(cells, { cellKm: 50 });
            const at = (g) => { const p = g.geometry.coordinates[0]; return [(p[0][0] + p[3][0]) / 2, (p[0][1] + p[3][1]) / 2]; }, near = fc.features.filter(g => km(c, at(g)) < 700);
            return { near: { type: 'FeatureCollection', features: near.map(g => Object.assign(g, { properties: { hot: /^hot/.test(g.properties.p_bucket) ? 1 : 0, n: g.properties.count } })) }, n: f.filter(x => km(c, x.geometry.coordinates) < 300).length, here: near.some(g => /1/.test(g.properties.hot) && km(c, at(g)) < 60) };
        },
        draw: (d) => { map.addSource('xp-shape', { type: 'geojson', data: d.near }); const col = ['case', ['==', ['get', 'hot'], 1], '#B00020', '#F2B705']; map.addLayer({ id: 'xp-shape', type: 'fill', source: 'xp-shape', paint: { 'fill-color': col, 'fill-opacity': ['case', ['==', ['get', 'hot'], 1], 0.6, 0.3] } }, label()); map.addLayer({ id: 'xp-shape-line', type: 'line', source: 'xp-shape', paint: { 'line-color': col, 'line-width': 1 } }, label()); pins([{ lon: c[0], lat: c[1], name: 'This fire', color: '#14241A', r: 8 }]); fit(box(c, 450), 7); },
        html: (d) => '<p>We cut the land into tiles about 50 km wide and counted the heat marks in each.</p><p><b>Red tiles</b>: far more fire, side by side, than chance would give anywhere on Earth right now. <b>Yellow tiles</b>: some fire, but nothing special.</p><p>' + (d.here ? 'This fire sits <b>in a red patch</b>: it is part of a bigger burst of burning.' : 'This fire is <b>not in a red patch</b>: it stands more or less alone.') + ' Satellites felt heat <b>' + num(d.n) + '</b> times within 300 km in the latest passes.</p>',
        limit: 'Red means crowded, not dangerous. In dry season farmers light many small fires on purpose, and that can turn a whole region red.', src: 'NASA FIRMS heat marks · Getis-Ord Gi* cluster test',
    });

    // ---------- the bare shape of the ground ----------
    // the height of every named part, in one question (Copernicus 90 m elevation model, through Open-Meteo)
    const heights = async (c) => { const l = await namesNear(c, 5.4); if (l.length < 2) throw new Error('too few names'); const j = await getJSON('https://api.open-meteo.com/v1/elevation?latitude=' + l.map(p => p.lat.toFixed(4)).join(',') + '&longitude=' + l.map(p => p.lon.toFixed(4)).join(',')); return ends(l.map((p, i) => Object.assign({}, p, { m: j.elevation[i] })).filter(p => isFinite(p.m)).sort((a, b) => a.m - b.m)); };
    const heightText = (x, name) => { if (!x) return wait('Measuring how high each part stands…'); if (!x.spots) return ''; const lo = x.spots[0], hi = x.spots[x.n], g = Math.round(hi.m) - Math.round(lo.m), m = (p) => Math.round(p.m) + ' m';
        return (g < 16 ? '<p>' + esc(name) + ' is almost flat. Our height map puts every part within ' + g + ' m of the others, and tall buildings alone can cause a gap that small. So we do not rank the parts here. On flat ground, water has nowhere obvious to run and can sit where it falls.</p>' : '<p><b>' + esc(lo.name) + '</b> is the lowest part we measured, about ' + m(lo) + ' above the sea. <b>' + esc(hi.name) + '</b> is the highest, about ' + m(hi) + '. Water runs downhill, so rain that falls on ' + esc(hi.name) + ' heads for lower ground.</p>' + '') + (lo.m < 10 ? '<p>The lowest ground is less than 10 m above the sea. If the sea or a big river is close, high tides, storm waves and floods can reach ground like this.</p>' : '') + (g < 16 ? '' : rank(x, ['Lowest parts', 'Highest parts'], m, null, 'Rough height above the sea at each name. The height map also catches the tops of big buildings.', ['#2166AC', '#8C5A2B'])); };
    const heightPins = (x) => { if (x.spots[x.n].m - x.spots[0].m >= 16) rankPins(x, (p) => Math.round(p.m) + ' m', ['#2166AC', '#8C5A2B']); };
    const groundChapter = (c, name) => {
        const src = window.EOCatalog.lidarAt(c[0], c[1]); if (!src || !(src.tiles || src.iso === 'US')) return [{ h: 'High ground and low ground', load: async () => 1, dots: true, draw: () => fit(box(c, 6), 13), later: () => heights(c), drawLater: heightPins, html: (d, v, x) => (x && !x.spots ? '<p>' + (/few names/.test(x.error) ? 'The street map has too few named parts here to compare their heights.' : 'The heights did not arrive. Go to another step and come back to try again.') + '</p>' : heightText(x, name)), limit: 'These heights come from a satellite and can be a few metres out. Drains, walls and pumps can keep low ground dry, and we cannot see them. No free laser map is available for this spot.', src: 'Copernicus elevation model, through Open-Meteo · names from OpenStreetMap' }];
        return [{ h: 'The ground, drawn by laser', load: async () => { if (src.tiles) return { s: null }; const s = await window.EOCatalog.lidarScenes(box(c, 6)); if (!s.length) throw new Error('No laser survey is listed for this spot.'); return { s }; },
            draw: (d) => { fit(box(c, 2.2), 15); if (d.s) d.s.slice(1, 5).forEach((s, i) => window.EOLayers.show(LAYER + (i + 1), { scene: s, product: 'dsm', where: 'labels' })); tiles(d.s ? { scene: d.s[0], product: 'dsm' } : { tiles: src.tiles, label: src.name, attribution: src.attribution || src.name, maxzoom: 19 }); },
            later: () => heights(c), drawLater: heightPins,
            html: (d, v, x) => heightText(x, name) + '<p>A plane flew over ' + esc(name) + ' firing millions of laser pulses and timing the echo. This is called <b>lidar</b>. It draws every dip and bank' + (/dtm|MNT|terrain/i.test(src.name + (src.tiles || '')) ? '' : ', and also roofs and trees') + '.</p><p>Look for smooth, low, flat ground and old curved channels: that is where water goes first. Look for sharp steep edges: that is where land can slide.</p><p>Straight lines and flat blocks are ours: roads, walls, fill and buildings that changed where water can run.</p>',
            limit: 'The laser saw one day, and some surveys are years old. Blank areas have not been flown. Rich countries have this map and most countries do not.', src: esc(src.name) + ' · ' + esc(src.detail) }];
    };

    // ---------- plants, summer by summer (NDVI) ----------
    const greenChapter = (c, name) => ({
        s: 'years', h: 'Plants, summer by summer since 1984', load: () => once('gv' + c.join(), async () => {
            const S = await window.PlaceChange.seasonFor(c), m = S.months, now = new Date().getUTCFullYear(), two = (n) => String(n).padStart(2, '0'),
                span = (q) => { if (!m) return [q + '-01-01', q + '-12-31']; const a = m[0], b = m[m.length - 1]; return [(a > b ? q - 1 : q) + '-' + two(a) + '-01', q + '-' + two(b) + '-28']; }, got = await Promise.all([1986, 1996, 2006, 2016, now].map(async (y) => {
                const l = await soft(Promise.all([y, y - 1, y + 1].filter(q => q <= now).map(q => window.EOCatalog.search({ sensor: 'landsat', coversPoint: c, start: span(q)[0], end: span(q)[1], maxCloud: 12, limit: 8 })))); if (l.error) return null;
                const s = l.flat().sort((a, b) => a.cloud - b.cloud).find(x => !/landsat-7/.test(x.id + x.platform)); return s ? [s.date.slice(0, 4), s] : null; }));
            const list = got.filter(Boolean).filter((x, i, a) => a.findIndex(z => z[0] === x[0]) === i); if (!list.length) throw new Error('No clear summer picture was found.'); return list; }),
        views: (d) => (d.length > 1 ? d.slice(1) : d).map(x => [+x[0], x[0]]), draw: (d, v) => { fit(box(c, 7), 12.5); const s = (x) => ({ scene: x[1], product: 'ndvi', maxzoom: 13, label: 'Summer ' + x[0], short: x[0] }), r = d.find(x => +x[0] === +v); if (d.length > 1) both(s(d[0]), s(r)); else tiles(s(r)); },
        later: () => window.PlaceChange.greenSeries(c),
        html: (d, v, x) => { const y = x && x.years ? x.years.filter(q => q.pct != null).map(q => ({ y: q.year, v: q.pct })) : []; let t = ''; if (y.length > 5) { const k = Math.min(10, Math.floor(y.length / 2)), av = (a) => a.reduce((s, q) => s + q.v, 0) / a.length, a = Math.round(av(y.slice(0, k))), b = Math.round(av(y.slice(-k))), vr = (q) => { const m = av(q); return q.reduce((s, z) => s + (z.v - m) ** 2, 0) / Math.max(1, q.length - 1) / q.length; }, lim = Math.max(3, 2 * Math.sqrt(vr(y.slice(0, k)) + vr(y.slice(-k)))), lo = y.reduce((m, q) => q.v < m.v ? q : m), hi = y.reduce((m, q) => q.v > m.v ? q : m); t = '<p>Out of every 100 patches of ground, how many were clearly green each summer:</p>' + bars(y, 'in 100 green', b < a ? 'low' : 'high') + '<p>First summers: about <b>' + a + '</b>. Latest summers: about <b>' + b + '</b>. ' + (b < a - lim ? 'That drop is bigger than the usual ups and downs, so green has been lost.' : b > a + lim ? 'That rise is bigger than the usual ups and downs, so it got greener.' : Math.abs(b - a) > 3 ? 'But single years jump a lot here, from ' + Math.round(lo.v) + ' in ' + lo.y + ' to ' + Math.round(hi.v) + ' in ' + hi.y + '. Wet and dry years explain swings like that, so we cannot call it a lasting change.' : 'Overall it barely moved, but green can still have moved from one street to another.') + '</p>'; }
            return '<p>Satellites score how alive the plants are. <b>Dark green</b> is thick and healthy. <b>Pale yellow</b> is roofs, roads, bare soil or dry grass.</p><p>Your left side stays on the oldest summer. Pick a later one for the right side, or press Play.</p>' + (t || (x ? '<p>The year-by-year count did not finish.</p>' : wait('Counting green ground for every summer. This can take a minute.'))); },
        limit: 'A dry summer looks like lost plants for one year. Trust the long run, not two pictures.', src: 'Landsat, NDVI from near-infrared and red light',
    });

    // ============================================================
    //  Telling it
    // ============================================================

    const chapter = () => story && story.chapters[story.i];
    const tell = () => document.dispatchEvent(new CustomEvent('ecolens:explain'));
    const go = async (i) => {
        if (!story) return;
        const old = chapter(); if (old && old.undraw) old.undraw();
        story.i = Math.max(0, Math.min(story.chapters.length - 1, i));
        const my = ++story.token, s = story, live = () => story === s && s.token === my;
        let ch = chapter();
        story.data = null; story.view = null; story.extra = null; story.fail = null;
        story.pic = null; story.playing = null; story.swipe = false; story.left = null; clearMap(); if (window.Understand && window.Understand.quiet) window.Understand.quiet();
        tell();
        try {
            if (ch.lazy) { const x = await ch.lazy(); if (!live()) return; s.chapters[s.i] = ch = x; }
            dots(!!ch.dots);
            const d = await ch.load(); if (!live()) return;
            if (d && d.none && !d.soft && !/^dry/.test(s.kind)) throw new Error('No clear satellite picture from before and after was found.');
            s.data = d; const vs = ch.views ? ch.views(d) : []; s.view = vs.length ? ch.open || vs[vs.length - 1][0] : null;
            tell();
            if (ch.draw) await ch.draw(d, s.view);
            if (!live()) { return; }
            // layers that arrive late must not cover the evidence
            if (!ch.dots) [800, 3000, 8000].forEach(t => setTimeout(() => { if (live()) dots(false); }, t));
            if (ch.later) ch.later(d).then(x => x, e => ({ error: e.message })).then(x => { if (live()) { s.extra = x; tell(); if (ch.drawLater && x && !x.error) ch.drawLater(x, d); } });
            // the next chapter's evidence starts loading while this one is read
            const nx = s.chapters[s.i + 1]; if (nx && nx.load) setTimeout(() => { if (live()) Promise.resolve(nx.load()).catch(() => 0); }, 1500);
        } catch (e) { if (live()) { console.warn('[Explain] ' + ch.h + ':', e.message); s.fail = e.message; tell(); } }
    };
    const play = async () => {
        const s = story, my = s && s.token; if (!s || !s.data) return;
        if (s.playing) { s.playing = null; tell(); return; }
        const run = s.playing = {}, vs = chapter().views(s.data), ok = () => story === s && s.token === my && s.playing === run, nap = (t) => new Promise(z => setTimeout(z, t));
        for (const v of vs) {
            if (!ok()) return; await setView(v[0]);
            for (let i = 0; i < 100 && ok() && s.pic === 'wait'; i++) await nap(200);
            await nap(1900);
        }
        if (ok()) { s.playing = null; tell(); }
    };
    const setView = async (v) => { if (!story || !story.data) return; story.view = v; story.pic = null; const my = story.token; tell(); try { await chapter().draw(story.data, v); if (story && story.token !== my) return; } catch (e) { console.warn('[Explain] view', e.message); } };

    const kindOf = (r) => r ? ({ WF: 'fire', FL: 'flood', DR: 'dry', TC: 'storm', EQ: 'quake' }[r.type] || 'other') : 'place';
    // the opening step of every event says why it matters, not only that it happened
    const withSoWhat = (r, list) => {
        const S = window.SoWhat, k = kindOf(r), a = list[0]; if (!S) return list;
        const at = k === 'storm' && r.latestObs ? [r.latestObs.lon, r.latestObs.lat] : r.centroid;
        const help = { towns, rain90, usgs: () => usgsOf(r), dry: () => dryData(r), dryName: (d) => d.site ? d.site.name : 'the middle of the area' };
        const near = k === 'flood' || k === 'fire' ? 30 : 0, H = () => !!(window.MapVoice && window.MapVoice.home && window.MapVoice.home());
        return [Object.assign({}, a, {
            later: () => S.read(k, r, at, help),
            html: (d, v, x) => a.html(d, v, x) + S.html(k, x, H()),
            draw: async (d, v) => { await a.draw(d, v); if (near) pins(townPins(towns(at, near))); else if (k !== 'dry') fit(box(at, { storm: 450, quake: 120 }[k] || 60), 9); },
        })].concat(list.slice(1));
    };
    const chaptersOf = (r, p) => r ? withSoWhat(r, { fire, flood, dry, storm, quake, other }[kindOf(r)](r)) : placeStory(p);
    // The first alert is short (no shape, no country); the story is rebuilt when the full one lands.
    document.addEventListener('ecolens:focus', (e) => {
        const r = e.detail && e.detail.record; if (!story || !story.wire || !r || r.wire || keyOf({ record: r }) !== story.key) return;
        const h = chapter().h; story.wire = false; story.chapters = chaptersOf(r); const i = story.chapters.findIndex(x => x.h === h); go(Math.max(0, i));
    });
    const start = (focus, words) => {
        const r = focus.record, p = focus.place, kind = kindOf(r);
        story = { wire: !!(r && r.wire), key: keyOf(focus), kind, say: words && words.say, drawn: words && words.drawn, title: words && words.title, name: p ? p.name : countryOf(r).name, i: 0, token: 0, chapters: chaptersOf(r, p) };
        go(0);
    };
    const startWarning = (g, C, nat, place) => { story = { key: keyOf({ place }), kind: 'warn', name: place.name, title: g.name, i: 0, token: 0, chapters: warnStory(g, C, nat, [place.lon, place.lat]) }; go(0); };
    const keyOf = (f) => f && f.record ? 'r' + f.record.type + f.record.id : f && f.place ? 'p' + f.place.lon + ',' + f.place.lat : '';
    const stop = () => { if (!story) return; const c = chapter(); story = null; if (c && c.undraw) c.undraw(); clearMap(); dots(true); tell(); };

    const html = () => {
        const c = chapter(), n = story.chapters.length, vs = story.data && c.views ? c.views(story.data) : [];
        let body;
        if (story.fail) body = '<p>We could not read this part right now. ' + esc(/^No /.test(story.fail) ? story.fail : 'The source did not answer.') + '</p>';
        else if (!story.data) body = wait(c.lazy || c.dots ? 'Reading the records…' : 'Fetching satellite pictures…');
        else { try { body = c.html(story.data, story.view, story.extra); } catch (e) { console.warn('[Explain]', e.message); body = err('This part could not be worked out from the data that came back.'); } }
        const M = (window.ExplainMore && window.ExplainMore[c.h]) || {}, X = { name: story.name || 'here', kind: story.kind, view: story.view, area, num, esc }, safe = (f) => { try { return f() || ''; } catch (e) { return ''; } };
        const ready = !story.fail && !!story.data;
        const gist = ready && M.gist ? safe(() => M.gist(story.data, story.extra, X)) : '';
        const more = ready ? [['why', 'Why is it like this?'], ['who', 'Who gains, who pays?'], ['you', 'What it means for you']].filter(k => M[k[0]]).map((k, i) => '<details class="xp-more" data-xm="' + k[0] + '"' + ((story.open || 'why') === k[0] ? ' open' : '') + '><summary>' + k[1] + '</summary><div>' + safe(() => typeof M[k[0]] === 'function' ? M[k[0]](story.data, story.extra, X) : M[k[0]].replace(/\{name\}/g, esc(X.name))) + '</div></details>').join('') : '';
        const key = ready && M.key ? '<ul class="xp-key">' + (typeof M.key === 'function' ? M.key(story.data) : M.key).map(k => '<li><i style="background:' + k[0] + '"></i>' + k[1] + '</li>').join('') + '</ul>' : '';
        const sec = (x) => x.s || (/hurt/.test(x.h) ? 'people' : 'now'), now = sec(c), S = [['now', story.kind === 'place' ? 'The land' : 'What happened'], ['people', 'People'], ['nature', 'Animals'], ['years', 'Over the years']].filter(q => story.chapters.some(x => sec(x) === q[0]));
        const nx = story.chapters[story.i + 1];
        const pic = story.pic === 'wait' ? '<div class="xp-pic"><span></span>' + (story.swipe ? 'Both pictures are on their way from the satellite archive…' : 'The picture is on its way from the satellite archive…') + '</div>' : story.pic === 'slow' || story.pic === 'part' ? '<div class="xp-pic bad">' + (story.pic === 'slow' ? 'The picture has not fully arrived. The archive is slow right now.' : 'Some parts of the picture did not arrive.') + '<button type="button" data-xv="' + esc(story.view) + '">Try again</button></div>' : story.swipe ? '<div class="xp-pic go"><b>⟷</b>Drag the white line on the map. Left is before, right is after.</div>' : '';
        return '<div class="xp-tabs" role="group" aria-label="Parts of this story">' + S.map(q => '<button type="button" data-xs="' + story.chapters.findIndex(x => sec(x) === q[0]) + '" class="' + (q[0] === now ? 'on' : '') + '">' + q[1] + '</button>').join('') + '</div>' +
            '<div class="xp-dots">' + story.chapters.map((x, i) => sec(x) !== now ? '' : '<button type="button" data-xs="' + i + '" class="' + (i === story.i ? 'on' : '') + '" title="' + esc(x.h) + '" aria-label="' + esc(x.h) + '"' + (i === story.i ? ' aria-current="step"' : '') + '></button>').join('') + '</div>' +
            '<h3 class="xp-h">' + esc(c.h) + '</h3>' + (gist ? '<p class="xp-gist">' + gist + '</p>' : '') + pic +
            (vs.length > 1 ? '<div class="xp-views">' + vs.map(v => '<button type="button" data-xv="' + v[0] + '" aria-pressed="' + (v[0] === story.view) + '" class="' + (v[0] === story.view ? 'on' : '') + '">' + esc(v[1]) + '</button>').join('') + (vs.length > 3 ? '<button type="button" class="xp-play" data-xplay>' + (story.playing ? '■ Stop' : '▶ Play') + '</button>' : '') + '</div>' : '') +
            key + '<div class="xp-body">' + (ready ? '<h4>What the map is telling you</h4>' : '') + body + '</div>' + more +
            (c.limit && ready ? '<details class="xp-more xp-care" data-xm="care"' + (story.open === 'care' ? ' open' : '') + '><summary>What this map cannot show</summary><div><p>' + c.limit + '</p>' + (c.src ? '<p class="xp-small">Made from: ' + c.src + '</p>' : '') + '</div></details>' : '') +
            '<div class="mv-act"><button type="button" class="xp-back" data-xp="' + (story.i ? 'back' : 'stop') + '" aria-label="Back">‹</button>' + (nx ? '<button type="button" class="mv-main" data-xp="next"><small>Next</small>' + esc(nx.h) + ' ›</button>' : '<button type="button" class="mv-main" data-xp="stop">Finish</button>') + '</div>';
    };
    const click = (e) => {
        const m = e.target.closest('.xp-more > summary'); if (m) { const k = m.parentNode.dataset.xm; story.open = m.parentNode.open ? 'none' : k; return true; }
        const rr = e.target.closest('[data-rr]');
        if (rr) { const p = story.extra && story.extra.spots && story.extra.spots[+rr.dataset.rr]; if (p) { fit(box([p.lon, p.lat], Math.max(1.2, Math.sqrt(p.km2) * 1.5)), 14.5); if (window.EOSwipe && window.EOSwipe.isActive()) window.EOSwipe.setPosition(32); } return true; }
        const t = e.target.closest('[data-xs]'); if (t) { go(+t.dataset.xs); return true; }
        if (e.target.closest('[data-xplay]')) { play(); return true; }
        const v = e.target.closest('[data-xv]'), b = e.target.closest('[data-xp]');
        if (v) { story.playing = null; const w = v.dataset.xv; if (window.EOLayers && !story.swipe) window.EOLayers.hide(LAYER); setView(w === 'null' ? null : /^\d+$/.test(w) ? +w : w); return true; }
        if (!b) return false;
        ({ next: () => go(story.i + 1), back: () => go(story.i - 1), stop })[b.dataset.xp]();
        return true;
    };

    /** Another tab needs the map: clear the drawing, keep the place in the story. */
    const rest_ = () => { if (!story) return; story.token++; const c = chapter(); if (c && c.undraw) c.undraw(); clearMap(); dots(true); };
    const resume = () => { if (story) go(story.i); };

    const init = () => { map = window.ecoMap; if (!map) { setTimeout(init, 400); return; } console.log('[Explain] ready'); };
    init();
    return { landUse, box, dots, pause: rest_, resume, start, startWarning, national, countryNow, stop, html, click, on: () => !!story, key: () => story && story.key, keyOf, go, state: () => story, fared, bars, shape: (g) => { clearMap(); shape(g); }, clearMap, _: { fireBurn, floodWater, dryData } };
})();

window.Explain = Explain;
