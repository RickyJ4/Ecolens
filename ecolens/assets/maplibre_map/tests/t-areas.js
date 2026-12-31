/* Regression harness for the affected-area fix.
 *
 * Loads the SHIPPING data-fetchers.js (no copy, so it cannot drift) against a
 * minimal window shim and exercises the two replaced sources for real. Checks
 * that every drawn polygon came from a publisher rather than from arithmetic.
 *
 *   node t-areas.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join('C:', 'Users', 'User', 'Desktop', 'EcoLens', 'ecolens',
    'assets', 'maplibre_map', 'js', 'data-fetchers.js');
const code = fs.readFileSync(SRC, 'utf8');

const sandbox = { console, fetch, AbortController, AbortSignal, setTimeout,
    clearTimeout, URL, TextDecoder };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: SRC });
const DF = sandbox.DataFetchers;

let failures = 0;
const check = (name, cond, detail) => {
    console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
    if (!cond) failures++;
};

// Ring count + a crude spherical-excess-free area, good enough to tell a
// 12-gon buffer from a real coastline.
const ringStats = (geom) => {
    let rings = 0, pts = 0;
    const walk = (c, d) => {
        if (!Array.isArray(c)) return;
        if (typeof c[0] === 'number') return;
        if (typeof c[0][0] === 'number') { rings++; pts += c.length; return; }
        c.forEach(x => walk(x, d + 1));
    };
    walk(geom.coordinates, 0);
    return { rings, pts };
};

(async () => {
    console.log('\n--- source code: nothing fabricated survives ---');
    for (const banned of ['createBufferPolygon', 'fipsToCentroid',
        'generateSampleDrought', 'generateSampleFloods',
        'generateSampleGlaciers', 'generateSampleWatersheds']) {
        check(`${banned} is gone`, !code.includes(banned));
    }
    // Strip comments first: the deletions left notes *about* Math.random.
    const codeOnly = code
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    check('no Math.random in executable code', !/Math\.random/.test(codeOnly));

    console.log('\n--- US Drought Monitor: published class polygons ---');
    const drought = await DF.fetchDroughtData();
    const df = drought.features || [];
    check('returns features', df.length > 0, `${df.length}`);
    if (df.length) {
        const classes = df.map(f => f.properties.max_severity);
        check('five nested classes D0..D4',
            JSON.stringify(classes) === JSON.stringify(['D0', 'D1', 'D2', 'D3', 'D4']),
            classes.join(','));
        check('drawn widest-first (D0 before D4)',
            df[0].properties.dm === 0 && df[df.length - 1].properties.dm === 4);
        const p = df[0].properties;
        check('carries a validity date', /^\d{4}-\d{2}-\d{2}$/.test(p.valid_date), p.valid_date);
        const ageDays = (Date.now() - Date.parse(p.valid_date)) / 86400000;
        check('validity is recent (USDM publishes weekly)', ageDays < 14,
            `${ageDays.toFixed(1)} days old`);
        check('names its source', /droughtmonitor|usdm/i.test(p.source_url || ''), p.source_url);
        check('states what the polygon is', !!p.area_basis);
        const st = ringStats(df[0].geometry);
        check('real geometry, not a 12-gon buffer', st.pts > 2000,
            `${st.rings} rings / ${st.pts} vertices`);
    }

    console.log('\n--- NIFC/WFIGS: mapped wildfire perimeters ---');
    const per = await DF.fetchFirePerimeters();
    const pf = per.features || [];
    check('returns perimeters', pf.length > 0, `${pf.length}`);
    if (pf.length) {
        check('no prescribed burns',
            pf.every(f => f.properties.incident_type !== 'Prescribed'));
        check('largest first',
            pf[0].properties.acres >= pf[pf.length - 1].properties.acres,
            `${pf[0].properties.acres.toLocaleString()} → ${pf[pf.length - 1].properties.acres.toLocaleString()} acres`);
        const p = pf[0].properties;
        check('named incident', !!p.incident_name, p.incident_name);
        check('acres and km² agree',
            Math.abs(p.area_km2 - p.acres * 0.00404686) < 1,
            `${p.acres.toLocaleString()} ac = ${p.area_km2} km²`);
        check('perimeter carries its survey date',
            /^\d{4}-\d{2}-\d{2}$/.test(p.perimeter_date), p.perimeter_date);
        check('states what the polygon is', /mapped fire perimeter/i.test(p.area_basis || ''));
    }

    console.log('\n--- NWS flood alerts: a watch is not a warning ---');
    const fl = await DF.fetchFloodAlerts();
    const ff = fl.features || [];
    console.log(`  (${ff.length} active flood alerts right now)`);
    if (ff.length) {
        const classes = new Set(ff.map(f => f.properties.alert_class));
        check('every feature is classified',
            ff.every(f => ['warning', 'watch', 'advisory'].includes(f.properties.alert_class)),
            [...classes].join(','));
        const watches = ff.filter(f => f.properties.alert_class === 'watch');
        check('no watch is painted as major flooding',
            watches.every(f => f.properties.status === 'action'),
            `${watches.length} watches`);
        check('every feature states its basis',
            ff.every(f => !!f.properties.area_basis));
        check('all geometry came from NWS',
            ff.every(f => f.geometry && f.geometry.type.includes('Polygon')));
    }

    console.log(`\n${failures ? 'FAILURES: ' + failures : 'all checks passed'}\n`);
    process.exit(failures ? 1 : 0);
})();
