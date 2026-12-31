/* ============================================================
   EcoLens world hazards — areas, not dots.

   World view (always on):
     - Drought areas now: GDACS drought events whose latest episode is
       current, each drawn as its published affected area (GDO model).
     - Tropical cyclones: the published wind areas and the track of each
       storm the EcoLens copy of GDACS holds.
     - Volcanic ash clouds: the aviation ash warnings, copied into the
       EcoLens archive every 30 minutes (the feed blocks browsers).
   On demand:
     - Active faults (GEM Global Active Faults, cut into 10° cells and
       loaded only for the view) — shown with an opened earthquake and
       from the "Faults near here" chip.
   With an opened event (Understand):
     - Drought: the GDO agricultural drought risk under the area, and the
       regions GDACS lists with their alert colour.
     - Flood: water seen by satellite (NASA MODIS, daily; the sharper
       Copernicus GFM layer when its service answers).
     - Wildfire: ground burnt in the last 30 days (Copernicus GWIS).
     - Tropical cyclone: rain forecast over the next 10 days (ECMWF
       ensemble mean via GloFAS).
   Every layer says what it is, who made it and when, in the map key.
   ============================================================ */

const WorldHazards = (() => {
    'use strict';

    // NASA's MODIS flood tiles paint the sea and every lake as water and clouds as grey.
    // This keeps only what a flood map is for: red flood water, and yellow for ground
    // that floods most years (fainter). Everything else becomes transparent.
    if (window.maplibregl && maplibregl.addProtocol) {
        maplibregl.addProtocol('floodonly', async (params, abort) => {
            const r = await fetch(params.url.replace(/^floodonly:\/\//, 'https://'), { signal: abort && abort.signal });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const bmp = await createImageBitmap(await r.blob());
            const c = new OffscreenCanvas(bmp.width, bmp.height);
            const g = c.getContext('2d');
            g.drawImage(bmp, 0, 0);
            const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] === 0) continue;
                const R = d[i], G = d[i + 1], B = d[i + 2];
                if (R > 200 && G < 90 && B < 90) { d[i] = 214; d[i + 1] = 39; d[i + 2] = 40; d[i + 3] = 255; }            // flood
                else if (R > 200 && G > 200 && B < 90) { d[i] = 240; d[i + 1] = 190; d[i + 2] = 40; d[i + 3] = 120; }   // floods most years
                else d[i + 3] = 0;                                                                                    // usual water, cloud, no data
            }
            g.putImageData(im, 0, 0);
            const blob = await c.convertToBlob({ type: 'image/png' });
            return { data: await blob.arrayBuffer() };
        });
    }
    const FLOOD_TILES = 'floodonly://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Combined_Flood_2-Day/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png';

    let map = null;
    const GDACS = 'https://www.gdacs.org/gdacsapi/api/';
    const ARCH = 'https://storage.googleapis.com/ecolens-archive-ecolens-ad854/archive/v1/';
    const FAULT_DIR = 'data/faults/';
    const GLOFAS = 'https://ows.globalfloods.eu/glofas-ows/ows.py';
    const GWIS = 'https://maps.effis.emergency.copernicus.eu/gwis';
    const GDO = 'https://drought.emergency.copernicus.eu/api/wms';
    const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/';

    const data = {
        drought: { type: 'FeatureCollection', features: [] },
        tc: { type: 'FeatureCollection', features: [] },
        ash: { type: 'FeatureCollection', features: [] },
        faults: { type: 'FeatureCollection', features: [] },
        regions: { type: 'FeatureCollection', features: [] },
    };
    const meta = { drought: null, tc: null, ash: null };
    let faultsOn = 0;           // a count: the quake view and the chip can each ask
    const faultCells = new Map(); // "x_y" -> features | Promise
    let faultIndex = null;
    let eventOn = null;         // { type, rec, layer, at, note }

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const iso = (d) => d.toISOString().slice(0, 10);
    const dayWords = (s) => { if (!s) return ''; const d = new Date(String(s).length <= 10 ? s + 'T12:00:00Z' : s); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
    const timeWords = (s) => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'; };
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const getJSON = async (url, ms = 20000) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    };
    const store = {
        get(k, maxH) { try { const o = JSON.parse(localStorage.getItem(k) || 'null'); return o && Date.now() - o.t < maxH * 3600e3 ? o.v : null; } catch (e) { return null; } },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), v })); } catch (e) { /* full or private */ } },
    };
    const under = () => ['intel-gdacs-circles', 'earthquakes-glow', 'earthquakes-circle', 'fires-points', 'volcanoes-glow'].find(id => map.getLayer(id));
    const wms = (base, layers, ver, t, extra) => base + '?SERVICE=WMS&REQUEST=GetMap&VERSION=' + ver + '&LAYERS=' + layers + (ver === '1.3.0' ? '&CRS=EPSG:3857' : '&SRS=EPSG:3857') +
        '&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&STYLES=&FORMAT=image/png&TRANSPARENT=true' + (t ? '&TIME=' + t : '') + (extra || '');

    // ---------------------------------------------------------------- drought

    // GDO publishes every 10 days; an event is "now" when its latest episode
    // ends within two publication steps of the newest one in the list.
    const loadDrought = async () => {
        const cached = store.get('ecolens-wh-drought1', 6);
        if (cached) return cached;
        const to = new Date(), from = new Date(Date.now() - 75 * 864e5);
        const list = await getJSON(GDACS + 'events/geteventlist/SEARCH?eventlist=DR&fromDate=' + iso(from) + '&toDate=' + iso(to) + '&alertlevel=Green;Orange;Red', 30000);
        const evs = ((list && list.features) || []).map(f => f.properties).filter(p => p && p.eventid);
        if (!evs.length) return { features: [], latest: null };
        const latest = evs.map(p => String(p.todate || '').slice(0, 10)).sort().pop();
        const cut = new Date(new Date(latest + 'T00:00:00Z').getTime() - 21 * 864e5).toISOString().slice(0, 10);
        const now = evs.filter(p => String(p.todate || '').slice(0, 10) >= cut);
        const out = [];
        const one = async (p) => {
            try {
                const g = await getJSON(GDACS + 'polygons/getgeometry?eventtype=DR&eventid=' + p.eventid + '&episodeid=' + p.episodeid, 30000);
                const area = ((g && g.features) || []).find(f => /^Poly_/.test((f.properties && f.properties.Class) || '') && f.geometry && /Polygon/.test(f.geometry.type));
                if (!area) return;
                const sev = (p.severitydata && p.severitydata.severitytext) || '';
                const km2 = p.severitydata && p.severitydata.severity;
                out.push({ type: 'Feature', geometry: area.geometry, properties: {
                    id: String(p.eventid), episode: String(p.episodeid), alert: p.alertlevel || 'Green',
                    name: p.eventname || '', countries: String(p.country || '').replace(/\s*,\s*$/, ''),
                    severity: sev, km2: km2 || null, from: String(p.fromdate || '').slice(0, 10), to: String(p.todate || '').slice(0, 10),
                } });
            } catch (e) { /* one event without an area: skip it */ }
        };
        // three at a time: GDACS is slow, not rate limited
        for (let i = 0; i < now.length; i += 3) await Promise.all(now.slice(i, i + 3).map(one));
        const v = { features: out, latest };
        if (out.length) store.set('ecolens-wh-drought1', v);
        return v;
    };

    // ---------------------------------------------------------------- cyclones

    const loadCyclones = async () => {
        const idx = await getJSON(ARCH + 'gdacs/events/index.json', 15000);
        const keys = Object.keys((idx && idx.events) || {}).filter(k => /^TC\d+$/.test(k));
        const feats = [];
        await Promise.all(keys.map(async (k) => {
            try {
                const b = await getJSON(ARCH + 'gdacs/events/' + k + '.json', 15000);
                const ev = (b.eventdata && b.eventdata.properties) || {};
                if (ev.iscurrent === 'false' || ev.iscurrent === false) return;
                const end = new Date(ev.todate + 'Z');
                if (!isNaN(end) && Date.now() - end.getTime() > 3 * 864e5) return;
                const fs = (b.geometry && b.geometry.features) || [];
                const base = { id: String(ev.eventid), episode: String(b.episode || ev.episodeid), name: ev.eventname || '', alert: ev.alertlevel || 'Green',
                    wind: (ev.severitydata && ev.severitydata.severity) ? Math.round(ev.severitydata.severity) : null, to: ev.todate || '' };
                fs.forEach(f => {
                    const c = (f.properties && f.properties.Class) || '';
                    if (f.properties.featuretype) return;               // per-step radii: only in the opened view
                    if (/^Poly_(Red|Orange|Green)$/.test(c)) feats.push({ type: 'Feature', geometry: f.geometry, properties: Object.assign({ part: 'swath', zone: c === 'Poly_Red' ? 120 : c === 'Poly_Orange' ? 90 : 60 }, base) });
                    else if (/^Line_/.test(c)) feats.push({ type: 'Feature', geometry: f.geometry, properties: Object.assign({ part: 'track', fc: !!f.properties.forecast }, base) });
                    else if (c === 'Point_Centroid') feats.push({ type: 'Feature', geometry: f.geometry, properties: Object.assign({ part: 'label', label: (!base.name || /^[\d-]+$/.test(base.name) ? 'Unnamed storm' : base.name.replace(/-\d+$/, '')) + (base.wind ? '\n' + base.wind + ' km/h' : '') }, base) });
                });
            } catch (e) { /* one storm missing: skip */ }
        }));
        return { features: feats, updated: idx && idx.updated_at };
    };

    // ---------------------------------------------------------------- ash

    const loadAsh = async () => {
        const fc = await getJSON(ARCH + 'ash/current.geojson', 15000);
        const now = Date.now();
        const feats = ((fc && fc.features) || []).filter(f => { const t = new Date(f.properties.valid_to).getTime(); return !t || t > now - 30 * 60e3; });
        return { features: feats, fetched: fc && fc.fetched_at };
    };

    // ---------------------------------------------------------------- faults

    const FAULT_WORDS = {
        together: 'pushes together (reverse or thrust fault)',
        apart: 'pulls apart (normal fault)',
        sideways: 'slides sideways (strike-slip fault)',
        subduction: 'where one plate dives under another (subduction zone)',
        ridge: 'mid-ocean ridge, where the sea floor spreads',
        other: 'type not given',
    };
    const FAULT_COL = ['match', ['get', 'k'], 'together', '#B3261E', 'subduction', '#7A1F5C', 'apart', '#1D6FA3', 'sideways', '#2B8A3E', 'ridge', '#5C677D', '#6C757D'];
    const cellsInView = () => {
        const b = map.getBounds();
        const out = [];
        for (let x = Math.floor(Math.max(-180, b.getWest()) / 10) * 10; x < Math.min(180, b.getEast()); x += 10)
            for (let y = Math.floor(Math.max(-90, b.getSouth()) / 10) * 10; y < Math.min(90, b.getNorth()); y += 10) out.push(x + '_' + y);
        return out.slice(0, 30);
    };
    const refreshFaults = async () => {
        if (!faultsOn || !map || map.getZoom() < 4.5) return;
        if (!faultIndex) {
            try { const ix = await getJSON(FAULT_DIR + 'index.json', 15000); faultIndex = new Set(ix.cells.map(c => c[0] + '_' + c[1])); } catch (e) { faultIndex = new Set(); return; }
        }
        const cells = cellsInView().filter(k => faultIndex.has(k));
        const loading = cells.map(k => faultCells.get(k)).filter(v => v && typeof v.then === 'function');
        const want = cells.filter(k => !faultCells.has(k));
        if (!want.length) { if (loading.length) await Promise.all(loading); return; }
        await Promise.all(loading.concat(want.map(k => {
            const p = getJSON(FAULT_DIR + k + '.json', 20000).then(fc => { faultCells.set(k, fc.features || []); }).catch(() => faultCells.delete(k));
            faultCells.set(k, p);
            return p;
        })));
        const seen = new Set();
        data.faults.features = [];
        faultCells.forEach(v => { if (Array.isArray(v)) v.forEach(f => { const key = f.geometry.coordinates[0].join(',') + '|' + f.geometry.coordinates.length; if (!seen.has(key)) { seen.add(key); data.faults.features.push(f); } }); });
        const src = map.getSource('wh-faults');
        if (src) src.setData(data.faults);
    };

    /** Distance in km from a point to the nearest loaded fault, with that fault. */
    const nearestFault = (lon, lat) => {
        let best = null;
        const kx = Math.cos(lat * Math.PI / 180) * 111.32, ky = 110.57;
        data.faults.features.forEach(f => {
            const c = f.geometry.coordinates;
            for (let i = 1; i < c.length; i++) {
                const ax = (c[i - 1][0] - lon) * kx, ay = (c[i - 1][1] - lat) * ky, bx = (c[i][0] - lon) * kx, by = (c[i][1] - lat) * ky;
                const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
                const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
                const d = Math.hypot(ax + t * dx, ay + t * dy);
                if (!best || d < best.km) best = { km: d, props: f.properties };
            }
        });
        return best;
    };

    const setFaults = (on) => {
        faultsOn = Math.max(0, faultsOn + (on ? 1 : -1));
        if (!map) return;
        ['wh-faults', 'wh-faults-label'].forEach(id => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', faultsOn ? 'visible' : 'none'); });
        if (faultsOn) return refreshFaults();
        return Promise.resolve();
    };

    // ---------------------------------------------------------------- layers

    const LAYERS = ['wh-drought-fill', 'wh-drought-line', 'wh-drought-label', 'wh-tc-fill', 'wh-tc-line', 'wh-tc-track', 'wh-tc-trackfc', 'wh-tc-label', 'wh-ash-fill', 'wh-ash-line', 'wh-ash-linefc', 'wh-ash-label', 'wh-faults', 'wh-faults-label'];
    const addLayers = () => {
        if (!map || !map.getStyle()) return;
        const src = (id, d) => { if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: d }); };
        src('wh-drought', data.drought); src('wh-tc', data.tc); src('wh-ash', data.ash); src('wh-faults', data.faults);
        const b = under();
        const add = (spec, before) => { if (!map.getLayer(spec.id)) map.addLayer(spec, before); };
        // drought: a warm wash with a dashed edge, stronger for orange and red
        add({ id: 'wh-drought-fill', type: 'fill', source: 'wh-drought', maxzoom: 9, paint: {
            'fill-color': ['match', ['get', 'alert'], 'Red', '#8C2D04', 'Orange', '#C25E00', '#D9A441'],
            'fill-opacity': ['interpolate', ['linear'], ['zoom'], 1, ['match', ['get', 'alert'], 'Red', 0.32, 'Orange', 0.26, 0.17], 7, 0.08] } }, b);
        add({ id: 'wh-drought-line', type: 'line', source: 'wh-drought', maxzoom: 9, paint: {
            'line-color': ['match', ['get', 'alert'], 'Red', '#8C2D04', 'Orange', '#A04E00', '#9C7A2A'], 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.8, 6, 1.8], 'line-dasharray': [3, 2] } }, b);
        add({ id: 'wh-drought-label', type: 'symbol', source: 'wh-drought', minzoom: 2.5, maxzoom: 7, layout: {
            'text-field': ['concat', 'Drought · ', ['downcase', ['get', 'alert']], ' alert'], 'text-size': 11, 'text-font': ['Noto Sans Italic'], 'text-optional': true, 'text-padding': 30 },
            paint: { 'text-color': '#7A3E00', 'text-halo-color': 'rgba(255,255,255,.9)', 'text-halo-width': 1.6 } });
        // cyclones: nested wind areas, the track, and the name at the storm
        add({ id: 'wh-tc-fill', type: 'fill', source: 'wh-tc', filter: ['==', ['get', 'part'], 'swath'], paint: {
            'fill-color': ['match', ['get', 'zone'], 120, '#E8590C', 90, '#FF922B', '#FFC078'], 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 2, 0.3, 7, 0.12] } }, b);
        add({ id: 'wh-tc-line', type: 'line', source: 'wh-tc', filter: ['==', ['get', 'part'], 'swath'], paint: {
            'line-color': ['match', ['get', 'zone'], 120, '#9A2A06', 90, '#C2410C', '#E8590C'], 'line-width': ['match', ['get', 'zone'], 120, 1.4, 0.8] } }, b);
        add({ id: 'wh-tc-track', type: 'line', source: 'wh-tc', filter: ['all', ['==', ['get', 'part'], 'track'], ['!', ['get', 'fc']]], layout: { 'line-cap': 'round' }, paint: {
            'line-color': '#1F5B34', 'line-width': ['interpolate', ['linear'], ['zoom'], 2, 1.4, 7, 2.6] } }, b);
        add({ id: 'wh-tc-trackfc', type: 'line', source: 'wh-tc', filter: ['all', ['==', ['get', 'part'], 'track'], ['get', 'fc']], paint: {
            'line-color': '#1F5B34', 'line-width': ['interpolate', ['linear'], ['zoom'], 2, 1.2, 7, 2.2], 'line-dasharray': [2, 1.5] } }, b);
        add({ id: 'wh-tc-label', type: 'symbol', source: 'wh-tc', filter: ['==', ['get', 'part'], 'label'], layout: {
            'text-field': ['get', 'label'], 'text-size': 11.5, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 1.6], 'text-anchor': 'top', 'text-allow-overlap': false },
            paint: { 'text-color': '#7A1F00', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 } });
        // ash: violet-grey; observed solid, forecast dashed
        add({ id: 'wh-ash-fill', type: 'fill', source: 'wh-ash', paint: {
            'fill-color': '#5F4B8B', 'fill-opacity': ['case', ['==', ['get', 'kind'], 'forecast'], 0.12, 0.3] } });
        add({ id: 'wh-ash-line', type: 'line', source: 'wh-ash', filter: ['!=', ['get', 'kind'], 'forecast'], paint: { 'line-color': '#3F2E6B', 'line-width': 1.6 } });
        add({ id: 'wh-ash-linefc', type: 'line', source: 'wh-ash', filter: ['==', ['get', 'kind'], 'forecast'], paint: { 'line-color': '#3F2E6B', 'line-width': 1.4, 'line-dasharray': [2, 2] } });
        add({ id: 'wh-ash-label', type: 'symbol', source: 'wh-ash', minzoom: 4, filter: ['==', ['get', 'kind'], 'observed'], layout: {
            'text-field': ['concat', 'Ash cloud', ['case', ['!=', ['get', 'volcano'], ''], ['concat', ' · ', ['get', 'volcano']], '']], 'text-size': 11, 'text-font': ['Noto Sans Bold'], 'text-optional': true },
            paint: { 'text-color': '#3F2E6B', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } });
        // faults: thin lines coloured by how they move
        add({ id: 'wh-faults', type: 'line', source: 'wh-faults', minzoom: 4.5, layout: { visibility: faultsOn ? 'visible' : 'none', 'line-cap': 'round' }, paint: {
            'line-color': FAULT_COL, 'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 0.7, 9, 1.8, 13, 2.6], 'line-opacity': 0.85 } }, b);
        add({ id: 'wh-faults-label', type: 'symbol', source: 'wh-faults', minzoom: 8, filter: ['has', 'n'], layout: { visibility: faultsOn ? 'visible' : 'none',
            'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-size': 10.5, 'text-font': ['Noto Sans Italic'], 'symbol-spacing': 400, 'text-max-angle': 30 },
            paint: { 'text-color': '#495057', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 } });
        reapplyEvent();
    };

    const setData = (k) => { const s = map && map.getSource('wh-' + k); if (s) s.setData(data[k]); };

    // ---------------------------------------------------------------- popups

    const popup = (lngLat, html) => new maplibregl.Popup({ maxWidth: '300px', className: 'wh-pop' }).setLngLat(lngLat).setHTML(html).addTo(map);
    const openEvent = (type, id, episode) => {
        if (window.Understand && window.Understand.open) window.Understand.open({ type, id, episode });
    };
    const bindClicks = () => {
        map.on('click', 'wh-drought-fill', (e) => {
            const p = e.features && e.features[0] && e.features[0].properties;
            if (!p || (map.queryRenderedFeatures(e.point, { layers: ['intel-gdacs-circles', 'earthquakes-circle', 'wh-tc-fill', 'wh-ash-fill'].filter(id => map.getLayer(id)) }).length)) return;
            openEvent('DR', p.id, p.episode);
        });
        map.on('click', 'wh-tc-fill', (e) => {
            const p = e.features && e.features[0] && e.features[0].properties;
            if (!p || map.queryRenderedFeatures(e.point, { layers: ['intel-gdacs-circles'].filter(id => map.getLayer(id)) }).length) return;
            openEvent('TC', p.id, p.episode);
        });
        map.on('click', 'wh-ash-fill', (e) => {
            const p = e.features && e.features[0] && e.features[0].properties;
            if (!p) return;
            popup(e.lngLat, '<b>Volcanic ash cloud' + (p.volcano ? ' from ' + esc(p.volcano) : '') + '</b><br>' +
                (p.kind === 'forecast' ? 'Where the warning expects the ash to be by the end of its time.' : 'Where the ash was seen when the warning was written.') +
                '<br>From the ground up to about ' + (p.top_m ? num(p.top_m) + ' m' : 'a height not given') + (p.moving ? ', moving ' + esc(p.moving) : '') +
                '.<br><small>Aviation warning (SIGMET) from ' + esc(p.region || p.issuer || 'a meteorological office') + ', valid until ' + esc(timeWords(p.valid_to)) +
                '. Written for pilots: ash on the ground can be wider or narrower.</small>');
        });
        map.on('click', 'wh-faults', (e) => {
            const p = e.features && e.features[0] && e.features[0].properties;
            if (!p) return;
            popup(e.lngLat, '<b>' + esc(p.n || 'Active fault (no name given)') + '</b><br>' + esc(FAULT_WORDS[p.k] || p.t || '') +
                (p.r ? '<br>Moves about ' + p.r + ' mm a year on average (estimated)' : '') +
                '<br><small>An active fault is one that has moved in roughly the last 10,000 years or more recently, so it can move again. GEM Global Active Faults' + (p.c ? ', from ' + esc(p.c) : '') + ' (CC BY-SA 4.0).</small>');
        });
        LAYERS.filter(id => /fill|faults$/.test(id)).forEach(id => {
            map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
            map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
        });
    };

    // ---------------------------------------------------------------- opened events

    // the world copy of the opened event steps aside: the opened view draws it in full
    const exclude = (id) => {
        if (!map) return;
        const f = id ? ['!=', ['get', 'id'], String(id)] : null;
        [['wh-drought-fill', null], ['wh-drought-line', null], ['wh-drought-label', null], ['wh-tc-fill', ['==', ['get', 'part'], 'swath']], ['wh-tc-line', ['==', ['get', 'part'], 'swath']],
            ['wh-tc-track', ['all', ['==', ['get', 'part'], 'track'], ['!', ['get', 'fc']]]], ['wh-tc-trackfc', ['all', ['==', ['get', 'part'], 'track'], ['get', 'fc']]], ['wh-tc-label', ['==', ['get', 'part'], 'label']]]
            .forEach(([lid, base]) => { if (!map.getLayer(lid)) return; const parts = [base, f].filter(Boolean); map.setFilter(lid, parts.length === 0 ? null : parts.length === 1 ? parts[0] : ['all'].concat(parts)); });
    };
    const hideEvent = () => {
        exclude(null);
        if (window.EOLayers) window.EOLayers.hide('ev-extra');
        ['ev-regions', 'ev-regions-label'].forEach(id => { if (map && map.getLayer(id)) map.removeLayer(id); });
        if (map && map.getSource('ev-regions')) map.removeSource('ev-regions');
        eventOn = null;
    };
    const showRaster = (spec) => window.EOLayers && window.EOLayers.show('ev-extra', Object.assign({ tileSize: 256, where: 'hazards' }, spec));

    /** Is the sharper Copernicus flood-water layer answering today? One tile tells. */
    let gfmOk = null;
    const gfmCheck = () => gfmOk || (gfmOk = fetch(GLOFAS + '?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=gfm_observed_flood_extent_group_layer&CRS=EPSG:3857&BBOX=0,0,1000000,1000000&WIDTH=64&HEIGHT=64&STYLES=&FORMAT=image/png&TRANSPARENT=true', { signal: AbortSignal.timeout(20000) })
        .then(r => r.ok && /image/.test(r.headers.get('content-type') || '')).catch(() => false));

    let gdoRisk = null;
    const gdoRiskTime = () => gdoRisk || (gdoRisk = fetch(GDO + '?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities', { signal: AbortSignal.timeout(15000) })
        .then(r => r.text()).then(x => { const m = /<Name>rdria<\/Name>[\s\S]*?<Extent name="time"[^>]*>([^<]*)</.exec(x); if (!m) throw new Error('no date'); const all = m[1].match(/\d{4}-\d\d-\d\d/g) || []; return all.sort().pop(); })
        .catch(() => { gdoRisk = null; return null; }));

    const parseImpact = (j) => {
        const rows = [];
        ((j && j.datums) || []).forEach(ds => (ds.datum || []).forEach(dt => {
            const s = {}; ((dt.scalars && dt.scalars.scalar) || []).forEach(x => { s[x.name] = x.value; });
            const lat = parseFloat(s.Latitude), lon = parseFloat(s.Longitude);
            if (isFinite(lat) && isFinite(lon) && s.Name) rows.push({ name: s.Name, country: s.CNTRY_NAME || '', alert: String(s.Alertcolor || '').toUpperCase(), lat, lon });
        }));
        return rows;
    };

    // Map-first view: model grids wait for "Read more"; flood water and burnt ground,
    // which a satellite saw, show at once.
    const mapFirst = () => document.body.classList.contains('voice') && !document.body.classList.contains('voice-deep');
    const forRecord = async (rec) => {
        if (!map) return;
        hideEvent();
        if (!rec || rec.wire) return;
        const T = rec.type;
        const at = Date.now();
        eventOn = { type: T, rec, at };
        if (T === 'DR' || T === 'TC') exclude(rec.id);
        const still = () => eventOn && eventOn.at === at;
        if (T === 'DR') {
            const t = await gdoRiskTime();
            if (!still()) return;
            if (t && !mapFirst()) { showRaster({ tiles: [wms(GDO, 'rdria', '1.1.1', t)], maxzoom: 7, opacity: 0.38, resampling: 'nearest', label: 'Risk of drought impact for farming, ' + t, attribution: 'Copernicus Global Drought Observatory (EC JRC)' }); eventOn.layer = 'risk'; eventOn.when = t; }
            try {
                const ed = await getJSON(GDACS + 'events/geteventdata?eventtype=DR&eventid=' + encodeURIComponent(rec.id), 30000);
                const url = ed && ed.properties && ed.properties.impacts && ed.properties.impacts[0] && ed.properties.impacts[0].resource && ed.properties.impacts[0].resource.impact;
                if (!url || !still()) return;
                const rows = parseImpact(await getJSON(url, 30000));
                if (!still() || !rows.length) return;
                eventOn.regions = rows;
                data.regions = { type: 'FeatureCollection', features: rows.map(r => ({ type: 'Feature', properties: r, geometry: { type: 'Point', coordinates: [r.lon, r.lat] } })) };
                drawRegions();
                document.dispatchEvent(new CustomEvent('ecolens:world-hazards', { detail: { event: T } }));
            } catch (e) { /* the regions are a bonus; the area is already drawn */ }
        } else if (T === 'FL') {
            // NASA's daily MODIS flood map at once; the sharper Copernicus radar map replaces it if its service answers
            showRaster({ tiles: [FLOOD_TILES], maxzoom: 9, opacity: 0.9, resampling: 'nearest', label: 'Flood water seen by MODIS, latest two days', attribution: 'NASA MODIS Near Real-Time Global Flood Product via NASA GIBS' });
            eventOn.layer = 'modis';
            gfmCheck().then((ok) => {
                if (!ok || !still()) return;
                const d = new Date(Date.now() - 864e5);
                showRaster({ tiles: [wms(GLOFAS, 'gfm_observed_flood_extent_group_layer', '1.3.0', iso(d) + 'T00:00Z')], maxzoom: 14, opacity: 0.9, label: 'Flood water seen by Sentinel-1 radar, ' + iso(d), attribution: 'Copernicus Global Flood Monitoring (GFM)' });
                eventOn.layer = 'gfm'; eventOn.when = iso(d);
                document.dispatchEvent(new CustomEvent('ecolens:world-hazards', { detail: { event: T } }));
            });
        } else if (T === 'WF') {
            showRaster({ tiles: [wms(GWIS, 'nrt.ba.month', '1.1.1', null)], maxzoom: 12, opacity: 0.85, label: 'Ground burnt in the last 30 days', attribution: 'Copernicus GWIS near-real-time burnt areas' });
            eventOn.layer = 'burnt';
        } else if (T === 'TC' && !mapFirst()) {
            const d = new Date(); if (d.getUTCHours() < 12) d.setUTCDate(d.getUTCDate() - 1);
            showRaster({ tiles: [wms(GLOFAS, 'AccRainEGE', '1.3.0', iso(d) + 'T00:00Z')], maxzoom: 8, opacity: 0.7, label: 'Rain forecast over 10 days from ' + iso(d), attribution: 'ECMWF ensemble mean via GloFAS (Copernicus EMS)' });
            eventOn.layer = 'rain'; eventOn.when = iso(d);
        }
        document.dispatchEvent(new CustomEvent('ecolens:world-hazards', { detail: { event: T } }));
    };

    const drawRegions = () => {
        if (!map || !data.regions.features.length || mapFirst()) return;
        if (!map.getSource('ev-regions')) map.addSource('ev-regions', { type: 'geojson', data: data.regions });
        else map.getSource('ev-regions').setData(data.regions);
        if (!map.getLayer('ev-regions')) map.addLayer({ id: 'ev-regions', type: 'circle', source: 'ev-regions', paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3.5, 7, 7], 'circle-color': ['match', ['get', 'alert'], 'RED', '#D7301F', 'ORANGE', '#FD8D3C', '#74C476'],
            'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 } });
        if (!map.getLayer('ev-regions-label')) map.addLayer({ id: 'ev-regions-label', type: 'symbol', source: 'ev-regions', minzoom: 4, layout: {
            'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'], 'text-optional': true },
            paint: { 'text-color': '#5A2A00', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 } });
    };
    const reapplyEvent = () => { if (eventOn && eventOn.regions) drawRegions(); if (eventOn && (eventOn.type === 'DR' || eventOn.type === 'TC')) exclude(eventOn.rec.id); };

    /** Words for the opened event's extra layer, for the panel. */
    const eventNote = () => {
        if (!eventOn) return null;
        const e = eventOn;
        if (e.type === 'DR' && e.regions) {
            const hi = e.regions.filter(r => r.alert === 'RED' || r.alert === 'ORANGE');
            return { title: 'Regions GDACS lists for this drought', html: '<b>' + e.regions.length + '</b> region' + (e.regions.length === 1 ? '' : 's') + (hi.length ? ', ' + hi.length + ' at orange or red: ' + esc(hi.slice(0, 6).map(r => r.name + (r.country && r.country !== r.name ? ' (' + r.country + ')' : '')).join(', ')) + (hi.length > 6 ? ' and ' + (hi.length - 6) + ' more' : '') : '') + '.',
                note: 'GDACS drought impact list, from the Copernicus Global Drought Observatory model. It counts no people.' };
        }
        if (e.type === 'FL') return { title: 'Water seen from space', html: e.layer === 'gfm' ? 'Flood water mapped from Sentinel-1 radar on ' + esc(dayWords(e.when)) + '. Radar sees through cloud, but a satellite passes each spot only every few days: an empty map can mean no pass, not no flood.'
            : 'Flood water seen by NASA\'s MODIS satellites over the latest two days is red; pale yellow is ground that floods most years. Rivers, lakes and the sea as they usually are are left out. Cloud hides the ground from MODIS, so no red under cloud does not mean no flood. About 250 m across a pixel.',
            note: e.layer === 'gfm' ? 'Copernicus Global Flood Monitoring' : 'The sharper Copernicus radar flood map did not answer, so this is NASA\'s MODIS flood product.' };
        if (e.type === 'WF') return { title: 'Ground burnt in the last 30 days', html: 'Red patches are ground mapped as burnt in the last 30 days from MODIS and VIIRS satellite pictures (about 500 m). Small or quick fires can be missed; a fire still burning shows as hot spots, not yet as burnt ground.', note: 'Copernicus Global Wildfire Information System' };
        if (e.type === 'TC') return { title: 'Rain this storm could bring', html: 'Blue shows rain forecast over the next 10 days from ' + esc(dayWords(e.when)) + ': pale about 5–20 mm, mid blue 50–100 mm, dark blue 200 mm or more. It is the average of 51 forecasts and covers land only. It is a forecast of all rain, not only this storm.', note: 'ECMWF ensemble via GloFAS' };
        return null;
    };

    // ---------------------------------------------------------------- key

    const inView = (ids) => { try { return map.queryRenderedFeatures(undefined, { layers: ids.filter(id => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none') }); } catch (e) { return []; } };
    const keyRows = () => {
        if (!map) return [];
        const rows = [];
        const dr = inView(['wh-drought-fill']);
        if (dr.length) rows.push({ swatch: 'background:linear-gradient(90deg,rgba(217,164,65,.45) 0 50%,rgba(194,94,0,.55) 50%);border:1.5px dashed #A04E00', text: 'Drought area now (GDACS, from the Copernicus drought model' + (meta.drought && meta.drought.latest ? ', to ' + dayWords(meta.drought.latest) : '') + '): darker for an orange alert. Tap one for its regions.' });
        const tc = inView(['wh-tc-fill', 'wh-tc-track', 'wh-tc-trackfc']);
        if (tc.length) rows.push({ swatch: 'background:linear-gradient(90deg,rgba(255,192,120,.6),rgba(232,89,12,.6));border:1.5px solid #9A2A06', text: 'Tropical cyclone: winds of 60, 90 and 120 km/h forecast in the shaded areas, the track solid where observed, dashed forecast (GDACS). Tap for its towns.' });
        const ash = inView(['wh-ash-fill']);
        if (ash.length) rows.push({ swatch: 'background:rgba(95,75,139,.3);border:1.5px solid #3F2E6B', text: 'Volcanic ash cloud from an aviation warning: solid where seen, dashed where forecast' + (meta.ash && meta.ash.fetched ? ' (copied ' + timeWords(meta.ash.fetched) + ')' : '') + '.' });
        const fl = inView(['wh-faults']);
        if (fl.length) {
            const kinds = new Set(fl.map(f => f.properties.k));
            const sw = { together: '#B3261E', subduction: '#7A1F5C', apart: '#1D6FA3', sideways: '#2B8A3E', ridge: '#5C677D' };
            const words = { together: 'red pushes together', subduction: 'plum a plate dives under another', apart: 'blue pulls apart', sideways: 'green slides sideways', ridge: 'grey ocean ridge' };
            const ks = Object.keys(words).filter(k => kinds.has(k));
            rows.push({ swatch: 'background:linear-gradient(90deg,' + ks.map((k, i) => sw[k] + ' ' + (i * 100 / ks.length) + '% ' + ((i + 1) * 100 / ks.length) + '%').join(',') + ');height:4px;margin-top:6px', text: 'Active fault (GEM Global Active Faults): ' + ks.map(k => words[k]).join(', ') + '. A line where the ground has moved and can again, not a forecast.' });
        }
        if (eventOn && eventOn.layer) {
            const L = eventOn.layer;
            if (L === 'risk') rows.push({ swatch: 'background:linear-gradient(90deg,#FFFFB2,#FECC5C,#FD8D3C,#E31A1C);width:44px', text: 'Risk of drought hurting crops (Copernicus Global Drought Observatory, ' + dayWords(eventOn.when) + '): pale low, orange medium, red high. A model index on a 1° grid.' });
            if (eventOn.regions) rows.push({ swatch: 'background:radial-gradient(circle,#D7301F 0 45%,transparent 50%)', text: 'A region GDACS lists for this drought: red high, orange medium, green low impact' });
            if (L === 'modis') rows.push({ swatch: 'background:linear-gradient(90deg,#D62728 0 60%,rgba(240,190,40,.5) 60%)', text: 'Flood water seen by satellite (NASA MODIS, latest two days): red; pale yellow, ground that floods most years. Usual rivers and the sea left out; cloud can hide a flood' });
            if (L === 'gfm') rows.push({ swatch: 'background:#1B3FCC', text: 'Flood water seen by Sentinel-1 radar on ' + dayWords(eventOn.when) + ' (Copernicus GFM); an empty map can mean no satellite pass' });
            if (L === 'burnt') rows.push({ swatch: 'background:#FF0000;border:1px solid #B00', text: 'Ground burnt in the last 30 days (Copernicus GWIS, MODIS and VIIRS)' });
            if (L === 'rain') rows.push({ swatch: 'background:linear-gradient(90deg,#BFEFF5,#00B4F0,#1A5BD6,#0B1A6E);width:44px', text: 'Rain forecast over 10 days from ' + dayWords(eventOn.when) + ' (ECMWF ensemble mean): pale 5–20 mm, mid 50–100, dark 200 mm or more, land only' });
        }
        return rows;
    };

    // ---------------------------------------------------------------- start

    const refreshAll = async () => {
        const jobs = [
            loadDrought().then(v => { data.drought.features = v.features; meta.drought = v; setData('drought'); }).catch(e => console.warn('[WorldHazards] drought', e.message)),
            loadCyclones().then(v => { data.tc.features = v.features; meta.tc = v; setData('tc'); }).catch(e => console.warn('[WorldHazards] cyclones', e.message)),
            loadAsh().then(v => { data.ash.features = v.features; meta.ash = v; setData('ash'); }).catch(e => console.warn('[WorldHazards] ash (the EcoLens copy may not be published yet)', e.message)),
        ];
        await Promise.all(jobs);
        document.dispatchEvent(new CustomEvent('ecolens:world-hazards', { detail: { world: true } }));
        console.log('[WorldHazards] drought areas ' + data.drought.features.length + ', cyclone parts ' + data.tc.features.length + ', ash areas ' + data.ash.features.length);
    };

    const init = (m) => {
        map = m;
        // the map may already be loaded (and tiles still loading): add now, and again once idle
        const go = () => { try { addLayers(); } catch (e) { console.warn('[WorldHazards] layers', e.message); setTimeout(go, 1000); } };
        go();
        map.once('idle', go);
        map.on('style.load', () => setTimeout(addLayers, 600));
        map.on('moveend', () => { if (faultsOn) refreshFaults(); });
        bindClicks();
        // after the first screen has settled: these are not needed for it
        setTimeout(refreshAll, 2500);
        setInterval(refreshAll, 30 * 60e3);
        document.addEventListener('ecolens:record', (e) => forRecord(e.detail));
        console.log('[WorldHazards] ready');
    };

    return { init, setFaults, faultsShown: () => faultsOn > 0, nearestFault, refreshFaults, keyRows, eventNote, forRecord, hideEvent, data: () => data, FAULT_WORDS };
})();

window.WorldHazards = WorldHazards;
