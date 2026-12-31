/* Regression harness for six map bugs and the Atlas answer card.
 *
 * Loads the SHIPPING files (no copies, so nothing can drift) against a small
 * window shim. Network calls are answered by a stub, so this runs offline in
 * a few seconds. Fixtures marked "recorded" are values a real run returned.
 * The search checks read the source: the start-up code needs a browser to run.
 *
 *   node t-fixes.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS = path.join(__dirname, '..', 'js');
const text = (f) => fs.readFileSync(path.join(JS, f), 'utf8');
let failures = 0;
const check = (name, cond, detail) => {
    console.log('  ' + (cond ? 'ok  ' : 'FAIL') + '  ' + name + (detail ? ' :: ' + detail : ''));
    if (!cond) failures++;
};

// One sandbox per file: a window, a silent document, and a fetch the test controls.
const load = (file, extra) => {
    const node = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {}, insertBefore() {}, querySelector: () => null, addEventListener() {} });
    const sandbox = Object.assign({ console, setTimeout, clearTimeout, URL, URLSearchParams, AbortSignal, AbortController, TextDecoder, Intl,
        document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: node, body: node() },
        location: { hash: '', search: '', hostname: 'localhost', protocol: 'http:', origin: 'http://localhost' }, navigator: {}, addEventListener() {}, dispatchEvent() {},
        CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} } }, extra || {});
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(text(file), sandbox, { filename: file });
    return sandbox;
};
// One block of a shipping file, by its first and last words, for code inside a module that needs a map to load.
const block = (file, from, to) => { const s = text(file), a = s.indexOf(from), b = s.indexOf(to, a); if (a < 0 || b < 0) throw new Error('block not found in ' + file); return s.slice(a, b); };
const json = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body });
const group = async (title, fn) => { console.log('\n--- ' + title + ' ---'); try { await fn(); } catch (e) { check('this group ran', false, e.message); } };

(async () => {
    // ---------------------------------------------------------------- 1. wildlife
    await group('wildlife: a failed Red List read is not "none on record"', async () => {
        let mode = 'ok', calls = 0;
        const fetch = async (u) => {
            calls++;
            if (/\/species\/\d+\/iucnRedListCategory/.test(u)) return json({ code: 'VU' });
            if (/\/species\/\d+/.test(u)) return json({ canonicalName: 'Testus birdus', class: 'Aves' });
            const red = /iucnRedListCategory=CR/.test(u), pts = red && /limit=300/.test(u);
            if (red && mode === 'both-fail') return json({}, 503);
            if (red && !pts && mode === 'tally-fails') return json({}, 503);
            if (pts) return json({ count: 3, results: [1, 2, 3].map(i => ({ decimalLatitude: 49 + i / 100, decimalLongitude: -123, speciesKey: 77, species: 'Testus birdus', iucnRedListCategory: 'VU' })) });
            if (red) return json({ count: 3, facets: [{ field: 'SPECIES_KEY', counts: [{ name: '77', count: 3 }] }] });
            return json({ count: 900, facets: [{ field: 'CLASS_KEY', counts: [{ name: '212', count: 800 }] }] });
        };
        const W = load('wildlife-lens.js', { fetch }).WildlifeLens;
        const good = (await W.read({ center: [-123.1, 49.2] })).gbif;
        check('a full read lists the species', good.ok && good.threatenedOk === true && good.threatened.length === 1 && !good.threatenedFloor);
        mode = 'both-fail';
        const bad = (await W.read({ center: [-70.1, 44.2] })).gbif;
        check('both Red List requests failing is reported as a failure, not as zero', bad.ok && bad.threatenedOk === false && bad.threatened.length === 0, 'missing: ' + (bad.missing || []).join(' and '));
        check('the totals still arrive', bad.total === 900);
        const before = calls; await W.read({ center: [-70.1, 44.2] });
        check('a failed read is asked again, not remembered', calls > before);
        mode = 'tally-fails';
        const part = (await W.read({ center: [10.1, 50.2] })).gbif;
        check('with only the sightings, species are counted from them as a minimum', part.threatenedOk === true && part.threatenedFloor === true && part.threatened.length === 1 && part.threatened[0].count === 3);
        check('both panels have words for the failed read', (text('explain.js').match(/threatenedOk === false/g) || []).length >= 3 && /g\.threatenedOk === false\) parts\.push/.test(text('understand.js')));
    });

    // ---------------------------------------------------------------- 2. live warnings
    await group('live warnings: an unknown country is not "not covered"', async () => {
        let nws = 400;
        const fetch = async (u) => /api\.weather\.gov/.test(u) ? (nws === 200 ? json({ features: [{ properties: { event: 'Flood Warning', severity: 'Severe', areaDesc: 'King' }, geometry: null }] }) : json({}, nws)) : json({ features: [] });
        const R = load('region-watch.js', { fetch }).RegionWatch._;
        const unknown = { cc: '', ccUnknown: true, bbox: [-0.5, 51.3, 0.3, 51.7], kind: 'circle' }, at = [-0.12, 51.5];
        const a = await R.alertsFor(unknown, at);
        check('neither service covering the point reads as "could not check", not as an all-clear', a.ok === false && a.unknown === true);
        nws = 200;
        const b = await R.alertsFor(unknown, at);
        check('a warning from the US service is shown when the country lookup failed', b.ok === true && b.list.length === 1 && b.list[0].name === 'Flood Warning');
        const c = await R.alertsFor({ cc: 'fr', bbox: unknown.bbox }, at);
        check('a known country outside both services is still "not covered"', c.ok === true && c.applies === false);
        check('the card has its own words for "could not check"', /a\.unknown \? 'unknown'/.test(text('understand.js')) && /w\.checked === 'unknown'/.test(text('map-voice.js')));
    });
    // ---------------------------------------------------------------- 3. the country chapter's camera
    await group('country chapter: the camera frames the country, not the alert dots', async () => {
        const F = vm.runInNewContext('(() => { ' + block('explain.js', 'const frameOf = (g) =>', 'const countryBox =') + ' return { frameOf, inFrame }; })()');
        const sq = (w, s, e, n) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]];
        // recorded: Nominatim's box for the Marshall Islands is 4.37 to 14.92 N, 160.59 to 172.37 E
        const mh = F.frameOf({ type: 'MultiPolygon', coordinates: [sq(160.59, 4.37, 172.37, 14.92)] });
        check('the Marshall Islands frame is the Marshall Islands', mh && mh[0] > 160 && mh[2] < 173 && mh[1] > 4 && mh[3] < 15, JSON.stringify(mh));
        // recorded: the two alerts GDACS lists for the Marshall Islands are pinned at these points
        check('the storm pinned off China is outside it', !F.inFrame(mh, [120.6, 27.9], 1) && !F.inFrame(mh, [141.5, 29.4], 1));
        check('a point in the islands is inside it', F.inFrame(mh, [171.2, 7.1], 1));
        const fj = F.frameOf({ type: 'MultiPolygon', coordinates: [sq(177, -19, 180, -16), sq(-180, -19, -178.2, -16)] });
        check('a country across the 180th meridian stays in one piece', fj && fj[2] - fj[0] < 6, JSON.stringify(fj));
        check('a point on its far side counts as inside', F.inFrame(fj, [-179, -17], 0) && !F.inFrame(fj, [150, -17], 0));
        const fr = F.frameOf({ type: 'MultiPolygon', coordinates: [sq(-5, 42, 8, 51), sq(-54.6, 2.1, -51.6, 5.7), sq(55.2, -21.4, 55.8, -20.9)] });
        check('a country with far territories is framed by its main part', fr && fr[0] === -5 && fr[2] === 8, JSON.stringify(fr));
        const draw = block('explain.js', 'const yearsChapter =', 'html: (d) => pastWords');
        check('the chapter no longer fits the camera to the dots', /fit\(\[d\.box\[0\]/.test(draw) && !/q\(X, 0\.03\)/.test(draw));
    });

    // ---------------------------------------------------------------- 4. the dried lake
    await group('change verdict: a lake that dried is not "hardly anything changed"', async () => {
        const I = load('change-insight.js').ChangeInsight;
        // a 100 by 100 grid of 0.01 km² spots: 40 km² of water becomes ground with no plants, the rest stays as it was
        const grid = (drain) => { const W = 100, code = new Uint8Array(W * W); for (let i = 0; i < code.length; i++) { const water = i < 4000; code[i] = water ? (4 << 3 | (drain ? 3 : 4)) : (3 << 3 | 3); } return { code, W, H: W, px: 0.01, ll: (i) => [100 + (i % W) / 1000, 40 + ((i / W) | 0) / 1000] }; };
        const run = (drain, yr) => { const r = { grid: grid(drain), was: { 1: 0, 2: 0, 3: 60, 4: 40 }, now: drain ? { 1: 0, 2: 0, 3: 100, 4: 0 } : { 1: 0, 2: 0, 3: 60, 4: 40 }, to: { 1: 0, 2: 0, 3: 0, 4: 0 }, from: { 1: 0, 2: 0, 3: 0, 4: 0 }, lost: 0, gained: 0, seen: 100, greenA: 0, greenB: 0 };
            const x = I.analyse(r, null, 'Test Lake', [100.05, 40.05]); return { x, c: I.cause(x, r, { yr, A: '1990', B: '2024', a: 1990, b: 2024, wet: null, verdict: 'same', heat: null }) }; };
        const dry = run(true, true), still = run(false, true);
        check('the water that went is measured', Math.abs(dry.x.water + 40) < 0.01 && Math.abs(dry.x.waterTo[3] - 40) < 0.01);
        check('the verdict names the water', dry.c.water === true && /water/i.test(dry.c.head) && !/Hardly anything/.test(dry.c.head), dry.c.head);
        check('the verdict gives both sizes', /40 km/.test(dry.c.why) && /none in 2024/.test(dry.c.why) && !/0 hectares/.test(dry.c.why) && /no plants/.test(dry.c.why), dry.c.why.slice(0, 60));
        check('an unchanged lake is still "hardly anything"', !still.c.water && /Hardly anything/.test(still.c.head));
        check('two months are not called a lasting loss', /season|tide/i.test(run(true, false).c.so));
        check('the headline in the panel also looks at the water', /But the open water/.test(text('side-panel.js')));
        check('so does the story chapter', /Open water ' \+ \(lw\.b < lw\.a/.test(text('explain.js')));
    });
    // ---------------------------------------------------------------- 5. search and the start-up place
    await group('search: the start-up place does not replace a searched one', async () => {
        const voice = block('map-voice.js', 'const openHome = async', 'const refresh ='), und = text('understand.js'), shell = text('chrome-shell.js'), core = text('map-core.js');
        check('picking a search result marks that the reader chose a place', /const go = \(r\) => \{[\s\S]{0,200}window\.__ecolensChose = Date\.now\(\)/.test(shell));
        check('so does the other search box', /const flyToResult = \(result\) => \{[\s\S]{0,260}window\.__ecolensChose = Date\.now\(\)/.test(core));
        check('and the searched-place handler', /place-searched', \(e\) => \{[\s\S]{0,120}window\.__ecolensChose = Date\.now\(\)/.test(und));
        check('the first-screen guess stands down after a search', /const free = \(\) => on\(\) && !window\.__ecolensChose/.test(voice));
        check('it starts watching for input before it waits for the map', voice.indexOf("addEventListener(t, () => { touched = true; }") < voice.indexOf('U.isReady()'));
        const start = und.slice(und.indexOf('const chose = () =>'), und.indexOf('// The live block follows the hazard layers'));
        check('every start-up path in the panel checks it', start.length > 200 && (start.match(/chose\(\)/g) || []).length >= 4 && !/arrive\(home[^;]*\);/.test(start.replace(/!chose\(\)\) arrive\(home/g, '')));
    });

    // ---------------------------------------------------------------- 6. the counted square
    await group('the counted square is as wide as the searched place', async () => {
        const P = load('place-change.js').PlaceChange;
        const town = [10.0, 50.0], city = [116.4, 39.9], other = [20.0, 40.0];
        const boxKm = (c, km) => { const dx = km / 2 / (111.32 * Math.cos(c[1] * Math.PI / 180)), dy = km / 2 / 110.574; return [c[0] - dx, c[1] - dy, c[0] + dx, c[1] + dy]; };
        check('a place of unknown size keeps the old squares', P.windowFor(other).km === 8.7 && P.windowFor(other, P.NUM_KM).km === 12 && P.windowFor(other).capped === false);
        P.setExtent(town, boxKm(town, 15));
        check('a 15 km town is counted in a 15 km square', Math.abs(P.windowFor(town).km - 15) < 0.2 && Math.abs(P.windowFor(town, P.NUM_KM).km - 15) < 0.2 && !P.windowFor(town).capped, P.windowFor(town).km + ' km');
        P.setExtent(city, boxKm(city, 180));
        const w = P.windowFor(city);
        check('a 180 km city is counted on its central 30 km, and says so', w.km === 30 && w.capped === true && Math.abs(w.placeKm - 180) < 2, w.km + ' km of ' + w.placeKm);
        check('the square on the map is that wide', Math.abs((w.bbox[3] - w.bbox[1]) * 110.574 - 30) < 0.1);
        check('a small place never gets a smaller square than before', (P.setExtent(other, boxKm(other, 2)), P.windowFor(other).km === 8.7 && P.windowFor(other, P.NUM_KM).km === 12));
        const ex = text('explain.js'), sp = text('side-panel.js');
        check('the story states the size it counted', /W\.capped \? 'In the '/.test(ex) && /so this is not all of it/.test(ex));
        check('the panel states it too', /r\.capped \? ' \(' \+ name \+ ' is about '/.test(sp));
        check('place names are looked for inside the counted square', /namesNear\(c, x\.window\.km \/ 2/.test(ex) && !/namesNear\(c, 4\.2\)/.test(ex));
    });
    // ---------------------------------------------------------------- 7. the Atlas answer
    await group('Atlas: the answer card carries what the engine found', async () => {
        const A = load('atlas-bridge.js', { fetch: async () => json({}, 503) }).AtlasBridge._;
        // recorded (30 Dec 2026, engine 0.9.0): a completed run, trimmed to the fields the card reads
        const done = { status: 'complete',
            completion_message: 'In Dhaka, Bangladesh - Highest low lying land at or below 10 m elevation fraction: Demra (98.0%), Nawabganj (96.3%), Serajdikhan (95.3%); lowest: Dhanmondi (6.0%) across 50 mapped areas. Partial result: no public data was found for datasets, so the full question could not be answered.',
            evidence_table: { title: 'Low-Lying Land At Or Below 10 M Elevation per analysis unit evidence', fields: ['admin_unit', 'low_lying_land_fraction'],
                rows: [['Dhanmondi', 0.0604], ['Demra', 0.98], ['Nawabganj', 0.9631], ['Serajdikhan', 0.9532], ['Adabor', 0.5399]].map(([admin_unit, v]) => ({ admin_unit, low_lying_land_fraction: v })) },
            manifest: { method: 'Zonal statistics: low-lying land at or below 10 m elevation per analysis unit from Copernicus GLO-30 DEM (30 m, 2021). This is an elevation-based flood-EXPOSURE PROXY, NOT a hydrological flood model.',
                limitations: ['A public layer may be incomplete, outdated, generalized, or based on a proxy variable', 'This is a partial result. The accepted public data did not include: datasets.'],
                sources: [{ name: 'Leading Greenhouse Gas Sources Across Diocese - Molly_Burhans', url: 'https://www.arcgis.com/home/item.html?id=2fa0b8c883684e2c95a31e025a47235a', evidence_roles: [], feature_count: 1, license_status: 'Review item terms' },
                    { name: 'geoBoundaries gbOpen BGD ADM3', url: 'https://www.geoboundaries.org/api/current/gbOpen/BGD/ADM3/', evidence_roles: ['analysis_geography', 'flooding'], feature_count: 50, license_status: 'CC BY 3.0 IGO', retrieved_at: '2026-12-30T23:00:25+00:00' },
                    { name: 'Copernicus GLO-30 DEM (30 m global elevation)', url: 'https://copernicus-dem-30m.s3.amazonaws.com', evidence_roles: ['flooding'], measurement_mode: 'raster zonal statistic' }] } };
        const a = A.engineAnswer(done), h = a && a.html || '';
        check('a completed run gives an answer', !!a && a.paused === false);
        check('it ranks the places, highest first', h.indexOf('Demra') > 0 && h.indexOf('Demra') < h.indexOf('Nawabganj') && /Demra<\/span><b>98\.0%/.test(h));
        check('it says how it was measured', /How it was measured/.test(h) && /NOT a hydrological flood model/.test(h));
        check('it names and links the datasets', /Datasets behind it/.test(h) && /href="https:\/\/www\.geoboundaries\.org/.test(h) && /Copernicus GLO-30 DEM/.test(h));
        check('a dataset that fed no measure is labelled as unused, and listed last', /Diocese[^<]*<\/a> · not used for any measure/.test(h) && h.indexOf('Diocese') > h.indexOf('Copernicus GLO-30'));
        check('it keeps the limits', /What this cannot tell you \(2\)/.test(h) && /partial result/.test(h));
        // recorded (30 Dec 2026): a run that stopped at a data gap
        const gap = { status: 'needs_data', completion_message: 'Research paused at a documented data gap.',
            data_gap: { message: 'could not validate the remaining evidence: hospitals.', requirements: [{ id: 'hospitals', name: 'hospitals' }], accepted_formats: ['GeoJSON', 'GeoPackage', 'zipped shapefile'],
                failures: ['U.S. Stroke Hospitalization Rates, 2017-2019: fetch/arcgis_layer_rejected - layer is empty'],
                search_summary: { attempts: 21, connectors: ['ArcGIS Online public catalogue', 'Humanitarian Data Exchange', 'Socrata public catalogue'], metadata_candidates: 117, candidates_inspected: 6, candidates_accepted: 1 } }, manifest: { sources: [] } };
        const g = A.engineAnswer(gap), gh = g && g.html || '';
        check('a paused run says what is missing', !!g && g.paused === true && /Not answered yet/.test(gh) && /<b>hospitals<\/b>/.test(gh));
        check('and what was tried', /21 searches across ArcGIS Online public catalogue, Humanitarian Data Exchange and Socrata public catalogue/.test(gh) && /117 datasets matched by description, 6 were opened and 1 passed/.test(gh));
        check('and what would answer it', /What would answer it/.test(gh) && /GeoJSON, GeoPackage, zipped shapefile/.test(gh));
        check('a run with nothing in it gives no answer', A.engineAnswer({ status: 'complete', manifest: {} }) === null);
        check('text from a dataset cannot inject markup', !/<script/i.test(A.engineAnswer(Object.assign({}, done, { completion_message: 'x <script>alert(1)</script>.' })).html));
    });
    console.log('\n' + (failures ? failures + ' check(s) FAILED' : 'all checks passed'));
    process.exit(failures ? 1 : 0);
})();
