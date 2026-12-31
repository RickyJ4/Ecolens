/* ============================================================
   EcoLens Scenes — places in 3D: then, now and next.

   The CLIVE idea (UPEI Climate Lab + SFU Spatial Interface Research
   Lab): put a place people know in 3D, with its past and its possible
   futures on the same ground, behind a control they move themselves.
   EcoLens adds what it already has — live hazard data and the stories
   it reports — so a scene is:

     THEN  what this ground has already been through (buried streams,
           burned forest, before/after satellite pictures)
     NOW   what the live layers show here today, with sources
     NEXT  published or lidar-derived futures (sea level), labelled as
           scenarios, never as forecasts

   Plus a "place brief" for any searched place: the same Now/Then
   reading computed on the fly, so search → fly → understand.

   Scene data lives under /scenes/ (ecolens/web/scenes in the repo;
   regenerate with ecolens/tools/scenes). Every number shown comes from
   a file's own metadata or a live source, and names that source.
   ============================================================ */

const Scenes = (() => {
    'use strict';

    // Production serves the map at /assets/assets/maplibre_map/ and the
    // web/ folder at the site root; a local server rooted at ecolens/
    // serves the same files at ../../web/.
    const ROOT = /\/assets\/assets\//.test(location.pathname) ? '/' : '../../web/';
    // URL() percent-encodes braces, which would break {z}/{x}/{y} templates
    const abs = (p) => new URL(ROOT + p, location.href).href.replace(/%7B/gi, '{').replace(/%7D/gi, '}');

    const SCENES = [
        {
            id: 'vancouver',
            name: 'Vancouver waterfront',
            where: 'Burrard Inlet · False Creek · English Bay',
            dek: 'The city on lidar ground. The streams it buried, what is happening today, and how far the sea could reach as it rises.',
            accent: '#1C7ED6',
            camera: { center: [-123.112, 49.279], zoom: 13.7, pitch: 66, bearing: 24 },
            bbox: [-123.29, 49.195, -122.98, 49.43],
            terrain: 'scenes/vancouver/terrain/',
            tabs: ['then', 'now', 'next'],
            story: {
                title: 'Coming Back',
                dek: 'Vancouver buried more than fifty salmon streams. A handful are now coming back.',
                kind: 'EcoLens investigation',
                url: 'stories/daylighting-vancouver-2026/',
            },
        },
        {
            id: 'lytton',
            name: 'Lytton',
            where: 'Fraser Canyon, British Columbia',
            dek: 'The village that burned on 30 June 2021, seen from space the week before and the weeks after, and the heat ahead.',
            accent: '#E8590C',
            camera: { center: [-121.582, 50.232], zoom: 13.6, pitch: 60, bearing: -20 },
            bbox: [-121.66, 50.19, -121.50, 50.28],
            tabs: ['then', 'now', 'next'],
        },
    ];

    let map = null;
    let panel = null;
    let active = null;          // the open scene
    let activeTab = 'then';
    let savedTerrain = null;
    let added = [];             // [{type:'layer'|'source', id}]
    let markers = [];
    let swipe = null;           // before/after compare state
    let seaSummary = null;
    let seaLevelIdx = 2;
    const cache = new Map();

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
    const fmt = (n, d = 0) => Number(n).toLocaleString('en-CA', { maximumFractionDigits: d, minimumFractionDigits: d });

    async function getJSON(path) {
        if (cache.has(path)) return cache.get(path);
        const p = fetch(abs(path)).then(r => {
            if (!r.ok) throw new Error(r.status + ' ' + path);
            return r.json();
        });
        cache.set(path, p);
        try { return await p; } catch (e) { cache.delete(path); throw e; }
    }

    const haversineKm = (a, b) => {
        const R = 6371, toR = Math.PI / 180;
        const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
        const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
    };

    const firstPoint = (g) => {
        let c = g && g.coordinates;
        while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
        return Array.isArray(c) && typeof c[0] === 'number' ? c : null;
    };

    const firstSymbolId = () => {
        const layers = (map.getStyle() && map.getStyle().layers) || [];
        const l = layers.find(x => x.type === 'symbol');
        return l && l.id;
    };

    // ---------- map plumbing ----------

    function addSource(id, def) {
        if (map.getSource(id)) return;
        map.addSource(id, def);
        added.push({ type: 'source', id });
    }

    function addLayer(def, before) {
        if (map.getLayer(def.id)) return;
        map.addLayer(def, before);
        added.push({ type: 'layer', id: def.id });
    }

    function clearMapAdds() {
        [...added].reverse().forEach(a => {
            try {
                if (a.type === 'layer' && map.getLayer(a.id)) map.removeLayer(a.id);
                if (a.type === 'source' && map.getSource(a.id)) map.removeSource(a.id);
            } catch (e) { /* already gone */ }
        });
        added = [];
        markers.forEach(m => m.remove());
        markers = [];
    }

    function setVis(id, on) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    }

    // Lidar terrain for a scene. Falls back to the global terrain at true
    // scale if the tiles aren't there (e.g. a fresh clone without them).
    async function useSceneTerrain(scene) {
        savedTerrain = map.getTerrain ? map.getTerrain() : null;
        let meta = null;
        if (scene.terrain) {
            try { meta = await getJSON(scene.terrain + 'tiles.json'); } catch (e) { meta = null; }
        }
        if (meta) {
            const src = {
                type: 'raster-dem',
                tiles: [abs(scene.terrain + '{z}/{x}/{y}.png')],
                tileSize: meta.tileSize || 512,
                encoding: meta.encoding || 'mapbox',
                minzoom: meta.minzoom ?? 9,
                maxzoom: meta.maxzoom ?? 13,
                bounds: meta.bounds || scene.bbox,
                attribution: meta.attribution || 'Elevation: NRCan HRDEM lidar',
            };
            addSource('scene-dem', src);
            addSource('scene-dem-hs', { ...src });
            addLayer({
                id: 'scene-hillshade', type: 'hillshade', source: 'scene-dem-hs',
                paint: {
                    'hillshade-exaggeration': 0.32,
                    'hillshade-illumination-direction': 315,
                    'hillshade-shadow-color': 'rgba(30, 48, 74, 0.45)',
                    'hillshade-highlight-color': 'rgba(255,255,255,0.4)',
                    'hillshade-accent-color': 'rgba(26, 43, 31,0.08)',
                },
            }, firstSymbolId());
            map.setTerrain({ source: 'scene-dem', exaggeration: 1 });
            scene._lidar = meta;
        } else if (map.getSource('terrain-source')) {
            map.setTerrain({ source: 'terrain-source', exaggeration: 1 });
        }
    }

    function restoreTerrain() {
        try {
            if (savedTerrain && map.getSource(savedTerrain.source)) map.setTerrain(savedTerrain);
            else if (map.getSource('terrain-source')) map.setTerrain({ source: 'terrain-source', exaggeration: 1.8 });
        } catch (e) { /* style swapped underneath us */ }
        savedTerrain = null;
    }

    // ---------- scene layers ----------

    async function vancouverLayers() {
        const before = firstSymbolId();
        // THEN — the old streams (UBC "Vancouver's old streams", 1880–1920)
        try {
            const streams = await getJSON('stories/daylighting-vancouver-2026/data/ubc_old_streams.geojson');
            addSource('scene-oldstreams', { type: 'geojson', data: streams });
            addLayer({ id: 'scene-oldstreams-glow', type: 'line', source: 'scene-oldstreams',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: { 'line-color': '#74C0FC', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 15, 9], 'line-opacity': 0.35, 'line-blur': 2 } }, before);
            addLayer({ id: 'scene-oldstreams', type: 'line', source: 'scene-oldstreams',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: { 'line-color': '#1864AB', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 15, 3.2], 'line-dasharray': [2, 1.4] } }, before);
            const named = await getJSON('stories/daylighting-vancouver-2026/data/named_streams.geojson');
            addSource('scene-namedstreams', { type: 'geojson', data: named });
            addLayer({ id: 'scene-namedstreams-label', type: 'symbol', source: 'scene-namedstreams',
                minzoom: 12.5,
                filter: ['all', ['==', ['get', 'Type'], 'Stream'], ['!=', ['get', 'Name'], '']],
                layout: { 'symbol-placement': 'line', 'text-field': ['get', 'Name'], 'text-size': 12,
                    'text-font': ['Noto Sans Italic'], 'text-letter-spacing': 0.04 },
                paint: { 'text-color': '#1864AB', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.6 } });
        } catch (e) { console.warn('[Scenes] old streams', e.message); }

        // NOW — daylighting projects (the streams coming back)
        try {
            const proj = await getJSON('stories/daylighting-vancouver-2026/data/daylighting_projects.geojson');
            addSource('scene-daylight', { type: 'geojson', data: proj });
            addLayer({ id: 'scene-daylight', type: 'circle', source: 'scene-daylight',
                paint: { 'circle-radius': 7, 'circle-color': '#2F9E44', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
            addLayer({ id: 'scene-daylight-label', type: 'symbol', source: 'scene-daylight',
                layout: { 'text-field': ['get', 'name'], 'text-size': 12.5, 'text-offset': [0, 1.25], 'text-anchor': 'top',
                    'text-font': ['Noto Sans Bold'] },
                paint: { 'text-color': '#1F6E30', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.6 } });
        } catch (e) { console.warn('[Scenes] daylighting', e.message); }

        // NEXT — lidar sea-level scenarios + the City's published floodplain
        addSource('scene-sealevel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        addLayer({ id: 'scene-sealevel', type: 'fill', source: 'scene-sealevel',
            paint: { 'fill-color': '#1C7ED6', 'fill-opacity': 0.55 } }, before);
        addLayer({ id: 'scene-sealevel-edge', type: 'line', source: 'scene-sealevel',
            paint: { 'line-color': '#1864AB', 'line-width': 1 } }, before);
        try {
            const fp = await getJSON('stories/daylighting-vancouver-2026/data/floodplain.geojson');
            const designated = { type: 'FeatureCollection',
                features: fp.features.filter(f => /Designated Floodplain/i.test(f.properties.name || '')) };
            addSource('scene-cityflood', { type: 'geojson', data: designated });
            addLayer({ id: 'scene-cityflood-fill', type: 'fill', source: 'scene-cityflood',
                paint: { 'fill-color': '#1F5B34', 'fill-opacity': 0.10 } }, before);
            addLayer({ id: 'scene-cityflood-line', type: 'line', source: 'scene-cityflood',
                paint: { 'line-color': '#1F5B34', 'line-width': 1.6, 'line-dasharray': [3, 2] } }, before);
        } catch (e) { console.warn('[Scenes] floodplain', e.message); }
        try { seaSummary = await getJSON('scenes/vancouver/sealevel/summary.json'); } catch (e) { seaSummary = null; }
    }

    async function lyttonLayers() {
        const before = firstSymbolId();
        let meta = null;
        try { meta = await getJSON('scenes/lytton/imagery/meta.json'); } catch (e) { meta = null; }
        if (meta) {
            addSource('scene-after', { type: 'raster', tiles: [abs('scenes/lytton/imagery/after/{z}/{x}/{y}.jpg')],
                tileSize: 256, minzoom: 10, maxzoom: 14, bounds: SCENES[1].bbox,
                attribution: 'Contains modified Copernicus Sentinel data 2021' });
            addLayer({ id: 'scene-after', type: 'raster', source: 'scene-after',
                paint: { 'raster-opacity': 1, 'raster-fade-duration': 200 } }, before);
        }
        SCENES[1]._imagery = meta;
        try {
            const fire = await getJSON('scenes/lytton/fire_2021.geojson');
            addSource('scene-fire2021', { type: 'geojson', data: fire });
            addLayer({ id: 'scene-fire2021-line', type: 'line', source: 'scene-fire2021',
                paint: { 'line-color': '#FFD8A8', 'line-width': 4.5, 'line-opacity': 0.7 } }, before);
            addLayer({ id: 'scene-fire2021-line2', type: 'line', source: 'scene-fire2021',
                paint: { 'line-color': '#C2410C', 'line-width': 2, 'line-dasharray': [2, 1] } }, before);
            SCENES[1]._fire = fire;
        } catch (e) { SCENES[1]._fire = null; }
    }

    // ---------- the sea-level dial ----------

    const SEA_FILES = ['baseline', 'plus050', 'plus100', 'plus200'];

    async function setSeaLevel(idx) {
        seaLevelIdx = idx;
        const src = map.getSource('scene-sealevel');
        const out = document.getElementById('sc-sea-readout');
        if (!src) return;
        try {
            const data = await getJSON('scenes/vancouver/sealevel/' + SEA_FILES[idx] + '.geojson');
            if (seaLevelIdx !== idx) return;
            src.setData(data);
            const p = (data.features[0] && data.features[0].properties) || {};
            if (out) {
                out.innerHTML =
                    '<div class="sc-sea-big">' + (p.flooded_land_km2 != null ? fmt(p.flooded_land_km2, 1) + ' km²' : '—') + '</div>' +
                    '<div class="sc-sea-cap">of land below ' + (p.level_m != null ? fmt(p.level_m, 2) + ' m' : 'this level') +
                    ' and open to the sea, from English Bay to the North Shore' +
                    (p.year ? ' · BC allowance for ' + p.year : ' · the highest tide of a typical year') + '</div>';
            }
        } catch (e) {
            src.setData({ type: 'FeatureCollection', features: [] });
            if (out) out.innerHTML = '<div class="sc-sea-cap">The sea-level layers for this scene are not built yet.</div>';
        }
    }

    // ---------- before / after swipe (a real spatial split) ----------
    // MapLibre draws one canvas, so a true split needs a second map: the
    // "before" picture in a synced map clipped to the left of the handle.

    function startSwipe() {
        if (swipe || !SCENES[1]._imagery) return;
        const wrap = document.createElement('div');
        wrap.id = 'sc-swipe';
        wrap.innerHTML = '<div id="sc-swipe-map"></div>' +
            '<div id="sc-swipe-handle" role="slider" aria-label="Before and after divider" tabindex="0">' +
            '<span class="sc-swipe-tag left">Before</span><i></i><span class="sc-swipe-tag right">After</span></div>';
        document.body.appendChild(wrap);
        const m = SCENES[1]._imagery;
        const style = {
            version: 8,
            sources: {
                before: { type: 'raster', tiles: [abs('scenes/lytton/imagery/before/{z}/{x}/{y}.jpg')], tileSize: 256, minzoom: 10, maxzoom: 14, bounds: SCENES[1].bbox },
                base: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 18 },
                dem: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 15 },
            },
            layers: [
                { id: 'bg', type: 'background', paint: { 'background-color': '#E4F1D9' } },
                { id: 'base', type: 'raster', source: 'base', paint: { 'raster-saturation': -0.3, 'raster-opacity': 0.6 } },
                { id: 'before', type: 'raster', source: 'before' },
            ],
            terrain: { source: 'dem', exaggeration: 1 },
        };
        const before = new maplibregl.Map({
            container: 'sc-swipe-map', style, interactive: false, attributionControl: false,
            center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(),
        });
        const sync = () => before.jumpTo({ center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() });
        map.on('move', sync);
        const handle = wrap.querySelector('#sc-swipe-handle');
        const clipEl = wrap.querySelector('#sc-swipe-map');
        let x = 0.5;
        const place = () => {
            const w = window.innerWidth;
            handle.style.left = (x * w) + 'px';
            clipEl.style.clipPath = `inset(0 ${(1 - x) * 100}% 0 0)`;
        };
        const drag = (e) => {
            const cx = (e.touches ? e.touches[0].clientX : e.clientX);
            x = Math.min(0.95, Math.max(0.05, cx / window.innerWidth));
            place();
        };
        let dragging = false;
        handle.addEventListener('pointerdown', (e) => { dragging = true; handle.setPointerCapture(e.pointerId); });
        handle.addEventListener('pointermove', (e) => { if (dragging) drag(e); });
        handle.addEventListener('pointerup', () => { dragging = false; });
        handle.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowLeft') { x = Math.max(0.05, x - 0.05); place(); }
            if (e.key === 'ArrowRight') { x = Math.min(0.95, x + 0.05); place(); }
        });
        window.addEventListener('resize', place);
        place();
        swipe = { wrap, before, sync, place };
        document.body.classList.add('sc-swiping');
    }

    function stopSwipe() {
        if (!swipe) return;
        map.off('move', swipe.sync);
        window.removeEventListener('resize', swipe.place);
        try { swipe.before.remove(); } catch (e) { /* gone */ }
        swipe.wrap.remove();
        swipe = null;
        document.body.classList.remove('sc-swiping');
    }

    // ---------- NOW: live readings near a point ----------

    function featuresNear(sourceId, center, km) {
        const src = (map || window.ecoMap) && (map || window.ecoMap).getSource(sourceId);
        const feats = (src && src._data && src._data.features) || [];
        const out = [];
        for (const f of feats) {
            const p = firstPoint(f.geometry);
            if (!p) continue;
            const d = haversineKm(center, p);
            if (d <= km) out.push({ f, d });
        }
        return out.sort((a, b) => a.d - b.d);
    }

    const AQI_BANDS = [
        [50, 'Good'], [100, 'Moderate'], [150, 'Unhealthy for sensitive groups'],
        [200, 'Unhealthy'], [300, 'Very unhealthy'], [Infinity, 'Hazardous'],
    ];
    const aqiWord = (v) => (AQI_BANDS.find(b => v <= b[0]) || AQI_BANDS[5])[1];

    const liveMemo = new Map();     // the same spot within ten minutes reads once
    async function liveConditions(center) {
        const k = center[0].toFixed(3) + ',' + center[1].toFixed(3);
        const hit = liveMemo.get(k);
        if (hit && Date.now() - hit.at < 600000) return hit.v;
        const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + center[1].toFixed(4) +
            '&longitude=' + center[0].toFixed(4) +
            '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation&timezone=auto';
        const aqUrl = 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + center[1].toFixed(4) +
            '&longitude=' + center[0].toFixed(4) + '&current=us_aqi,pm2_5&timezone=auto';
        const [w, aq] = await Promise.all([
            fetch(url, { signal: AbortSignal.timeout(8000) }).then(r => r.json()).catch(() => null),
            fetch(aqUrl, { signal: AbortSignal.timeout(8000) }).then(r => r.json()).catch(() => null),
        ]);
        const v = { w: w && w.current, aq: aq && aq.current };
        if (v.w || v.aq) liveMemo.set(k, { at: Date.now(), v });
        return v;
    }

    const compass = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];

    async function renderNow(host, center, radiusKm, opts = {}) {
        if (!host.innerHTML) host.innerHTML = '<div class="sc-loading">Reading the live layers…</div>';
        const hours = Number(window.EcoLensTimeWindowHours || 168);
        const win = hours <= 24 ? 'the last 24 hours' : hours <= 168 ? 'the last 7 days' : hours <= 720 ? 'the last 30 days' : 'the last year';
        // A layer with no features anywhere has not loaded yet: the world
        // always has some fire, quake and alert. Never read that as "none".
        const has = (id) => { const m = map || window.ecoMap; const s = m && m.getSource(id); return !!(s && s._data && s._data.features && s._data.features.length); };
        const fires = featuresNear('fires-source', center, radiusKm);
        const quakes = featuresNear('earthquakes-source', center, Math.max(radiusKm * 3, 250));
        const gdacs = featuresNear('intel-gdacs-source', center, 600);
        const live = await liveConditions(center);
        const rows = [];

        if (live.aq && live.aq.us_aqi != null) {
            const v = Math.round(live.aq.us_aqi);
            rows.push({ k: 'air', icon: 'air', title: 'Air quality ' + v + ' · ' + aqiWord(v),
                body: 'US Air Quality Index right now' + (live.aq.pm2_5 != null ? ', fine particles (PM2.5) ' + fmt(live.aq.pm2_5, 1) + ' µg/m³' : '') + '.',
                src: 'Open-Meteo air-quality model (CAMS); scale: US EPA AQI' });
        }
        if (live.w) {
            rows.push({ k: 'weather', icon: 'wind', title: Math.round(live.w.temperature_2m) + ' °C, wind ' + Math.round(live.w.wind_speed_10m) + ' km/h from the ' + compass(live.w.wind_direction_10m),
                body: 'Humidity ' + Math.round(live.w.relative_humidity_2m) + '%' + (live.w.precipitation > 0 ? ', rain ' + fmt(live.w.precipitation, 1) + ' mm in the last hour' : ', no rain right now') + '.',
                src: 'Open-Meteo weather model' });
        }
        if (fires.length) {
            const strongest = fires.reduce((m, x) => Math.max(m, Number(x.f.properties.frp) || 0), 0);
            rows.push({ k: 'fire', icon: 'fire', title: fmt(fires.length) + ' fire hot spot' + (fires.length === 1 ? '' : 's') + ' within ' + radiusKm + ' km',
                body: 'Seen by satellite in ' + win + '. Nearest ' + fmt(fires[0].d) + ' km away; strongest heat reading ' + fmt(strongest, 1) + ' MW.',
                src: 'NASA FIRMS (VIIRS / MODIS)', fly: fires[0].f });
        } else if (!has('fires-source')) {
            rows.push({ k: 'fire', icon: 'fire', title: 'Fire layer still loading', body: 'The NASA FIRMS hot spots have not reached the map yet.',
                src: 'NASA FIRMS (VIIRS / MODIS)', quiet: true, pending: true, short: 'the fire layer is still loading' });
        } else {
            rows.push({ k: 'fire', icon: 'fire', title: 'No fire hot spots within ' + radiusKm + ' km',
                body: 'Satellites saw none in ' + win + '. They see heat, not smoke, and can miss small fires under cloud.',
                src: 'NASA FIRMS (VIIRS / MODIS)', quiet: true, short: 'no fire hot spots within ' + radiusKm + ' km' });
        }
        const qkm = Math.max(radiusKm * 3, 250);
        if (quakes.length) {
            const big = quakes.reduce((m, x) => (Number(x.f.properties.mag) || 0) > (Number(m.f.properties.mag) || 0) ? x : m, quakes[0]);
            rows.push({ k: 'quake', icon: 'quake', title: fmt(quakes.length) + ' earthquake' + (quakes.length === 1 ? '' : 's') + ' within ' + qkm + ' km',
                body: 'Largest M' + fmt(big.f.properties.mag, 1) + ', ' + fmt(big.d) + ' km away' + (big.f.properties.place ? ' (' + esc(big.f.properties.place) + ')' : '') + '. EcoLens loads quakes of magnitude 4.5 and up.',
                src: 'USGS Earthquake Hazards Program', fly: big.f });
        } else if (!has('earthquakes-source')) {
            rows.push({ k: 'quake', icon: 'quake', title: 'Earthquake layer still loading', body: 'The USGS feed has not reached the map yet.',
                src: 'USGS Earthquake Hazards Program', quiet: true, pending: true, short: 'the earthquake layer is still loading' });
        } else {
            rows.push({ k: 'quake', icon: 'quake', title: 'No earthquakes of M4.5+ within ' + qkm + ' km',
                body: 'In the window EcoLens loads from USGS. Smaller quakes are not shown on this map.', src: 'USGS Earthquake Hazards Program', quiet: true,
                short: 'no earthquakes of M4.5+ within ' + qkm + ' km' });
        }
        if (gdacs.length) {
            gdacs.slice(0, 4).forEach((g) => {
                const p = g.f.properties;
                rows.push({ k: 'alert', icon: 'alert', title: (p.alert_level || '') + ' alert: ' + (p.event_name || p.headline || p.event_type || 'disaster event'),
                    body: fmt(g.d) + ' km away, on the GDACS disaster-alert wire.', src: 'GDACS (UN / European Commission)', fly: g.f,
                    event: p.event_id ? { type: p.event_type, id: p.event_id, episode: p.episode_id || undefined } : null });
            });
            if (gdacs.length > 4) rows.push({ k: 'alert', icon: 'alert', title: (gdacs.length - 4) + ' more alerts within 600 km', body: 'Open the Events list to see them all.', src: 'GDACS (UN / European Commission)', quiet: true });
        } else if (!has('intel-gdacs-source')) {
            rows.push({ k: 'alert', icon: 'alert', title: 'Alert wire still loading', body: 'The GDACS disaster-alert wire has not reached the map yet.',
                src: 'GDACS (UN / European Commission)', quiet: true, pending: true, short: 'the disaster-alert wire is still loading' });
        } else {
            rows.push({ k: 'alert', icon: 'alert', title: 'No disaster alert within 600 km', body: 'Nothing on the GDACS wire near here right now. The wire carries storms, floods, quakes, volcanoes, droughts and large fires once an agency has flagged them.', src: 'GDACS (UN / European Commission)', quiet: true,
                short: 'no disaster alert within 600 km' });
        }

        const rowHtml = (r, i) =>
            '<div class="sc-row' + (r.quiet ? ' quiet' : '') + '" data-k="' + r.k + '">' +
                '<span class="sc-ico sc-ico-' + r.icon + '"></span>' +
                '<div><div class="sc-row-title">' + esc(r.title) + '</div>' +
                '<div class="sc-row-body">' + r.body + '</div>' +
                '<div class="sc-src">Source: ' + esc(r.src) + '</div>' +
                (r.event && window.Understand ? '<button class="sc-link" data-ev="' + i + '">Understand this event</button> ' : '') +
                (r.fly ? '<button class="sc-link" data-fly="' + i + '">Show on map</button>' : '') +
                '</div></div>';
        if (opts.compact) {
            // Quiet feeds fold into one line; anything happening keeps its own row.
            const wasOpen = !!(host.querySelector('details.sc-more') || {}).open;
            const busy = [], quiet = [];
            rows.forEach((r, i) => { if (r.k !== 'air' && r.k !== 'weather') (r.quiet ? quiet : busy).push([r, i]); });
            const said = quiet.filter(([r]) => r.short).map(([r]) => r.short);
            const list = said.length > 1 ? said.slice(0, -1).join(', ') + ' and ' + said[said.length - 1] : (said[0] || '');
            const pending = quiet.some(([r]) => r.pending);
            const air = rows.find(r => r.k === 'air'), wx = rows.find(r => r.k === 'weather');
            host.innerHTML = (busy.length ? '<h3 class="sc-busy-h">Happening near here</h3>' + busy.map(([r, i]) => rowHtml(r, i)).join('') : '') +
                '<div class="sc-quiet' + (busy.length || pending ? '' : ' calm') + '">' +
                    '<b>' + (busy.length ? 'Also checked' : pending ? 'Checking the live layers' : 'Quiet right now') + '</b>' +
                    (list ? '<span>' + esc(list.charAt(0).toUpperCase() + list.slice(1)) + '.</span>' : '') +
                    (air || wx ? '<span class="sc-quiet-wx">' + [air && air.title, wx && wx.title].filter(Boolean).map(esc).join(' · ') + '</span>' : '') +
                    '<details class="sc-more"' + (wasOpen ? ' open' : '') + '><summary>What was checked, and the sources</summary>' +
                        rows.map((r, i) => busy.some(x => x[1] === i) ? '' : rowHtml(r, i)).join('') +
                        (opts.note ? '<p class="sc-note">' + opts.note + '</p>' : '') +
                    '</details>' +
                '</div>';
        } else {
            host.innerHTML = rows.map(rowHtml).join('') + (opts.note ? '<p class="sc-note">' + opts.note + '</p>' : '');
        }
        host.querySelectorAll('[data-fly]').forEach(b => b.addEventListener('click', () => {
            const r = rows[+b.dataset.fly];
            const p = firstPoint(r.fly.geometry);
            if (p) map.flyTo({ center: p, zoom: r.k === 'quake' ? 7 : 11, pitch: opts.flat ? 0 : 55, duration: 2200, essential: true });
        }));
        host.querySelectorAll('[data-ev]').forEach(b => b.addEventListener('click', () => { const r = rows[+b.dataset.ev]; if (r.event) window.Understand.open(r.event); }));
    }

    // ---------- THEN: past fires near a point (BC snapshot) ----------

    let pastFires = null;
    async function loadPastFires() {
        if (!pastFires) pastFires = await getJSON('scenes/bc/past_fires.geojson');
        return pastFires;
    }
    async function ensurePastFires() {
        await loadPastFires();
        if (!map.getSource('bc-pastfires')) {
            map.addSource('bc-pastfires', { type: 'geojson', data: pastFires });
            const before = firstSymbolId();
            map.addLayer({ id: 'bc-pastfires-fill', type: 'fill', source: 'bc-pastfires',
                paint: { 'fill-color': ['interpolate', ['linear'], ['get', 'year'], 2015, '#FFC078', 2021, '#F76707', 2025, '#C92A2A'],
                    'fill-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.35, 11, 0.22] } }, before);
            map.addLayer({ id: 'bc-pastfires-line', type: 'line', source: 'bc-pastfires',
                paint: { 'line-color': '#C2410C', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 12, 1.4], 'line-opacity': 0.8 } }, before);
            map.addLayer({ id: 'bc-pastfires-label', type: 'symbol', source: 'bc-pastfires', minzoom: 8.5,
                layout: { 'text-field': ['concat', ['to-string', ['get', 'year']], ' fire'], 'text-size': 11.5, 'text-font': ['Noto Sans Bold'] },
                paint: { 'text-color': '#A8330B', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.4 } });
            map.on('click', 'bc-pastfires-fill', (e) => {
                const p = e.features && e.features[0] && e.features[0].properties;
                if (!p) return;
                new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(e.lngLat).setHTML(
                    '<div class="popup-kicker" style="--k:#C2410C">Past wildfire</div>' +
                    '<div class="popup-title">The ' + esc(p.year) + ' fire ' + esc(p.fire_number || '') + '</div>' +
                    '<div class="popup-row"><span class="popup-key">Area burned</span><span class="popup-value">' + fmt(p.hectares) + ' ha</span></div>' +
                    (p.start ? '<div class="popup-row"><span class="popup-key">Started</span><span class="popup-value">' + esc(p.start) + '</span></div>' : '') +
                    (p.cause ? '<div class="popup-row"><span class="popup-key">Cause</span><span class="popup-value">' + esc(p.cause) + '</span></div>' : '') +
                    '<div class="popup-source">Source: BC Wildfire Service, historical fire perimeters</div>'
                ).addTo(map);
            });
        }
        return pastFires;
    }

    function setPastFires(on) {
        ['bc-pastfires-fill', 'bc-pastfires-line', 'bc-pastfires-label'].forEach(id => setVis(id, on));
    }

    function pastFiresNear(center, km) {
        if (!pastFires) return [];
        const out = [];
        for (const f of pastFires.features) {
            // nearest vertex distance is enough at this scale
            let best = Infinity;
            const walk = (c) => {
                if (typeof c[0] === 'number') { const d = haversineKm(center, c); if (d < best) best = d; return; }
                for (const x of c) walk(x);
            };
            walk(f.geometry.coordinates);
            if (best <= km) out.push({ f, d: best });
        }
        return out.sort((a, b) => b.f.properties.hectares - a.f.properties.hectares);
    }

    const inBC = (p) => p[0] > -139.1 && p[0] < -114.0 && p[1] > 48.2 && p[1] < 60.0;

    // Large past fires near a point, as plain records (largest first), for other modules.
    async function firesNear(center, km) {
        await loadPastFires();
        return pastFiresNear(center, km).map(({ f, d }) => {
            const b = [Infinity, Infinity, -Infinity, -Infinity];
            const walk = (c) => { if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); return; } c.forEach(walk); };
            walk(f.geometry.coordinates);
            const p = f.properties;
            return { year: p.year, fire: p.fire_number, hectares: p.hectares, start: p.start || null, cause: p.cause || null, km: Math.round(d), bbox: b };
        });
    }
    async function showPastFires(on) {
        if (on) await ensurePastFires();
        setPastFires(on);
    }
    // The 3D scenes within reach of a point, nearest first.
    function near(center, km) {
        return SCENES.map(s => ({ id: s.id, name: s.name, where: s.where, dek: s.dek, km: Math.round(haversineKm(center, s.camera.center)) }))
            .filter(s => s.km <= km).sort((a, b) => a.km - b.km);
    }

    // ---------- panel ----------

    function ensurePanel() {
        if (panel) return panel;
        panel = document.createElement('aside');
        panel.id = 'scenes-panel';
        panel.setAttribute('aria-label', 'Places in 3D');
        document.body.appendChild(panel);
        return panel;
    }

    function openPanel() {
        ensurePanel();
        document.body.classList.add('scenes-open');
        const b = document.getElementById('rail-places');
        if (b) b.classList.add('on');
        if (!active && !panel.dataset.view) renderList();
    }

    function closePanel() {
        document.body.classList.remove('scenes-open');
        const b = document.getElementById('rail-places');
        if (b) b.classList.remove('on');
    }

    function togglePanel() {
        if (document.body.classList.contains('scenes-open')) closePanel();
        else openPanel();
    }

    const ICONS = {
        vancouver: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 17c2 0 2-1.5 4-1.5S8 17 10 17s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5"/><path d="M4 13V8l3-2v7M10 13V5l4-2v10M17 13V9l3 1v3"/></svg>',
        lytton: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3c0 5-6 7-6 12a6 6 0 0012 0c0-5-6-7-6-12z"/><path d="M12 13c0 2-2 3-2 5"/></svg>',
    };

    function renderList() {
        ensurePanel();
        panel.dataset.view = 'list';
        panel.innerHTML =
            '<div class="sc-head"><div><div class="sc-kicker">Places in 3D</div>' +
            '<h2>See a place, then, now and next</h2></div>' +
            '<button class="sc-x" aria-label="Close" title="Close">×</button></div>' +
            '<p class="sc-lede">Real ground in 3D, with what it has been through, what is happening today, and the futures that have been published for it.</p>' +
            SCENES.map(s =>
                '<button class="sc-card" data-id="' + s.id + '" style="--acc:' + s.accent + '">' +
                    '<span class="sc-card-ico">' + (ICONS[s.id] || '') + '</span>' +
                    '<span class="sc-card-txt"><b>' + esc(s.name) + '</b><em>' + esc(s.where) + '</em>' +
                    '<span>' + esc(s.dek) + '</span>' +
                    '<span class="sc-chips">' + s.tabs.map(t => '<i>' + t[0].toUpperCase() + t.slice(1) + '</i>').join('') + '</span></span>' +
                '</button>'
            ).join('') +
            '<div class="sc-tip"><b>Any other place:</b> search it in the bar at the top. EcoLens flies there in 3D and writes a short brief from the live layers.</div>';
        panel.querySelector('.sc-x').addEventListener('click', closePanel);
        panel.querySelectorAll('.sc-card').forEach(b => b.addEventListener('click', () => open(b.dataset.id)));
    }

    function renderScene() {
        const s = active;
        panel.dataset.view = 'scene';
        const labels = { then: 'Then', now: 'Now', next: 'Next' };
        panel.innerHTML =
            '<div class="sc-head"><div><button class="sc-back">‹ All places</button>' +
            '<h2>' + esc(s.name) + '</h2><div class="sc-where">' + esc(s.where) + '</div></div>' +
            '<button class="sc-x" aria-label="Leave this place" title="Leave this place">×</button></div>' +
            '<div class="sc-tabs" role="tablist">' + s.tabs.map(t =>
                '<button role="tab" data-tab="' + t + '" class="' + (t === activeTab ? 'on' : '') + '">' + labels[t] + '</button>').join('') +
            '</div><div class="sc-body" id="sc-body"></div>' +
            '<div class="sc-foot">' + (s._lidar ? 'Ground: NRCan 1 m lidar, served at about 6 m' : 'Ground: global terrain tiles') +
            ' · drag with right mouse or two fingers to tilt</div>';
        panel.querySelector('.sc-back').addEventListener('click', () => { close(); renderList(); });
        panel.querySelector('.sc-x').addEventListener('click', () => { close(); closePanel(); });
        panel.querySelectorAll('.sc-tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
        setTab(activeTab);
    }

    function setTab(tab) {
        activeTab = tab;
        panel.querySelectorAll('.sc-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
        const body = panel.querySelector('#sc-body');
        if (!body) return;
        stopSwipe();
        if (active.id === 'vancouver') vancouverTab(tab, body);
        if (active.id === 'lytton') lyttonTab(tab, body);
    }

    function vancouverTab(tab, body) {
        const onThen = tab === 'then', onNow = tab === 'now', onNext = tab === 'next';
        ['scene-oldstreams', 'scene-oldstreams-glow', 'scene-namedstreams-label'].forEach(id => setVis(id, onThen || onNow));
        ['scene-daylight', 'scene-daylight-label'].forEach(id => setVis(id, onNow || onThen));
        ['scene-sealevel', 'scene-sealevel-edge'].forEach(id => setVis(id, onNext));
        ['scene-cityflood-fill', 'scene-cityflood-line'].forEach(id => setVis(id, onNext));
        const s = active.story;
        if (onThen) {
            body.innerHTML =
                '<h3>The streams under the city</h3>' +
                '<p>The dashed blue lines are streams mapped between 1880 and 1920, before most were piped underground. Many still run beneath the streets, and the low ground they drained is where the city floods first.</p>' +
                '<div class="sc-legend"><span><i class="ln-old"></i>Stream as it ran 1880–1920</span><span><i class="dot-green"></i>A stream being brought back</span></div>' +
                '<div class="sc-src">Source: UBC "Vancouver\'s old streams" map, as used in the EcoLens investigation</div>' +
                storyCard(s);
            wireStory(body, s);
        } else if (onNow) {
            body.innerHTML =
                '<h3>Around Vancouver right now</h3><div id="sc-now"></div>' +
                '<h3 class="sc-h-gap">Streams coming back</h3>' +
                '<p>Green dots are daylighting projects: streams dug back up and given room. Still Creek, the best known, saw chum salmon return in 2012 after about 80 years.</p>' +
                '<div class="sc-src">Source: EcoLens investigation "Coming Back" (project list researched from city and stewardship-group records)</div>';
            renderNow(body.querySelector('#sc-now'), active.camera.center, 50,
                { note: 'Counted from the layers EcoLens has loaded. A quiet reading here is not an all-clear: these feeds miss smoke without a fire, small floods and anything not yet reported.' });
        } else if (onNext) {
            const sm = seaSummary;
            const tide = sm && sm.tide_reference;
            const stops = [
                { t: 'Year\'s top tide', s: 'Now' },
                { t: '+0.5 m', s: '2050' },
                { t: '+1 m', s: '2100' },
                { t: '+2 m', s: '2200' },
            ];
            body.innerHTML =
                '<h3>If the sea rises</h3>' +
                '<p>Move the slider. Blue is land that sits below that water level <b>and</b> is open to the sea, so water could reach it. Seawalls in the lidar hold water back. This is still water: no storms, no waves.</p>' +
                '<div class="sc-sea">' +
                    '<input type="range" id="sc-sea" min="0" max="3" step="1" value="' + seaLevelIdx + '" aria-label="Sea level scenario">' +
                    '<div class="sc-sea-stops">' + stops.map((x, i) => '<button data-i="' + i + '"><b>' + x.s + '</b><span>' + x.t + '</span></button>').join('') + '</div>' +
                    '<div id="sc-sea-readout" class="sc-sea-readout"></div>' +
                '</div>' +
                '<div class="sc-legend"><span><i class="sw-sea"></i>Below the water level, open to the sea</span><span><i class="ln-city"></i>City of Vancouver floodplain for 2100</span></div>' +
                '<p class="sc-note">"Now" is the highest tide of a typical year' + (tide ? ' (' + fmt(tide.HHWLT_CGVD2013_m, 2) + ' m above the lidar\'s zero, which sits close to mean sea level)' : '') + '. The years add British Columbia\'s planning allowances: 0.5 m of sea-level rise by 2050, 1 m by 2100 and 2 m by 2200. The dashed line is the City\'s own designated floodplain: a 1-in-500-year storm on 1 m of sea-level rise (assessed 2014).</p>' +
                '<p class="sc-note">The blue stops at the Fraser River\'s North Arm. In Richmond and on Sea Island, creeks pass through the dikes by tide gates and pumps that lidar sees as open channels, so this method would flood land the dikes protect.</p>' +
                '<div class="sc-src">Sources: BC Ministry of Environment, coastal flood guidelines (2011); Canadian Hydrographic Service, ' +
                (tide && tide.station ? esc(tide.station) : 'Vancouver tide station') +
                '; NRCan HRDEM 1 m lidar; BC Freshwater Atlas; City of Vancouver Open Data, designated floodplain</div>' +
                (sm && sm.method ? '<details class="sc-method"><summary>How this was worked out</summary><p>' + esc(sm.method) + '</p></details>' : '') +
                '<h3 class="sc-h-gap">Heat, rain and dry spells ahead</h3><div id="sc-climate"></div>';
            if (window.ClimateOutlook) ClimateOutlook.render(body.querySelector('#sc-climate'), { center: active.camera.center, name: 'Downtown Vancouver' });
            const range = body.querySelector('#sc-sea');
            const syncStops = () => body.querySelectorAll('.sc-sea-stops button').forEach(b => b.classList.toggle('on', +b.dataset.i === seaLevelIdx));
            range.addEventListener('input', () => { setSeaLevel(+range.value); syncStops(); });
            body.querySelectorAll('.sc-sea-stops button').forEach(b => b.addEventListener('click', () => {
                range.value = b.dataset.i; setSeaLevel(+b.dataset.i); syncStops();
            }));
            syncStops();
            setSeaLevel(seaLevelIdx);
            map.easeTo({ pitch: 58, duration: 800 });
        }
    }

    const niceDate = (x) => {
        const d = x && (x.local_date || x.date);
        if (!d) return '';
        const t = new Date(d + 'T12:00:00');
        return isNaN(t) ? d : t.toLocaleDateString('en-CA', { day: 'numeric', month: 'long', year: 'numeric' });
    };

    function lyttonTab(tab, body) {
        const sc = SCENES[1];
        setVis('scene-after', tab === 'then');
        if (tab === 'then') {
            const m = sc._imagery;
            const f = sc._fire && sc._fire.features && sc._fire.features[0] && sc._fire.features[0].properties;
            const ha = f && (f.FIRE_SIZE_HECTARES || f.hectares || f.fire_size_hectares);
            body.innerHTML =
                '<h3>30 June 2021</h3>' +
                '<p>The day after Canada\'s hottest temperature on record, 49.6 °C, was measured in Lytton, a fire swept through the village and destroyed most of it.</p>' +
                (m ? '<button class="sc-btn" id="sc-swipe-btn">Compare before and after</button>' +
                     '<div class="sc-dates"><span><b>Before</b> ' + esc(niceDate(m.before)) + '</span><span><b>After</b> ' + esc(niceDate(m.after)) + '</span></div>'
                   : '<p class="sc-note">The before and after satellite pictures for this place are not built yet.</p>') +
                (f ? '<div class="sc-fact"><b>' + (ha ? fmt(ha) + ' ha' : 'Fire perimeter') + '</b><span>burned by the Lytton Creek fire' + (f.FIRE_NUMBER || f.fire_number ? ' (' + esc(f.FIRE_NUMBER || f.fire_number) + ')' : '') + ', outlined in orange</span></div>' : '') +
                '<div class="sc-src">Sources: Environment and Climate Change Canada (temperature record); BC Wildfire Service (fire perimeter); ' +
                (m ? 'Copernicus Sentinel-2 imagery' : '') + '</div>';
            const btn = body.querySelector('#sc-swipe-btn');
            if (btn) btn.addEventListener('click', () => {
                if (swipe) { stopSwipe(); btn.textContent = 'Compare before and after'; }
                else { startSwipe(); btn.textContent = 'Stop comparing'; }
            });
        } else if (tab === 'now') {
            body.innerHTML = '<h3>Around Lytton right now</h3><div id="sc-now"></div>' +
                '<h3 class="sc-h-gap">Large fires here since 2015</h3><div id="sc-past"></div>';
            renderNow(body.querySelector('#sc-now'), sc.camera.center, 50,
                { note: 'A quiet reading is not an all-clear: satellites miss small fires under cloud, and smoke can arrive from far away.' });
            ensurePastFires().then(() => {
                setPastFires(true);
                const near = pastFiresNear(sc.camera.center, 30);
                const host = body.querySelector('#sc-past');
                if (host) host.innerHTML = pastFiresSummary(near, 30);
            }).catch(() => {});
        } else if (tab === 'next') {
            body.innerHTML = '<h3>The heat ahead</h3>' +
                '<p>What the climate models published for the ground around Lytton, for three paths the world could take.</p>' +
                '<div id="sc-climate"></div>';
            if (window.ClimateOutlook) ClimateOutlook.render(body.querySelector('#sc-climate'), { center: sc.camera.center, name: 'Lytton' });
        }
    }

    function pastFiresSummary(near, km) {
        if (!near.length) return '<p>No fires of 1,000 ha or more within ' + km + ' km since 2015.</p><div class="sc-src">Source: BC Wildfire Service, historical fire perimeters</div>';
        const total = near.reduce((s, x) => s + (Number(x.f.properties.hectares) || 0), 0);
        const years = [...new Set(near.map(x => x.f.properties.year))].sort();
        return '<div class="sc-fact"><b>' + near.length + ' fire' + (near.length === 1 ? '' : 's') + '</b><span>of 1,000 ha or more within ' + km + ' km since 2015, in ' + years.join(', ') + '. Together about ' + fmt(total) + ' ha.</span></div>' +
            '<ul class="sc-list">' + near.slice(0, 4).map(x => '<li><b>' + esc(x.f.properties.year) + '</b> ' + esc(x.f.properties.fire_number || '') + ' · ' + fmt(x.f.properties.hectares) + ' ha</li>').join('') + '</ul>' +
            '<div class="sc-src">Source: BC Wildfire Service, historical fire perimeters (fires of 1,000 ha or more, 2015 onward)</div>';
    }

    function storyCard(s) {
        if (!s) return '';
        return '<div class="sc-story"><div class="sc-story-kicker">' + esc(s.kind) + '</div>' +
            '<b>' + esc(s.title) + '</b><span>' + esc(s.dek) + '</span>' +
            '<button class="sc-btn" data-story="1">Read the story</button></div>';
    }

    function wireStory(body, s) {
        const b = body.querySelector('[data-story]');
        if (!b) return;
        b.addEventListener('click', () => {
            const url = new URL(ROOT + s.url, location.href).href;
            try { window.top.location.href = url; } catch (e) { window.location.href = url; }
        });
    }

    // ---------- open / close ----------

    let openSeq = 0;
    async function open(id) {
        const s = SCENES.find(x => x.id === id);
        if (!s || !map) return;
        if (active) close();
        const mine = ++openSeq;
        // left for another place while the files were still arriving
        const left = () => {
            if (mine === openSeq) return false;
            if (!active) { clearMapAdds(); restoreTerrain(); }
            return true;
        };
        active = s;
        activeTab = s.tabs[0];
        openPanel();
        panel.dataset.view = 'scene';
        panel.innerHTML = '<div class="sc-loading pad">Opening ' + esc(s.name) + '…</div>';
        document.body.classList.add('in-scene');
        // Live hazards stay visible — the scene sits on the same live map.
        await useSceneTerrain(s);
        if (left()) return;
        if (s.id === 'vancouver') await vancouverLayers();
        if (s.id === 'lytton') await lyttonLayers();
        if (left()) return;
        map.flyTo({ ...s.camera, duration: 3200, essential: true, curve: 1.6 });
        renderScene();
        try { history.replaceState(null, '', '#place=' + s.id); } catch (e) { /* sandboxed */ }
    }

    function close() {
        if (!active) return;
        openSeq++;
        stopSwipe();
        clearMapAdds();
        setPastFires(false);
        restoreTerrain();
        active = null;
        document.body.classList.remove('in-scene');
        if (panel) panel.dataset.view = '';
        try { if (/#place=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* sandboxed */ }
    }

    // ---------- search → fly → brief ----------

    let briefMarker = null;
    async function flyToPlace(r) {
        if (!map || !r) return;
        const center = [r.lng, r.lat];
        const inside = SCENES.find(s => center[0] >= s.bbox[0] && center[0] <= s.bbox[2] && center[1] >= s.bbox[1] && center[1] <= s.bbox[3]);
        const big = r.bbox ? haversineKm([r.bbox[0], r.bbox[1]], [r.bbox[2], r.bbox[3]]) : 5;
        const zoom = big > 800 ? 5 : big > 200 ? 7 : big > 60 ? 9 : big > 15 ? 11 : 12.8;
        map.flyTo({ center, zoom, pitch: zoom >= 9 ? 60 : 35, bearing: 0, duration: 3000, essential: true });
        if (briefMarker) briefMarker.remove();
        const elx = document.createElement('div');
        elx.className = 'sc-pin';
        briefMarker = new maplibregl.Marker({ element: elx, anchor: 'bottom' }).setLngLat(center).addTo(map);

        if (active) close();
        openPanel();
        panel.dataset.view = 'brief';
        const name = r.name.split(',')[0];
        const rest = r.name.split(',').slice(1, 3).join(',').trim();
        const radius = big > 200 ? 150 : 50;
        panel.innerHTML =
            '<div class="sc-head"><div><button class="sc-back">‹ All places</button>' +
            '<div class="sc-kicker">Place brief</div><h2>' + esc(name) + '</h2><div class="sc-where">' + esc(rest) + '</div></div>' +
            '<button class="sc-x" aria-label="Close" title="Close">×</button></div>' +
            (inside ? '<button class="sc-card mini" data-id="' + inside.id + '" style="--acc:' + inside.accent + '"><span class="sc-card-txt"><b>Open the 3D scene: ' + esc(inside.name) + '</b><span>Then, now and next for this ground</span></span></button>' : '') +
            '<div class="sc-body"><h3>Right now</h3><div id="sc-now"></div><div id="sc-then"></div>' +
            '<h3 class="sc-h-gap">The climate ahead</h3><div id="sc-next"></div></div>';
        panel.querySelector('.sc-back').addEventListener('click', () => { if (briefMarker) briefMarker.remove(); renderList(); });
        panel.querySelector('.sc-x').addEventListener('click', () => { if (briefMarker) briefMarker.remove(); closePanel(); });
        const mini = panel.querySelector('.sc-card.mini');
        if (mini) mini.addEventListener('click', () => { if (briefMarker) briefMarker.remove(); open(mini.dataset.id); });
        renderNow(panel.querySelector('#sc-now'), center, radius,
            { note: 'Counted from the live layers within ' + radius + ' km. A quiet reading is not an all-clear: these feeds miss smoke without a fire, small floods and anything not yet reported.' });
        if (window.ClimateOutlook) ClimateOutlook.render(panel.querySelector('#sc-next'), { center, name });
        if (inBC(center)) {
            try {
                await ensurePastFires();
                setPastFires(true);
                const host = panel.querySelector('#sc-then');
                if (host) host.innerHTML = '<h3 class="sc-h-gap">Large fires here since 2015</h3>' + pastFiresSummary(pastFiresNear(center, 30), 30);
            } catch (e) { /* snapshot missing */ }
        }
    }

    // ---------- init ----------

    function init(m) {
        map = m;
        ensurePanel();
        // A shared link straight into a scene: #place=vancouver
        const want = (location.hash.match(/place=([a-z-]+)/) || [])[1];
        if (want && SCENES.some(s => s.id === want)) {
            map.once('idle', () => open(want));
        } else if (window.innerWidth >= 1280 && !document.body.classList.contains('voice')) {
            let seen = false;
            try { seen = localStorage.getItem('ecolens-places-seen') === '1'; localStorage.setItem('ecolens-places-seen', '1'); } catch (e) { /* private mode */ }
            if (!seen) openPanel();
        }
        // A basemap switch wipes our sources: drop the scene cleanly.
        map.on('style.load', () => { if (active) { openSeq++; stopSwipe(); added = []; active = null; document.body.classList.remove('in-scene'); renderList(); } });
        console.log('[Scenes] ready');
    }

    return { init, open, close, togglePanel, openPanel, closePanel, flyToPlace, renderNow, firesNear, showPastFires, near, list: () => SCENES.map(s => s.id) };
})();

window.Scenes = Scenes;
