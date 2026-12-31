/* ============================================================
   EcoLens wildlife lens — animals, plants, protected land and habitat
   around a place, from sources that answer the browser without a key:

   - GBIF occurrence records (api.gbif.org, CORS *): what has been seen
     here since 2016, by class, and which of it is on the IUCN Red List
     (GBIF carries the category per species).  Observed · records.
   - Protected land mapped in OpenStreetMap (read with the facilities
     query in osm-infra.js): national parks, reserves, protected areas.
     Mapped, not complete.
   - ESA WorldCover 2021 (Planetary Computer COG, 10 m): the habitat
     classes in the window, counted pixel by pixel.  Observed · classified.

   Nothing here says an animal was harmed. A record says a species was
   seen on this ground; a wind area over it says the habitat is exposed.
   ============================================================ */

const WildlifeLens = (() => {
    'use strict';

    let map = null;
    const GBIF = 'https://api.gbif.org/v1';
    const SINCE = 2016;
    const RADIUS_DEG = 0.25;           // ~25 km box around the point for records
    const COVER_SPAN = 0.06;           // ~6.7 km half-window for land cover (matches the terrain lens)
    const cache = new Map();

    const CLASS_WORDS = {
        Aves: 'birds', Mammalia: 'mammals', Reptilia: 'reptiles', Amphibia: 'amphibians', Insecta: 'insects',
        Arachnida: 'spiders and scorpions', Actinopterygii: 'ray-finned fish', Elasmobranchii: 'sharks and rays',
        Magnoliopsida: 'flowering plants', Liliopsida: 'grasses, palms and lilies', Pinopsida: 'conifers',
        Polypodiopsida: 'ferns', Gastropoda: 'snails', Malacostraca: 'crabs and shrimps', Bivalvia: 'clams and mussels',
        Agaricomycetes: 'mushrooms', Lecanoromycetes: 'lichens', Bryopsida: 'mosses', Chondrichthyes: 'sharks and rays',
    };
    const IUCN = { CR: 'Critically endangered', EN: 'Endangered', VU: 'Vulnerable', NT: 'Near threatened', LC: 'Least concern', DD: 'Data deficient', EX: 'Extinct', EW: 'Extinct in the wild' };
    const COVER = {
        10: ['Tree cover', '#006400'], 20: ['Shrubland', '#FFBB22'], 30: ['Grassland', '#FFFF4C'], 40: ['Cropland', '#F096FF'],
        50: ['Built-up', '#FA0000'], 60: ['Bare or sparse', '#B4B4B4'], 70: ['Snow and ice', '#F0F0F0'], 80: ['Open water', '#0064C8'],
        90: ['Herbaceous wetland', '#0096A0'], 95: ['Mangroves', '#00CF75'], 100: ['Moss and lichen', '#FAE6A0'],
    };

    const getJSON = async (url, ms = 25000) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    };
    const soft = async (fn) => { try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: e.message }; } };

    // ---------- GBIF ----------

    const gbifRead = async ([lon, lat]) => {
        const box = 'decimalLatitude=' + (lat - RADIUS_DEG).toFixed(3) + ',' + (lat + RADIUS_DEG).toFixed(3) +
            '&decimalLongitude=' + (lon - RADIUS_DEG).toFixed(3) + ',' + (lon + RADIUS_DEG).toFixed(3) +
            '&hasCoordinate=true&hasGeospatialIssue=false&year=' + SINCE + ',' + new Date().getUTCFullYear();
        const threatenedQ = '&iucnRedListCategory=CR&iucnRedListCategory=EN&iucnRedListCategory=VU&iucnRedListCategory=NT';
        const U = {
            all: GBIF + '/occurrence/search?' + box + '&limit=0&facet=classKey&facet=speciesKey&facetLimit=8',
            thr: GBIF + '/occurrence/search?' + box + threatenedQ + '&limit=0&facet=speciesKey&facetLimit=10',
            pts: GBIF + '/occurrence/search?' + box + threatenedQ + '&limit=300',
        };
        let [allR, thrR, ptsR] = await Promise.all([soft(() => getJSON(U.all)), soft(() => getJSON(U.thr)), soft(() => getJSON(U.pts))]);
        if (!allR.ok) throw new Error('GBIF did not answer (' + allR.error + ')');
        // A Red List request that failed is not "no threatened species": ask once more,
        // and if it still fails the result says so instead of reading as zero.
        if (!thrR.ok || !ptsR.ok) {
            await new Promise(z => setTimeout(z, 1500));
            [thrR, ptsR] = await Promise.all([thrR.ok ? thrR : soft(() => getJSON(U.thr, 30000)), ptsR.ok ? ptsR : soft(() => getJSON(U.pts, 30000))]);
        }
        const facet = (d, f) => ((d.facets || []).find(x => x.field === f) || {}).counts || [];
        const classes = facet(allR.data, 'CLASS_KEY');
        let thrSpecies = thrR.ok ? facet(thrR.data, 'SPECIES_KEY') : [], floor = false;
        if (!thrR.ok && ptsR.ok) {
            // the species tally did not arrive, but the sightings did: count those (the first 300 only, so a floor)
            const n = new Map();
            (ptsR.data.results || []).forEach(o => { if (o.speciesKey) n.set(o.speciesKey, (n.get(o.speciesKey) || 0) + 1); });
            thrSpecies = Array.from(n.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name: String(name), count }));
            floor = true;
        }
        // names for the classes and the threatened species, in parallel, few calls
        const nameOf = async (key) => soft(() => getJSON(GBIF + '/species/' + key, 15000));
        const catOf = async (key) => soft(() => getJSON(GBIF + '/species/' + key + '/iucnRedListCategory', 15000));
        const [classNames, spNames, spCats] = await Promise.all([
            Promise.all(classes.map(c => nameOf(c.name))),
            Promise.all(thrSpecies.map(c => nameOf(c.name))),
            Promise.all(thrSpecies.map(c => catOf(c.name))),
        ]);
        const classList = classes.map((c, i) => {
            const sci = classNames[i].ok ? (classNames[i].data.canonicalName || classNames[i].data.scientificName) : 'class ' + c.name;
            return { key: c.name, count: c.count, sci, word: CLASS_WORDS[sci] || sci };
        });
        const threatened = thrSpecies.map((c, i) => {
            const d = spNames[i].ok ? spNames[i].data : {};
            const cat = spCats[i].ok ? spCats[i].data : {};
            return { key: c.name, count: c.count, sci: d.canonicalName || d.scientificName || 'species ' + c.name, vernacular: d.vernacularName || null,
                cls: d.class || null, classKey: d.classKey || null, code: cat.code || null, category: IUCN[cat.code] || null };
        });
        const points = ptsR.ok ? (ptsR.data.results || []).filter(o => isFinite(o.decimalLatitude) && isFinite(o.decimalLongitude)).map(o => ({
            lon: o.decimalLongitude, lat: o.decimalLatitude, species: o.species || o.scientificName || '', speciesKey: o.speciesKey || null, code: o.iucnRedListCategory || '', date: (o.eventDate || '').slice(0, 10),
        })) : [];
        const missing = [!thrR.ok && 'the Red List species tally', !ptsR.ok && 'the Red List sightings'].filter(Boolean);
        return { total: allR.data.count || 0, classes: classList, threatened, threatenedRecords: thrR.ok ? thrR.data.count || 0 : ptsR.ok ? ptsR.data.count || 0 : null, points,
            // threatenedOk false: neither Red List request answered, so `threatened` is unknown, not empty
            threatenedOk: thrR.ok || ptsR.ok, threatenedFloor: floor, pointsOk: ptsR.ok, missing,
            since: SINCE, radiusKm: Math.round(RADIUS_DEG * 111), source: 'GBIF occurrence records (api.gbif.org); Red List category per species from GBIF’s IUCN backbone' };
    };

    // ---------- WorldCover habitat ----------

    const coverRead = async ([lon, lat]) => {
        const C = window.EOCatalog;
        if (!C || !window.EOChange || !window.EOChange.readWindow) throw new Error('land-cover reader not loaded');
        const items = await C.search({ sensor: 'worldcover', bbox: [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01], limit: 2, withAssets: true, extraQuery: { 'esa_worldcover:product_version': { eq: '2.0.0' } } });
        const it = items[0];
        if (!it || !it.assets || !it.assets.map) throw new Error('no WorldCover tile listed here');
        const href = await C.signHref(it.assets.map.href, 'esa-worldcover');
        const win = [lon - COVER_SPAN, lat - COVER_SPAN, lon + COVER_SPAN, lat + COVER_SPAN];
        const px = 220;                                  // ~60 m cells from the overviews; enough to count classes
        const r = await window.EOChange.readWindow(href, win, 0.0005, px, px);
        const counts = {};
        for (let i = 0; i < r.data.length; i++) { const v = r.data[i]; if (v) counts[v] = (counts[v] || 0) + 1; }
        const n = Object.values(counts).reduce((a, b) => a + b, 0);
        const cellKm2 = (COVER_SPAN * 2 * 111 * Math.cos(lat * Math.PI / 180)) * (COVER_SPAN * 2 * 111) / (px * px);
        const classes = Object.entries(counts).map(([k, c]) => ({ code: Number(k), name: (COVER[k] || ['class ' + k])[0], color: (COVER[k] || ['', '#999'])[1], pct: Math.round(100 * c / n), km2: Math.round(c * cellKm2 * 10) / 10 }))
            .sort((a, b) => b.pct - a.pct);
        return { classes, n, windowKm: Math.round(COVER_SPAN * 2 * 111), year: 2021, product: 'ESA WorldCover 2021 v200, 10 m, counted on ~60 m cells', source: it.sourceUrl || 'Planetary Computer esa-worldcover' };
    };

    // ---------- public ----------

    const read = async ({ center }) => {
        const key = center.map(v => v.toFixed(3)).join(',');
        if (cache.has(key)) return cache.get(key);
        const [g, c] = await Promise.all([soft(() => gbifRead(center)), soft(() => coverRead(center))]);
        const res = { ok: g.ok || c.ok, gbif: g.ok ? g.data : { ok: false, error: g.error }, cover: c.ok ? c.data : { ok: false, error: c.error }, center, readAt: new Date().toISOString() };
        if (g.ok) res.gbif.ok = true;
        if (c.ok) res.cover.ok = true;
        // only a complete GBIF read is kept: a failed or partial one is asked again next time
        if (g.ok && g.data.threatenedOk && g.data.pointsOk && !g.data.threatenedFloor) cache.set(key, res);
        return res;
    };

    // One colour per species for the six most drawn, grey for the rest, so the
    // key can say what each dot is: "Killdeer, near threatened: 46 sightings".
    const SPECIES_COLOURS = ['#E8590C', '#1C7ED6', '#D6336C', '#F59F00', '#7048E8', '#0CA678'];
    const OTHER = '#868E96';
    let lastLegend = null;
    const legendFor = (res) => {
        const g = res && res.gbif && res.gbif.ok ? res.gbif : null;
        if (!g) return null;
        const n = new Map();
        g.points.forEach(p => n.set(p.species, (n.get(p.species) || 0) + 1));
        const info = new Map(g.threatened.map(t => [t.sci, t]));
        const ranked = Array.from(n.entries()).sort((a, b) => b[1] - a[1]);
        const rows = ranked.slice(0, SPECIES_COLOURS.length).map(([sci, k], i) => {
            const t = info.get(sci) || {};
            return { sci, name: t.vernacular || sci, code: t.code || (g.points.find(p => p.species === sci) || {}).code || '', category: t.category || IUCN[(g.points.find(p => p.species === sci) || {}).code] || '', n: k, color: SPECIES_COLOURS[i] };
        });
        const rest = ranked.slice(SPECIES_COLOURS.length);
        if (rest.length) rows.push({ sci: null, name: rest.length + ' other Red List species', n: rest.reduce((a, r) => a + r[1], 0), color: OTHER });
        return { rows, drawn: g.points.length, total: g.threatenedRecords, since: g.since, radiusKm: g.radiusKm };
    };

    const draw = (res, protectedList) => {
        if (!map || !res) return;
        clear();
        lastLegend = legendFor(res);
        const colour = new Map(((lastLegend && lastLegend.rows) || []).filter(r => r.sci).map(r => [r.sci, r.color]));
        const pts = (res.gbif && res.gbif.ok ? res.gbif.points : []).map(p => ({ type: 'Feature', properties: { name: p.species, code: p.code, date: p.date, color: colour.get(p.species) || OTHER }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }));
        const prot = (protectedList || []).map(p => ({ type: 'Feature', properties: { name: p.name || 'protected area', kind: p.kind }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }));
        map.addSource('wild-pts', { type: 'geojson', data: { type: 'FeatureCollection', features: pts } });
        map.addSource('wild-prot', { type: 'geojson', data: { type: 'FeatureCollection', features: prot } });
        map.addLayer({ id: 'wild-pts', type: 'circle', source: 'wild-pts', paint: { 'circle-radius': 4.5, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.2, 'circle-opacity': 0.9 } });
        map.addLayer({ id: 'wild-pts-label', type: 'symbol', source: 'wild-pts', minzoom: 12,
            layout: { 'text-field': ['get', 'name'], 'text-size': 10, 'text-offset': [0, 0.8], 'text-anchor': 'top', 'text-font': ['Noto Sans Italic'], 'text-optional': true },
            paint: { 'text-color': '#1B5E20', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.4 } });
        map.addLayer({ id: 'wild-prot', type: 'symbol', source: 'wild-prot',
            layout: { 'text-field': ['concat', '▲ ', ['get', 'name']], 'text-size': 11.5, 'text-font': ['Noto Sans Bold'], 'text-anchor': 'center', 'text-allow-overlap': false },
            paint: { 'text-color': '#1B5E20', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } });
    };

    const clear = () => {
        lastLegend = null;
        if (!map) return;
        ['wild-pts-label', 'wild-pts', 'wild-prot'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        ['wild-pts', 'wild-prot'].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
    };

    const init = (m) => { map = m; console.log('[WildlifeLens] ready'); };

    return { init, read, draw, clear, legend: () => lastLegend, IUCN, COVER };
})();

window.WildlifeLens = WildlifeLens;
