/* ============================================================
   EcoLens Then view — "How it changed", step 2.

   It answers first: one green-ground reading for every summer since
   1984 (PlaceChange), the first ten summers against the last ten, and
   the chart of every year is the timeline. The swipe compares the two
   decades as single pictures (each pixel's median over every clear
   pass), so cloud, Landsat 7 stripes and odd days drop out; a tap on a
   year shows that summer on the left instead. Lasting change, what the
   ground is used for and the storms that passed are one tap away, and
   every number carries its method under "How we know".

   Nothing is interpolated: a year the archive cannot see stays a gap.
   ============================================================ */

const ThenView = (() => {
    'use strict';

    let map = null;
    let ctx = null;
    let token = 0;
    let rec = null;             // EOCatalog.longRecord: single frames and radar
    let series = null;          // PlaceChange.greenSeries, partial while it loads
    let dec = null, decErr = null;
    let mode = 'decades';       // 'decades' | 'year'
    let indicator = 'truecolor';
    let year = null;            // year mode: the year on the left
    let before = null, after = null;   // year mode: { scene } or { fill }
    let yearNote = null;
    let lasting = null, lastingErr = null, lastingBusy = null, lastingOn = false;
    let lc = null, lcErr = null;
    let storms = null;
    let record = null;          // PlaceRecord weather summary: its big days go on the chart
    let bar = null, panel = null;

    const el = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const C = () => window.EOCatalog;
    const P = () => window.PlaceChange;
    const chip = (s) => '<i class="u-st u-st-' + s.toLowerCase().split(' ')[0] + '">' + s + '</i>';
    const PRODUCT = { truecolor: 'truecolor', falsecolor: 'falsecolor', ndvi: 'ndvi', mndwi: 'mndwi', radar: 'vv' };
    const INDICATORS = [
        ['truecolor', 'Photo', 'What a camera would see'],
        ['ndvi', 'Vegetation', 'Plants growing: dark green dense, pale yellow roofs, roads, bare ground and water'],
        ['falsecolor', 'False colour', 'Near infrared shown as red: the brighter the red, the more plants are growing'],
        ['mndwi', 'Water', 'Open water as the shortwave sensor measures it'],
        ['radar', 'Radar', 'Sentinel-1 radar, sees through cloud, 2014 onward'],
    ];
    const word = () => (series && series.season && series.season.word) || (dec && dec.season.word) || 'summer';
    const sceneLabel = (s) => C().fmtDate(s.datetime) + ' · ' + C().prettyPlatform(s.platform) + (s.cloud != null ? ' · ' + s.cloud + '% cloud' : '');
    const frameLabel = (f) => f ? (f.fill ? f.fill.label : sceneLabel(f.scene)) : '';

    // ---------- frames for one year ----------

    const optical = () => rec ? rec.landsat.concat(rec.sentinel2) : [];
    // The middle of the season the place is read in (summer, or the tropics' clear months).
    const targetFor = (y) => {
        const sea = (series && series.season && series.season.months) ? series.season : dec && dec.season;
        if (sea && sea.months) {
            const m = sea.months[Math.floor(sea.months.length / 2)];
            const yy = sea.months[0] > sea.months[sea.months.length - 1] && m >= sea.months[0] ? y - 1 : y;
            return yy + '-' + String(m).padStart(2, '0') + '-01T12:00:00Z';
        }
        const lat = ctx.center[1];
        return lat >= 23.5 ? y + '-07-31T12:00:00Z' : lat <= -23.5 ? y + '-01-31T12:00:00Z' : y + '-07-01T12:00:00Z';
    };

    // A clean frame for year y: Sentinel-2 from 2016 when one is clear (10 m),
    // else Landsat; Landsat 7 after May 2003 only with its passes combined.
    const frameFor = async (y) => {
        const tgt = targetFor(y);
        if (indicator === 'radar') {
            const s = C().nearestScene(rec.sentinel1.filter(x => x.year === y), tgt, { sameSeasonDays: 45, maxCloud: 100 });
            return s ? { scene: s } : null;
        }
        const pool = optical().filter(s => s.year === y && !s.caveat);
        const s2 = pool.filter(s => s.sensor === 'sentinel2');
        const list = s2.length ? s2 : pool;
        const pick = C().nearestScene(list, tgt, { sameSeasonDays: 45, maxCloud: 25 }) || C().nearestScene(list, tgt, { sameSeasonDays: 365, maxCloud: 30 });
        if (pick) return { scene: pick };
        if (optical().some(s => s.year === y && s.caveat)) return { fill: await P().gapFill(ctx.center, y) };
        return null;
    };

    // The right side in year mode: the latest clear frame from the same kind of camera.
    const afterFor = (b) => {
        let list;
        if (indicator === 'radar') list = rec.sentinel1;
        else if (b && b.scene && b.scene.sensor === 'sentinel2') list = rec.sentinel2;
        else list = rec.landsat.filter(s => /landsat-[89]/.test(s.platform));
        const now = new Date().getUTCFullYear();
        const s = C().nearestScene(list, targetFor(now), { sameSeasonDays: 45, maxCloud: indicator === 'radar' ? 100 : 20 })
            || C().nearestScene(list, new Date().toISOString(), { sameSeasonDays: 365, maxCloud: 30 });
        return s ? { scene: s } : null;
    };

    const defaultYear = (span) => {
        const now = new Date().getUTCFullYear();
        const want = indicator === 'radar' ? Math.max(2015, now - 5) : now - (span || 20);
        const has = (y) => indicator === 'radar' ? rec.sentinel1.some(s => s.year === y) : optical().some(s => s.year === y);
        for (let d = 0; d < 40; d++) { if (has(want - d)) return want - d; if (has(want + d) && want + d < now) return want + d; }
        return want;
    };

    let pendingYear = null;    // a year tapped before the picture catalogue arrived
    const setYear = async (y) => {
        if (!ctx) return;
        if (!rec) { pendingYear = y; mode = 'year'; year = y; yearNote = null; renderBar(); renderPanel(); return; }
        pendingYear = null;
        mode = 'year'; year = y; yearNote = null;
        lastingOn = false; clearLasting();
        const my = token;
        let b = null;
        try { b = await frameFor(y); } catch (e) { b = null; }
        if (my !== token) return;
        if (!b) { yearNote = 'The archive has no clear picture of ' + esc(ctx.name) + ' in ' + y + '.'; renderBar(); renderPanel(); return; }
        before = b; after = afterFor(b);
        if (after && before.scene && after.scene.id === before.scene.id) after = null;
        swipe(); renderBar(); renderPanel();
    };

    const setMode = (m) => {
        if (m === 'decades') {
            if (indicator === 'radar') indicator = 'truecolor';
            mode = 'decades';
            if (dec) swipe();
            renderBar(); renderPanel();
        } else if (rec) setYear(year || defaultYear(20));
    };

    const setIndicator = (k) => {
        indicator = k;
        if (k === 'radar') { if (rec) setYear(mode === 'year' && year >= 2015 ? year : defaultYear()); return; }
        if (mode === 'decades') { swipe(); renderBar(); renderPanel(); }
        else if (rec) setYear(year || defaultYear(20));
    };

    // ---------- map drawing ----------

    const firstLabel = () => {
        const ls = (map.getStyle() && map.getStyle().layers) || [];
        const s = ls.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
        return s && s.id;
    };
    const addMain = (id, src, lay) => {
        if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(id)) map.removeSource(id);
        map.addSource(id, src);
        map.addLayer(Object.assign({ source: id }, lay, { id }), firstLabel());
    };
    const dropMain = (id) => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); };

    const drawWindow = () => {
        const w = P().windowFor(ctx.center);
        const src = { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: w.feature.geometry.coordinates[0] } } };
        const lay = { type: 'line', paint: { 'line-color': '#FFFFFF', 'line-width': 2.5, 'line-dasharray': [3, 2], 'line-opacity': 0.95 } };
        addMain('tv-window', src, lay);
        if (window.EOSwipe) window.EOSwipe.overlay('tv-window', src, lay);
    };
    const drawLasting = () => {
        if (!lasting) return;
        const src = { type: 'image', url: lasting.url, coordinates: lasting.coordinates };
        const lay = { type: 'raster', paint: { 'raster-opacity': 0.9, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } };
        addMain('tv-lasting', src, lay);
        if (window.EOSwipe) window.EOSwipe.overlay('tv-lasting', src, lay);
        drawWindow();
    };
    const clearLasting = () => {
        if (!map) return;
        dropMain('tv-lasting');
        if (window.EOSwipe) window.EOSwipe.clearOverlay('tv-lasting');
    };

    const swipe = () => {
        if (!ctx || !window.EOSwipe) return;
        if (mode === 'decades') {
            if (!dec) return;
            const prod = PRODUCT[indicator] === 'vv' ? 'truecolor' : indicator;
            const spec = (d) => ({ tiles: [P().mosaicTiles(d.searchid, prod)], fast: [P().mosaicFast(d.searchid, prod)], maxzoom: 12,
                label: d.label, short: d.from + '–' + d.to, attribution: d.names + ' · USGS via Microsoft Planetary Computer' });
            window.EOSwipe.start({ left: spec(dec.early), right: spec(dec.late) });
        } else {
            if (!before || !after) return;
            const prod = PRODUCT[indicator];
            const spec = (f) => f.fill
                ? { tiles: [P().mosaicTiles(f.fill.searchid, indicator === 'radar' ? 'truecolor' : indicator, 12)], maxzoom: 12, label: f.fill.label, short: String(f.fill.year), attribution: 'Landsat 7 · USGS via Microsoft Planetary Computer' }
                : { scene: f.scene, product: prod, label: sceneLabel(f.scene), short: C().fmtDate(f.scene.datetime) };
            window.EOSwipe.start({ left: spec(before), right: spec(after) });
        }
        drawWindow();
        if (lastingOn && lasting && mode === 'decades') drawLasting();
    };

    // ---------- the chart: one dot per summer, and the timeline ----------

    const chartSvg = (W) => {
        if (!series || !series.years || !series.years.length) {
            return '<div class="tc-wait">' + (series && series.error ? 'The yearly readings could not be computed: ' + esc(series.error) + '.' : 'Measuring green ground in every ' + word() + ' since 1984…') + '</div>';
        }
        W = Math.max(280, Math.round(W));
        const H = 124, padL = 34, padR = 10, padT = 22, padB = 20;
        const y0 = series.firstYear, y1 = series.lastYear, n = y1 - y0 + 1;
        const cw = (W - padL - padR) / n;
        const X = (y) => padL + (y - y0 + 0.5) * cw;
        const vals = series.years.filter(r => r.pct != null).map(r => r.pct);
        const top = Math.max(50, Math.ceil(((vals.length ? Math.max(...vals) : 40) + 4) / 10) * 10);
        const Y = (v) => padT + (1 - v / top) * (H - padT - padB);
        const base = Y(0);
        let s = '<svg class="tc" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Share of green ground in each ' + word() + ' from ' + y0 + ' to ' + y1 + '">';
        for (const g of [0, top / 2, top]) s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + Y(g) + '" y2="' + Y(g) + '" class="tc-grid"/><text x="' + (padL - 5) + '" y="' + (Y(g) + 3.5) + '" class="tc-yl">' + g + '%</text>';
        const band = (sp, cls, side) => {
            if (!sp) return '';
            const xa = X(sp.from) - cw / 2, xb = X(sp.to) + cw / 2;
            return (mode === 'decades' ? '<rect x="' + xa + '" y="' + padT + '" width="' + (xb - xa) + '" height="' + (base - padT) + '" class="tc-band ' + cls + '"/><text x="' + ((xa + xb) / 2) + '" y="' + (padT - 8) + '" class="tc-side ' + cls + '">' + side + '</text>' : '') +
                '<line x1="' + xa + '" x2="' + xb + '" y1="' + Y(sp.median) + '" y2="' + Y(sp.median) + '" class="tc-med ' + cls + '"/>' +
                '<text x="' + (cls === 'l' ? xb + 3 : xa - 3) + '" y="' + (Y(sp.median) + 4) + '" class="tc-medl ' + cls + '" text-anchor="' + (cls === 'l' ? 'start' : 'end') + '">' + Math.round(sp.median) + '%</text>';
        };
        s += band(series.early, 'l', '◂ left of the map') + band(series.late, 'r', 'right of the map ▸');
        // the place's big days, where they fall inside the record
        if (record) {
            const marks = [['hottest', 'Hottest day'], ['wettest', 'Wettest day'], ['windiest', 'Strongest gusts']]
                .map(([k, t]) => record[k] && record[k].date ? { y: +record[k].date.slice(0, 4), t: t + ' since 1940, ' + record[k].date } : null)
                .filter(m => m && m.y >= y0 && m.y <= y1);
            marks.forEach((m) => { s += '<path d="M' + X(m.y) + ' ' + (base + 2) + ' l4 6 h-8 z" class="tc-mark"><title>' + esc(m.t) + '</title></path>'; });
        }
        for (const r of series.years) {
            const x = X(r.year);
            const on = mode === 'year' && year === r.year;
            s += '<g class="tc-y' + (on ? ' on' : '') + '" data-year="' + r.year + '"><rect x="' + (x - cw / 2) + '" y="' + padT + '" width="' + cw + '" height="' + (H - padT) + '" class="tc-hit"/>';
            if (r.pct != null) s += '<circle cx="' + x + '" cy="' + Y(r.pct) + '" r="' + (on ? 6 : 4) + '" class="tc-dot' + (r.striped ? ' st' : '') + '"/>';
            else if (r.state === 'pending') s += '<circle cx="' + x + '" cy="' + (base - 3) + '" r="2" class="tc-pend"/>';
            else s += '<text x="' + x + '" y="' + (base - 2) + '" class="tc-gap">×</text>';
            s += '<title>' + r.year + ': ' + (r.pct != null ? r.pct + '% green' + (r.n ? ', from ' + r.n + ' pass' + (r.n > 1 ? 'es' : '') + ' (' + r.dates.join(', ') + ')' : '') + (r.striped ? ', striped Landsat 7 with its gaps left out' : '') : r.state === 'pending' ? 'still reading' : 'no clear picture') + '</title></g>';
            if (r.year % 5 === 0) s += '<text x="' + x + '" y="' + (H - 4) + '" class="tc-xl">' + r.year + '</text>';
        }
        return s + '</svg>';
    };
    const chartLegend = () => '<div class="tc-legend"><span><i class="d"></i>green ground each ' + word() + '</span><span><i class="m"></i>middle of each ten years</span><span><b>×</b> no clear picture</span>' +
        (record ? '<span><i class="t"></i>this place\'s record days</span>' : '') + '</div>';
    // said above the chart, where the eye starts: the dots are buttons
    const chartTip = () => '<div class="tc-howto"><b>Tap any dot</b> to put that year on the left of the map and compare it with today on the right.</div>';


    // ---------- the legend on the map: what the colours mean, what changed, what to notice ----------
    //
    // Rebuilt whenever the years, the view, the mode or the map move. Every number
    // comes from the readings above (green ground per year, land cover, lasting
    // change); a tip is only given when its number is there.

    let legend = null;
    let legendOpen = null;
    const LEGEND_KEY = 'ecolens-tv-legend';
    const RAMPS = {
        ndvi: 'linear-gradient(90deg,#ffffe5,#f7fcb9,#d9f0a3,#addd8e,#78c679,#41ab5d,#238443,#006837,#004529)',
        mndwi: 'linear-gradient(90deg,#f7fbff,#deebf7,#c6dbef,#9ecae1,#6baed6,#4292c6,#2171b5,#08519c,#08306b)',
        radar: 'linear-gradient(90deg,#000,#444,#888,#ccc,#fff)',
    };
    const yearOf = (f) => f ? (f.fill ? f.fill.year : +String(f.scene.datetime).slice(0, 4)) : null;
    const reading = (y) => { const r = series && series.years ? series.years.find(x => x.year === y && x.pct != null) : null; return r ? r.pct : null; };
    const dayOfYear = (iso) => { const d = new Date(iso); return (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5; };
    // half of single years fall inside this range
    const usualRange = () => {
        const v = series && series.years ? series.years.filter(r => r.pct != null).map(r => r.pct).sort((a, b) => a - b) : [];
        if (v.length < 6) return null;
        return [v[Math.floor(v.length * 0.25)], v[Math.floor(v.length * 0.75)]];
    };
    const lcRow = (test) => lc && lc.rows ? lc.rows.find(test) : null;
    const km2 = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v) + ' km²';

    const keyHtml = () => {
        const sq = '<div class="tl-k"><i class="tl-sq"></i><span>Dashed square: the ' + (series && series.window ? series.window.km : P().windowFor(ctx.center).km) + ' km area the numbers are for</span></div>';
        let rows;
        if (indicator === 'falsecolor') {
            rows = '<div class="tl-photo">' + [['#D7263D', 'growing plants'], ['#7A1F2B', 'dense forest'], ['#8FA3AD', 'roofs, roads'], ['#14202B', 'water'], ['#B79A7A', 'bare earth']]
                .map(([c, t]) => '<span><i style="background:' + c + '"></i>' + t + '</span>').join('') + '</div>' +
                '<div class="tl-note">Plants reflect near-infrared light strongly, so they show red. Near infrared, red and green bands.</div>';
        } else if (indicator === 'truecolor') {
            rows = '<div class="tl-photo">' + [['#4C7A3D', 'plants'], ['#B9B8B1', 'roofs, roads'], ['#1E3443', 'water'], ['#9A7650', 'bare earth']]
                .map(([c, t]) => '<span><i style="background:' + c + '"></i>' + t + '</span>').join('') + '</div>';
        } else {
            const ends = { ndvi: ['roofs, roads, bare ground', 'dense plants'], mndwi: ['dry ground', 'open water'], radar: ['smooth: water, tarmac', 'rough: buildings, trees'] }[indicator];
            rows = '<div class="tl-ramp" style="background:' + RAMPS[indicator] + '"></div><div class="tl-ends"><span>' + ends[0] + '</span><span>' + ends[1] + '</span></div>' +
                (indicator === 'mndwi' ? '<div class="tl-note">Past the middle of the scale is usually water.</div>' : '');
        }
        const last = lastingOn && lasting ? '<div class="tl-k"><i class="sw sw-lost"></i><span>green for good before, not now</span></div><div class="tl-k"><i class="sw sw-gain"></i><span>green now, not before</span></div>' : '';
        return rows + sq + last;
    };

    // what changed between the two sides, in numbers
    const changeRows = () => {
        const out = [];
        let d = null, usual = false;
        const greenView = indicator === 'truecolor' || indicator === 'ndvi' || indicator === 'falsecolor';
        if (!greenView) { /* water and radar: green-ground numbers are not what is on screen */ }
        else if (mode === 'decades' && series && series.early && series.late) {
            const a = series.early.median, b = series.late.median;
            d = b - a;
            out.push('<div class="tl-n"><span>Green ground, middle of ten ' + word() + 's</span><b>' + Math.round(a) + '% → ' + Math.round(b) + '%</b></div>');
        } else if (mode === 'year' && before && after) {
            const ya = yearOf(before), yb = yearOf(after), a = reading(ya), b = reading(yb);
            if (a != null && b != null) {
                d = b - a;
                out.push('<div class="tl-n"><span>Green ground in ' + ya + ' and ' + yb + '</span><b>' + Math.round(a) + '% → ' + Math.round(b) + '%</b></div>');
                const u = usualRange();
                usual = !!u && Math.abs(d) <= u[1] - u[0];
                if (u) out.push('<div class="tl-note">' + (Math.abs(d) <= u[1] - u[0]
                    ? 'Half of single years read between ' + Math.round(u[0]) + '% and ' + Math.round(u[1]) + '% here, so a gap this size can be one wet or dry year.'
                    : 'A bigger gap than between most single years here (half read ' + Math.round(u[0]) + '–' + Math.round(u[1]) + '%).') + '</div>');
            } else if (series && series.years && series.years.length && !series.partial) {
                out.push('<div class="tl-note">No green-ground reading for ' + (a == null ? ya : yb) + ', so no number is given for this pair.</div>');
            }
        }
        if (indicator === 'mndwi') {
            const w = lcRow(r => /water/i.test(r.name));
            if (w) out.push('<div class="tl-n"><span>Open water, ' + lc.from + ' to ' + lc.to + '</span><b>' + w.a + ' → ' + w.b + ' km²</b></div>');
        } else {
            const bu = lcRow(r => r.name === 'Buildings and roads' || /built/i.test(r.name));
            if (bu && Math.abs(bu.d) >= 0.5) out.push('<div class="tl-n"><span>Built-up, ' + lc.from + ' to ' + lc.to + '</span><b>' + km2(bu.d) + '</b></div>');
        }
        if (mode === 'decades' && lasting) out.push('<div class="tl-n"><span>Green lost / gained for good</span><b>' + lasting.lostKm2 + ' / ' + lasting.gainedKm2 + ' km²</b></div>');
        return { html: out.join(''), d, usual };
    };

    // twins (Sentinel-2A/B/C, Landsat 8/9) measure alike; different families do not
    const camFamily = (pl) => /sentinel-?2/i.test(pl) ? 's2' : /landsat-?[89]/i.test(pl) ? 'oli' : /landsat-?[45]/i.test(pl) ? 'tm' : /landsat-?7/i.test(pl) ? 'etm' : String(pl);
    const noticeTips = (d, usual) => {
        const tips = [];
        if (indicator === 'mndwi') tips.push('Follow the edges of rivers, lakes and reservoirs: where blue reaches further on one side, water stood there that day and not on the other.');
        else if (indicator === 'radar') tips.push('New bright spots on dark ground are often new buildings; dark patches that appear can be standing water or cleared land.');
        else if (usual) tips.push('Green reads ' + (d < 0 ? 'lower' : 'higher') + ' on the right, but inside the normal swing between years: look for whole patches that changed, not a general shift in shade.');
        else if (d != null && d <= -3) tips.push('Look inside the dashed square for ' + (indicator === 'ndvi' ? 'pale yellow' : indicator === 'falsecolor' ? 'grey-blue or tan' : 'brown or grey') + ' where it was ' + (indicator === 'ndvi' ? 'dark green' : indicator === 'falsecolor' ? 'red' : 'green') + ': that is where plants went.');
        else if (d != null && d >= 3) tips.push('Look for ' + (indicator === 'ndvi' ? 'dark green' : indicator === 'falsecolor' ? 'red' : 'green') + ' that is new: trees, parks or fields that grew in.');
        else tips.push('Green ground is about the same, so look for smaller changes: new roads, roofs, or cleared patches.');
        const bu = indicator !== 'mndwi' ? lcRow(r => r.name === 'Buildings and roads' || /built/i.test(r.name)) : null;
        if (bu && bu.d >= 0.5 && indicator !== 'radar') tips.push('Watch the edge of town for ' + (indicator === 'ndvi' ? 'pale ground' : indicator === 'falsecolor' ? 'grey-blue roofs and roads' : 'grey roofs and roads') + ' replacing fields: built-up ground grew ' + bu.d + ' km² in ' + lc.from + '–' + lc.to + '.');
        if (mode === 'year' && before && after && before.scene && after.scene) {
            const g = Math.abs(dayOfYear(before.scene.datetime) - dayOfYear(after.scene.datetime));
            const gap = Math.min(g, 365 - g);
            if (gap > 45) tips.push('The two pictures are ' + Math.round(gap / 7) + ' weeks apart in the year (' + esc(C().fmtDate(before.scene.datetime).replace(/ \d{4}$/, '')) + ' and ' + esc(C().fmtDate(after.scene.datetime).replace(/ \d{4}$/, '')) + '). Plants change with the season, so part of the difference is the season.');
            const pa = C().prettyPlatform(before.scene.platform), pb = C().prettyPlatform(after.scene.platform);
            if (camFamily(before.scene.platform) !== camFamily(after.scene.platform) && indicator !== 'radar') tips.push(esc(pa) + ' and ' + esc(pb) + ' see colour a little differently, so a slight shift in shade everywhere is the camera, not the ground.');
        }
        if (mode === 'year' && before && before.fill) tips.push('Only striped Landsat 7 pictures exist for ' + before.fill.year + '; several passes were combined to close the stripes.');
        if (mode === 'decades' && dec && !lasting && indicator !== 'radar') tips.push('<button type="button" class="tl-link" data-last="1">Show lasting change</button> paints where green was lost or gained for good.');
        const v = window.EOSwipe && window.EOSwipe.view ? window.EOSwipe.view() : 'swipe';
        tips.push(v === 'fade' ? 'Slide slowly from one side to the other: what changed appears or melts away while the rest stays put.'
            : 'Press <b>Hold</b> below to flick between the two in place: a change jumps out when the picture switches under your eye.');
        return tips.slice(0, 4);
    };

    const squareInView = () => {
        try {
            const b = P().windowFor(ctx.center).bbox, v = map.getBounds();
            return !(b[2] < v.getWest() || b[0] > v.getEast() || b[3] < v.getSouth() || b[1] > v.getNorth());
        } catch (e) { return true; }
    };

    const renderLegend = () => {
        if (!legend) return;
        if (!ctx) { legend.hidden = true; return; }
        legend.hidden = false;
        if (legendOpen === null) {
            let saved = null; try { saved = localStorage.getItem(LEGEND_KEY); } catch (e) { /* storage blocked */ }
            legendOpen = saved ? saved === 'open' : (window.innerWidth >= 760 && window.innerHeight >= 820);
        }
        legend.classList.toggle('open', legendOpen);
        const sides = mode === 'decades'
            ? (dec ? dec.early.from + '–' + dec.early.to + ' <i>left</i> · ' + dec.late.from + '–' + dec.late.to + ' <i>right</i>' : '')
            : (before && after ? yearOf(before) + ' <i>left</i> · ' + yearOf(after) + ' <i>right</i>' : '');
        const head = '<button type="button" class="tl-head" data-tl="toggle" aria-expanded="' + legendOpen + '"><span class="tl-title">Reading the map</span>' +
            (sides ? '<span class="tl-sides">' + sides + '</span>' : '') + '<span class="tl-caret">' + (legendOpen ? '▾' : '▸') + '</span></button>';
        if (!legendOpen) { legend.innerHTML = head; wireLegend(); return; }
        const ch = changeRows();
        const tips = noticeTips(ch.d, ch.usual);
        legend.innerHTML = head + '<div class="tl-body">' +
            '<div class="tl-sec"><h4>' + esc(indicator === 'falsecolor' ? 'False colour key' : ((INDICATORS.find(i => i[0] === indicator) || [])[1] || 'Photo') + ' colours') + '</h4>' + keyHtml() + '</div>' +
            (ch.html ? '<div class="tl-sec"><h4>Between the two</h4>' + ch.html + '</div>' : '') +
            '<div class="tl-sec"><h4>What to notice</h4><ul>' + tips.map(t => '<li>' + t + '</li>').join('') + '</ul></div>' +
            (squareInView() ? '' : '<div class="tl-off">The dashed square is off screen. <button type="button" class="tl-link" data-tl="square">Back to it</button></div>') +
            '</div>';
        wireLegend();
    };
    const wireLegend = () => {
        const t = legend.querySelector('[data-tl="toggle"]');
        if (t) t.addEventListener('click', () => { legendOpen = !legendOpen; try { localStorage.setItem(LEGEND_KEY, legendOpen ? 'open' : 'closed'); } catch (e) { /* storage blocked */ } renderLegend(); });
        const sq = legend.querySelector('[data-tl="square"]');
        if (sq) sq.addEventListener('click', () => map.easeTo({ center: ctx.center, zoom: Math.max(map.getZoom(), 11.4), duration: 700 }));
        legend.querySelectorAll('[data-last]').forEach(b => b.addEventListener('click', toggleLasting));
    };

    // ---------- the bar ----------

    const build = () => {
        if (bar) return;
        bar = document.createElement('div'); bar.id = 'then-bar'; bar.hidden = true; document.body.appendChild(bar);
        panel = document.createElement('aside'); panel.id = 'then-panel'; panel.hidden = true; document.body.appendChild(panel);
        legend = document.createElement('div'); legend.id = 'tv-legend'; legend.hidden = true; legend.setAttribute('role', 'region'); legend.setAttribute('aria-label', 'Reading the map'); document.body.appendChild(legend);
        // Swipe | Fade | Hold changes the last tip
        document.addEventListener('click', (e) => { if (ctx && e.target.closest && e.target.closest('#eo-compare [data-view]')) setTimeout(renderLegend, 0); });
        let t = null;
        window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (ctx) { renderBar(); renderPanel(); } }, 200); });
        // the swipe's Swipe | Fade | Hold controls sit just above the bar
        if (window.ResizeObserver) new ResizeObserver(() => document.body.style.setProperty('--then-bar-h', bar.offsetHeight + 'px')).observe(bar);
    };

    const lastButton = () => {
        if (mode !== 'decades' || !dec) return '';
        const label = lastingBusy ? 'Comparing the decades…' : lasting ? (lastingOn ? 'Hide lasting change' : 'Show lasting change') : 'Show lasting change';
        return '<button type="button" class="tb-last' + (lastingOn ? ' on' : '') + '" data-last="1"' + (lastingBusy ? ' disabled' : '') + '>' + label + '</button>';
    };

    const renderBar = () => {
        if (!bar || !ctx) return;
        const w = (bar.clientWidth || (window.innerWidth - 40)) - 26;
        bar.innerHTML =
            '<div class="tb-top">' +
                '<div class="tb-mode" role="group" aria-label="Compare">' +
                    '<button type="button" data-mode="decades" class="' + (mode === 'decades' ? 'on' : '') + '"' + (decErr ? ' disabled title="' + esc(decErr) + '"' : '') + '>Then and now</button>' +
                    '<button type="button" data-mode="year" class="' + (mode === 'year' ? 'on' : '') + '"' + (rec ? '' : ' disabled') + '>One year</button>' +
                '</div>' +
                '<div class="tb-ind" role="group" aria-label="What the picture shows">' + INDICATORS.map(i => '<button type="button" data-ind="' + i[0] + '" class="' + (indicator === i[0] ? 'on' : '') + '" title="' + esc(i[2]) + '"' + (i[0] === 'radar' && !rec ? ' disabled' : '') + '>' + i[1] + '</button>').join('') + '</div>' +
                lastButton() +
                '<button type="button" class="tb-close" data-then="close">Close ×</button>' +
            '</div>' +
            (series && series.years && series.years.length ? chartTip() : '') + '<div class="tb-chart">' + chartSvg(w) + '</div>' + (series && series.years && series.years.length ? chartLegend() : '');
        wire(bar);
        renderLegend();
    };

    // ---------- the panel ----------

    const answerHtml = () => {
        const wd = word();
        if (!series) return '<p class="tp-big">Measuring green ground in every ' + wd + ' since 1984…</p>';
        if (series.error) return '<p>The yearly readings could not be computed: ' + esc(series.error) + '. Nothing is shown rather than something guessed.</p>';
        const e = series.early, l = series.late;
        const all = series.years.filter(r => r.state !== 'none').length, done = series.years.filter(r => r.state === 'done' || r.state === 'cloud').length;
        if (!e || !l) {
            return series.partial ? '<p class="tp-big">Measuring green ground in every ' + wd + ' since ' + series.firstYear + '… <span class="u-muted">' + done + ' of ' + all + ' read</span></p>'
                : '<p>Too few clear ' + wd + 's to compare the first ten years with the last ten here.</p>';
        }
        // desert, open water or bare rock: green ground is not the change to watch
        if (e.median < 2 && l.median < 2 && !series.partial) {
            return '<p class="tp-big">Almost none of this square has dense plants in any ' + wd + ' since ' + series.firstYear + '.</p>' +
                '<p class="tp-sub">It is desert, water or bare ground, so green ground is not the change to watch here. Compare the two pictures, or switch to Water to see where water came and went. ' + chip('Observed · computed') + '</p>';
        }
        const d = l.median - e.median;
        const verb = Math.abs(d) < 3 ? 'has stayed about the same' : d < 0 ? 'shrank' : 'grew';
        return '<p class="tp-big">Green ground ' + verb + ': about <b>' + Math.round(e.median) + '%</b> of the square in ' + e.from + '–' + e.to + ', about <b>' + Math.round(l.median) + '%</b> in ' + l.from + '–' + l.to + '.</p>' +
            '<p class="tp-sub">Green ground means plants growing densely, inside the dashed ' + series.window.km + ' km square on the map. Single ' + wd + 's swing between ' + Math.round(series.min) + '% and ' + Math.round(series.max) + '% with the day of the picture and dry spells, so these are the middle values of each ten years. ' +
            [e, l].filter(sp => sp.n < 7).map(sp => 'Only ' + sp.n + ' of the ten years ' + sp.from + '–' + sp.to + ' have a clear picture, so that middle value rests on fewer readings. ').join('') + chip('Observed · computed') +
            (series.partial ? ' <span class="u-muted">Still reading ' + (all - done) + ' years.</span>' : '') + '</p>';
    };

    const readingHint = () => ({
        truecolor: 'Colours are what a camera would see: green for plants, grey and white for roofs and roads, dark blue for water, brown for bare earth.',
        ndvi: 'Dark green is plants growing densely; pale yellow is roofs, roads, bare soil or water.',
        mndwi: 'Blue is open water as the sensor measures it. Where blue spreads, water stands where it did not.',
        radar: 'Radar sees texture, not colour, and works through cloud and at night: smooth water is black, buildings and forest are bright.',
    }[indicator] || '');

    const mapHtml = () => {
        if (mode === 'decades') {
            if (!dec) return decErr ? '<p>The two decades could not be put side by side here: ' + esc(decErr) + '. Pick one year instead.</p>' : '<p class="u-muted">Putting the first ten and the last ten ' + word() + 's together…</p>';
            return '<p>Left of the handle: <b>' + esc(dec.early.label) + '</b>. Right: <b>' + esc(dec.late.label) + '</b>. Each side is one picture made from every clear pass of those ten ' + word() + 's (' + dec.early.passes + ' ' + esc(dec.early.names) + ' passes; ' + dec.late.passes + ' ' + esc(dec.late.names) + '), so cloud and odd days drop out. The same kind of camera, with 30 m pixels, on both sides. Drag the white handle to compare, or pick Fade on the map and slide from one picture to the other; Hold shows only the earlier one while you press. ' + readingHint() + ' ' + chip('Observed') + '</p>';
        }
        if (yearNote) return '<p>' + yearNote + ' Tap another year on the chart.</p>';
        if (!before || !after) return '<p class="u-muted">Finding the clearest picture of ' + (year || '') + '…</p>';
        const sameCam = (before.fill ? 'landsat' : before.scene.sensor) === after.scene.sensor;
        return '<p>Left: <b>' + esc(frameLabel(before)) + '</b>. Right: <b>' + esc(frameLabel(after)) + '</b>. ' + (before.fill ? '' : 'Each side is the whole satellite pass of that day; where the pass did not reach, the gap is filled from the same satellites within 16 days, so a few edges can show a slightly different day. ') + 'Tap another year on the chart to change the left side. ' +
            (before.fill ? 'In ' + year + ' only striped Landsat 7 pictures exist; ' + before.fill.passes + ' of its passes were combined so the stripes close. ' : '') +
            (sameCam ? '' : 'The two pictures come from different cameras, so colours differ a little. ') + readingHint() + ' ' + chip('Observed') + '</p>';
    };

    const lastingHtml = () => {
        if (mode !== 'decades' || !dec) return '';
        let body;
        if (lasting) {
            body = '<p><i class="sw sw-lost"></i><b>' + lasting.lostKm2 + ' km²</b> of the square was green in most ' + word() + 's of ' + dec.early.from + '–' + dec.early.to + ' and is not green now.</p>' +
                '<p><i class="sw sw-gain"></i><b>' + lasting.gainedKm2 + ' km²</b> went the other way.</p>' +
                '<p class="u-muted">' + (lasting.hiddenPct ? lasting.hiddenPct + '% of the square was hidden in one of the two pictures and is not counted. ' : '') + 'Ground that changed only a little is left out, so a dry summer or a mown field does not count.</p>' +
                '<button type="button" class="u-btn-sm" data-last="1">' + (lastingOn ? 'Hide it on the map' : 'Show it on the map') + '</button>';
        } else if (lastingBusy) {
            body = '<p class="u-muted" id="tp-last-prog">Comparing the two decade pictures pixel by pixel' + (lastingBusy.total ? ': ' + lastingBusy.done + ' of ' + lastingBusy.total + ' pieces' : '') + '…</p>';
        } else {
            body = (lastingErr ? '<p class="u-muted">The comparison did not finish: ' + esc(lastingErr) + '.</p>' : '') +
                '<button type="button" class="u-btn-sm" data-last="1">Show where green was lost or gained for good</button><p class="u-muted">Compares the two decade pictures pixel by pixel; about 15 seconds.</p>';
        }
        return '<section class="tp-last"><h3>Where it changed for good</h3>' + body + '</section>';
    };

    const lcHtml = () => {
        if (lcErr) return '';
        if (!lc) return '<section><h3>What covers the ground</h3><p class="u-muted">Reading the yearly land-cover maps…</p></section>';
        const rows = lc.rows.slice().sort((a, b) => Math.abs(b.d) - Math.abs(a.d) || b.b - a.b).slice(0, 4);
        // bare ground and sparse grass trade places from one yearly map to the next in dry country
        const bare = lc.rows.find(r => r.cls === 8), grass = lc.rows.find(r => r.cls === 11);
        const swap = bare && grass && Math.abs(bare.d) >= 2 && Math.abs(grass.d) >= 2 && Math.sign(bare.d) !== Math.sign(grass.d);
        const fmt = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v);
        return '<section><h3>What covers the ground, ' + lc.from + ' and ' + lc.to + '</h3><div class="tp-lc">' +
            rows.map(r => '<div class="tp-lc-r"><span>' + esc(r.name === 'Buildings and roads' ? 'Built-up' : r.name) + '</span><em>' + r.a + ' → ' + r.b + ' km²</em><b class="' + (r.d > 0 ? 'up' : r.d < 0 ? 'dn' : '') + '">' + fmt(r.d) + '</b></div>').join('') + '</div>' +
            (swap ? '<p class="tp-warn">Bare ground and grass and shrubs moved ' + Math.abs(bare.d) + ' and ' + Math.abs(grass.d) + ' km² in opposite directions. In dry country the yearly maps often swap these two classes after a wet or a dry year, so read this as the model, not the ground.</p>' : '') +
            '<p class="u-muted">These maps count whole neighbourhoods as built-up, gardens and street trees included, so built-up and green ground overlap. ' + esc(lc.caveat) + ' ' + chip('Modelled') + '</p></section>';
    };

    const howHtml = () => {
        const li = [];
        if (series && series.method) li.push(series.method);
        if (series && series.gaps && series.gaps.length) li.push('No clear picture in: ' + series.gaps.join(', ') + '. Those years are left blank, never filled in.');
        const st = series && series.years ? series.years.filter(r => r.striped).map(r => r.year) : [];
        if (st.length) li.push('Read from striped Landsat 7 only: ' + st.join(', ') + ' (its stripe gaps are left out of the count).');
        if (dec) li.push('Each decade picture is the per-pixel median of up to 8 of the clearest Landsat passes (cloud under 20%) in those ' + word() + 's; striped Landsat 7 is left out.');
        if (lasting) li.push(lasting.method);
        li.push('Pixel size: Landsat 30 m, Sentinel-2 10 m. A house or a narrow creek is smaller than that.');
        li.push('Landsat 5, 7, 8 and 9 measure slightly differently; a shift of a point or two can be the instrument, not the ground.');
        if (lc) li.push('Land cover: ' + lc.source + '.');
        li.push('Satellites see surfaces: canopy, roofs, water. They do not see people, or why a change happened.');
        const src = series && series.source ? '<div class="tp-res-foot">' + esc(series.source) + (series.computedAt ? ' · computed ' + esc(series.computedAt.slice(0, 16).replace('T', ' ')) + ' UTC' : '') + '</div>' : '';
        return '<details class="tp-how"' + (howOpen ? ' open' : '') + '><summary>How we know</summary><ul class="tp-list">' + li.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' + src + '</details>';
    };
    let howOpen = false;

    const renderPanel = () => {
        if (!panel || !ctx) return;
        const d = panel.querySelector('details.tp-how');
        if (d) howOpen = d.open;
        const pw = (panel.clientWidth || window.innerWidth) - 36;
        panel.innerHTML =
            '<div class="tp-head"><span class="tl-kicker">How it changed</span><h2>' + esc(ctx.name) + (ctx.region ? ', ' + esc(ctx.region) : '') + '</h2></div>' +
            '<section class="tp-answer">' + answerHtml() + '</section>' +
            '<div class="tp-chart">' + (series && series.years && series.years.length ? chartTip() : '') + chartSvg(pw) + (series && series.years && series.years.length ? chartLegend() : '') + '</div>' +
            '<section><h3>On the map</h3>' + mapHtml() + '</section>' +
            lastingHtml() + lcHtml() +
            '<section><h3>Storms that passed</h3>' + stormsHtml() + '</section>' +
            howHtml() +
            '<div class="tl-foot"><button type="button" class="u-btn" data-then="why">Why here? ›</button><button type="button" class="u-btn" data-then="back">‹ What\'s happening</button></div>';
        wire(panel);
        renderLegend();
    };

    let soonT = null;
    const renderSoon = () => { clearTimeout(soonT); soonT = setTimeout(() => { renderBar(); renderPanel(); }, 120); };

    const wire = (host) => {
        host.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
        host.querySelectorAll('[data-ind]').forEach(b => b.addEventListener('click', () => setIndicator(b.dataset.ind)));
        host.querySelectorAll('[data-last]').forEach(b => b.addEventListener('click', toggleLasting));
        host.querySelectorAll('.tc-y').forEach(g => g.addEventListener('click', () => { if (indicator === 'radar' && +g.dataset.year < 2015) indicator = 'truecolor'; setYear(+g.dataset.year); }));
        const cl = host.querySelector('[data-then="close"]'); if (cl) cl.addEventListener('click', close);
        const back = host.querySelector('[data-then="back"]'); if (back) back.addEventListener('click', () => { close(); if (window.Understand) window.Understand.goStep(1); });
        const why = host.querySelector('[data-then="why"]'); if (why) why.addEventListener('click', () => { close(); if (window.Understand) window.Understand.goStep(3); });
    };

    const toggleLasting = async () => {
        if (mode !== 'decades' || !dec) return;
        if (lasting) {
            lastingOn = !lastingOn;
            if (lastingOn) drawLasting(); else clearLasting();
            renderBar(); renderPanel();
            return;
        }
        if (lastingBusy) return;
        lastingBusy = { done: 0, total: 0 }; lastingErr = null;
        renderBar(); renderPanel();
        const c = ctx;
        try {
            const r = await P().lastingChange(c.center, { onProgress: (d, t) => {
                if (ctx !== c) return;
                lastingBusy = { done: d, total: t };
                const p = el('tp-last-prog'); if (p) p.textContent = 'Comparing the two decade pictures pixel by pixel: ' + d + ' of ' + t + ' pieces…';
            } });
            if (ctx !== c) return;
            lasting = r; lastingOn = true;
            if (mode === 'decades') drawLasting();
        } catch (e) { if (ctx === c) lastingErr = e.message; }
        lastingBusy = null;
        if (ctx === c) { renderBar(); renderPanel(); }
    };

    // ---------- storms ----------

    const stormsHtml = () => {
        if (!storms) return '<p class="u-muted">Searching the IBTrACS best-track archive…</p>';
        if (!storms.ok) return '<p>' + chip('Unknown') + ' ' + esc(storms.error) + '. Nothing is listed rather than something remembered.</p>';
        const S = window.StormHistory;
        if (!storms.storms.length) return '<p>' + chip('Observed') + ' No tropical cyclone track in the IBTrACS archive passed within ' + storms.radiusKm + ' km of ' + esc(ctx.name) + ' since 1980.</p>';
        const rows = storms.storms.slice(0, 14).map(s => '<div class="tp-storm"><b>' + esc(s.season) + '</b><span>' + esc(s.name === 'NOT_NAMED' || s.name === 'UNNAMED' ? 'unnamed storm' : s.name.charAt(0) + s.name.slice(1).toLowerCase()) + '</span><em>' + s.closestKm + ' km · ' + (S.kmh(s.windKt) ? S.kmh(s.windKt) + ' km/h, ' + S.category(s.windKt) : 'wind not reported') + ' · ' + esc(C().fmtDate(s.at)) + '</em></div>').join('');
        return '<p>' + chip('Observed · best track') + ' ' + storms.storms.length + ' tropical cyclone tracks passed within ' + storms.radiusKm + ' km of ' + esc(ctx.name) + ' since 1980. Wind is the agency-reported sustained wind at the closest 6-hourly point; a track that passed near is not a record of damage.</p>' +
            '<div class="tp-storms">' + rows + (storms.storms.length > 14 ? '<div class="u-muted">and ' + (storms.storms.length - 14) + ' more</div>' : '') + '</div>' +
            '<div class="tp-res-foot">' + esc(storms.source) + ' · index built ' + esc(storms.built) + ' · <a href="' + esc(storms.url) + '" target="_blank" rel="noopener">NOAA NCEI IBTrACS</a></div>';
    };

    const loadStorms = async (c) => {
        storms = null;
        if (!window.StormHistory) { storms = { ok: false, error: 'storm archive module not loaded' }; return; }
        const r = await window.StormHistory.near({ center: c.center, radiusKm: 100, sinceSeason: 1980 });
        if (ctx !== c) return;
        storms = r;
        renderPanel();
    };

    // ---------- open / close ----------

    /** open(ctx): ctx.span (years back) opens one year that far back instead of the decades. */
    const open = (c) => {
        if (!map || !c || !P()) return;
        build();
        const my = ++token;
        ctx = c; rec = null; series = null; dec = null; decErr = null; before = after = null; year = null; yearNote = null; pendingYear = null;
        lasting = null; lastingErr = null; lastingBusy = null; lastingOn = false; lc = null; lcErr = null; record = null; howOpen = false;
        if (indicator === 'radar') indicator = 'truecolor';
        mode = c.span ? 'year' : 'decades';
        document.body.classList.add('then-open');
        bar.hidden = false; panel.hidden = false;
        renderBar(); renderPanel();
        map.easeTo({ center: c.center, zoom: Math.min(12.6, Math.max(map.getZoom(), 11.4)), pitch: 0, bearing: 0, duration: 900 });
        const live = () => my === token && ctx === c;
        loadStorms(c);
        P().greenSeries(c.center, { onUpdate: (r) => { if (live()) { series = r; renderSoon(); } } })
            .catch(e => { if (live()) { series = { error: e.message, years: [] }; renderSoon(); } });
        P().landCover(c.center).then(r => { if (live()) { lc = r; renderSoon(); } }).catch(e => { if (live()) { lcErr = e.message; renderSoon(); } });
        if (window.PlaceRecord) window.PlaceRecord.weather(c.center).then(r => { if (live() && r && r.ok) { record = r; renderSoon(); } }).catch(() => { /* the chart works without it */ });
        C().longRecord({ center: c.center, fromYear: 1984, maxCloud: 30 }).then(r => {
            if (!live()) return;
            rec = r;
            if (mode === 'year') setYear(pendingYear || defaultYear(c.span)); else renderBar();
        }).catch(e => { if (live() && mode === 'year') { yearNote = 'The picture catalogue could not be reached (' + esc(e.message) + ').'; renderPanel(); } });
        P().decades(c.center).then(d => {
            if (!live()) return;
            dec = d;
            if (mode === 'decades') swipe();
            renderBar(); renderPanel();
        }).catch(e => {
            if (!live()) return;
            decErr = e.message;
            if (mode === 'decades') { mode = 'year'; if (rec) setYear(defaultYear(20)); }
            renderBar(); renderPanel();
        });
    };

    const close = () => {
        if (!ctx) return;
        ctx = null; token++;
        if (window.EOSwipe) window.EOSwipe.stop();
        dropMain('tv-window'); dropMain('tv-lasting');
        if (bar) bar.hidden = true;
        if (panel) panel.hidden = true;
        if (legend) legend.hidden = true;
        document.body.classList.remove('then-open');
    };

    const init = (m) => {
        map = m;
        // the "off screen" line follows the map
        let mt = null;
        map.on('moveend', () => { if (!ctx) return; clearTimeout(mt); mt = setTimeout(renderLegend, 150); });
        console.log('[ThenView] ready');
    };

    return { init, isReady: () => !!map, open, close, isOpen: () => !!ctx, setIndicator, setMode, setYear, state: () => ({ mode, indicator, year, before, after, dec, series, lasting }) };
})();

window.ThenView = ThenView;
