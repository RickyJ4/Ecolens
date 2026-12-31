/* ============================================================
   EcoLens OSM infrastructure — the "Infrastructure and connectivity"
   lens, read live from OpenStreetMap through Overpass.

   Facilities (hospitals, clinics, schools, fire and police stations,
   power plants and substations, water works) and the main road
   network inside a window around a place. Everything is reported as
   "mapped in OpenStreetMap", never as a complete inventory: coverage
   varies by place, and a missing feature on the map is not a missing
   feature on the ground. An intersection with a hazard area says
   "inside", never "will fail".

   Mirrors verified from a browser on 27 Oct 2026: overpass-api.de
   answers (about 40 s under load); maps.mail.ru and kumi.systems are
   fallbacks. Regional mirrors (osm.ch, osm.jp) hold one country only.
   ============================================================ */

const OSMInfra = (() => {
    'use strict';

    // overpass-api.de answers a browser (its 406 is for curl-style clients);
    // the Swiss and Japanese mirrors hold only their own countries, so they
    // are not used. The main instance is slow under load: allow a minute.
    const ENDPOINTS = [
        'https://overpass-api.de/api/interpreter',
        'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
    ];
    const cache = new Map();
    let map = null;

    const KINDS = {
        hospital: { label: 'Hospitals', tag: '"amenity"="hospital"', color: '#C92A2A' },
        clinic: { label: 'Clinics and health posts', tag: '"amenity"~"^(clinic|doctors|health_post)$"', color: '#E8590C' },
        school: { label: 'Schools', tag: '"amenity"~"^(school|college|university)$"', color: '#7048E8' },
        fire: { label: 'Fire stations', tag: '"amenity"="fire_station"', color: '#E03131' },
        police: { label: 'Police stations', tag: '"amenity"="police"', color: '#1F5B34' },
        power: { label: 'Power plants and substations', tag: '"power"~"^(plant|substation)$"', color: '#F59F00' },
        water: { label: 'Water works and treatment', tag: '"man_made"~"^(water_works|wastewater_plant|water_tower)$"', color: '#1C7ED6' },
        shelter: { label: 'Shelters', tag: '"amenity"="shelter"', color: '#2F9E44' },
    };

    const query = (b) => {
        const box = b[1] + ',' + b[0] + ',' + b[3] + ',' + b[2];
        const parts = Object.values(KINDS).map(k => 'nwr[' + k.tag + '](' + box + ');').join('') +
            'nwr["boundary"~"^(protected_area|national_park)$"](' + box + ');nwr["leisure"="nature_reserve"](' + box + ');';
        return '[out:json][timeout:30];(' + parts + ');out center tags 600;' +
            'way["highway"~"^(motorway|trunk|primary|secondary)$"](' + box + ');out count;' +
            'way["bridge"="yes"]["highway"](' + box + ');out count;';
    };

    // The mirrors are asked one after another, 8 s apart, without waiting for a
    // slow one to give up: the first answer wins and the others are cancelled.
    // (In turn with a minute each, a busy day meant three minutes, then nothing.)
    const fetchOverpass = (q) => new Promise((resolve, reject) => {
        const ctrls = [];
        let failed = 0, done = false, lastErr = null;
        const ask = (url) => {
            if (done) return;
            const c = new AbortController();
            ctrls.push(c);
            const timer = setTimeout(() => c.abort(), 50000);
            fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q),
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' }, signal: c.signal })
                .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
                .then(j => { clearTimeout(timer); if (done) return; done = true; ctrls.forEach(x => { if (x !== c) x.abort(); }); resolve({ data: j, endpoint: url }); })
                .catch(e => {
                    clearTimeout(timer);
                    lastErr = e; failed++;
                    if (!done && failed === ENDPOINTS.length) reject(new Error('no OpenStreetMap server answered (' + (lastErr.name === 'AbortError' ? 'timed out' : lastErr.message) + ')'));
                    else if (!done) next();   // a quick failure: ask the next one now
                });
        };
        let i = 0;
        const next = () => { if (i < ENDPOINTS.length) ask(ENDPOINTS[i++]); };
        next();
        [8000, 16000].forEach(t => setTimeout(() => { if (!done && i < ENDPOINTS.length) next(); }, t));
    });

    /**
     * read({ center:[lon,lat], span }) → { ok, facilities:{kind:[{name,lon,lat,kind}]}, counts, roads, bridges, timestamp, endpoint, bbox }
     * ok:false carries `error`; counts are "mapped", never "existing".
     */
    const read = async ({ center, span = 0.12 }) => {
        const [lon, lat] = center;
        const bbox = [lon - span, lat - span, lon + span, lat + span];
        const key = bbox.map(v => v.toFixed(2)).join(',');
        if (cache.has(key)) return cache.get(key);
        let res;
        try {
            const { data, endpoint } = await fetchOverpass(query(bbox));
            const facilities = {};
            Object.keys(KINDS).forEach(k => { facilities[k] = []; });
            const protectedLand = [];
            const counts = [];
            for (const el of data.elements || []) {
                if (el.type === 'count') { counts.push(Number(el.tags && (el.tags.ways || el.tags.total) || 0)); continue; }
                const t = el.tags || {};
                const c = el.center || { lon: el.lon, lat: el.lat };
                if (!c || !isFinite(c.lon)) continue;
                if (/^(protected_area|national_park)$/.test(t.boundary || '') || t.leisure === 'nature_reserve') {
                    protectedLand.push({ name: t.name || t['name:en'] || null, kind: t.boundary === 'national_park' ? 'national park' : t.leisure === 'nature_reserve' ? 'nature reserve' : 'protected area',
                        protectClass: t.protect_class || null, title: t.protection_title || null, lon: c.lon, lat: c.lat, id: el.type + '/' + el.id });
                    continue;
                }
                let kind = null;
                if (t.amenity === 'hospital') kind = 'hospital';
                else if (/^(clinic|doctors|health_post)$/.test(t.amenity || '')) kind = 'clinic';
                else if (/^(school|college|university)$/.test(t.amenity || '')) kind = 'school';
                else if (t.amenity === 'fire_station') kind = 'fire';
                else if (t.amenity === 'police') kind = 'police';
                else if (/^(plant|substation)$/.test(t.power || '')) kind = 'power';
                else if (/^(water_works|wastewater_plant|water_tower)$/.test(t.man_made || '')) kind = 'water';
                else if (t.amenity === 'shelter') kind = 'shelter';
                if (!kind) continue;
                facilities[kind].push({ name: t.name || t['name:en'] || '(unnamed)', named: !!(t.name || t['name:en']), lon: c.lon, lat: c.lat, kind, id: el.type + '/' + el.id });
            }
            res = { ok: true, facilities, protected: protectedLand, roads: counts[0] || 0, bridges: counts[1] || 0, bbox, endpoint,
                timestamp: data.osm3s && data.osm3s.timestamp_osm_base, readAt: new Date().toISOString(),
                total: Object.values(facilities).reduce((s, a) => s + a.length, 0) };
        } catch (e) {
            res = { ok: false, error: e.message, bbox, readAt: new Date().toISOString() };
        }
        if (res.ok) cache.set(key, res);   // a failure is asked again next time
        return res;
    };

    // ---------- drawing ----------

    const draw = (res) => {
        if (!map || !res || !res.ok) return;
        clear();
        const feats = [];
        for (const [kind, list] of Object.entries(res.facilities)) {
            for (const f of list) feats.push({ type: 'Feature', properties: { name: f.named ? f.name : '', kind, label: KINDS[kind].label, color: KINDS[kind].color }, geometry: { type: 'Point', coordinates: [f.lon, f.lat] } });
        }
        map.addSource('osm-infra', { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
        map.addLayer({ id: 'osm-infra-pts', type: 'circle', source: 'osm-infra', paint: { 'circle-radius': 5, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 } });
        map.addLayer({ id: 'osm-infra-label', type: 'symbol', source: 'osm-infra', minzoom: 11,
            layout: { 'text-field': ['get', 'name'], 'text-size': 10.5, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'], 'text-optional': true },
            paint: { 'text-color': '#1F5B34', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.5 } });
    };

    const clear = () => {
        if (!map) return;
        ['osm-infra-label', 'osm-infra-pts'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        if (map.getSource('osm-infra')) map.removeSource('osm-infra');
    };

    /** Which facilities lie inside a polygon (point in polygon by the record helper). */
    const inside = (res, geom) => {
        if (!res || !res.ok || !geom || !window.EventRecord) return null;
        const out = {};
        for (const [kind, list] of Object.entries(res.facilities)) out[kind] = list.filter(f => window.EventRecord.polyContains(geom, f.lon, f.lat));
        return out;
    };

    const init = (m) => { map = m; };

    return { init, read, draw, clear, inside, KINDS };
})();

window.OSMInfra = OSMInfra;
