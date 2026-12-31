/* ============================================================
   EcoLens RadarRead — reads a pair of flood radar pictures the way
   an analyst would, and says in plain words what the swipe shows.

   Measured on Sentinel-1 RTC (VV, gamma0) at 30 m, each point the mean
   of 3 × 3 to calm the speckle, both passes from the same track so the
   satellite looks from the same side:
     water       echo under 0.015 (-18 dB): smooth water sends the
                 signal away from the satellite
     new water   not water before, water after, at least 3 dB darker
                 both in itself and against its own kind of ground (so a
                 change of weather over the whole picture is not counted),
                 not on mapped lakes and rivers (WorldCover, or water in 10%
                 or more of the clear looks since 1984), patches of 6 points up
     usual       the same count between the two passes BEFORE the flood:
                 how much flips to dark when nothing happened
     echo        middle change in dB for trees, open land and towns
   Beside it: temperature, rain, snow and wind at both passes
   (Open-Meteo). The reason given for a change in the echo is the
   likely one, and is worded so.
   ============================================================ */
window.RadarRead = (() => {
    'use strict';
    const WET = 0.015, HOUR = 36e5, DAY = 864e5, CELL = 30, LEAST = 6;
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const iso = (d) => new Date(d).toISOString().slice(0, 10);
    const sum = (a) => a.reduce((x, v) => x + (v || 0), 0);
    const dB = (a, b) => 10 * Math.log10(a / b);
    const middle = (a) => { if (a.length < 200) return null; const s = Float32Array.from(a).sort(); return s[s.length >> 1]; };

    const calm = (v, w, h) => {
        const o = new Float32Array(v.length);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let s = 0, n = 0;
            for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = v[Y * w + X]; if (q > 0) { s += q; n++; } }
            o[y * w + x] = n > 4 ? s / n : NaN;
        }
        return o;
    };
    // the land-cover code as three kinds of ground, and water
    const KIND = (u) => u === 10 || u === 95 ? 1 : u === 50 ? 3 : u === 80 ? 4 : u ? 2 : 0;

    /** Middle change of the echo for each kind of ground, in dB. */
    const shifts = (a, b, kind) => {
        const g = [[], [], [], []];
        for (let i = 0; i < a.length; i++) { if (!(a[i] > 0) || !(b[i] > 0) || kind[i] === 4) continue; const q = dB(a[i], b[i]); g[0].push(q); if (kind[i]) g[kind[i]].push(q); }
        const all = middle(g[0]), or = (x) => { const m = middle(x); return m == null ? all : m; };
        return { all, trees: middle(g[1]), open: middle(g[2]), town: middle(g[3]), by: [all, or(g[1]), or(g[2]), or(g[3]), all] };
    };
    /** Points that turned to water from b to a; specks dropped, patches listed biggest first. */
    const turned = (a, b, kind, sh, w, h) => {
        const flag = new Uint8Array(a.length), out = new Uint8Array(a.length), patches = [];
        for (let i = 0; i < a.length; i++) { if (!(a[i] > 0) || !(b[i] > 0) || kind[i] === 4 || a[i] >= WET || b[i] < WET) continue; const q = dB(a[i], b[i]); if (q <= -3 && q - sh.by[kind[i]] <= -3) flag[i] = 1; }
        for (let i = 0; i < flag.length; i++) {
            if (flag[i] !== 1) continue;
            const got = [i]; flag[i] = 2;
            for (let k = 0; k < got.length; k++) { const p = got[k], x = p % w, y = (p - x) / w; for (let j = -1; j < 2; j++) for (let e = -1; e < 2; e++) { const X = x + e, Y = y + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = Y * w + X; if (flag[q] === 1) { flag[q] = 2; got.push(q); } } }
            if (got.length < LEAST) continue;
            let sx = 0, sy = 0; got.forEach(p => { out[p] = 1; sx += p % w; sy += (p / w) | 0; });
            const mx = sx / got.length, my = sy / got.length;   // mark a point that is really in the patch
            const at = got.reduce((m, p) => { const q = (p % w - mx) ** 2 + (((p / w) | 0) - my) ** 2; return q < m[1] ? [p, q] : m; }, [i, 1e9])[0];
            patches.push({ n: got.length, at });
        }
        patches.sort((p, q) => q.n - p.n);
        return { flag: out, n: sum(patches.map(p => p.n)), patches };
    };

    // hour by hour at the flood, from before the first pass to after the second
    const weather = async (c, from, to) => {
        const old = Date.now() - from > 85 * DAY, end = Math.min(+to + DAY, Date.now() - (old ? 6 * DAY : 0));
        const u = 'https://' + (old ? 'archive-api.open-meteo.com/v1/archive' : 'api.open-meteo.com/v1/forecast') + '?latitude=' + c[1].toFixed(3) + '&longitude=' + c[0].toFixed(3) + '&hourly=temperature_2m,precipitation,snow_depth,wind_speed_10m&start_date=' + iso(from - 3 * DAY) + '&end_date=' + iso(end) + '&timezone=UTC';
        let j; for (let i = 0; ; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); j = await r.json(); break; } catch (e) { if (i) throw e; await new Promise(z => setTimeout(z, 2500)); } }
        const H = j.hourly, t = H.time.map(x => Date.parse(x + 'Z'));
        const at = (d) => { let k = 0; t.forEach((x, i) => { if (x <= +new Date(d)) k = i; }); return { t: H.temperature_2m[k], snow: H.snow_depth[k], wind: H.wind_speed_10m[k], rain3: sum(H.precipitation.slice(Math.max(0, k - 71), k + 1)) }; };
        const a = at(from), b = at(to), days = {};
        t.forEach((x, i) => { const k = iso(x); if (x > +from) days[k] = (days[k] || 0) + (H.precipitation[i] || 0); });
        const top = Object.entries(days).sort((x, y) => y[1] - x[1])[0];
        const kA = t.findIndex(x => x > +to), late = sum(H.precipitation.slice(kA, kA + 24));
        return { before: a, after: b, late, top: top && top[1] >= 10 ? { day: top[0], mm: top[1] } : null, total: sum(H.precipitation.filter((x, i) => t[i] > +from && t[i] <= +to)) };
    };

    /** d: { after, before, earlier, bbox, center }. h: helpers from the story. */
    const measure = async (d, h) => {
        const when = (s) => new Date(s.datetime);
        const wx = weather(d.center, +when(d.before), +when(d.after)).catch(() => null), B0 = d.bbox, wide = [B0[0] - 0.03, B0[1] - 0.02, B0[2] + 0.03, B0[3] + 0.02], useP = h.landUse(wide).catch(() => null), wetP = h.waterMap(wide).catch(() => null);
        const a = await h.open(d.after, d.bbox), [b, e] = await Promise.all([h.open(d.before, d.bbox, a.epsg), d.earlier ? h.open(d.earlier, d.bbox, a.epsg).catch(() => null) : null]);
        const win = [Math.max(a.win[0], b.win[0]), Math.max(a.win[1], b.win[1]), Math.min(a.win[2], b.win[2]), Math.min(a.win[3], b.win[3])];
        const w = Math.round((win[2] - win[0]) / CELL), H = Math.round((win[3] - win[1]) / CELL);
        const read = (x) => window.EOChange.readWindow(x.href, win, CELL, w, H).then(r => calm(r.data, w, H));
        const [va, vb, ve, use, wet] = await Promise.all([read(a), read(b), e ? read(e).catch(() => null) : null, useP, wetP]);
        const corners = [[win[0], win[3]], [win[2], win[3]], [win[2], win[1]], [win[0], win[1]]].map(q => window.EOChange.fromUTM(q[0], q[1], a.zone, a.south)), px = CELL * CELL / 1e6;
        const [A, B, C, D] = corners, ll = (i) => { const u = (i % w + 0.5) / w, v = (((i / w) | 0) + 0.5) / H; return [(A[0] * (1 - u) + B[0] * u) * (1 - v) + (D[0] * (1 - u) + C[0] * u) * v, (A[1] * (1 - u) + B[1] * u) * (1 - v) + (D[1] * (1 - u) + C[1] * u) * v]; };
        const kind = new Uint8Array(w * H);
        if (use || wet) for (let i = 0; i < kind.length; i++) { const q = ll(i); kind[i] = wet && wet.at(q[0], q[1]) >= 10 ? 4 : use ? KIND(use.at(q[0], q[1])) : 0; }

        const sh = shifts(va, vb, kind), now = turned(va, vb, kind, sh, w, H), gone = turned(vb, va, kind, shifts(vb, va, kind), w, H);
        const was = ve ? turned(vb, ve, kind, shifts(vb, ve, kind), w, H) : null;
        let seen = 0, lake = 0, darkB = 0, darkA = 0, calmB = 0, calmA = 0;
        for (let i = 0; i < va.length; i++) { if (!(va[i] > 0) || !(vb[i] > 0)) continue; seen++; if (vb[i] < WET) darkB++; if (va[i] < WET) darkA++; if (kind[i] === 4) { lake++; if (vb[i] < WET) calmB++; if (va[i] < WET) calmA++; } }
        const g = { w, h: H, flag: now.flag, corners, px }, x = await wx;
        const spots = now.patches.slice(0, 40).reduce((l, p) => { const q = ll(p.at); if (l.length < 3 && !l.some(o => Math.hypot((o.q[0] - q[0]) * Math.cos(q[1] * Math.PI / 180), o.q[1] - q[1]) < 0.012)) l.push({ n: p.n, q }); return l; }, []).map(p => { const q = p.q; return { lon: q[0], lat: q[1], km2: p.n * px, use: use ? use.at(q[0], q[1]) : 0, near: h.towns(q, 25).sort((s, t) => s.km - t.km)[0] || null }; }).filter(s => s.km2 >= 0.02);
        const r = { g, gone: { w, h: H, flag: gone.flag, corners, px }, km2: now.n * px, n: now.patches.length, goneKm2: gone.n * px, usualKm2: was ? was.n * px : null, seenKm2: seen * px, wholeKm2: w * H * px,
            shift: sh, lakeKm2: lake * px, lakeCalm: lake ? [calmB / lake, calmA / lake] : null, darkKm2: [darkB * px, darkA * px], spots, wx: x, days: Math.round((when(d.after) - when(d.before)) / DAY), use: use ? h.split(g, use) : null };
        r.snowy = !!(x && x.after.snow > 0.03 && x.after.t > -1);
        const base = Math.max(r.usualKm2 || 0, 0);
        r.verdict = r.km2 >= 1 && r.km2 >= base * 2 ? (r.snowy ? 'maybe' : 'yes') : r.km2 >= 0.5 && r.km2 >= base * 1.5 ? 'maybe' : 'no';
        return r;
    };

    // ============================================================
    //  In words
    // ============================================================
    const GROUND = { 10: 'trees', 20: 'bush', 30: 'grassland', 40: 'farm fields', 50: 'a built-up area', 60: 'bare ground', 90: 'wetland', 95: 'mangrove' };
    const side = (s) => { const dx = (s.lon - s.near.lon) * Math.cos(s.lat * Math.PI / 180), dy = s.lat - s.near.lat, k = Math.round(Math.atan2(dx, dy) / (Math.PI / 4)); return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][(k + 8) % 8]; };
    const place = (s) => !s.near ? 'with no listed town within 25 km' : s.near.km < 1.5 ? 'in or beside ' + esc(s.near.name) : num(s.near.km) + ' km ' + side(s) + ' of ' + esc(s.near.name);
    const strong = (q) => { const f = Math.pow(10, Math.abs(q) / 10); return f >= 1.8 ? 'about ' + (Math.round(f * 2) / 2).toLocaleString('en-US') + (q > 0 ? ' times stronger' : ' times weaker') : 'about ' + (q > 0 ? num((f - 1) * 100) + '% stronger' : num((1 - 1 / f) * 100) + '% weaker'); };
    const deg = (t) => (t < -0.5 ? '−' : '') + Math.abs(Math.round(t)) + ' °C';

    /** Why the whole picture got lighter or darker: [headline, reason]. */
    const light = (x) => {
        const s = x.shift.all, w = x.wx; if (s == null) return null;
        const T = x.shift.trees != null && Math.abs(x.shift.trees) > Math.abs(s) ? [x.shift.trees, 'The echo from the trees'] : [s, 'The echo from the land'], much = T[1] + ' is ' + strong(T[0]) + '. ';
        if (x.verdict === 'yes' && T[0] < 0) return ['The land got darker.', much + 'Part of that is the flood itself: thin water between crops and streets darkens the picture without turning it fully black.'];
        if (Math.abs(s) < 1 && Math.abs(T[0]) < 1.5) return ['The land looks much the same in both.', 'So the two pictures are fair to compare: a new black patch is a real change on the ground.'];
        const b = w && w.before, a = w && w.after, up = T[0] > 0;
        let why = 'We cannot tell why from here. Wetter soil, growing crops or new leaves can all do this.';
        if (a && up && b.t < -2 && a.t > -1) why = 'It was ' + deg(b.t) + ' for the first picture and ' + deg(a.t) + ' for the second. Frozen trees and soil send back a weak echo, and once they thaw the echo jumps. That is the likely reason.';
        else if (a && !up && b.t > -1 && a.t < -2) why = 'It was ' + deg(b.t) + ' for the first picture and ' + deg(a.t) + ' for the second. Frozen trees and soil send back a weaker echo. That is the likely reason.';
        else if (a && !up && x.snowy) why = 'There is thawing snow on the ground (' + deg(a.t) + '). Wet snow soaks up the signal. That is the likely reason.';
        else if (a && up && b.snow > 0.03 && b.t > -1 && a.snow < b.snow) why = 'Wet snow soaked up the signal in the first picture, and some has gone since. That is the likely reason.';
        else if (a && up && a.rain3 > b.rain3 + 5) why = num(a.rain3) + ' mm of rain fell in the three days before the second picture, against ' + num(b.rain3) + ' mm before the first. Wet soil and leaves echo more. That is the likely reason.';
        else if (a && !up && b.rain3 > a.rain3 + 5) why = 'The ground was wetter for the first picture (' + num(b.rain3) + ' mm in three days, against ' + num(a.rain3) + '). Drier ground echoes less. That is the likely reason.';
        return ['The land got ' + (up ? 'lighter' : 'darker') + '. That is not the flood.', much + why];
    };
    const gist = (x) => x.verdict === 'yes' ? 'Yes, the radar sees new water: about ' + x.area(x.km2) + '.' : x.verdict === 'maybe' ? 'Maybe some new water: about ' + x.area(x.km2) + ', but it could be something else.' : 'The radar does not see clear flood water here.';

    const html = (d, x) => {
        const w = x.wx, A = x.area, sky = (q) => q ? ' (' + deg(q.t) + (q.snow > 0.03 ? ', about ' + num(q.snow * 100) + ' cm of snow' : '') + ', ' + num(q.rain3) + ' mm of rain or snow in the 3 days before)' : '';
        const row = (q, h, t, more) => '<li><small>' + q + '</small><b>' + h + '</b><span>' + t + '</span>' + (more || '') + '</li>', L = light(x);
        const usual = x.usualKm2 == null ? '' : ' Between the two passes before the flood, ' + (x.usualKm2 < 0.01 ? 'nothing here turned black' : A(x.usualKm2) + ' turned black') + ' with no flood reported' + (x.verdict === 'yes' ? ', so this is well above normal.' : x.km2 <= x.usualKm2 * 1.5 ? ', so what we see now is no more than normal.' : '.');
        const rows = [
            row('Is there flood water?', { yes: 'Yes: ' + A(x.km2) + ' of new water.', maybe: 'Maybe: ' + A(x.km2) + ' looks like new water.', no: x.km2 < 0.01 ? 'None that we can see.' : 'Not clearly: only ' + A(x.km2) + ' turned black.' }[x.verdict],
                (x.km2 >= 0.01 ? 'That is ground that was not black before and is now, out of ' + num(x.seenKm2) + ' km² we checked.' : 'We checked ' + num(x.seenKm2) + ' km² point by point.') + usual + (x.snowy && x.km2 >= 0.01 ? ' <b>Careful:</b> there is melting snow, and wet snow can look black too.' : ''),
                x.spots.length ? '<div class="rr-spots">' + x.spots.map((s, i) => '<button type="button" data-rr="' + i + '"><i>' + (i + 1) + '</i><span><b>' + A(s.km2) + '</b> ' + place(s) + (GROUND[s.use] ? '. Normally ' + GROUND[s.use] + (s.use === 90 ? ', which fills and empties by itself' : '') : '') + '</span></button>').join('') + '</div>' : ''),
        ];
        if (L) rows.push(row('Why does the picture look different?', L[0], L[1]));
        if (x.lakeKm2 >= 0.5) {
            const [p, q] = x.lakeCalm, icy = w && w.after.t < 0;
            if (x.verdict === 'yes' && q - p >= 0.12) rows.push(row('What about the lakes and rivers?', 'Low, often-wet ground filled up too.', 'Black covers ' + num(p * 100) + ' in every 100 parts of the mapped water before, and ' + num(q * 100) + ' after. We leave this out of the flood count, because water is normal there.'));
            else rows.push(row('What about the lakes and rivers?', Math.abs(q - p) < 0.12 ? 'They look the same in both.' : q < p ? 'Some of them turned grey.' : 'They turned blacker.',
                'Black covers ' + num(p * 100) + ' in every 100 parts of the mapped water before, and ' + num(q * 100) + ' after. ' + (Math.abs(q - p) < 0.12 ? 'Use them as your ruler: any black you see only on the right is new.' : q < p ? 'The water did not go away. ' + (icy ? 'Ice or waves make' : 'Waves make') + ' it rough, and rough water echoes.' : (w && w.before.t < 0 && w.after.t > 0 ? 'Its ice has probably gone. Ice is rough and echoes, open water does not.' : 'The water lies smoother now, so less of it echoes.') + ' It is not extra water.')));
        }
        if (x.goneKm2 >= 0.3) rows.push(row('Did water leave anywhere?', A(x.goneKm2) + ' is no longer black.', 'That ground looked like water on ' + day(d.before.datetime) + ' and does not now. It may have drained, or a field that was smooth is now rough.'));
        if (w && w.top) {
            const gap = Math.round((Date.parse(d.after.date) - Date.parse(w.top.day)) / DAY);
            rows.push(row('Did the satellite come at the right time?', gap < 0 ? 'No: before the heaviest rain.' : gap === 0 ? 'On the day of the heaviest rain.' : gap === 1 ? 'One day after the heaviest rain.' : gap + ' days after the heaviest rain.',
                num(w.top.mm) + ' mm fell on ' + day(w.top.day) + '. ' + (gap < 0 ? 'So this picture cannot show what that rain did.' : gap === 0 ? (w.late >= 5 ? 'Another ' + num(w.late) + ' mm came in the day after the picture. ' : '') + 'Rivers may have kept rising after the picture was taken.' : gap <= 2 ? 'Streams in hills and streets can rise and drain within a day, so the worst may be missing here. Big rivers rise later.' : 'Fast floods had drained by then. Only slow, deep water would still show.')));
        }
        if (w && w.before.rain3 >= 40) rows.push(row('Is the left picture really “before”?', 'Not quite.', num(w.before.rain3) + ' mm of rain fell in the three days before it. The ground may already have been under water, and then it does not count as new.'));
        const so = x.verdict === 'yes' ? 'The flood covered land that is normally dry, and it was still there when the satellite passed. Press a number above to see it up close.' : x.verdict === 'maybe' ? 'There may be standing water, but this alone is not proof. Look at the numbered spots, then check local news.'
            : 'This does <b>not</b> mean there was no flood. It means no wide, open water was left when the satellite passed. Water in streets, under trees, or in narrow valleys hides from radar.';
        return (x.first ? '<p>The first satellite pass, on ' + day(x.first) + ', showed less. This later one shows the most new water, so we use it.</p>' : '') + '<p><b>Left:</b> ' + day(d.before.datetime) + sky(w && w.before) + '.<br><b>Right:</b> ' + day(d.after.datetime) + sky(w && w.after) + '.</p>' +
            '<h4 class="sw-h">What the radar found</h4><ul class="sw-l">' + rows.join('') + '</ul><div class="sw-y"><p><b>So what?</b> ' + so + '</p></div>' +
            '<p class="xp-small">Counted by EcoLens from both pictures, in points 30 m wide.' + (x.seenKm2 < x.wholeKm2 * 0.9 ? ' The satellite only saw ' + num(100 * x.seenKm2 / x.wholeKm2) + '% of this square both times.' : '') + (x.usualKm2 == null ? ' There was no earlier pass to show what is normal here.' : '') + (w ? ' Weather is from a model, not a gauge.' : ' The weather record did not answer.') + '</p>';
    };
    return { measure, html, gist };
})();
