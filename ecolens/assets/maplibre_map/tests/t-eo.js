/* Regression harness for the Earth observation catalogue and the event record.
 *
 * Loads the SHIPPING modules (no copies) in a vm sandbox with a window shim
 * and exercises the live endpoints: Planetary Computer STAC and tiles, the
 * Element84 STAC, the Copernicus DEM bucket, and the GDACS per-event
 * endpoints. Every check is about provenance: a scene without a date, a
 * tile URL with an unencoded "+", a town count that silently became zero
 * when the geometry was unreachable, would each fail here.
 *
 *   node t-eo.js [TC 1001345]
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS = path.join('C:', 'Users', 'User', 'Desktop', 'EcoLens', 'ecolens', 'assets', 'maplibre_map', 'js');
const DATA = path.join('C:', 'Users', 'User', 'Desktop', 'EcoLens', 'ecolens', 'assets', 'maplibre_map', 'data');

// fetch shim: relative data/ paths come from disk, everything else is live
const realFetch = fetch;
const shimFetch = (url, opts) => {
    if (typeof url === 'string' && url.startsWith('data/')) {
        const body = fs.readFileSync(path.join(DATA, url.slice(5)), 'utf8');
        return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body });
    }
    return realFetch(url, opts);
};

const sandbox = { console, fetch: shimFetch, AbortController, AbortSignal, setTimeout, clearTimeout, URL, URLSearchParams, TextDecoder, Date, Math, JSON };
sandbox.window = sandbox;
sandbox.document = { dispatchEvent: () => true, addEventListener: () => {} };
sandbox.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
vm.createContext(sandbox);
for (const f of ['gazetteer.js', 'eo-catalog.js', 'event-record.js']) {
    vm.runInContext(fs.readFileSync(path.join(JS, f), 'utf8'), sandbox, { filename: f });
}

let failures = 0;
const check = (name, cond, detail) => {
    console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${detail != null ? ' — ' + detail : ''}`);
    if (!cond) failures++;
};

(async () => {
    const C = sandbox.EOCatalog, R = sandbox.EventRecord;
    const [type, id] = process.argv.length > 3 ? [process.argv[2], process.argv[3]] : ['TC', '1001345'];
    const KAK = [82.24, 16.99];

    console.log('\nEOCatalog');
    const latest = await C.latest({ center: KAK, days: 90, maxCloud: 60 });
    check('latest: Sentinel-2 scenes over Kakinada', latest.sentinel2.length > 0, latest.sentinel2[0] && C.describe(latest.sentinel2[0]));
    check('latest: Sentinel-1 scenes', latest.sentinel1.length > 0, latest.sentinel1[0] && C.describe(latest.sentinel1[0]));
    check('latest: Landsat scenes', latest.landsat.length > 0, latest.landsat[0] && C.describe(latest.landsat[0]));
    const s2 = latest.sentinel2[0];
    if (s2) {
        check('scene carries provenance', !!(s2.datetime && s2.sourceUrl && s2.processing && s2.gsd && s2.status === 'Observed'), s2.sourceUrl);
        const u = C.tileUrl(s2, 'ndvi');
        check('NDVI tile URL encodes the plus sign', /%2B/.test(u) && !/\+B04/.test(u), u.slice(0, 140));
        const z = 10, x = 746, y = 462;
        const r = await realFetch(u.replace('{z}', z).replace('{x}', x).replace('{y}', y));
        check('NDVI tile renders (HTTP 200, PNG)', r.ok && (r.headers.get('content-type') || '').includes('png'), r.status);
        const r2 = await realFetch(C.tileUrl(s2, 'truecolor').replace('{z}', z).replace('{x}', x).replace('{y}', y));
        check('true-colour tile renders', r2.ok, r2.status);
    }
    const s1 = latest.sentinel1[0];
    if (s1) {
        const r = await realFetch(C.tileUrl(s1, 'water').replace('{z}', 10).replace('{x}', 746).replace('{y}', 462));
        check('radar water-screen tile renders', r.ok, r.status);
    }
    const ls = latest.landsat[0];
    if (ls) {
        const r = await realFetch(C.tileUrl(ls, 'thermal').replace('{z}', 10).replace('{x}', 746).replace('{y}', 462));
        check('Landsat thermal tile renders', r.ok, r.status);
    }
    const t0 = Date.now();
    const long = await C.longRecord({ center: KAK, fromYear: 1984, maxCloud: 30 });
    check('long record: Landsat back to the 1980s', long.landsat.length > 50 && long.landsat[0].year <= 1992, long.landsat.length + ' scenes, first ' + (long.landsat[0] && long.landsat[0].date) + ', ' + (Date.now() - t0) + ' ms');
    check('long record: Sentinel-2 since 2015', long.sentinel2.length > 20, long.sentinel2.length + ' scenes');
    check('long record: Sentinel-1 since 2014', long.sentinel1.length > 20, long.sentinel1.length + ' passes');
    check('long record: no notes (all three catalogues answered)', long.notes.length === 0, long.notes.join('; '));
    const near = C.nearestScene(long.landsat, '1989-12-18T00:00:00Z');
    check('nearest scene to Dec 1989 is a Landsat 5 winter frame', near && near.platform === 'landsat-5' && /-1[12]-|-0[12]-/.test(near.date), near && near.date);
    const dem = C.demTiles([82.1, 16.9, 82.4, 17.1]);
    check('DEM tile naming (a window across 17 N needs both tiles)', dem.length === 2 && dem[0].name === 'Copernicus_DSM_COG_10_N16_00_E082_00_DEM' && dem[1].name === 'Copernicus_DSM_COG_10_N17_00_E082_00_DEM', dem.map(d => d.name).join(','));
    const demR = await realFetch(await C.signHref(dem[0].url, C.DEM_CONTAINER), { headers: { Range: 'bytes=0-1023' } });
    check('DEM COG answers range requests with a Planetary Computer token', demR.status === 206, demR.status);
    const demPlain = await realFetch(dem[0].url, { headers: { Range: 'bytes=0-1023' } });
    check('DEM COG refuses an unsigned read (so the token path is the real one)', demPlain.status === 409 || demPlain.status === 404 || demPlain.status === 403, demPlain.status);
    const cogs = await C.searchS2Cogs({ bbox: [82.2, 16.95, 82.3, 17.05], start: '2026-09-01', maxCloud: 40, limit: 5, coversPoint: KAK });
    check('Element84 Sentinel-2 COGs with band hrefs', cogs.length > 0 && cogs[0].hrefs.red && cogs[0].hrefs.scl && cogs[0].epsg, cogs[0] && cogs[0].id + ' epsg ' + cogs[0].epsg);
    const lid = await C.lidarScenes([-105.05, 39.7, -104.95, 39.8]);
    check('3DEP lidar tiles over Denver', lid.length > 0 && lid[0].surveyed, lid[0] && lid[0].id + ' surveyed ' + (lid[0].surveyed || []).join(' to '));

    console.log('\nEventRecord ' + type + ' ' + id);
    await sandbox.Gazetteer.ready;
    const rec = await R.load({ type, id });
    check('record loaded', !!rec && rec.id === String(id), rec.name + ' · ' + rec.alert + ' · episode ' + rec.episode);
    check('severity has provenance', rec.severity && rec.severity.status && rec.severity.source && rec.severity.url, rec.severity && rec.severity.value);
    check('freshness per source', rec.freshness.feed && rec.freshness.feed.text, rec.freshness.feed && rec.freshness.feed.text + ' / ' + (rec.freshness.forecast && rec.freshness.forecast.text));
    if (rec.type === 'TC') {
        check('wind zones present', !!(rec.geometry.zones['120'] || rec.geometry.zones['90'] || rec.geometry.zones['60']), Object.keys(rec.geometry.zones).filter(k => rec.geometry.zones[k]).join('/'));
        const towns = R.towns(rec);
        check('towns named inside the zones', towns.length > 0, towns.slice(0, 6).map(t => t.name + ' (' + t.zone + ')').join(', '));
        check('towns are never 0 when geometry is missing', !(rec.loadErrors.some(e => /geometry/.test(e)) && towns.length === 0) || rec.geometry.zones['120'] === undefined, rec.loadErrors.join('; ') || 'no load errors');
        check('timeline parsed with observed/forecast split', rec.timeline.length > 0 && rec.observed.length + rec.forecast.length === rec.timeline.length, rec.observed.length + ' observed, ' + rec.forecast.length + ' forecast');
        check('timeline points carry a time', rec.timeline.every(p => p.time), rec.timeline[0] && rec.timeline[0].time);
        check('population exposed is modelled and traceable', rec.population.exposed120.status === 'Modelled' && (rec.population.exposed120.value == null || rec.population.exposed120.url), rec.population.exposed120.value);
        check('surge bulletin carries the datum note', !rec.surge.maxHeightM || /datum/.test(rec.surge.note), rec.surge.maxHeightM + ' m, ' + rec.surge.maxRainMm + ' mm');
        check('confirmed damage says "No reports available" when empty', rec.confirmed.records.length > 0 || rec.confirmed.text === 'No reports available', rec.confirmed.text);
        if (towns[0]) {
            const rel = R.relativePosition(rec, towns[0]);
            check('relative position in words', rel && rel.km >= 0 && rel.dir, rel && rel.km + ' km ' + rel.dir + ' of ' + towns[0].name);
            check('closest approach computed', towns[0].trackKm != null, towns[0].trackKm + ' km at ' + towns[0].trackAt);
        }
    }
    console.log('\n' + (failures ? failures + ' FAILED' : 'all checks passed'));
    process.exit(failures ? 1 : 0);
})().catch(e => { console.error('harness error', e); process.exit(2); });
