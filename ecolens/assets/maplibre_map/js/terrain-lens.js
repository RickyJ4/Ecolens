/* ============================================================
   EcoLens Terrain lens — terrain and elevation screening.
   Not a flood prediction, and it says so on every screen.

   Reads the Copernicus DEM GLO-30 cloud-optimised GeoTIFF for the
   1-degree tile(s) under a place straight from the AWS Open Data
   bucket (CORS open, verified 26 Oct 2026), at its native 30 m, for
   a window of about 13 km around the place. Draws the height classes
   with a light hillshade, a movable A–B transect with its profile,
   and the provenance beside the profile: product file, resolution,
   acquisition years, release, vertical reference, time of reading.

   What it never does: call low ground "flood risk", draw flow paths
   as pathways, or compare a surge height (tide datum) with these
   heights (geoid) without saying that is invalid.
   ============================================================ */

const TerrainLens = (() => {
    'use strict';

    let map = null;
    let panel = null;
    let openCtx = null;
    let grid = null;          // { data: Float32Array, w, h, bbox, res, tiles }
    let markers = [];
    let focus = null;
    let quickOn = false;
    let dragTimer = null;

    const el = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const CLASSES = [
        { max: 3, color: [28, 126, 214], label: 'below 3 m' },
        { max: 10, color: [116, 179, 232], label: '3 to 10 m' },
        { max: 30, color: [220, 227, 212], label: '10 to 30 m' },
        { max: 100, color: [185, 194, 168], label: '30 to 100 m' },
        { max: Infinity, color: [142, 154, 122], label: '100 m and above' },
    ];
    const SEA = [201, 220, 235];
    const SPAN = 0.06;        // half-window in degrees (about 6.7 km)

    // ---------- reading the DEM ----------

    const tiffs = new Map();
    const openTiff = (url) => {
        if (!tiffs.has(url)) {
            tiffs.set(url, window.EOCatalog.signHref(url, window.EOCatalog.DEM_CONTAINER)
                .then(signed => window.GeoTIFF.fromUrl(signed, { allowFullFile: false, cache: true })));
        }
        return tiffs.get(url);
    };

    /** Read a lon/lat window at native resolution from the GLO-30 tiles. */
    const readWindow = async (bbox) => {
        if (!window.GeoTIFF) throw new Error('GeoTIFF reader not loaded');
        const tiles = window.EOCatalog.demTiles(bbox);
        if (!tiles.length) throw new Error('no DEM tile covers this window');
        // Output grid at 1/3600 degree (the tiles' own cell)
        const res = 1 / 3600;
        const w = Math.round((bbox[2] - bbox[0]) / res), h = Math.round((bbox[3] - bbox[1]) / res);
        const out = new Float32Array(w * h).fill(NaN);
        const okTiles = [];
        let lastErr = null;
        for (const t of tiles) {
            let tiff, img;
            try { tiff = await openTiff(t.url); img = await tiff.getImage(0); }
            catch (e) { tiffs.delete(t.url); lastErr = e; continue; }  // ocean tiles do not exist
            const origin = img.getOrigin(), r = img.getResolution();
            const px = (lon) => Math.round((lon - origin[0]) / r[0]);
            const py = (lat) => Math.round((lat - origin[1]) / r[1]);
            const x0 = Math.max(0, px(bbox[0])), x1 = Math.min(img.getWidth(), px(bbox[2]));
            const y0 = Math.max(0, py(bbox[3])), y1 = Math.min(img.getHeight(), py(bbox[1]));
            if (x1 <= x0 || y1 <= y0) continue;
            const r0 = await img.readRasters({ window: [x0, y0, x1, y1] });
            const d = r0[0], ww = x1 - x0;
            // place into the output grid
            const lonAt = (x) => origin[0] + x * r[0], latAt = (y) => origin[1] + y * r[1];
            for (let y = y0; y < y1; y++) {
                const oy = Math.round((bbox[3] - latAt(y)) / res);
                if (oy < 0 || oy >= h) continue;
                for (let x = x0; x < x1; x++) {
                    const ox = Math.round((lonAt(x) - bbox[0]) / res);
                    if (ox < 0 || ox >= w) continue;
                    out[oy * w + ox] = d[(y - y0) * ww + (x - x0)];
                }
            }
            okTiles.push(t.name);
        }
        if (!okTiles.length) throw new Error('the DEM tiles for this window could not be read' + (lastErr ? ' (' + lastErr.message + ')' : ''));
        return { data: out, w, h, bbox, res, tiles: okTiles, readAt: new Date().toISOString() };
    };

    /** One height, for a place card. */
    const sample = async (lon, lat) => {
        const tile = window.EOCatalog.demTiles([lon, lat, lon + 1e-6, lat + 1e-6])[0];
        const tiff = await openTiff(tile.url);
        const img = await tiff.getImage(0);
        const origin = img.getOrigin(), r = img.getResolution();
        const x = Math.floor((lon - origin[0]) / r[0]), y = Math.floor((lat - origin[1]) / r[1]);
        const v = await img.readRasters({ window: [x, y, x + 1, y + 1] });
        const P = window.EOCatalog.DEM_PROVENANCE;
        return { value: v[0][0], product: P.product + ' · ' + tile.name, vertical: P.vertical, resolution: P.resolution, acquisition: P.acquisition, release: P.release, source: P.source, status: 'Observed', readAt: new Date().toISOString() };
    };

    // ---------- drawing ----------

    const shade = (g) => {
        // Horn hillshade, light from the north-west, cell size in metres
        const out = new Float32Array(g.w * g.h).fill(1);
        const cell = g.res * 111320 * Math.cos((g.bbox[1] + g.bbox[3]) / 2 * Math.PI / 180);
        const az = 315 * Math.PI / 180, alt = 45 * Math.PI / 180;
        const v = (x, y) => { const q = g.data[Math.min(g.h - 1, Math.max(0, y)) * g.w + Math.min(g.w - 1, Math.max(0, x))]; return isNaN(q) ? 0 : Math.max(0, q); };
        for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
            const dzdx = ((v(x + 1, y - 1) + 2 * v(x + 1, y) + v(x + 1, y + 1)) - (v(x - 1, y - 1) + 2 * v(x - 1, y) + v(x - 1, y + 1))) / (8 * cell);
            const dzdy = ((v(x - 1, y + 1) + 2 * v(x, y + 1) + v(x + 1, y + 1)) - (v(x - 1, y - 1) + 2 * v(x, y - 1) + v(x + 1, y - 1))) / (8 * cell);
            const slope = Math.atan(2.5 * Math.sqrt(dzdx * dzdx + dzdy * dzdy)); // mild exaggeration for legibility
            const aspect = Math.atan2(dzdy, -dzdx);
            const s = Math.sin(alt) * Math.cos(slope) + Math.cos(alt) * Math.sin(slope) * Math.cos(az - aspect);
            out[y * g.w + x] = 0.75 + 0.4 * Math.max(0, s);
        }
        return out;
    };

    const draw = (g, id) => {
        const c = document.createElement('canvas');
        c.width = g.w; c.height = g.h;
        const ctx = c.getContext('2d');
        const img = ctx.createImageData(g.w, g.h);
        const d = img.data, sh = shade(g);
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < g.data.length; i++) { const v = g.data[i]; if (!isNaN(v) && v > 0) { if (v < lo) lo = v; if (v > hi) hi = v; } }
        const relative = lo > 100 && hi > lo;
        const REL = [[70, 130, 180], [125, 175, 160], [185, 205, 160], [220, 220, 195], [245, 240, 228]];
        // The window fades out over its outer eighth, so it reads as part of the
        // map, not a square laid on it; on high ground only the lowest fifth is
        // coloured, the rest is left to the relief beneath.
        const fade = (x, y) => { const e = Math.min(x, y, g.w - 1 - x, g.h - 1 - y) / (Math.min(g.w, g.h) / 8); return Math.max(0, Math.min(1, e)); };
        for (let i = 0; i < g.w * g.h; i++) {
            const v = g.data[i];
            let col, a = 210;
            if (isNaN(v) || v <= 0) col = SEA;
            else if (relative) { const k = Math.min(4, Math.floor(5 * (v - lo) / (hi - lo))); col = REL[k]; if (k > 0) a = 0; }
            else col = CLASSES.find(k => v < k.max).color;
            const s = (isNaN(v) || v <= 0) ? 1 : sh[i];
            d[i * 4] = Math.min(255, col[0] * s); d[i * 4 + 1] = Math.min(255, col[1] * s); d[i * 4 + 2] = Math.min(255, col[2] * s); d[i * 4 + 3] = Math.round(a * fade(i % g.w, Math.floor(i / g.w)));
        }
        ctx.putImageData(img, 0, 0);
        const url = c.toDataURL('image/png');
        const b = g.bbox;
        const coords = [[b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]]];
        if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(id)) map.removeSource(id);
        map.addSource(id, { type: 'image', url, coordinates: coords });
        // Above every raster (imagery, hazard washes), below the labels and the
        // event drawings, so the classes are never hidden under a scene.
        const layers = map.getStyle().layers || [];
        const sym = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']) || layers.find(l => l.type === 'symbol');
        // above the satellite scenes and the event wash (the grid is the point of
        // this lens), below the track, the selected place and the labels
        const before = ['u-track-case', 'u-town-ring', sym && sym.id].find(x => x && map.getLayer(x));
        map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': 0.82, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, before);
    };

    const removeLayer = (id) => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); };

    // ---------- transect ----------

    const heightAt = (g, lon, lat) => {
        const fx = (lon - g.bbox[0]) / g.res - 0.5, fy = (g.bbox[3] - lat) / g.res - 0.5;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const get = (x, y) => { if (x < 0 || y < 0 || x >= g.w || y >= g.h) return NaN; return g.data[y * g.w + x]; };
        const a = get(x0, y0), b = get(x0 + 1, y0), c = get(x0, y0 + 1), dd = get(x0 + 1, y0 + 1);
        if ([a, b, c, dd].some(isNaN)) return get(Math.round(fx), Math.round(fy));
        const tx = fx - x0, ty = fy - y0;
        return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + dd * tx) * ty;
    };

    const profile = (g, A, B, n = 240) => {
        const pts = [];
        const total = window.EventRecord ? window.EventRecord.km(A[1], A[0], B[1], B[0]) : 0;
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            const lon = A[0] + (B[0] - A[0]) * t, lat = A[1] + (B[1] - A[1]) * t;
            pts.push({ km: total * t, lon, lat, h: heightAt(g, lon, lat) });
        }
        return { pts, km: total };
    };

    const profileSvg = (pr) => {
        const W = 340, H = 120, L = 34, R = 10, T = 10, Bm = 24;
        const hs = pr.pts.map(p => isNaN(p.h) ? 0 : Math.max(0, p.h));
        const max = Math.max(5, Math.ceil(Math.max(...hs) / 5) * 5);
        const x = (km) => L + (W - L - R) * (pr.km ? km / pr.km : 0);
        const y = (h) => T + (H - T - Bm) * (1 - Math.min(h, max) / max);
        const line = pr.pts.map((p, i) => (i ? 'L' : 'M') + x(p.km).toFixed(1) + ' ' + y(isNaN(p.h) ? 0 : Math.max(0, p.h)).toFixed(1)).join(' ');
        const area = line + ' L' + x(pr.km).toFixed(1) + ' ' + y(0) + ' L' + x(0) + ' ' + y(0) + ' Z';
        const y3 = y(3), y10 = y(10);
        return '<svg viewBox="0 0 ' + W + ' ' + H + '" class="tl-svg" role="img" aria-label="Height profile along the transect">' +
            '<rect x="' + L + '" y="' + T + '" width="' + (W - L - R) + '" height="' + (H - T - Bm) + '" fill="#F3FAEE"/>' +
            (y3 > T ? '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y3 + '" y2="' + y3 + '" stroke="#1C7ED6" stroke-dasharray="3 3" stroke-width="1"/><text x="' + (W - R - 2) + '" y="' + (y3 - 3) + '" font-size="9" text-anchor="end" fill="#1C7ED6">3 m</text>' : '') +
            (y10 > T ? '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y10 + '" y2="' + y10 + '" stroke="#74B3E8" stroke-dasharray="3 3" stroke-width="1"/><text x="' + (W - R - 2) + '" y="' + (y10 - 3) + '" font-size="9" text-anchor="end" fill="#4A8ACB">10 m</text>' : '') +
            '<path d="' + area + '" fill="rgba(28,126,214,0.15)"/><path d="' + line + '" fill="none" stroke="#1F5B34" stroke-width="1.6"/>' +
            '<text x="' + (L - 4) + '" y="' + (T + 8) + '" font-size="9" text-anchor="end" fill="#5C677D">' + max + ' m</text><text x="' + (L - 4) + '" y="' + (H - Bm + 3) + '" font-size="9" text-anchor="end" fill="#5C677D">0</text>' +
            '<text x="' + L + '" y="' + (H - 8) + '" font-size="10" fill="#1F5B34" font-weight="700">A</text><text x="' + (W - R) + '" y="' + (H - 8) + '" font-size="10" text-anchor="end" fill="#1F5B34" font-weight="700">B · ' + pr.km.toFixed(1) + ' km</text>' +
            '<circle id="tl-focus-dot" cx="-10" cy="-10" r="4" fill="#F0B429" stroke="#1F5B34" stroke-width="1.5"/>' +
            '<rect class="tl-hit" x="' + L + '" y="' + T + '" width="' + (W - L - R) + '" height="' + (H - T - Bm) + '" fill="transparent"/></svg>';
    };

    const placeMarkers = (A, B) => {
        markers.forEach(m => m.remove()); markers = [];
        const mk = (pos, label) => {
            const e = document.createElement('div');
            e.className = 'tl-handle'; e.textContent = label;
            const m = new maplibregl.Marker({ element: e, draggable: true, anchor: 'center' }).setLngLat(pos).addTo(map);
            m.on('drag', () => { clearTimeout(dragTimer); dragTimer = setTimeout(updateTransect, 60); });
            m.on('dragend', updateTransect);
            return m;
        };
        markers = [mk(A, 'A'), mk(B, 'B')];
        if (!focus) {
            const f = document.createElement('div'); f.className = 'tl-focus'; f.style.display = 'none';
            focus = new maplibregl.Marker({ element: f, anchor: 'center' }).setLngLat(A).addTo(map);
        }
        updateTransect();
    };

    const updateTransect = () => {
        if (!grid || markers.length < 2) return;
        const A = markers[0].getLngLat().toArray(), B = markers[1].getLngLat().toArray();
        if (map.getSource('tl-line')) map.getSource('tl-line').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [A, B] } });
        else {
            map.addSource('tl-line', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [A, B] } } });
            map.addLayer({ id: 'tl-line-case', type: 'line', source: 'tl-line', paint: { 'line-color': '#FFFFFF', 'line-width': 6 } });
            map.addLayer({ id: 'tl-line', type: 'line', source: 'tl-line', paint: { 'line-color': '#1C7ED6', 'line-width': 3 } });
        }
        const pr = profile(grid, A, B);
        const host = el('tl-profile');
        if (host) {
            host.innerHTML = profileSvg(pr);
            const svg = host.querySelector('svg'), hit = host.querySelector('.tl-hit'), dot = host.querySelector('#tl-focus-dot');
            const read = el('tl-readout');
            hit.addEventListener('mousemove', (e) => {
                const r = svg.getBoundingClientRect();
                const t = Math.max(0, Math.min(1, (e.clientX - r.left - 34 / 340 * r.width) / ((340 - 44) / 340 * r.width)));
                const p = pr.pts[Math.round(t * (pr.pts.length - 1))];
                if (!p) return;
                const W = 340, H = 120, L = 34, R = 10, T = 10, Bm = 24;
                const hs = pr.pts.map(q => isNaN(q.h) ? 0 : Math.max(0, q.h));
                const max = Math.max(5, Math.ceil(Math.max(...hs) / 5) * 5);
                dot.setAttribute('cx', L + (W - L - R) * t); dot.setAttribute('cy', T + (H - T - Bm) * (1 - Math.min(Math.max(0, p.h || 0), max) / max));
                if (focus) { focus.getElement().style.display = ''; focus.setLngLat([p.lon, p.lat]); }
                if (read) read.textContent = p.km.toFixed(1) + ' km from A: ' + (isNaN(p.h) ? 'no data' : Math.round(p.h) + ' m above the EGM2008 geoid') + ' (one 30 m cell, bilinear between cells)';
            });
        }
        const stat = el('tl-transect-stat');
        if (stat) {
            const hs = pr.pts.map(p => p.h).filter(h => !isNaN(h));
            stat.textContent = hs.length ? 'Along A–B: lowest ' + Math.round(Math.min(...hs)) + ' m, highest ' + Math.round(Math.max(...hs)) + ' m over ' + pr.km.toFixed(1) + ' km.' : '';
        }
    };

    // ---------- panel ----------

    const stats = (g) => {
        let n = 0, lt3 = 0, lt10 = 0, min = Infinity, max = -Infinity, sum = 0;
        for (let i = 0; i < g.data.length; i++) {
            const v = g.data[i];
            if (isNaN(v) || v <= 0) continue;
            n++; sum += v; if (v < 3) lt3++; if (v < 10) lt10++; if (v < min) min = v; if (v > max) max = v;
        }
        return { n, lt3, lt10, min, max, mean: n ? sum / n : NaN, km2: n * 30 * 30 / 1e6 };
    };

    const renderPanel = (ctx, g, here) => {
        if (!panel) { panel = document.createElement('aside'); panel.id = 'terrain-panel'; document.body.appendChild(panel); }
        const P = window.EOCatalog.DEM_PROVENANCE;
        const s = stats(g);
        const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
        const rec = ctx.record;
        const surge = rec && rec.surge && rec.surge.maxHeightM != null ? rec.surge : null;
        panel.innerHTML =
            '<div class="tl-head"><div><span class="tl-kicker">Terrain and elevation screening · not a flood prediction</span><h2>' + esc(ctx.name) + '</h2></div><button type="button" class="tl-x" aria-label="Close">×</button></div>' +
            '<div class="tl-legend">' + CLASSES.map(k => '<span><i style="background:rgb(' + k.color.join(',') + ')"></i>' + k.label + '</span>').join('') + '<span><i style="background:rgb(' + SEA.join(',') + ')"></i>sea or no data</span></div>' +
            '<section><h3>1 · What the data shows</h3><p>' + esc(ctx.name) + ' sits at about <b>' + (here != null ? Math.round(here) + ' m' : '—') + '</b> above the EGM2008 geoid on the 30 m cell under its gazetteer point. In the ' + Math.round(s.km2) + ' km² window on the map, <b>' + pct(s.lt3, s.n) + '%</b> of land cells are below 3 m and <b>' + pct(s.lt10, s.n) + '%</b> below 10 m; land runs from ' + Math.round(s.min) + ' m to ' + Math.round(s.max) + ' m. The blue tones are the analytical selection: sampled cells under 3 m and under 10 m.</p></section>' +
            '<section><h3>2 · Why it matters</h3><p>Low, flat ground near the coast and the river mouths is where rain and surge pool and drain slowly. Relief says where water can go; it does not say it will.</p></section>' +
            '<section><h3>3 · What it does not tell us</h3><p>Elevation is not flood risk. There is no drainage network, no embankment, no soil, no tide and no rainfall-runoff model in this screening. The model is a surface model: canopy and roofs are in the heights. ' +
                (surge ? 'The ECMWF surge of ' + (Math.round(surge.maxHeightM * 10) / 10) + ' m is on a tide-model datum and cannot be compared with these geoid heights without a datum conversion and an inundation model. ' : '') +
                'Flow paths are not computed here.</p></section>' +
            '<section><h3>4 · Recommended next investigation</h3><p>Move A and B through the town and the creek mouths and read the profile. Then take the window to Investigate: ask the analyst for drainage lines, embankments and the roads that cross ground under 3 m, and for the Sentinel-1 radar water screen after the next pass.</p></section>' +
            '<section class="tl-prof"><h3>Transect A to B</h3><div id="tl-profile"></div><div class="tl-chips"><span>GLO-30 · 30 m</span><span>1 sample per cell</span><span>bilinear between cells</span><span>heights above EGM2008</span></div><div id="tl-readout" class="tl-read">Hover the profile: the gold dot shows the same spot on the map.</div><div id="tl-transect-stat" class="tl-read"></div></section>' +
            '<section class="tl-prov"><h3>Provenance</h3><dl>' +
                '<dt>Product</dt><dd>' + esc(P.product) + ' · ' + esc(g.tiles.join(', ')) + '</dd>' +
                '<dt>Resolution</dt><dd>' + esc(P.resolution) + ', ' + g.w + ' × ' + g.h + ' cells in this window</dd>' +
                '<dt>Acquisition</dt><dd>' + esc(P.acquisition) + '</dd>' +
                '<dt>Release</dt><dd>' + esc(P.release) + '</dd>' +
                '<dt>Vertical reference</dt><dd>' + esc(P.vertical) + '</dd>' +
                '<dt>Read</dt><dd>' + esc(g.readAt.slice(0, 16).replace('T', ' ')) + ' UTC, straight from the COG in your browser · <a href="' + esc(P.source) + '" target="_blank" rel="noopener">source</a></dd>' +
            '</dl></section>' +
            '<div class="tl-foot"><button type="button" class="u-btn" data-tl="back">‹ Back to Understand</button></div>';
        panel.querySelector('.tl-x').addEventListener('click', close);
        panel.querySelector('[data-tl="back"]').addEventListener('click', () => { close(); if (window.Understand) window.Understand.goStep(1); });
        document.body.classList.add('terrain-open');
    };

    // ---------- open / close ----------

    const open = async (ctx) => {
        if (!map || !ctx) return;
        openCtx = ctx;
        const [lon, lat] = ctx.center;
        const bbox = [lon - SPAN, lat - SPAN, lon + SPAN, lat + SPAN];
        if (!panel) { panel = document.createElement('aside'); panel.id = 'terrain-panel'; document.body.appendChild(panel); }
        panel.innerHTML = '<div class="tl-head"><div><span class="tl-kicker">Terrain and elevation screening · not a flood prediction</span><h2>' + esc(ctx.name) + '</h2></div></div><div class="u-loading"><div class="u-spin"></div>Reading Copernicus DEM GLO-30 at 30 m for a ' + Math.round(SPAN * 2 * 111) + ' km window…</div>';
        document.body.classList.add('terrain-open');
        map.easeTo({ center: [lon, lat], zoom: 11.6, pitch: 0, bearing: 0, duration: 900 });
        try {
            grid = await readWindow(bbox);
        } catch (e) {
            panel.innerHTML += '<div class="u-muted">The DEM could not be read: ' + esc(e.message) + '. Unavailable, not flat.</div>';
            return;
        }
        if (openCtx !== ctx) return;
        draw(grid, 'tl-grid');
        const here = heightAt(grid, lon, lat);
        renderPanel(ctx, grid, here);
        placeMarkers([lon, lat - 0.045], [lon, lat + 0.045]);
    };

    const close = () => {
        openCtx = null;
        if (map) { removeLayer('tl-grid'); ['tl-line', 'tl-line-case'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); }); if (map.getSource('tl-line')) map.removeSource('tl-line'); }
        markers.forEach(m => m.remove()); markers = [];
        if (focus) { focus.remove(); focus = null; }
        if (panel) panel.remove(); panel = null;
        document.body.classList.remove('terrain-open');
    };

    /** The height classes alone, under a question pin, without the panel. */
    const quickGrid = async (ctx) => {
        if (!map || !ctx || quickOn) return;
        quickOn = true;
        try {
            const [lon, lat] = ctx.center;
            const g = await readWindow([lon - SPAN, lat - SPAN, lon + SPAN, lat + SPAN]);
            if (!quickOn) return null;
            draw(g, 'tl-quick');
            return g;
        } catch (e) { quickOn = false; return null; }
    };
    const clearQuickGrid = () => { quickOn = false; if (map) removeLayer('tl-quick'); };

    const init = (m) => {
        map = m;
        map.on('style.load', () => setTimeout(() => { if (grid && openCtx) { draw(grid, 'tl-grid'); updateTransect(); } }, 700));
        console.log('[TerrainLens] ready');
    };

    return { init, open, close, isOpen: () => !!openCtx, sample, quickGrid, clearQuickGrid, readWindow, heightAt };
})();

window.TerrainLens = TerrainLens;
