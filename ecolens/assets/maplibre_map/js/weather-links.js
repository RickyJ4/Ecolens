/* ============================================================
   EcoEyes weather links — does the weather here drive what we see?

   Each link pairs a weather record with an effect measured at the same
   place, year by year (or month by month), and says how strong the tie
   is and whether it can be called a cause. A link is called "matches a
   known cause" only when all three hold:

     1. science explains how the weather does it (the mechanism line),
     2. the weather comes first (same season or earlier),
     3. the year-to-year swings move together here with the long-term
        trends taken out, and a shuffle test says chance is unlikely.

   Otherwise: "moves together, cause unclear", "no clear link here" or
   "too few years to tell". Nothing here says "caused"; the numbers
   are the place's own records, the mechanism lines are textbook physics
   and ecology, written as such.

   Inputs (all already read elsewhere, nothing new is fetched):
     weather  PlaceRecord full summary: rainByMonth, tmaxByMonth, snowByMonth
     green    PlaceChange.greenSeries: { years:[{year,pct}], season }
     river    RegionWatch river history: { t:[dates], v:[m³/s] } (GloFAS)
     fires    PlaceRecord.fires (BC perimeters >= 1,000 ha since 2015)
   ============================================================ */

const WeatherLinks = (() => {
    'use strict';

    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ---------- statistics ----------

    const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length;
    const pearson = (xs, ys) => {
        const n = xs.length; if (n < 3) return 0;
        const mx = mean(xs), my = mean(ys);
        let sxy = 0, sxx = 0, syy = 0;
        for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
        return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
    };
    const ranks = (a) => { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]); const r = new Array(a.length); idx.forEach(([, i], k) => { r[i] = k; }); return r; };
    // the residuals from a straight-line trend over the years: the year-to-year swings
    const detrend = (ys, ts) => {
        const mt = mean(ts), my = mean(ys);
        let st = 0, sty = 0;
        for (let i = 0; i < ys.length; i++) { st += (ts[i] - mt) ** 2; sty += (ts[i] - mt) * (ys[i] - my); }
        const b = st ? sty / st : 0;
        return ys.map((y, i) => y - my - b * (ts[i] - mt));
    };
    // a seeded shuffle test: how often does shuffling the years give a tie this strong?
    const shuffleP = (xs, ys, r, n = 2000) => {
        let seed = 12345, hits = 0;
        const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        const y = ys.slice();
        for (let k = 0; k < n; k++) {
            for (let i = y.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = y[i]; y[i] = y[j]; y[j] = t; }
            if (Math.abs(pearson(xs, y)) >= Math.abs(r) - 1e-12) hits++;
        }
        return (hits + 1) / (n + 1);
    };
    /** test(pairs [{t, x, y}], expectSign, opts) → { n, r, rRaw, p, verdict } */
    const test = (pairs, expect, opts = {}) => {
        const n = pairs.length;
        if (n < (opts.minN || 12)) return { n, verdict: 'few' };
        const ts = pairs.map(p => p.t);
        let xs = pairs.map(p => p.x), ys = pairs.map(p => p.y);
        const rRaw = pearson(xs, ys);
        if (opts.detrend !== false) { xs = detrend(xs, ts); ys = detrend(ys, ts); }
        if (opts.rank) { xs = ranks(xs); ys = ranks(ys); }
        const r = pearson(xs, ys);
        const p = shuffleP(xs, ys, r);
        const clear = p < 0.01 && Math.abs(r) >= 0.4;
        const hint = !clear && p < 0.05;
        const verdict = clear ? (Math.sign(r) === expect ? 'agrees' : 'together') : hint ? 'hint' : 'none';
        return { n, r, rRaw, p, verdict };
    };

    const VERDICT = {
        agrees: { chip: 'Matches a known cause', cls: 'agrees' },
        together: { chip: 'Moves together, cause unclear', cls: 'together' },
        hint: { chip: 'A weak hint, could be chance', cls: 'hint' },
        none: { chip: 'No clear link here', cls: 'none' },
        few: { chip: 'Too few years to tell', cls: 'none' },
    };
    const chip = (v) => '<i class="wl-v wl-' + VERDICT[v].cls + '">' + VERDICT[v].chip + '</i>';
    const rWords = (r) => { const a = Math.abs(r); return a >= 0.7 ? 'strongly' : a >= 0.5 ? 'clearly' : a >= 0.3 ? 'loosely' : 'barely'; };
    const pWords = (p) => p < 0.001 ? 'fewer than 1 in 1,000' : p < 0.01 ? 'fewer than 1 in 100' : p < 0.05 ? 'about ' + Math.max(1, Math.round(p * 100)) + ' in 100' : Math.round(p * 100) + ' in 100';
    const statLine = (s, what) => 'Year-to-year swings, long-term trends taken out, by rank (so one odd year cannot sway it): r = ' + s.r.toFixed(2) + ' over ' + s.n + ' ' + what + ' (before taking trends out: ' + s.rRaw.toFixed(2) + '). Shuffling the years gives a tie this strong ' + pWords(s.p) + ' times.';

    // ---------- the season helpers ----------

    // the months of a season in a given year (a season can start the year before)
    const seasonMonths = (sea, year) => {
        // in the tropics the clear season is usually the dry one: the twelve months up to its end
        if (sea.tropics && sea.months && sea.months.length) {
            const out = [];
            for (let k = 11; k >= 0; k--) { let m = sea.months[sea.months.length - 1] - k, y = year; while (m < 1) { m += 12; y--; } out.push([y, m]); }
            return out;
        }
        const ms = sea.months && sea.months.length ? sea.months : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        const wraps = ms[0] > ms[ms.length - 1];
        return ms.map(m => [wraps && m >= ms[0] ? year - 1 : year, m]);
    };
    const seasonSum = (byMonth, sea, year) => {
        let t = 0;
        for (const [y, m] of seasonMonths(sea, year)) { const v = byMonth[y] && byMonth[y][m - 1]; if (v == null) return null; t += v; }
        return t;
    };
    const seasonMean = (byMonth, sea, year) => { const ms = seasonMonths(sea, year); const s = seasonSum(byMonth, sea, year); return s == null ? null : s / ms.length; };

    // ---------- charts ----------

    const scatter = (pts, xl, yl, fx, fy) => {
        const W = 300, H = 140, l = 40, r = 22, t = 18, b = 30;
        const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const X = (v) => l + (v - x0) / ((x1 - x0) || 1) * (W - l - r), Y = (v) => t + (1 - (v - y0) / ((y1 - y0) || 1)) * (H - t - b);
        let s = '<svg class="u-scatter" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(yl) + ' against ' + esc(xl) + ', one dot per year">';
        s += '<line x1="' + l + '" x2="' + (W - r) + '" y1="' + (H - b) + '" y2="' + (H - b) + '" class="us-ax"/><line x1="' + l + '" x2="' + l + '" y1="' + t + '" y2="' + (H - b) + '" class="us-ax"/>';
        s += '<text x="' + (l - 4) + '" y="' + (Y(y1) + 4) + '" class="us-yl">' + fy(y1) + '</text><text x="' + (l - 4) + '" y="' + (Y(y0) + 1) + '" class="us-yl">' + fy(y0) + '</text>';
        s += '<text x="' + l + '" y="' + (H - 12) + '" class="us-xl" text-anchor="start">' + fx(x0) + '</text><text x="' + (W - r) + '" y="' + (H - 12) + '" class="us-xl" text-anchor="end">' + fx(x1) + '</text>';
        s += '<text x="' + ((l + W - r) / 2) + '" y="' + (H - 2) + '" class="us-xl">' + esc(xl) + ' →</text>';
        s += '<text x="' + l + '" y="9" class="us-xl" text-anchor="start">↑ ' + esc(yl) + '</text>';
        pts.forEach(p => { s += '<circle cx="' + X(p.x).toFixed(1) + '" cy="' + Y(p.y).toFixed(1) + '" r="3.8" class="us-d"><title>' + p.t + ': ' + fx(p.x) + ', ' + fy(p.y) + '</title></circle>'; });
        return s + '</svg>';
    };
    // the river's year: rain bars and flow line by calendar month
    const riverYear = (rainM, flowM) => {
        const W = 300, H = 120, l = 8, r = 8, t = 10, b = 22, bw = (W - l - r) / 12;
        const rm = Math.max(...rainM, 1), fm = Math.max(...flowM, 1);
        let s = '<svg class="u-scatter" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Rain and river flow by month">';
        rainM.forEach((v, i) => { const h = (H - t - b) * v / rm; s += '<rect x="' + (l + i * bw + 2).toFixed(1) + '" y="' + (H - b - h).toFixed(1) + '" width="' + (bw - 4).toFixed(1) + '" height="' + h.toFixed(1) + '" fill="#9CC3E6" rx="1.5"><title>' + MONTHS[i] + ': ' + Math.round(v) + ' mm of rain on average</title></rect>'; });
        s += '<path d="' + flowM.map((v, i) => (i ? 'L' : 'M') + (l + i * bw + bw / 2).toFixed(1) + ' ' + (H - b - (H - t - b) * v / fm).toFixed(1)).join(' ') + '" fill="none" stroke="#1F5B34" stroke-width="2.2"/>';
        flowM.forEach((v, i) => { s += '<circle cx="' + (l + i * bw + bw / 2).toFixed(1) + '" cy="' + (H - b - (H - t - b) * v / fm).toFixed(1) + '" r="2.4" fill="#1F5B34"><title>' + MONTHS[i] + ': ' + Math.round(v) + ' m³/s on average</title></circle>'; });
        MONTHS.forEach((m, i) => { s += '<text x="' + (l + i * bw + bw / 2).toFixed(1) + '" y="' + (H - 6) + '" class="us-xl">' + m[0] + '</text>'; });
        return s + '</svg><div class="u-scatter-key"><span><i style="background:#9CC3E6;border-radius:2px"></i>rain, average month</span><span><i style="background:#1F5B34"></i>river flow, average month</span></div>';
    };

    // ---------- the links ----------

    const mm = (v) => Math.round(v) + ' mm', deg = (v) => (Math.round(v * 10) / 10) + ' °C', pc = (v) => Math.round(v) + '%';
    // the five lowest and five highest years of the weather, and the effect in each group
    const ends = (pairs, lowWord, highWord, fy) => {
        if (pairs.length < 12) return '';
        const by = pairs.slice().sort((p, q) => p.x - q.x), lo = by.slice(0, 5), hi = by.slice(-5);
        const avg = (g) => g.reduce((t, p) => t + p.y, 0) / g.length, yrs = (g) => g.map(p => p.t).sort().join(', ');
        return ' In the 5 ' + highWord + ' years (' + yrs(hi) + ') green ground read <b>' + fy(avg(hi)) + '</b> on average; in the 5 ' + lowWord + ' (' + yrs(lo) + '), <b>' + fy(avg(lo)) + '</b>.';
    };

    const greenLinks = (w, g) => {
        const out = [];
        if (!g || !g.years || !w) return out;
        const sea = g.season || {};
        const wd = sea.tropics ? 'year' : (sea.word || 'season');
        const seaWords = sea.tropics ? 'the twelve months to each clear season' : (sea.label || 'the ' + wd);
        const yrs = g.years.filter(r => r.pct != null);
        // rain
        if (w.rainByMonth) {
            const pairs = yrs.map(r => ({ t: r.year, y: r.pct, x: seasonSum(w.rainByMonth, sea, r.year) })).filter(p => p.x != null);
            const s = test(pairs, +1, { minN: 15, rank: true });
            if (s.verdict !== 'few') {
                const body = s.verdict === 'agrees' ? 'Wetter ' + wd + 's are greener here: green ground and the rain over ' + esc(seaWords) + ' rise and fall together, ' + rWords(s.r) + '.'
                    : s.verdict === 'together' ? 'Here green ground reads <b>lower</b> in wetter ' + wd + 's. In wet places rain often comes with cloud and less sun, or floods fields; the record alone cannot say which.'
                    : s.verdict === 'hint' ? (s.rRaw >= 0.6 ? 'The wettest ' + wd + 's stand out green here, but in ordinary ' + wd + 's green does not follow the rain closely, so as a year-to-year rule it could be chance.' : 'Wetter ' + wd + 's lean greener here, but the tie is loose enough to be chance.')
                    : Math.abs(s.rRaw) >= 0.5 ? 'Over the whole record rain and green ground rose or fell together, but with the long-term trends taken out their year-to-year swings do not line up: both may simply have changed over the decades for different reasons.'
                    : 'Green ground here does not follow the rain from year to year. Watering, farming, building or a wet climate where water is never short can set it instead.';
                out.push({ key: 'dry-green', verdict: s.verdict, score: { agrees: 58, together: 44, hint: 30, none: 18 }[s.verdict],
                    title: 'Rain and green ground', html: chip(s.verdict) + ' ' + body + ends(pairs, 'driest', 'wettest', pc),
                    why: 'How it would work: plants need water to make leaves; where water runs short in the growing months, more rain means more green.',
                    chart: scatter(pairs, 'rain over the ' + wd, 'green ground', mm, pc),
                    method: 'Green ground per ' + (sea.word || 'year') + ' (Landsat, as in How it changed) against rain over ' + seaWords + ' (ERA5 reanalysis, Open-Meteo). ' + statLine(s, 'years') });
            }
        }
        // heat
        if (w.tmaxByMonth) {
            const pairs = yrs.map(r => ({ t: r.year, y: r.pct, x: seasonMean(w.tmaxByMonth, sea, r.year) })).filter(p => p.x != null);
            const s = test(pairs, -1, { minN: 15, rank: true });
            if (s.verdict !== 'few') {
                const body = s.verdict === 'agrees' ? 'Hotter ' + wd + 's read less green here: when the afternoons of ' + esc(seaWords) + ' run hot, the ground browns, ' + rWords(s.r) + '.'
                    : s.verdict === 'together' ? 'Here green ground reads <b>higher</b> in hotter ' + wd + 's: where cold or a short season holds plants back, warmth can help them. The record alone cannot prove that.'
                    : s.verdict === 'hint' ? 'Hotter ' + wd + 's lean less green here, but the tie is loose enough to be chance.'
                    : Math.abs(s.rRaw) >= 0.5 ? 'Over the whole record heat and green ground changed together, but with the long-term trends taken out their year-to-year swings do not line up: warming and greening (or browning) may simply have happened over the same decades.'
                    : 'Green ground here does not follow the heat from year to year.';
                out.push({ key: 'link-heat-green', verdict: s.verdict, score: { agrees: 56, together: 42, hint: 28, none: 16 }[s.verdict],
                    title: 'Heat and green ground', html: chip(s.verdict) + ' ' + body + ends(pairs, 'coolest', 'hottest', pc),
                    why: 'How it would work: heat dries the soil and makes plants close their pores to save water, so leaves stop growing and brown.',
                    chart: scatter(pairs, 'average afternoon high', 'green ground', deg, pc),
                    method: 'Green ground per ' + (sea.word || 'year') + ' (Landsat) against the average daily high over ' + seaWords + ' (ERA5 reanalysis, Open-Meteo). ' + statLine(s, 'years') });
            }
        }
        return out;
    };

    const riverLink = (w, river) => {
        if (!w || !w.rainByMonth || !river || !river.t || river.t.length < 3000) return null;
        // monthly mean flow
        const flow = {};
        for (let i = 0; i < river.t.length; i++) {
            const y = +river.t[i].slice(0, 4), m = +river.t[i].slice(5, 7) - 1;
            if (!flow[y]) flow[y] = Array.from({ length: 12 }, () => [0, 0]);
            flow[y][m][0] += river.v[i]; flow[y][m][1]++;
        }
        const series = [];   // [{ t: index, y, m, flow, rain }]
        Object.keys(flow).map(Number).sort().forEach(y => flow[y].forEach(([s, n], m) => { if (n >= 25) series.push({ y, m, flow: s / n }); }));
        if (series.length < 120) return null;
        const rainAt = (y, m) => { while (m < 0) { m += 12; y--; } return w.rainByMonth[y] ? w.rainByMonth[y][m] : null; };
        // anomalies from each calendar month's mean, so the seasons alone do not make the tie
        const clim = (key) => { const c = Array(12).fill(0), n = Array(12).fill(0); series.forEach(p => { if (p[key] != null) { c[p.m] += p[key]; n[p.m]++; } }); return c.map((v, i) => n[i] ? v / n[i] : 0); };
        let best = null;
        for (const lag of [0, 1, 2, 3]) {
            series.forEach(p => { p.rain = rainAt(p.y, p.m - lag); });
            const ok = series.filter(p => p.rain != null);
            const fc = clim('flow'), rc = clim('rain');
            const pairs = ok.map((p, i) => ({ t: i, x: p.rain - rc[p.m], y: p.flow - fc[p.m] }));
            const s = test(pairs, +1, { minN: 100, detrend: false });
            if (!best || s.r > best.s.r) best = { lag, s, n: ok.length };
        }
        series.forEach(p => { p.rain = rainAt(p.y, p.m); });
        const rainM = clim('rain'), flowM = clim('flow');
        const s = best.s;
        const peakRain = rainM.indexOf(Math.max(...rainM)), peakFlow = flowM.indexOf(Math.max(...flowM));
        const shift = (peakFlow - peakRain + 12) % 12;
        const snowFed = shift >= 3;
        const lagWords = best.lag === 0 ? 'the same month' : best.lag === 1 ? 'a month later' : best.lag + ' months later';
        const body = s.verdict === 'agrees' ? 'The river answers the rain: a wetter month than usual brings more water than usual ' + lagWords + '.' +
            (snowFed ? ' Its yearly high comes in ' + MONTHS[peakFlow] + ', ' + shift + ' months after the wettest month (' + MONTHS[peakRain] + '): water stored as snow and in the ground reaches it late.' : shift === 0 ? ' Its yearly high comes in ' + MONTHS[peakFlow] + ', with the wettest month.' : ' Its yearly high comes in ' + MONTHS[peakFlow] + ', ' + (shift === 1 ? 'a month' : shift + ' months') + ' after the wettest month (' + MONTHS[peakRain] + ').')
            : s.verdict === 'hint' ? 'The river follows the local rain only loosely: most of its water comes from further upstream.'
            : 'The river here barely follows the local rain: its water comes from far upstream, from snow and ice, or is held back by dams.';
        return { key: 'link-river', verdict: s.verdict, score: { agrees: 52, together: 30, hint: 26, none: 20 }[s.verdict],
            title: 'Rain and the river', html: chip(s.verdict) + ' ' + body,
            why: 'How it would work: rain that the ground cannot hold runs off into streams; snow waits for the thaw. Big rivers also carry rain that fell far upstream.',
            chart: riverYear(rainM, flowM),
            caveat: 'The river flow is itself modelled (GloFAS), driven by the same ERA5 weather, so part of this tie is built into the model. What it shows well is how fast and how much the river responds.',
            method: 'Monthly river flow (GloFAS v4 reanalysis, Open-Meteo flood API, ' + series[0].y + '–' + series[series.length - 1].y + ') against monthly rain (ERA5) ' + lagWords + ', both as departures from the usual for the month. r = ' + s.r.toFixed(2) + ' over ' + best.n + ' months; shuffling gives a tie this strong ' + pWords(s.p) + ' times.' };
    };

    const fireLink = (w, fires, center) => {
        if (!w || !fires || !fires.ok || !fires.applies || !w.rainByMonth || !w.tmaxByMonth) return null;
        const last = Math.max(...Object.keys(w.tmaxByMonth).map(Number).filter(y => w.tmaxByMonth[y][7] != null));
        const pairs = [];
        for (let y = 2015; y <= last; y++) {
            const ha = fires.list.filter(f => f.year === y).reduce((t, f) => t + (f.hectares || 0), 0);
            const tx = (w.tmaxByMonth[y][6] + w.tmaxByMonth[y][7]) / 2, rn = w.rainByMonth[y] ? w.rainByMonth[y][6] + w.rainByMonth[y][7] : null;
            if (tx == null || rn == null || isNaN(tx)) continue;
            pairs.push({ t: y, x: tx, y: Math.log10(1 + ha), ha, rain: rn });
        }
        if (pairs.length < 6) return null;
        const s = test(pairs, +1, { minN: 10, rank: true, detrend: false });
        const burnt = pairs.filter(p => p.ha > 0).length;
        const body = s.verdict === 'few' ? 'Only ' + pairs.length + ' summers of fire records (from 2015): too few to tell whether hot summers here mean more fire. ' + burnt + ' of them had a fire of 1,000 ha or more within 100 km.'
            : s.verdict === 'agrees' ? 'Hotter July–Augusts here came with more ground burnt within 100 km, ' + rWords(s.r) + '.'
            : s.verdict === 'hint' ? 'Hotter summers lean toward more fire here, but with so few years it could be chance.'
            : 'In these years, fire within 100 km did not follow summer heat: where and when fires start (lightning, people) matters as much as the weather.';
        return { key: 'link-fire', verdict: s.verdict, score: { agrees: 54, together: 30, hint: 30, none: 18, few: 16 }[s.verdict],
            title: 'Summer heat and wildfire', html: chip(s.verdict) + ' ' + body,
            why: 'How it would work: hot, dry weeks dry out grass, needles and wood, so a spark from lightning or people grows into a large fire.',
            chart: scatter(pairs.map(p => ({ t: p.t, x: p.x, y: p.ha })), 'average July–August high', 'ha burnt within 100 km', deg, (v) => Math.round(v).toLocaleString('en-CA') + ' ha'),
            method: 'Area burnt per year by fires of 1,000 ha or more within 100 km (BC Wildfire Service perimeters, ' + pairs[0].t + '–' + pairs[pairs.length - 1].t + ') against the average July–August daily high (ERA5). Rank correlation' + (s.r != null ? ' ' + s.r.toFixed(2) + ' over ' + s.n + ' years' : '') + '.' };
    };

    /** compute({ weather, green, river, fires, center }) → links, strongest first */
    const compute = ({ weather, green, river, fires, center }) => {
        const out = [];
        try { out.push(...greenLinks(weather, green)); } catch (e) { console.warn('[WeatherLinks] green', e); }
        try { const r = riverLink(weather, river); if (r) out.push(r); } catch (e) { console.warn('[WeatherLinks] river', e); }
        try { const f = fireLink(weather, fires, center); if (f) out.push(f); } catch (e) { console.warn('[WeatherLinks] fire', e); }
        return out.sort((a, b) => b.score - a.score);
    };

    const HOW = 'A link is called <b>a known cause</b> only when three things hold: science explains how the weather does it, the weather comes first, and here the year-to-year swings move together with the long-term trends taken out (warming and greening both rise over time, which alone would look like a link), more strongly than shuffled years manage 99 times in 100. Moving together without a known way to cause it is said as just that.';

    return { compute, test, HOW, VERDICT };
})();

window.WeatherLinks = WeatherLinks;
