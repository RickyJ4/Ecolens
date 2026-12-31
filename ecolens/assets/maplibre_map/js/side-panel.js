/* ============================================================
   EcoLens SidePanel — the fixed tab beside the map.

   Three tabs, always in the same place (right on a computer, under the
   map on a phone), and the map keeps its own space next to them:

     Story        MapVoice's card: what is happening, and Explain's steps
     Then & now   any two summers since 1984, or any two months of the
                  year, side by side under a line the reader drags
     Map tools    what lies inside a circle, how far and how big, and the
                  evidence layers one at a time with their key

   Pictures: Landsat through PlaceChange. Counts inside the circle: ESA
   WorldCover, GeoNames, OpenStreetMap, NASA FIRMS. The circle is the
   reader's own; it is never a danger zone, and the panel says so.
   ============================================================ */

const SidePanel = (() => {
    'use strict';

    let map = null, tab = 'story', at = null;   // at: { lon, lat, name }
    const el = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const C = () => at && [at.lon, at.lat];
    const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const ico = (p) => '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
    const spin = (t) => '<div class="xp-pic"><span></span>' + t + '</div>';
    const label = () => { const l = (map.getStyle().layers || []).find(x => x.type === 'symbol' && x.layout && x.layout['text-field']); return l && l.id; };
    const drop = (...ids) => ids.forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
    const dropS = (...ids) => ids.forEach(id => { if (map.getSource(id)) map.removeSource(id); });

    // ============================================================
    //  Then & now
    // ============================================================

    const LOOK = {
        truecolor: ['Normal', 'Normal colours, like a photo from very high up. Grey is roofs and roads, green is plants, dark is water.', null],
        falsecolor: ['Plants in red', 'Leaves bounce back light we cannot see. Here that light is drawn red, so living plants stand out.', [['#C8102E', 'Living plants'], ['#8FA7B3', 'Roofs, roads, bare ground'], ['#0B1E33', 'Water']]],
        ndvi: ['Plant health', 'Each spot gets a score for how alive its plants are. Scientists call it NDVI.', [['#FFFFE5', 'No living plants'], ['#ADDD8E', 'Thin or dry'], ['#238443', 'Healthy'], ['#004529', 'Thick, like forest']]],
        mndwi: ['Water', 'Darker blue is wetter. Look for rivers that moved, lakes that shrank and new land at the coast.', [['#08306B', 'Water'], ['#9ECAE1', 'Damp'], ['#F7FBFF', 'Dry']]],
    };
    const T = { by: 'year', look: 'truecolor', side: 'right', left: null, right: null, mleft: 1, mright: 7, opts: null, nums: null, long: null, cover: null, heat: null, wx: {}, marks: null, use: null, green: null, spot: null, yrs: {}, said: null, asked: null, fail: null, playing: null, tok: 0 };
    const kNow = () => C().map(v => v.toFixed(3)).join(',');
    const cells = () => {
        if (T.by === 'month') return MONTH.map((m, i) => ({ v: i + 1, t: m.slice(0, 3), n: T.opts.months[i] }));
        const y = T.opts.years, n = Math.min(12, y.length);   // twelve steps, first and last always in
        return Array.from(new Set(Array.from({ length: n }, (_, i) => y[Math.round(i * (y.length - 1) / Math.max(1, n - 1))]))).map(v => ({ v, t: String(v), n: 1 }));
    };
    const cur = (s) => T.by === 'month' ? T['m' + s] : T[s];
    const put = (s, v) => { if (T.by === 'month') T['m' + s] = v; else T[s] = v; };
    const nameOf = (v) => T.by === 'month' ? MONTH[v - 1] : String(v);
    const specFor = async (v) => {
        const P = window.PlaceChange, c = C(), pic = T.by === 'month' ? await P.monthPic(c, v) : await P.yearPic(c, v);
        const words = T.by === 'month' ? MONTH[v - 1] : (T.opts.sea.word === 'summer' ? 'Summer ' : '') + v;
        // the clearest pass first, then the middle value of several, which takes the clouds out
        const many = pic.passes > 2;
        return { tiles: [many ? P.mosaicTiles(pic.searchid, T.look, T.by === 'month' ? 7 : 5) : P.mosaicFast(pic.searchid, T.look)], fast: many ? [P.mosaicFast(pic.searchid, T.look)] : undefined, maxzoom: 13, bounds: [c[0] - 0.6, c[1] - 0.4, c[0] + 0.6, c[1] + 0.4], label: words, short: nameOf(v), attribution: pic.names + ' · USGS via Microsoft Planetary Computer', pic };
    };
    const compare = async (fly) => {
        const my = ++T.tok, live = () => my === T.tok && tab === 'then';
        T.fail = null; T.busy = true; if (fly) T.fly = true; render();
        try {
            const [l, r] = await Promise.all([specFor(cur('left')), specFor(cur('right'))]);
            if (!live()) return;
            if (T.fly) { T.fly = false; const w = window.PlaceChange.windowFor(C(), window.PlaceChange.NUM_KM).bbox; map.fitBounds([[w[0], w[1]], [w[2], w[3]]], { padding: 24, pitch: 0, bearing: 0, duration: 0 }); }
            window.EOSwipe.start({ left: l, right: r }); T.striped = [l, r].some(s => s.pic.striped);
            drawBox(); drawMarks(); drawSpots(); if (!T.playing) tally(l, r);
            for (let i = 0, ok = 0; i < 150 && live() && ok < 4; i++) { await new Promise(z => setTimeout(z, 300)); ok = i > 5 && window.EOSwipe.settled() ? ok + 1 : 0; if (i === 149) T.fail = 'slow'; }
        } catch (e) { if (!live()) return; console.warn('[ThenNow]', e.message); T.fail = /clear/.test(e.message) ? 'none' : 'slow'; }
        if (live()) { T.busy = false; render(); }
    };
    const openThen = async () => {
        if (!at) { render(); return; }
        const k = kNow();
        if (T.key !== k) { Object.assign(T, { key: k, opts: null, nums: null, long: null, cover: null, heat: null, wx: {}, marks: null, use: null, green: null, spot: null, yrs: {}, said: null, asked: null, left: null, right: null }); render();
            try { const o = await window.PlaceChange.choices(C()); if (T.key !== k) return; if (o.years.length < 2) throw new Error('too few');
                T.opts = o; T.left = o.years[0]; T.right = o.years[o.years.length - 1];
                [['mleft', 1], ['mright', 7]].forEach(([s, m]) => { let b = m; for (let i = 0; i < 12; i++) { const q = (m - 1 + i) % 12; if (o.months[q]) { b = q + 1; break; } } T[s] = b; });
            } catch (e) { if (T.key === k) { T.key = null; T.fail = 'list'; if (tab === 'then') render(); } return; }
        }
        if (tab === 'then' && T.opts) compare(true);
    };
    // ---------- the change in numbers ----------
    // the two pictures in time order (years), or left then right (months)
    const pair = () => { const l = cur('left'), r = cur('right'); return T.by === 'year' && l > r ? [r, l] : [l, r]; };
    const pairKey = () => T.key + '|' + T.by + '|' + pair().join('-');
    const tally = async (l, r) => {
        const P = window.PlaceChange, k = pairKey(), c = C(), by = T.by, [a, b] = pair(), swap = a !== cur('left'), n = by === 'month' ? 7 : 5;
        const live = () => T.key && k === pairKey(), done = () => { if (live() && tab === 'then') render(); };
        if (a === b) { T.nums = { k, same: 1 }; done(); return; }
        if (!T.nums || T.nums.k !== k || T.nums.r === false) {
            const mine = T.nums = { k, by, a, b, r: null }; T.spot = null; drawSpots();
            if (T.use === null) { const w = P.windowFor(c, P.NUM_KM + 1).bbox, z = T.key; T.use = 0; window.Explain.landUse(w).then(x => { if (T.key === z) T.use = x; }, () => { if (T.key === z) T.use = false; }).then(() => { if (T.key === z) { read(); done(); } }); }
            const side = (s) => ({ pic: s.pic, items: n });
            P.changeBetween(c, side(swap ? r : l), side(swap ? l : r)).then(x => { mine.r = x; if (T.nums === mine) read(); }, (e) => { console.warn('[ThenNow] numbers', e.message); mine.r = false; }).then(() => { if (T.nums === mine) { drawMarks(); done(); summersOf(); } });
            render();
        }
        if (by !== 'year') return;
        const key = T.key, still = () => { if (T.key === key && tab === 'then') render(); };
        [a, b].forEach(y => { if (T.wx[y] === undefined) { T.wx[y] = null; const w = T.wx; P.weather(c, y).then(x => { w[y] = x; }, () => { w[y] = false; }).then(async () => { const p = w[a], q = w[b]; if (p && q && !p.src !== !q.src) { const o = p.src ? b : a; w[o] = await P.weather(c, o, true).catch(() => false); } still(); }); } });
        if (T.heat === null) { T.heat = 0; P.heatTrees(c).then(x => { if (T.key === key) T.heat = x; }, () => { if (T.key === key) T.heat = false; }).then(still); }
        if (T.cover === null) { T.cover = 0; P.landCover(c, P.NUM_KM).then(x => { if (T.key === key) T.cover = x; }, () => { if (T.key === key) T.cover = false; }).then(still); }
    };
    const both = (id, src, lay) => { drop(id); dropS(id); map.addSource(id, src); map.addLayer(Object.assign({ id, source: id }, lay), label()); window.EOSwipe.overlay(id, src, lay); };
    // what the counted change means: patches, the ground under them, numbered on the map
    const read = () => { const N = T.nums; if (!N || !N.r || !N.r.ok || T.use === 0 || T.use === null) return; try { N.x = window.ChangeInsight.analyse(N.r, T.use ? T.use.at : null, at.name, C()); } catch (e) { console.warn('[ThenNow] insight', e.message); } drawSpots(); };
    // every summer since 1984, once the two pictures are counted: a minute the first time, kept on the device after
    const summersOf = () => { if (T.by !== 'year' || T.green !== null) return; const k = T.key; T.green = 0; window.PlaceChange.greenSeries(C()).then(x => { if (T.key === k) T.green = x; }, () => { if (T.key === k) T.green = false; }).then(() => { if (T.key === k && tab === 'then') render(); }); };
    const drawSpots = () => {
        drop('sp-spots', 'sp-spots-n'); dropS('sp-spots'); if (!map || !window.EOSwipe) return; window.EOSwipe.clearOverlay('sp-spots'); window.EOSwipe.clearOverlay('sp-spots-n');
        const x = T.nums && T.nums.x; if (tab !== 'then' || T.playing || !x || !x.spots.length || !window.EOSwipe.isActive()) return;
        const src = { type: 'geojson', data: { type: 'FeatureCollection', features: x.spots.map((s, i) => ({ type: 'Feature', properties: { n: String(i + 1), c: s.bit === 128 ? '#00C8D7' : '#FFC400' }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) } };
        both('sp-spots', src, { type: 'circle', paint: { 'circle-radius': 15, 'circle-color': '#000', 'circle-opacity': 0.12, 'circle-stroke-color': ['get', 'c'], 'circle-stroke-width': 3.5 } });
        const lay = { type: 'symbol', source: 'sp-spots', layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': 15, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#fff', 'text-halo-color': '#14241A', 'text-halo-width': 2 } };
        map.addLayer(Object.assign({ id: 'sp-spots-n' }, lay)); window.EOSwipe.overlay('sp-spots-n', src, { type: 'symbol', layout: lay.layout, paint: lay.paint });
    };
    const goSpot = (i) => { const s = T.nums && T.nums.x && T.nums.x.spots[i]; if (!s) return; T.spot = T.spot === i ? null : i; render(); if (T.spot === null) return; const k = Math.max(0.9, Math.sqrt(s.km2) * 1.6), dx = k / (111 * Math.cos(s.lat * Math.PI / 180)); map.fitBounds([[s.lon - dx, s.lat - k / 111], [s.lon + dx, s.lat + k / 111]], { padding: 30, duration: 900, essential: true }); window.EOSwipe.setPosition(32); };
    const whichYear = (i) => { const s = T.nums.x.spots[i], y = T.yrs, k = s.lon.toFixed(4) + s.lat.toFixed(4); if (y[k]) return; y[k] = 0; render(); window.PlaceChange.spotYears(C(), s.lon, s.lat).then(x => { y[k] = x; }, () => { y[k] = { error: 1 }; }).then(() => { if (T.yrs === y && tab === 'then') render(); }); };
    const meaning = (N, v) => {
        const I = window.ChangeInsight, x = N.x, yr = N.by === 'year', A = nameOf(N.a), B = nameOf(N.b), row = (q, h, t, more) => '<li><small>' + q + '</small><b>' + h + '</b><span>' + t + '</span>' + (more || '') + '</li>';
        if (!x) return T.use === 0 ? spin('Working out what this means…') : '';
        const p = T.wx[N.a], q = T.wx[N.b], dr = p && q ? q.rain - p.rain : null, wet = dr == null ? null : Math.abs(dr) >= 20 && Math.abs(dr) >= 0.2 * Math.max(p.rain, q.rain) ? Math.sign(dr) : 0;
        const c = I.cause(x, N.r, { yr, A, B, a: N.a, b: N.b, wet, verdict: v, heat: T.heat }), rows = [row('What is going on?', c.head, c.why)];
        if (x.spots.length) rows.push(row('Where should I look?', x.spots.length === 1 ? 'At this one patch.' : 'At these ' + x.spots.length + ' patches.', 'They are numbered on the map. Press one to fly there, then drag the line over it.', '<div class="rr-spots">' + x.spots.map((s, i) => { const k = s.lon.toFixed(4) + s.lat.toFixed(4), on = T.spot === i; return '<button type="button" data-tp="' + i + '" class="' + (on ? 'on' : '') + '" aria-expanded="' + on + '"><i style="border-color:' + (s.bit === 128 ? '#00A9B5' : '#E0A800') + '">' + (i + 1) + '</i><span>' + I.spotLine(s) + '</span></button>' + (on && yr ? '<div class="rr-year">' + (T.yrs[k] === undefined ? '<button type="button" class="sp-big" data-ty="' + i + '">Which year did it change?</button>' : I.yearHtml(T.yrs[k], N.a, N.b, s.bit)) + '</div>' : ''); }).join('') + '</div>'));
        const dw = x.water, was = N.r.was[4];
        if (!c.water && Math.abs(dw) >= 0.5 && Math.abs(dw) >= was * 0.06) rows.push(row('And the water?', (dw > 0 ? 'More' : 'Less') + ' water: ' + KM(was) + ' → ' + KM(N.r.now[4]) + ' km².', 'By the sea this is often just the tide. ' + (dw > 0 ? 'Inland it can be a new reservoir, a flooded pit or a wet year.' : 'Inland it can be a dry year, water taken for farms and towns, or land filled in to build on.')));
        if (yr) { const S = T.green, o = S && S.years ? I.summers(S, N.a, N.b, N.r.greenB - N.r.greenA) : null; if (o) rows.push(row('Are these two normal summers?', o.head, o.why, o.svg)); else if (S === 0) rows.push(row('Are these two normal summers?', 'Checking them against every summer since 1984…', 'This takes about a minute the first time, then it is remembered on this device.')); }
        return '<h4 class="sw-h">What this means</h4><ul class="sw-l">' + rows.join('') + '</ul><div class="sw-y"><p><b>So what?</b> ' + c.so + '</p></div><p class="xp-small">The cause is our best reading of the pictures, not a record of what was built or cut. Ground types: ESA map, 2021.</p>';
    };
    // the square the numbers are counted in, drawn so the reader knows where they come from
    const drawBox = () => {
        const f = window.PlaceChange.windowFor(C(), window.PlaceChange.NUM_KM).feature, src = { type: 'geojson', data: f };
        both('sp-box', src, { type: 'line', paint: { 'line-color': '#fff', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
    };
    const marked = () => T.marks === 'long' ? T.long : T.marks === 'pair' && T.nums ? T.nums.r : null;
    const drawMarks = () => {
        drop('sp-marks'); dropS('sp-marks'); window.EOSwipe.clearOverlay('sp-marks');
        const m = marked(); if (!m || !m.ok || !window.EOSwipe.isActive()) return;
        both('sp-marks', { type: 'image', url: m.url, coordinates: m.coordinates }, { type: 'raster', paint: { 'raster-opacity': 0.95, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } });
    };
    const mark = async (w) => {
        T.marks = T.marks === w ? null : w; drawMarks(); render();
        if (T.marks !== 'long' || T.long) return;
        const k = T.key, P = window.PlaceChange, c = C();
        try { const d = await P.decades(c), r = await P.changeBetween(c, { pic: d.early, items: 8 }, { pic: d.late, items: 8 }); if (T.key !== k) return; T.long = Object.assign({ e: d.early, l: d.late }, r); }
        catch (e) { if (T.key !== k) return; console.warn('[ThenNow] ten summers', e.message); T.long = { ok: false }; }
        if (tab === 'then') { drawMarks(); render(); }
    };
    const KM = (v) => v < 0.05 ? 'under 0.1' : v < 10 ? (Math.round(v * 10) / 10).toFixed(1) : num(v);
    const pitches = (v) => { const n = v / 0.00714; return num(n < 100 ? Math.round(n / 10) * 10 : n < 1000 ? Math.round(n / 50) * 50 : Math.round(n / 100) * 100); };
    const size = (v) => v < 0.05 ? '' : '<small>about ' + pitches(v) + ' football pitches</small>';
    const GROUP = [[1, 'Thick green', 'trees, lawns, full crops', '#238443'], [2, 'Thin or dry plants', 'dry grass, mixed streets', '#ADDD8E'], [3, 'No plants', 'roofs, roads, bare soil', '#8C7B6B'], [4, 'Water', 'sea, rivers, lakes', '#2171B5']];
    // clear pictures from one and the same summer differ by up to 8 in 100 (checked over Vancouver and Surrey),
    // so two single summers must differ by 10 before the panel calls it a change; ten-year pictures by 5
    const verdict = (r, lim = 10) => { const d = r.greenB - r.greenA; return d <= -lim ? 'less' : d >= lim ? 'more' : 'same'; };
    const nice = (iso) => +iso.slice(8, 10) + ' ' + MONTH[+iso.slice(5, 7) - 1] + ' ' + iso.slice(0, 4);
    const numbersHtml = () => {
        const N = T.nums, name = esc(at.name), head = '<h3 class="sp-s sp-numh">What changed, in numbers</h3>';
        if (T.playing || !N || N.k !== pairKey()) return '';
        if (N.same) return head + '<p class="sp-n">Both sides show the same picture. Pick another one for one side.</p>';
        const yr = N.by === 'year', A = nameOf(N.a), B = nameOf(N.b), r = N.r;
        if (r === null) return head + spin('Counting every spot in both pictures. About half a minute…');
        if (!r) return head + '<div class="xp-pic bad">The count did not finish.<button type="button" data-t="recount">Try again</button></div>';
        if (!r.ok) return head + '<p class="sp-n">Cloud or snow hides ' + r.hiddenPct + '% of the ground in one of these pictures, so we do not count it. Pick another ' + (yr ? 'year' : 'month') + '.</p>';
        const v = verdict(r), dg = Math.round(r.greenB) - Math.round(r.greenA), net = r.gained - r.lost;
        // the green share is counted over land only, so the verdict also has to look at the water
        const dwat = r.now[4] - r.was[4], wet = Math.abs(dwat) >= 0.5 && Math.abs(dwat) >= 0.2 * Math.max(r.was[4], r.now[4]);
        const water = wet ? ' <b>But the open water ' + (dwat < 0 ? 'shrank' : 'grew') + ':</b> ' + KM(r.was[4]) + ' → ' + KM(r.now[4]) + ' km².' : '';
        let h = head;
        h += '<div class="sp-big2"><div><small>' + A + '</small><b>' + Math.round(r.greenA) + '</b></div><i>→</i><div><small>' + B + '</small><b>' + Math.round(r.greenB) + '</b></div><p>of every 100 patches of land were <b>thick green</b>.' + '</p></div>';
        h += '<p class="xp-gist">' + (!yr ? (Math.abs(dg) < 3 ? (wet ? 'Almost no difference in green between the two months.' : 'Almost no difference between the two months.') : B + ' is ' + (dg < 0 ? 'less' : 'more') + ' green than ' + A + '.') : v !== 'same' ? 'A clear change: ' + name + ' was much ' + (v === 'less' ? 'less' : 'more') + ' green in ' + B + '.' : Math.abs(dg) < 3 ? (wet ? 'The green on land barely changed.' : 'No real change.') : (wet ? 'The green is too close to call.' : 'Too close to call.')) + water + '</p>' + (yr && v === 'same' && Math.abs(dg) >= 3 ? '<p>A gap of ' + Math.abs(dg) + ' looks like a change. But two clear pictures from the same summer can differ by that much, just from the week they were taken.</p>' : '');
        h += '<div class="sp-lg"><div class="l"><b>' + KM(r.lost) + ' km²</b>' + (yr ? 'lost its green' : 'less green in ' + B) + '' + size(r.lost) + '</div><div class="g"><b>' + KM(r.gained) + ' km²</b>' + (yr ? 'turned green' : 'greener in ' + B) + '' + size(r.gained) + '</div></div>' + (Math.abs(r.now[1] - r.was[1]) > 1.5 * Math.max(r.lost, r.gained) ? '<p>These two count only spots that changed a lot. Most of the difference is ground that slipped just over or under the “thick green” line.</p>' : '');
        h += '<button type="button" class="sp-big ' + (T.marks === 'pair' ? 'on' : '') + '" data-tm="pair" aria-pressed="' + (T.marks === 'pair') + '">' + (T.marks === 'pair' ? '✓ Showing where on the map' : 'Show me where on the map') + '</button>';
        h += meaning(N, v);
        h += '<details class="xp-more" data-tn' + (T.all ? ' open' : '') + '><summary>All the numbers</summary><div>';
        // the whole square, group by group
        const top = Math.max(...GROUP.map(g => Math.max(r.was[g[0]], r.now[g[0]])));
        h += '<h4 class="sp-h4">What the ground looked like</h4><table class="sp-tab"><thead><tr><th>km²</th><th>' + A.slice(0, yr ? 4 : 3) + '</th><th>' + B.slice(0, yr ? 4 : 3) + '</th><th>Change</th></tr></thead><tbody>' + GROUP.map(g => { const a = r.was[g[0]], b = r.now[g[0]], d = b - a; if (a < 0.05 && b < 0.05) return '';
            return '<tr><td><b>' + g[1] + '</b><small>' + g[2] + '</small><span class="bars" aria-hidden="true"><i style="width:' + 100 * a / top + '%;background:' + g[3] + ';opacity:.5"></i><i style="width:' + 100 * b / top + '%;background:' + g[3] + '"></i></span></td><td>' + KM(a) + '</td><td>' + KM(b) + '</td><td>' + (Math.abs(d) < 0.05 ? '0' : (d > 0 ? '+' : '−') + KM(Math.abs(d))) + '</td></tr>'; }).join('') + '</tbody></table>';
        const fate = (m, tot) => [[2, 'thin or dry plants'], [3, 'no plants at all'], [4, 'water']].map(q => [m[q[0]], q[1]]).filter(q => q[0] >= 0.05 && q[0] / tot >= 0.02).sort((x, y) => y[0] - x[0]).map(q => '<b>' + KM(q[0]) + ' km²</b> ' + q[1]).join(', ');
        if (yr && r.lost >= 0.5) h += '<h4 class="sp-h4">What happened to the lost green?</h4><p>It became: ' + fate(r.to, r.lost) + '. ' + (r.to[3] > r.lost / 2 ? 'Most has no plants left. That fits building, clearing or a field just harvested.' : 'Most still has plants, only thinner or drier. That fits dry weather, mowing or harvest more than building.') + '</p>';
        if (yr && r.gained >= 0.5 && r.gained > r.lost) h += '<h4 class="sp-h4">Where did the new green come from?</h4><p>It used to be: ' + fate(r.from, r.gained) + '. Trees growing up, wetter weather, watering or a new crop can all do this.</p>';
        if (!yr && Math.abs(dg) >= 3) h += '<p>This is the seasons turning, not land won or lost. Leaves fall, grass dries out and fields are cut, then it comes back.</p>';
        h += '</div></details>';
        if (yr) {
            const x = T.wx[N.a], y = T.wx[N.b], gap = N.b - N.a; h += '<h4 class="sp-h4">Was it the weather?</h4>';
            if (x && y) {
                const dr = y.rain - x.rain, big = Math.abs(dr) >= 0.2 * Math.max(x.rain, y.rain, 1) && Math.abs(dr) >= 20, dt = y.high - x.high, wet = dr > 0;
                h += '<table class="sp-tab"><thead><tr><th>' + x.months + '</th><th>' + A + '</th><th>' + B + '</th></tr></thead><tbody><tr><td><b>Rain</b></td><td>' + num(x.rain) + ' mm</td><td>' + num(y.rain) + ' mm</td></tr><tr><td><b>Average daily high</b></td><td>' + x.high.toFixed(1) + '°C</td><td>' + y.high.toFixed(1) + '°C</td></tr></tbody></table><p>' +
                    (!big ? 'Rain was about the same, so rain alone would not change much.' : v === 'same' ? B + ' was ' + (wet ? 'wetter' : 'drier') + ', but the green did not clearly move.' : wet === (v === 'more') ? 'Part of this may be weather: ' + B + ' was ' + (wet ? 'wetter, and wet ground stays green.' : 'drier, and dry grass turns brown.') : B + ' was ' + (wet ? 'wetter' : 'drier') + ', which would normally push it the other way. So look for another cause, such as building or clearing.') + (Math.abs(dt) >= 1 ? ' It was also ' + Math.abs(dt).toFixed(1) + '°C ' + (dt > 0 ? 'hotter.' : 'cooler.') : '') + '</p>';
            } else h += x === false || y === false ? '<p>The weather record did not answer for one of these years.</p>' : spin('Looking up the rain…');
            h += gap < 10 ? '<p>These two are only ' + (gap === 1 ? 'one year' : gap + ' years') + ' apart. One dry or wet summer can move the numbers, so check the long run too.</p>' : '<p>These are two single summers. To see what truly lasted, check the long run.</p>';
            h += '<button type="button" class="sp-big ' + (T.marks === 'long' ? 'on' : '') + '" data-tm="long" aria-pressed="' + (T.marks === 'long') + '">' + (T.marks === 'long' ? '✓ Showing the long run' : 'Check the long run: 10 summers against 10') + '</button>';
            if (T.marks === 'long') { const L = T.long; h += !L ? spin('Comparing the first ten summers with the last ten…') : !L.ok ? '<p>That count did not finish.</p>' : '<p class="xp-gist">' + L.e.from + '–' + L.e.to + ': ' + Math.round(L.greenA) + ' of every 100 patches of land were thick green. ' + L.l.from + '–' + L.l.to + ': ' + Math.round(L.greenB) + '.</p><p><b>' + KM(L.lost) + ' km²</b> lost its green and <b>' + KM(L.gained) + ' km²</b> turned green. Each side blends the clearest pictures of its ten summers, so one odd year counts for little. ' + ({ less: 'So the loss looks lasting, not one bad summer.', more: 'So the gain looks lasting, not one good summer.', same: 'So the total has held about steady, even where single places changed.' })[verdict(L, 5)] + '</p>'; }
            const ht = T.heat, cv = T.cover, bu = cv && cv.ok && cv.rows.find(q => q.cls === 7);
            if ((ht && ht.ok && ht.diff != null) || bu) h += '<h4 class="sp-h4">Why it matters to you</h4>' + (ht && ht.ok && ht.diff != null ? '<p><b>' + (ht.diff > 0 ? ht.diff + '°C hotter.</b> On ' + nice(ht.date) + ' roofs, roads and bare soil in the middle of ' + name + ' were ' + ht.bareC + '°C on the surface. Thick green was ' + ht.greenC + '°C. Lose the green and your street heats up.' : 'No cooling here.</b> On ' + nice(ht.date) + ' green ground was not cooler than bare ground.') + '</p>' : '') +
                (bu ? '<p><b>Buildings and roads: ' + KM(bu.a) + ' → ' + KM(bu.b) + ' km²</b> from ' + cv.from + ' to ' + cv.to + '. ' + (bu.d >= 3 ? 'Hard ground sheds rain, so drains and streams get more, faster.' : bu.d <= -3 ? 'A drop is rare and may be the computer map changing its mind.' : 'Too small a change to be sure about.') + '</p>' : '');
        }
        const src = 'Counted in the dashed square, ' + r.km + ' km wide' + (r.capped ? ' (' + name + ' is about ' + num(Math.round(r.placeKm)) + ' km across, so this is its centre, not all of it)' : '') + ', spots of about ' + (r.spotM || 50) + ' metres. ' + (r.hiddenPct >= 1 ? r.hiddenPct + '% was hidden by cloud or snow and left out. ' : '');
        return h + '<details class="xp-more"><summary>How we counted</summary><div><p>' + src + '“Lost” and “turned green” only count clear jumps, so they do not add up exactly to the table.</p><p>Older and newer satellites see green slightly differently, and the week of the picture matters. So for single summers we only call it a change at 10 in 100 or more, and for ten summers at 5. At the coast, the tide moves the water line.</p><p class="xp-small">Thick green: plant score (NDVI) 0.5 or more. Thin: 0.25 to 0.5. A clear jump: 0.15 or more. Sources: Landsat, USGS' + (yr ? '; rain and heat of the air, ERA5 through Open-Meteo or NASA POWER; buildings, Impact Observatory yearly land maps, made by a computer and sometimes wrong; ground heat, Landsat' : '') + '.</p></div></details>';
    };
    const playThen = async () => {
        if (T.playing) { T.playing = null; compare(); return; }
        const run = T.playing = {}, s = cells().filter(c => c.n && c.v !== cur('left')); T.side = 'right';
        for (const c of s) { if (T.playing !== run || tab !== 'then') break; put('right', c.v); await compare(); if (T.playing !== run) return; await new Promise(z => setTimeout(z, 1500)); }
        if (T.playing === run) { T.playing = null; compare(); }
    };
    const thenHtml = () => {
        if (!at) return '<p>Pick a place first: search for a town, or tap the map.</p>';
        const head = '<h2 class="sp-h">' + esc(at.name) + ', then and now</h2>';
        if (T.fail === 'list') return head + '<p>The picture archive did not answer, or it has too few clear pictures here.</p><button type="button" class="sp-big" data-t="retry">Try again</button>';
        if (!T.opts) return head + spin('Looking through 40 years of satellite pictures…');
        const L = LOOK[T.look], cs = cells(), other = T.side === 'left' ? 'right' : 'left', ys = T.opts.years, step = (s, d) => { const i = ys.indexOf(T[s]) + d; return ys[i]; };
        const sideBtn = (s, n) => '<div class="sp-side ' + (T.side === s ? 'on' : '') + '">' + (T.by === 'year' ? '<button type="button" class="sp-step" data-ts="' + s + ',-1" aria-label="One year earlier"' + (step(s, -1) ? '' : ' disabled') + '>‹</button>' : '') + '<button type="button" class="sp-pick" data-tside="' + s + '" aria-pressed="' + (T.side === s) + '"><small>' + n + '</small><b>' + nameOf(cur(s)).slice(0, 9) + '</b></button>' + (T.by === 'year' ? '<button type="button" class="sp-step" data-ts="' + s + ',1" aria-label="One year later"' + (step(s, 1) ? '' : ' disabled') + '>›</button>' : '') + '</div>';
        return head +
            '<div class="sp-seg" role="group" aria-label="What to compare"><button type="button" data-tby="year" class="' + (T.by === 'year' ? 'on' : '') + '">Year by year</button><button type="button" data-tby="month" class="' + (T.by === 'month' ? 'on' : '') + '">Month by month</button></div>' +
            (T.busy ? spin('The two pictures are on their way…') : T.fail ? '<div class="xp-pic bad">' + (T.fail === 'none' ? 'No clear picture for one of these. Pick another.' : 'The archive is slow. Part of the picture is missing.') + '<button type="button" data-t="again">Try again</button></div>' : '<div class="xp-pic go"><b>⟷</b>Drag the white line on the map.</div>') +
            '<div class="sp-sides">' + sideBtn('left', 'Left side') + sideBtn('right', 'Right side') + '</div>' +
            '<div class="sp-cells" role="group" aria-label="Pick for the ' + T.side + ' side">' + cs.map(c => '<button type="button" data-tv="' + c.v + '"' + (c.n ? '' : ' disabled title="No clear picture"') + ' class="' + (c.v === cur(T.side) ? 'on' : c.v === cur(other) ? 'oth' : '') + '">' + c.t + '</button>').join('') + '</div>' +
            '<button type="button" class="sp-play" data-t="play">' + (T.playing ? '■ Stop' : T.by === 'year' ? '▶ Play the years' : '▶ Play the year') + '</button>' +
            (T.striped ? '<p class="xp-small">The thin stripes are a fault: the Landsat 7 camera broke in 2003.</p>' : '') +
            '<div class="sp-seg sp-look" role="group" aria-label="Look at it as">' + Object.keys(LOOK).map(k => '<button type="button" data-tl="' + k + '" class="' + (k === T.look ? 'on' : '') + '" aria-pressed="' + (k === T.look) + '">' + LOOK[k][0] + '</button>').join('') + '</div><p class="sp-n">' + L[1] + '</p>' + (L[2] ? '<ul class="xp-key">' + L[2].map(k => '<li><i style="background:' + k[0] + '"></i>' + k[1] + '</li>').join('') + '</ul>' : '') +
            (marked() && marked().ok ? '<ul class="xp-key"><li><i style="background:#FFC400"></i>Lost its green</li><li><i style="background:#00C8D7"></i>Turned green</li></ul>' : '') + numbersHtml() +
            (T.by === 'year' ? ''
                : '<p>Compare a cold month with a warm one. You can watch snow come and go, trees lose their leaves, crops grow and rivers rise.</p><p class="xp-small">Each month is made from the clearest passes from ' + T.opts.from + ' to ' + T.opts.to + ', so neighbouring patches can come from different years. White is cloud or snow. Greyed months were always cloudy.</p>') +
            '<details class="xp-more xp-care"><summary>What these pictures cannot show</summary><div><p>Each dot is 30 metres wide, so a house or a single tree disappears inside it. The pictures show that land changed. They do not show who decided it or who had to leave.</p><p class="xp-small">Made from: Landsat, USGS, through Microsoft Planetary Computer.</p></div></details>';
    };
    const thenClick = (e) => {
        const q = (a) => { const b = e.target.closest('[data-' + a + ']'); return b && !b.disabled ? b.getAttribute('data-' + a) : null; }; let v;
        if ((v = q('tm'))) mark(v);
        else if ((v = q('tp'))) goSpot(+v);
        else if ((v = q('ty'))) whichYear(+v);
        else if (e.target.closest('[data-tn] > summary')) T.all = !e.target.closest('[data-tn]').open;
        else if ((v = q('tby'))) { if (v !== T.by) { T.by = v; T.playing = null; compare(); } }
        else if ((v = q('tside'))) { T.side = v; render(); }
        else if ((v = q('ts'))) { const [s, d] = v.split(','), y = T.opts.years, n = y[y.indexOf(T[s]) + +d]; T.playing = null; if (n) { T.side = s; T[s] = n; compare(); } }
        else if ((v = q('tv'))) { T.playing = null; put(T.side, +v); compare(); }
        else if ((v = q('tl'))) { T.look = v; compare(); }
        else if ((v = q('t'))) ({ retry: () => { T.fail = null; openThen(); }, again: () => compare(), play: playThen, recount: () => compare() })[v]();
    };
    const closeThen = () => { T.tok++; T.playing = null; T.busy = false; if (window.EOSwipe && window.EOSwipe.isActive()) window.EOSwipe.stop(); drop('sp-marks', 'sp-box', 'sp-spots', 'sp-spots-n'); dropS('sp-marks', 'sp-box', 'sp-spots'); };

    // ============================================================
    //  Map tools
    // ============================================================

    const G = { on: null, layer: null, op: 0.85, busy: false, fail: false, km: 5, spot: null, got: null, pts: [], tok: 0 };
    const tilesOn = (spec) => window.EOLayers.show('sp-tool', Object.assign({ where: 'labels', opacity: G.op }, spec));
    const fly = (k) => { const c = C(), dy = k / 111, dx = dy / Math.max(0.2, Math.cos(c[1] * Math.PI / 180)); map.fitBounds([[c[0] - dx, c[1] - dy], [c[0] + dx, c[1] + dy]], { padding: 30, pitch: 0, bearing: 0, duration: 900, essential: true }); };
    const lidar = () => { const s = at && window.EOCatalog.lidarAt(at.lon, at.lat); return s && s.tiles ? s : null; };
    const LAYERS = [
        { id: 'lidar', t: 'Bare ground by laser', q: 'Where would water run?', i: '<path d="M3 19l5-9 4 5 3-6 6 10z"/>', if: lidar, say: 'A plane measured the ground with a laser. Smooth low parts are where water goes first. This is called lidar.', src: () => lidar().name, show: async () => { const s = lidar(); fly(3); tilesOn({ tiles: s.tiles, label: s.name, attribution: s.attribution || s.name, maxzoom: 19 }); } },
        { id: 'heat', t: 'Hottest streets', q: 'Who lives with the most heat?', i: '<path d="M14 14V5a2 2 0 0 0-4 0v9a4 4 0 1 0 4 0z"/>', key: [['#FCFFA4', 'Hottest'], ['#F98E09', 'Hot'], ['#8A226A', 'Cooler'], ['#0B0724', 'Coolest']], say: 'How hot the ground itself was on one clear summer morning. The air you feel is different, but hot ground makes hot nights.', src: () => 'Landsat heat sensor', show: async (ok) => { const d = await window.PlaceChange.heatTrees(C()); if (!ok()) return; if (!d.ok) throw new Error('none'); fly(7); tilesOn({ tiles: [d.tiles], maxzoom: 14, label: 'Ground temperature, ' + d.date, attribution: 'Landsat · USGS' }); } },
        { id: 'cover', t: 'What covers the land', q: 'How much is town, farm or forest?', i: '<path d="M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z"/>', key: [['#006400', 'Trees'], ['#FFBB22', 'Bush'], ['#FFFF4C', 'Grass'], ['#F096FF', 'Crops'], ['#FA0000', 'Buildings'], ['#B4B4B4', 'Bare'], ['#0064C8', 'Water'], ['#0096A0', 'Wetland']], say: 'A computer sorted every 10 metre square into a type, using radar and camera pictures from 2021. It is right about three times in four.', src: () => 'ESA WorldCover 2021', show: async (ok) => { const c = C(), l = await window.EOCatalog.search({ sensor: 'worldcover', bbox: [c[0] - 0.01, c[1] - 0.01, c[0] + 0.01, c[1] + 0.01], limit: 3 }); if (!ok()) return; const s = l.find(x => /2021/.test(x.id)) || l[0]; if (!s) throw new Error('none'); fly(9); tilesOn({ scene: s, product: 'map', maxzoom: 14 }); } },
        { id: 'radar', t: 'Radar, day or night', q: 'What can we see through cloud?', i: '<path d="M12 12L19 5M12 21a9 9 0 1 1 9-9M12 17a5 5 0 1 1 5-5"/>', key: [['#000', 'Smooth water'], ['#7A7A7A', 'Fields and trees'], ['#E8E8E8', 'Buildings']], say: 'The latest radar pass. Radar works in the dark and through cloud, so it is used to map floods.', src: () => 'Sentinel-1' + (G.date ? ', ' + G.date : ''), show: async (ok) => { const l = await window.EOCatalog.search({ sensor: 'sentinel1', coversPoint: C(), start: new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10), limit: 10 }); if (!ok()) return; if (!l[0]) throw new Error('none'); const m = await window.EOCatalog.dayMosaic(l[0], 'vv').catch(() => null); if (!ok()) return; G.date = l[0].date; fly(9); tilesOn(m ? { tiles: [m.tiles], bounds: m.bounds, maxzoom: 14, label: 'Radar ' + l[0].date, attribution: 'Sentinel-1' } : { scene: l[0], product: 'vv' }); } },
        { id: 'water', t: 'Where water has been', q: 'Has this been under water before?', i: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>', key: [['#0000FF', 'Always water'], ['#A050C8', 'Often'], ['#FF9FA0', 'Sometimes']], say: 'Every place a satellite saw water from 1984 to 2021. Pink where people live now means water has been there before.', src: () => 'JRC Global Surface Water', show: async () => { fly(12); tilesOn({ tiles: window.EOCatalog.GSW.tiles('occurrence'), maxzoom: 13, label: 'Where water has stood', attribution: 'JRC Global Surface Water' }); } },
        { id: 'faults', t: 'Cracks in the Earth', q: 'Could the ground shake here?', i: '<path d="M4 4l6 6-3 3 7 7M14 4l2 5-3 2"/>', say: 'Each line is a fault: a crack that has moved before and can move again. Some are not mapped yet.', src: () => 'GEM Global Active Faults', noOp: true, show: async () => { fly(150); await window.WorldHazards.setFaults(true); }, hide: () => window.WorldHazards.setFaults(false) },
    ];
    const offLayer = () => { const L = LAYERS.find(x => x.id === G.layer); if (L && L.hide) L.hide(); if (window.EOLayers) window.EOLayers.hide('sp-tool'); G.layer = null; G.busy = false; G.fail = false; };
    const setLayer = async (id) => {
        const same = G.layer === id; offLayer(); const my = ++G.tok; if (same) { render(); return; }
        G.layer = id; G.busy = true; render(); const L = LAYERS.find(x => x.id === id), ok = () => my === G.tok && tab === 'tools';
        try { await L.show(ok); if (L.noOp || !ok()) { if (ok()) { G.busy = false; render(); } return; }
            for (let i = 0, n = 0; i < 100 && ok() && n < 3; i++) { await new Promise(z => setTimeout(z, 300)); let d = false; try { d = !map.isMoving() && map.isSourceLoaded('eo-sp-tool-src'); } catch (e) { /* being added */ } n = i > 5 && d ? n + 1 : 0; }
        } catch (e) { if (ok()) { console.warn('[MapTools]', id, e.message); G.fail = true; } }
        if (ok()) { G.busy = false; render(); }
    };

    // ---------- the circle ----------
    const ring = (c, k) => Array.from({ length: 65 }, (_, i) => { const a = i / 64 * 2 * Math.PI; return [c[0] + k / (111.32 * Math.cos(c[1] * Math.PI / 180)) * Math.cos(a), c[1] + k / 110.57 * Math.sin(a)]; });
    const km = (a, b) => window.EventRecord.km(a[1], a[0], b[1], b[0]);
    const KIND = [['hospital', 'Hospitals', '#C92A2A'], ['school', 'Schools', '#7048E8'], ['power', 'Power stations and substations', '#E08E00']];
    const drawTool = () => {
        drop('sp-fill', 'sp-line', 'sp-dot', 'sp-name'); dropS('sp-geo');
        const f = [];
        if (G.on === 'circle' && G.spot) {
            f.push({ type: 'Feature', properties: { k: 'a' }, geometry: { type: 'Polygon', coordinates: [ring(G.spot, G.km)] } }, { type: 'Feature', properties: { k: 'p', c: '#14241A', r: 6, n: '' }, geometry: { type: 'Point', coordinates: G.spot } });
            const g = G.got || {}; (g.towns || []).slice(0, 40).forEach(t => f.push({ type: 'Feature', properties: { k: 'p', c: '#1F5B34', r: 5, n: t.name }, geometry: { type: 'Point', coordinates: [t.lon, t.lat] } }));
            if (g.osm && g.osm.f) KIND.forEach(q => (g.osm.f[q[0]] || []).forEach(x => f.push({ type: 'Feature', properties: { k: 'p', c: q[2], r: q[0] === 'school' ? 4 : 6, n: '' }, geometry: { type: 'Point', coordinates: [x.lon, x.lat] } })));
        }
        if (G.on === 'measure' && G.pts.length) {
            if (G.pts.length > 2) f.push({ type: 'Feature', properties: { k: 'a' }, geometry: { type: 'Polygon', coordinates: [G.pts.concat([G.pts[0]])] } });
            if (G.pts.length > 1) f.push({ type: 'Feature', properties: { k: 'l' }, geometry: { type: 'LineString', coordinates: G.pts } });
            G.pts.forEach(p => f.push({ type: 'Feature', properties: { k: 'p', c: '#14241A', r: 5, n: '' }, geometry: { type: 'Point', coordinates: p } }));
        }
        if (!f.length) return;
        map.addSource('sp-geo', { type: 'geojson', data: { type: 'FeatureCollection', features: f } });
        map.addLayer({ id: 'sp-fill', type: 'fill', source: 'sp-geo', filter: ['==', ['get', 'k'], 'a'], paint: { 'fill-color': '#2F7D3E', 'fill-opacity': G.layer ? 0.04 : 0.12 } });
        map.addLayer({ id: 'sp-line', type: 'line', source: 'sp-geo', filter: ['!=', ['get', 'k'], 'p'], paint: { 'line-color': '#14532D', 'line-width': 2.5 } });
        map.addLayer({ id: 'sp-dot', type: 'circle', source: 'sp-geo', filter: ['==', ['get', 'k'], 'p'], paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'c'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
        map.addLayer({ id: 'sp-name', type: 'symbol', source: 'sp-geo', filter: ['all', ['==', ['get', 'k'], 'p'], ['!=', ['get', 'n'], '']], layout: { 'text-field': ['get', 'n'], 'text-size': 12, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 0.8], 'text-anchor': 'top' }, paint: { 'text-color': '#14241A', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    };
    const NAMES = { 10: ['Trees', '#006400'], 20: ['Bush', '#FFBB22'], 30: ['Grass', '#D9D93B'], 40: ['Crops', '#F096FF'], 50: ['Buildings and roads', '#FA0000'], 60: ['Bare ground', '#B4B4B4'], 70: ['Snow and ice', '#DDDDDD'], 80: ['Water', '#0064C8'], 90: ['Wetland', '#0096A0'], 95: ['Mangroves', '#00CF75'], 100: ['Moss', '#FAE6A0'] };
    const look = async (zoom) => {
        const c = G.spot, k = G.km, my = G.tok2 = (G.tok2 || 0) + 1, ok = () => my === G.tok2 && G.on === 'circle';
        const dy = k / 110.57, dx = k / (111.32 * Math.cos(c[1] * Math.PI / 180)), b = [c[0] - dx, c[1] - dy, c[0] + dx, c[1] + dy];
        const fires = map.getSource('fires-source'), ff = fires && fires._data && fires._data.features;
        G.got = { towns: window.Gazetteer.within(b).filter(t => km(c, [t.lon, t.lat]) <= k).sort((x, y) => y.pop - x.pop), fires: ff && ff.length ? ff.filter(f => km(c, f.geometry.coordinates) <= k).length : null };
        drawTool(); render(); if (zoom) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 800, essential: true });
        const g = G.got, done = () => { if (ok() && G.got === g) { drawTool(); render(); } };
        fetch('https://api.open-meteo.com/v1/elevation?latitude=' + c[1].toFixed(4) + '&longitude=' + c[0].toFixed(4), { signal: AbortSignal.timeout(15000) }).then(r => r.json()).then(j => { g.high = j.elevation[0]; }).catch(() => { g.high = null; }).then(done);
        window.Explain.landUse(b).then(u => { const n = {}; let t = 0; for (let y = 0; y < 90; y++) for (let x = 0; x < 90; x++) { const p = [b[0] + (x + 0.5) / 90 * 2 * dx, b[1] + (y + 0.5) / 90 * 2 * dy]; if (Math.hypot(x - 44.5, y - 44.5) > 45) continue; const v = u.at(p[0], p[1]); if (v) { n[v] = (n[v] || 0) + 1; t++; } } if (t < 100) throw new Error('empty'); g.use = Object.keys(n).map(q => ({ q: +q, p: 100 * n[q] / t })).sort((x, y) => y.p - x.p); }).catch(() => { g.use = null; }).then(done);
        // the street map is only asked for circles it can answer whole
        if (k <= 10) window.OSMInfra.read({ center: c, span: Math.max(dx, dy) }).then(x => { if (!x || !x.ok) throw new Error('no'); const f = {}; KIND.forEach(q => { f[q[0]] = (x.facilities[q[0]] || []).filter(p => km(c, [p.lon, p.lat]) <= k); }); g.osm = { f, cut: Object.values(x.facilities).reduce((a, l) => a + l.length, 0) + (x.protected || []).length >= 580 }; }).catch(() => { g.osm = null; }).then(done); else g.osm = { big: 1 };
    };
    const circleHtml = () => {
        let h = '<p class="sp-n">Tap anywhere on the map. You will see what lies inside the circle.</p><div class="sp-seg">' + [1, 5, 10, 25].map(k => '<button type="button" data-gk="' + k + '" class="' + (G.km === k ? 'on' : '') + '">' + k + ' km</button>').join('') + '</div>';
        const g = G.got; if (!G.spot || !g) return h;
        const n = window.Gazetteer.nearest(G.spot[1], G.spot[0], 100);
        h += '<h3 class="sp-s">Within ' + G.km + ' km of this spot' + (n ? ' <small>near ' + esc(n.name) + '</small>' : '') + '</h3>';
        if (g.use) h += '<div class="sp-mix">' + g.use.map(u => '<i style="width:' + u.p + '%;background:' + (NAMES[u.q] || ['', '#999'])[1] + '"></i>').join('') + '</div><ul class="xp-key">' + g.use.filter(u => u.p >= 1).slice(0, 6).map(u => '<li><i style="background:' + (NAMES[u.q] || ['', '#999'])[1] + '"></i>' + (NAMES[u.q] || ['Other'])[0] + ' ' + Math.round(u.p) + '%</li>').join('') + '</ul>';
        else h += g.use === null ? '<p class="xp-small">The land map did not answer.</p>' : spin('Reading the land map…');
        const row = (b, s) => '<li><b>' + b + '</b>' + (s ? '<span>' + s + '</span>' : '') + '</li>';
        h += '<ul class="xp-hit">' + (g.high != null ? row('Height: ' + num(g.high) + ' m above the sea', g.high < 10 ? 'That is low. High tides, storm surges and rising seas matter here.' : '') : '') +
            (g.osm && g.osm.f ? KIND.map(q => '<li><b style="--k:' + q[2] + '">' + q[1] + ': ' + g.osm.f[q[0]].length + (g.osm.cut ? ' or more' : '') + '</b></li>').join('') : '') +
            row(g.towns.length ? 'Listed towns: ' + g.towns.length : 'No listed town', g.towns.length ? esc(g.towns.slice(0, 6).map(t => t.name).join(', ')) + (g.towns.length > 6 ? ' and more' : '') : 'Small villages and camps are missing from the list.') +
            (g.fires != null ? row('Heat marks from fires, latest passes: ' + num(g.fires)) : '') + '</ul>';
        if (g.osm === undefined) h += spin('Looking for hospitals and schools…'); else if (!g.osm) h += '<p class="xp-small">The street map did not answer, so hospitals and schools are not shown.</p>'; else if (g.osm.big) h += '<p class="xp-small">Hospitals and schools are counted for circles up to 10 km.</p>';
        const t = g.use && g.use.find(u => u.q === 50), w = g.use && g.use.filter(u => u.q === 10 || u.q === 90).reduce((a, u) => a + u.p, 0);
        if (g.use) h += '<p>' + (t && t.p >= 50 ? '<b>More than half of this circle is roofs and roads.</b> Heavy rain cannot soak in, and summer heat stays.' : w >= 50 ? '<b>More than half is trees or wetland.</b> That is what cools the air, holds back water and houses the animals around here.' : 'The mix of hard ground and green decides how hot it gets and where rain goes.') + '</p>';
        return h + '<p class="xp-small">The circle is yours, not a danger zone. Sources: ESA WorldCover 2021, OpenStreetMap volunteers, GeoNames, NASA FIRMS, Copernicus height model through Open-Meteo.</p>';
    };
    const areaOf = (p) => { let s = 0; const R = 6371.0088, r = Math.PI / 180; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += (b[0] - a[0]) * r * (2 + Math.sin(a[1] * r) + Math.sin(b[1] * r)); } return Math.abs(s * R * R / 2); };
    const measureHtml = () => {
        let d = 0; for (let i = 1; i < G.pts.length; i++) d += km(G.pts[i - 1], G.pts[i]); const a = G.pts.length > 2 ? areaOf(G.pts) : 0;
        const len = d < 1 ? num(d * 1000) + ' m' : (d < 100 ? Math.round(d * 10) / 10 : num(d)) + ' km', ar = a < 1 ? (a * 100 < 10 ? Math.round(a * 1000) / 10 : num(a * 100)) + ' hectares' : (a < 100 ? Math.round(a * 10) / 10 : num(a)) + ' km²';
        return '<p class="sp-n">Tap points on the map. Two points give a distance. Three or more also give an area.</p>' + (G.pts.length > 1 ? '<p class="xp-gist">' + len + (a ? '<br>' + ar + ' inside' : '') + '</p>' + (a ? '<p class="xp-small">About ' + num(a * 100 / 0.714) + ' football pitches.' + (d > 1 ? ' Walking the line you drew takes about ' + (d / 5 < 1 ? Math.round(d * 12) + ' minutes' : Math.round(d / 5 * 10) / 10 + ' hours') + '.' : '') + '</p>' : '') : '') +
            (G.pts.length ? '<div class="sp-two"><button type="button" data-g="undo">Undo</button><button type="button" data-g="clear">Start again</button></div>' : '');
    };
    const toolsHtml = () => {
        const tool = (id, t, q, i, body) => '<div class="sp-tool ' + (G.on === id ? 'on' : '') + '"><button type="button" data-go="' + id + '" aria-expanded="' + (G.on === id) + '"><i>' + ico(i) + '</i><span><b>' + t + '</b><small>' + q + '</small></span><em>' + (G.on === id ? '×' : '›') + '</em></button>' + (G.on === id ? '<div class="sp-body">' + body() + '</div>' : '') + '</div>';
        return '<h2 class="sp-h">Ask the map yourself</h2>' +
            tool('circle', 'What is inside a circle?', 'Land, hospitals, schools, towns, fires', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="1.5"/>', circleHtml) +
            tool('measure', 'How far? How big?', 'Tap points to measure', '<path d="M4 16L16 4l4 4L8 20z"/><path d="M8 12l2 2M11 9l2 2M14 6l2 2"/>', measureHtml) +
            '<h3 class="sp-s">Lay evidence over the map</h3>' + (at ? LAYERS.filter(L => !L.if || L.if()).map(L => { const on = G.layer === L.id; return '<div class="sp-tool ' + (on ? 'on' : '') + '"><button type="button" data-gl="' + L.id + '" aria-pressed="' + on + '"><i>' + ico(L.i) + '</i><span><b>' + L.t + '</b><small>' + L.q + '</small></span><em class="sw"></em></button>' + (on ? '<div class="sp-body">' + (G.busy ? spin('The picture is on its way…') : G.fail ? '<div class="xp-pic bad">This source did not answer.</div>' : '') + '<p class="sp-n">' + L.say + '</p>' + (L.key ? '<ul class="xp-key">' + L.key.map(k => '<li><i style="background:' + k[0] + '"></i>' + k[1] + '</li>').join('') + '</ul>' : '') + (L.noOp ? '' : '<label class="sp-op">See through<input type="range" min="15" max="100" value="' + Math.round(G.op * 100) + '" data-gop></label>') + '<p class="xp-small">Made from: ' + esc(L.src()) + '</p></div>' : '') + '</div>'; }).join('') : '<p>Pick a place first.</p>');
    };
    const toolsClick = (e) => {
        const q = (a) => { const b = e.target.closest('[data-' + a + ']'); return b ? b.getAttribute('data-' + a) : null; }; let v;
        if ((v = q('go'))) { G.on = G.on === v ? null : v; G.pts = []; if (G.on === 'circle' && at && !G.spot) { G.spot = C(); look(true); } cursor(); drawTool(); render(); }
        else if ((v = q('gk'))) { G.km = +v; if (G.spot) look(true); else render(); }
        else if ((v = q('gl'))) setLayer(v).then(() => { if (tab === 'tools') drawTool(); });
        else if ((v = q('g'))) { if (v === 'undo') G.pts.pop(); else G.pts = []; drawTool(); render(); }
    };
    const cursor = () => { map.getCanvas().style.cursor = tab === 'tools' && G.on ? 'crosshair' : ''; };
    const closeTools = () => { G.tok++; offLayer(); const on = G.on; G.on = null; drawTool(); G.on = on; };

    // ============================================================
    //  The tab itself
    // ============================================================

    const render = () => {
        const b = el('sp-pane'); if (!b) return;
        document.querySelectorAll('#sp-tabs [data-tab]').forEach(x => { const on = x.dataset.tab === tab; x.classList.toggle('on', on); x.setAttribute('aria-selected', String(on)); });
        el('mv-side').dataset.tab = tab; b.hidden = tab === 'story';
        if (tab === 'story') return;
        const y = b.scrollTop, open = Array.from(b.querySelectorAll('details')).map(d => d.open);
        b.innerHTML = tab === 'then' ? thenHtml() : toolsHtml();
        b.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
        b.scrollTop = render.tab === tab ? y : 0; render.tab = tab;
    };
    const go = (t) => {
        if (t === tab) { toggle(true); return; }
        if (tab === 'then') closeThen(); if (tab === 'tools') closeTools();
        const X = window.Explain; if (tab === 'story' && X && X.on()) X.pause();
        tab = t; toggle(true); render(); cursor();
        // on the other tabs the hazard dots step aside for the pictures
        if (X && !(t === 'story' && X.on())) X.dots(t === 'story');
        // a warning's colour over one side of a comparison would read as a change on the ground
        const U = window.Understand, w = U && U.week && U.week();
        if (t !== 'story') { if (w && w.shown) go.shown = w.shown; if (U) U.quiet(); } else if (go.shown) { if (!(X && X.on()) && U.layer) U.layer(go.shown); go.shown = null; }
        document.body.classList.toggle('side-work', t !== 'story');
        if (t === 'story' && X && X.on()) X.resume();
        if (t === 'then') openThen();
        if (t === 'tools') drawTool();
    };
    const toggle = (v) => { const on = typeof v === 'boolean' ? v : !document.body.classList.contains('side-on'); document.body.classList.toggle('side-on', on); const b = el('sp-fold'); if (b) { b.setAttribute('aria-expanded', String(on)); b.querySelector('span').textContent = on ? 'Hide' : 'Open the guide'; } if (map) requestAnimationFrame(() => map.resize()); };
    /** The place or event the panel is about. */
    const about = (f) => {
        const r = f && f.record, p = f && f.place, was = at && kNow();
        at = p ? { lon: p.lon, lat: p.lat, name: p.name } : r && r.centroid ? { lon: r.centroid[0], lat: r.centroid[1], name: (window.Gazetteer.nearest(r.centroid[1], r.centroid[0], 200) || {}).name || 'this spot' } : at;
        if (at && kNow() !== was) { G.spot = null; G.got = null; if (tab === 'then') openThen(); else render(); }
    };

    const build = (card) => {
        const s = document.createElement('aside'); s.id = 'mv-side'; s.dataset.tab = 'story'; s.setAttribute('aria-label', 'EcoLens guide');
        s.innerHTML = '<div id="sp-tabs" role="tablist">' + [['story', 'Story', '<path d="M4 5a3 3 0 0 1 3-2h5v17H7a3 3 0 0 0-3 1zM20 5a3 3 0 0 0-3-2h-5v17h5a3 3 0 0 1 3 1z"/>'], ['then', 'Then & now', '<path d="M12 3v18M8 8l-4 4 4 4M16 8l4 4-4 4"/>'], ['tools', 'Map tools', '<path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>']].map(t => '<button type="button" role="tab" data-tab="' + t[0] + '">' + ico(t[2]) + t[1].replace('&', '&amp;') + '</button>').join('') + '</div><div id="sp-pane" hidden></div>' +
            '<button type="button" id="sp-fold" aria-expanded="true"><i></i><span>Hide</span></button>';
        document.body.appendChild(s); s.insertBefore(card, el('sp-pane'));
        s.addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t && t.closest('#sp-tabs')) go(t.dataset.tab); else if (e.target.closest('#sp-fold')) toggle(); });
        el('sp-pane').addEventListener('click', (e) => (tab === 'then' ? thenClick : toolsClick)(e));
        el('sp-pane').addEventListener('input', (e) => { if (e.target.matches('[data-gop]')) { G.op = +e.target.value / 100; window.EOLayers.setOpacity('sp-tool', G.op); } });
        map = window.ecoMap;
        // while a tool is open a tap belongs to it, not to the map underneath
        const host = map.getCanvasContainer(); let down = null;
        host.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; }, true);
        host.addEventListener('click', (e) => {
            if (tab === 'then') { e.stopPropagation(); return; }
            if (tab !== 'tools' || !G.on) return;
            e.stopPropagation(); if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
            const r = host.getBoundingClientRect(), p = map.unproject([e.clientX - r.left, e.clientY - r.top]).toArray();
            if (G.on === 'circle') { G.spot = p; look(false); } else { G.pts.push(p); drawTool(); render(); }
        }, true);
        render(); toggle(true);
    };

    // ---------- the before/after thumbnail that invites the first swipe ----------
    const thumbs = new Map();
    const thumb = (p) => {
        const k = p.lon + ',' + p.lat, h = thumbs.get(k); if (h !== undefined) return h;
        thumbs.set(k, null);
        window.PlaceChange.decades([p.lon, p.lat]).then(d => {
            const z = 11, n = 2 ** z, x = Math.floor((p.lon + 180) / 360 * n), r = p.lat * Math.PI / 180, y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n);
            const u = (s) => window.PlaceChange.mosaicFast(s.searchid, 'falsecolor').replace('{z}', z).replace('{x}', x).replace('{y}', y);
            thumbs.set(k, { a: u(d.early), b: u(d.late), from: d.early.from, to: d.late.to }); document.dispatchEvent(new CustomEvent('ecolens:explain'));
        }).catch(() => thumbs.set(k, false));
        return null;
    };

    /** Open one evidence layer straight away. */
    const layer = (id) => { if (id === 'then') { go('then'); return; } go('tools'); if (G.layer !== id) setLayer(id); };

    return { layer, build, go, about, toggle, thumb, tab: () => tab, circle: () => { G.on = 'circle'; go('tools'); if (at) { G.spot = C(); look(true); } cursor(); render(); }, state: () => ({ T, G, at }) };
})();

window.SidePanel = SidePanel;
