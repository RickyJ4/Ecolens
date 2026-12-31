/* ============================================================
   EcoLens ChangeInsight — what a change map means, worked out for the
   place and the two years on screen. Nothing here is a stored text for
   a town: change the years and the answer is worked out again.

     Where        spots that lost or gained green are joined into patches;
                  the biggest are numbered and named by the nearest town
     Solid or     the share of the change that sits in patches of 5 ha or
     scattered    more. A building site or a felled wood is one solid
                  block; a dry summer is thousands of small spots
     On what      the ground under the change (ESA WorldCover 2021)
     Likely cause a rule over the three above and the weather, worded as
                  likely, with the reason given
     Odd year?    both summers ranked among every summer since 1984
     Which year   one patch read in every summer, and the year that splits
                  its record best into before and after
   ============================================================ */
window.ChangeInsight = (() => {
    'use strict';
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const area = (k) => k >= 0.995 ? (k < 10 ? (Math.round(k * 10) / 10).toFixed(1) : num(k)) + ' km²' : num(k * 100) + (Math.round(k * 100) === 1 ? ' hectare' : ' hectares');
    const sum = (a) => a.reduce((x, v) => x + v, 0), mean = (a) => sum(a) / a.length;
    const KIND = (u) => u === 50 ? 'town' : u === 40 ? 'farm' : u === 10 || u === 95 ? 'wood' : u === 20 || u === 30 || u === 100 ? 'grass' : u === 90 ? 'marsh' : u === 80 ? 'water' : u === 60 || u === 70 ? 'bare' : null;
    const ON = { town: 'built-up streets', farm: 'farm fields', wood: 'woodland', grass: 'grass and bush', marsh: 'wetland', water: 'water', bare: 'bare ground' };
    const SOLID = 0.05;   // km²: 5 hectares, about seven football pitches

    /** Joined patches of one mark (64 lost, 128 gained), and the ground under them. */
    const patches = (g, bit, at) => {
        const { code, W, H } = g, seen = new Uint8Array(code.length), list = [], on = {}; let all = 0, solid = 0;
        for (let i = 0; i < code.length; i++) {
            if (!(code[i] & bit) || seen[i]) continue;
            const got = [i]; seen[i] = 1;
            for (let k = 0; k < got.length; k++) { const p = got[k], x = p % W; for (const q of [x ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) if (q >= 0 && q < code.length && !seen[q] && code[q] & bit) { seen[q] = 1; got.push(q); } }
            const km2 = got.length * g.px, use = {}, step = Math.max(1, Math.floor(got.length / 60));
            all += km2; if (km2 >= SOLID) solid += km2;
            if (at) for (let k = 0; k < got.length; k += step) { const u = KIND(at(...g.ll(got[k]))); if (u) use[u] = (use[u] || 0) + 1; }
            const n = sum(Object.values(use)); Object.keys(use).forEach(u => { on[u] = (on[u] || 0) + km2 * use[u] / n; });
            if (km2 >= 0.02) {
                const mx = mean(got.map(p => p % W)), my = mean(got.map(p => (p / W) | 0));
                const mid = got.reduce((m, p) => { const d = (p % W - mx) ** 2 + (((p / W) | 0) - my) ** 2; return d < m[1] ? [p, d] : m; }, [i, 1e12])[0];
                const to = {}; got.forEach(p => { const v = bit === 64 ? code[p] & 7 : code[p] >> 3 & 7; to[v] = (to[v] || 0) + 1; });
                list.push({ km2, i: mid, use: Object.keys(use).sort((a, b) => use[b] - use[a])[0] || null, to: +Object.keys(to).sort((a, b) => to[b] - to[a])[0], bit });
            }
        }
        list.sort((a, b) => b.km2 - a.km2);
        const known = sum(Object.values(on)); Object.keys(on).forEach(u => { on[u] /= known || 1; });
        return { km2: all, solid: all ? solid / all : 0, on, list, n: list.length };
    };
    const far = (a, b) => { const x = (a.lon - b.lon) * 111.32 * Math.cos(a.lat * Math.PI / 180), y = (a.lat - b.lat) * 110.57; return Math.sqrt(x * x + y * y); };
    const way = (a, b) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][(Math.round(Math.atan2((a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180), a.lat - b.lat) / (Math.PI / 4)) + 8) % 8];

    /** r: changeBetween's answer. at: ground cover by lon/lat, or null. */
    const analyse = (r, at, name, center) => {
        const lost = patches(r.grid, 64, at), gained = patches(r.grid, 128, at), spots = [];
        for (const p of lost.list.slice(0, 12).concat(gained.list.slice(0, 12)).sort((a, b) => b.km2 - a.km2)) {
            const q = r.grid.ll(p.i), s = Object.assign({ lon: q[0], lat: q[1] }, p);
            if (spots.length < 4 && !spots.some(o => far(o, s) < 0.8)) {
                // the nearest name on the list; the place itself when nothing is nearer
                const own = { name, lon: center[0], lat: center[1] }, t = (window.Gazetteer ? window.Gazetteer.within([s.lon - 0.12, s.lat - 0.08, s.lon + 0.12, s.lat + 0.08]) : []).concat(own).map(z => ({ name: z.name, lon: z.lon, lat: z.lat, km: far(s, z) })).sort((a, b) => a.km - b.km)[0];
                s.where = t.km < 1 ? 'in ' + t.name : (t.km < 9.5 ? (Math.round(t.km * 2) / 2) : Math.round(t.km)) + ' km ' + way(s, t) + ' of ' + t.name + (t === own || t.name === name ? ' centre' : '');
                spots.push(s);
            }
        }
        // What water turned into, and what turned into water. The green count is taken over land
        // only, so a lake that dries to bare ground moves neither "lost" nor "gained".
        const waterTo = { 1: 0, 2: 0, 3: 0 }, waterFrom = { 1: 0, 2: 0, 3: 0 }, G = r.grid;
        for (let i = 0; i < G.code.length; i++) { const p = G.code[i] >> 3 & 7, q = G.code[i] & 7; if (p === 4 && q && q !== 4) waterTo[q] += G.px; else if (q === 4 && p && p !== 4) waterFrom[p] += G.px; }
        return { lost, gained, spots, water: r.now[4] - r.was[4], waterTo, waterFrom };
    };

    /** The likely story: { head, why, so }. x: analyse; c: { yr, A, B, a, b, wet (-1 0 1 or null), verdict, heat } */
    const cause = (x, r, c) => {
        const big = Math.max(x.lost.km2, x.gained.km2), loss = x.lost.km2 >= x.gained.km2 * 1.6, gain = x.gained.km2 >= x.lost.km2 * 1.6;
        const m = loss || (!gain && x.lost.km2 >= x.gained.km2) ? x.lost : x.gained, on = (k) => m.on[k] || 0, pc = (v) => Math.round(v * 100), top = Object.keys(m.on).sort((a, b) => m.on[b] - m.on[a])[0];
        const how = m.solid >= 0.5 ? 'Most of it sits in solid blocks' : m.solid < 0.2 ? 'It is scattered in small spots' : 'Some of it is solid blocks, some is small spots', ground = top ? ' ' + pc(m.on[top]) + '% of it is on ' + ON[top] + '.' : '', hard = m === x.lost && r.lost ? r.to[3] / r.lost : 0;
        const cool = c.heat && c.heat.ok && c.heat.diff > 0 ? ' Here, hard ground was ' + c.heat.diff + '°C hotter than thick green on a clear summer day.' : '';
        // Water first when it is the biggest change: at least half a km², a fifth of the water there was (or is), and more than the green that moved.
        const wasW = r.was[4], nowW = r.now[4], dW = nowW - wasW;
        if (Math.abs(dW) >= 0.5 && Math.abs(dW) >= 0.2 * Math.max(wasW, nowW) && Math.abs(dW) >= big) {
            const t = dW < 0 ? x.waterTo : x.waterFrom, tot = t ? sum(Object.values(t)) : 0, k = tot ? Object.keys(t).sort((a, b) => t[b] - t[a])[0] : null, G = { 1: 'thick green plants', 2: 'thin or dry plants', 3: 'ground with no plants' };
            const into = !k ? '' : dW < 0 ? ' Of the ground that stopped being water, ' + pc(t[k] / tot) + '% is now ' + G[k] + '.' : ' Of the new water, ' + pc(t[k] / tot) + '% was ' + G[k] + ' before.';
            const sizes = wasW < 0.005 ? 'There was no open water in ' + c.A + ', and ' + area(nowW) + ' in ' + c.B + '.' : nowW < 0.005 ? 'Open water covered ' + area(wasW) + ' in ' + c.A + ' and none in ' + c.B + '.' : 'Open water covered ' + area(wasW) + ' in ' + c.A + ' and ' + area(nowW) + ' in ' + c.B + '.';
            const why = sizes + into + ' The green count misses this, because it only counts plants on land.';
            if (dW < 0) return { water: true, head: nowW < wasW * 0.5 ? 'Most of the open water is gone.' : 'The open water shrank.', why,
                so: c.yr ? 'Less water in a lake, river or reservoir is less to drink, to farm with and to live in. The pictures cannot say why: dry years, water taken upstream, a dam and land filled in all look the same from space.' : 'Many lakes, rivers and shores fill and empty with the seasons or the tide. To see whether the water is going for good, compare the same month in two different years.' };
            return { water: true, head: wasW < nowW * 0.5 ? 'There is much more open water.' : 'The open water grew.', why,
                so: c.yr ? 'New water can be a reservoir, a flooded pit, a wet year, or a flood caught on the day of the picture. The pictures cannot say which.' : 'Many lakes, rivers and shores fill and empty with the seasons or the tide. Compare the same month in two different years to see whether this lasts.' };
        }
        if (big < 0.4 || big / r.seen < 0.004) return { head: 'Hardly anything clearly changed.', why: 'Only ' + area(big) + ' made a clear jump, out of ' + num(r.seen) + ' km². If the two pictures look different, it is mostly light, haze or the week they were taken.', so: 'No change is a finding too: whatever protects or uses this land kept doing it.' };
        if (c.yr && c.verdict === 'same' && big / r.seen < 0.03) return { head: 'No big shift. Some small patches changed.', why: 'Clear jumps cover ' + area(x.lost.km2 + x.gained.km2) + ' out of ' + num(r.seen) + ' km². ' + how + '.' + ground, so: 'The place as a whole held. But a patch next to your home matters more to you than the average, so check the numbered ones.' };
        if (!c.yr) {
            const what = on('farm') >= 0.4 ? ['The farm fields did most of this.', 'Crops are sown, grow and are cut, so a field can go from bare to thick green in weeks.', 'This is the food calendar seen from space. A year when the green comes late can mean a late or poor harvest.']
                : on('wood') >= 0.4 ? ['The trees did most of this.', 'Trees that drop their leaves look thin in the cold or dry months and thick in the growing months.', 'Bare trees shade less and catch less rain, so streets are lighter, windier and wetter in that part of the year.']
                    : ['Grass, gardens and small plants did most of this.', 'Grass browns when it is dry or cold and greens up again after rain and warmth.', 'Dry grass is the first thing to burn, and the first thing to recover.'];
            return { head: what[0], why: what[1] + ' ' + how + '.' + ground, so: what[2] };
        }
        if (!loss && !gain) return { head: 'Green moved around more than it was won or lost.', why: area(x.lost.km2) + ' lost its green while ' + area(x.gained.km2) + ' turned green. ' + (on('farm') >= 0.4 ? 'Most is on farm fields, where crops change from year to year.' : 'Both happen at once in most places: one lot is cleared while trees grow up on another.') + ground, so: 'The total hides this. A new park across town does not cool the street that lost its trees.' };
        if (on('farm') >= 0.45) return { head: loss ? 'Mostly farm fields between crops.' : 'Mostly farm fields in full growth.', why: how + ', and ' + pc(on('farm')) + '% is on farm fields. Fields go bare after harvest and green when the crop is up, so the week of the picture matters a lot.', so: 'This is probably not nature lost or won. It does show how much of this land is worked for food.' };
        const age = c.b - c.a;
        if (loss) {
            if (on('town') >= 0.45 && m.solid >= 0.4 && age >= 6) return { head: 'It looks like the town grew over green land.', why: how + ', and ' + pc(on('town')) + '% of it is built-up on the 2021 map. Weather does not change land in solid blocks.' + (hard < 0.45 ? ' Much of it still has some plants: gardens and street trees, thinner than what was there before.' : ''), so: 'Homes had to go somewhere, and people live there now. The price is less shade, and rain that runs off instead of soaking in.' + cool };
            if (hard >= 0.45 && m.solid >= 0.35) return { head: on('town') >= 0.3 ? 'It looks like building.' : 'It looks like clearing: building, felling or digging.', why: how + ', and ' + pc(hard) + '% of the lost green has no plants left at all.' + ground + ' Weather does not make solid bare blocks.', so: 'Hard ground sheds rain instead of soaking it up, so streets and streams flood sooner.' + cool };
            if (m.solid < 0.35 && c.wet === -1) return { head: 'It looks more like a dry summer than lost land.', why: how + ', and ' + c.B + ' was drier than ' + c.A + '. Drought browns lawns and verges everywhere at once.', so: 'The green can come back with the rain. But if dry summers keep coming, some trees will not.' };
            if (on('wood') >= 0.4) return { head: 'The woodland got thinner.', why: how + '.' + ground + ' Felling, fire, pests and dry years can all do this. From space we cannot say which.', so: 'Thinner woods hold less carbon, less water on the slope and fewer nesting places.' };
            if (on('town') >= 0.4) return { head: 'The streets lost green, bit by bit.', why: how + '.' + ground + ' That fits lawns, gardens and single trees going, or drying out' + (c.wet === -1 ? ' in a drier summer' : '') + ', more than one big project.', so: 'Nobody decides this loss, so nobody notices it.' + cool };
            return { head: 'Green thinned out, with no single cause we can name.', why: how + '.' + ground + (c.wet === -1 ? ' ' + c.B + ' was also drier.' : ''), so: 'Press a numbered patch and find the year it changed. A sudden drop points to people, a slow slide to climate or age.' };
        }
        if (m.solid < 0.35 && c.wet === 1) return { head: 'It looks more like a wetter summer than new green land.', why: how + ', and ' + c.B + ' was wetter than ' + c.A + '. Rain greens up lawns and verges everywhere at once.', so: 'Do not count this as a win yet. The next dry summer can take it back.' };
        if (on('town') >= 0.4) return { head: 'The streets got greener.', why: how + '.' + ground + (age >= 12 ? ' Over ' + age + ' years, trees planted when houses were new grow a full crown.' : ' Gardens, street trees or more watering can do this.'), so: 'Shade is slow to grow and quick to cut.' + cool };
        if (on('wood') >= 0.4) return { head: 'Trees are filling in.', why: how + '.' + ground + (age >= 12 ? ' ' + age + ' years is enough for cut or burnt land to grow back.' : ''), so: 'Growing trees pull carbon from the air and hold soil on slopes. Young woods still hold far fewer kinds of animals than old ones.' };
        return { head: 'More ground turned green.', why: how + '.' + ground + (c.wet === 1 ? ' ' + c.B + ' was also wetter.' : ''), so: 'Greener is not always better: it can also be weeds, or a crop watered from a shrinking river.' };
    };

    // ---------- are these two ordinary summers? ----------
    const ordinal = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    const summers = (S, a, b, pair) => {
        const l = S.years.filter(y => y.pct != null), of = (y) => l.find(q => q.year === y), A = of(a), B = of(b); if (l.length < 12) return null;
        const rank = (q) => 1 + l.filter(z => z.pct > q.pct).length, n = l.length, mid = (v) => { const s = v.slice().sort((p, q) => p - q); return s[s.length >> 1]; },
            // unusual for its own time: against the summers up to five years either side, so a long decline does not make every early year look odd
            off = (q) => q.pct - mid(l.filter(z => z !== q && Math.abs(z.year - q.year) <= 5).map(z => z.pct).concat(l.filter(z => z !== q && Math.abs(z.year - q.year) <= 5).length ? [] : [q.pct])), spread = Math.max(3, 2.2 * mid(l.map(q => Math.abs(off(q))))), odd = (q) => off(q) > spread ? 'green' : off(q) < -spread ? 'brown' : null;
        const W = 320, H = 92, y0 = l[0].year, y1 = l[n - 1].year, st = W / (y1 - y0 + 1), top = Math.max(...l.map(q => q.pct), 1), h = (v) => Math.max(1.5, v / top * 60);
        const tag = (q) => { const x = Math.max(16, Math.min(W - 16, (q.year - y0 + 0.5) * st)); return '<text class="b" x="' + x + '" y="' + (H - 18 - h(q.pct)) + '" text-anchor="middle">' + q.year + '</text>'; };
        const svg = '<svg class="xp-bars" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Thick green in every summer, ' + y0 + ' to ' + y1 + '">' + l.map(q => '<g><title>' + q.year + ': ' + Math.round(q.pct) + ' in 100</title><rect x="' + (q.year - y0) * st + '" y="0" width="' + st + '" height="' + (H - 14) + '" fill="transparent"/><rect x="' + ((q.year - y0) * st + 0.8) + '" y="' + (H - 14 - h(q.pct)) + '" width="' + (st - 1.6) + '" height="' + h(q.pct) + '" rx="1.5" class="' + (q === A || q === B ? 'top' : '') + '"/></g>').join('') + '<line x1="0" x2="' + W + '" y1="' + (H - 14) + '" y2="' + (H - 14) + '"/>' + (A ? tag(A) : '') + (B && (!A || (B.year - A.year) * st > 34) ? tag(B) : '') + '<text x="0" y="' + (H - 2) + '">' + y0 + '</text><text x="' + W + '" y="' + (H - 2) + '" text-anchor="end">' + y1 + '</text></svg>';
        if (!A || !B) return { head: 'One of these years has no clear reading.', why: 'So we cannot rank it against the others.', svg };
        const oa = odd(A), ob = odd(B), say = (q) => q.year + ' was the ' + ordinal(rank(q)) + ' greenest';
        const head = oa === 'green' && ob !== 'green' ? 'Careful: ' + a + ' was unusually green.' : oa === 'brown' && ob !== 'brown' ? 'Careful: ' + a + ' was unusually brown.' : ob === 'green' && !oa ? b + ' was unusually green.' : ob === 'brown' && !oa ? b + ' was unusually brown.' : oa && oa === ob ? 'Both were unusually ' + oa + '.' : 'Both were ordinary summers.';
        const why = 'Of ' + n + ' summers we can read, ' + say(A) + ' and ' + say(B) + '. ' + (oa === 'green' && ob !== 'green' ? 'It was greener than the summers around it, so part of the loss is just a good year ending.' : oa === 'brown' && ob !== 'brown' ? 'It was browner than the summers around it, so part of the gain is just a bad year ending.' : ob && !oa ? 'It stands out from the summers around it, so part of this change may not last.' : 'Neither stands out from the summers around it, so the comparison is a fair one.') + (pair && Math.sign(B.pct - A.pct) !== Math.sign(pair) && Math.abs(pair) >= 3 ? ' This ranking blends up to three pictures a summer and does not show the same change. One more reason not to trust two single pictures.' : '');
        return { head, why, svg };
    };

    // ---------- the year one patch changed ----------
    /** rows: [{ y, v }] in time order → the split with the biggest step between the averages before and after. */
    const turn = (rows) => {
        let best = null;
        for (let i = 3; i <= rows.length - 3; i++) { const p = mean(rows.slice(0, i).map(q => q.v)), q = mean(rows.slice(i).map(z => z.v)), sc = Math.abs(q - p) * Math.sqrt(i * (rows.length - i)) / rows.length; if (!best || sc > best.sc) best = { sc, i, p, q }; }
        if (!best) return null;
        const res = Math.sqrt(mean(rows.map((z, k) => (z.v - (k < best.i ? best.p : best.q)) ** 2)));
        return Object.assign(best, { last: rows[best.i - 1].y, first: rows[best.i].y, clear: Math.abs(best.q - best.p) >= 0.15 && Math.abs(best.q - best.p) > 1.5 * res });
    };
    const yearHtml = (L, a, b, bit) => {
        if (!L) return '<div class="xp-pic"><span></span>Reading this spot in every summer since 1984. About half a minute…</div>';
        if (L.error || L.length < 8) return '<p>Too few clear readings of this spot came back to find the year.</p>';
        // the step inside the years on screen (six summers either side), and the same way the patch went
        const near = L.filter(q => q.y >= a - 6 && q.y <= b + 6), t0 = turn(near.length >= 8 ? near : L), t = t0 && (bit === 64 ? t0.q < t0.p : t0.q > t0.p) ? t0 : null, W = 300, H = 92, y0 = L[0].y, y1 = L[L.length - 1].y, X = (y) => 6 + (y - y0) / Math.max(1, y1 - y0) * (W - 12), Y = (v) => 72 - Math.max(0, Math.min(0.9, v)) / 0.9 * 62;
        const dots = L.map(q => '<circle cx="' + X(q.y).toFixed(1) + '" cy="' + Y(q.v).toFixed(1) + '" r="3.6" fill="' + (q.v >= 0.5 ? '#238443' : q.v >= 0.25 ? '#8CC27A' : '#8C7B6B') + '" stroke="#fff"><title>' + q.y + ': plant score ' + q.v.toFixed(2) + '</title></circle>').join('');
        const word = (v) => v >= 0.5 ? 'thick green' : v >= 0.25 ? 'thin green' : v >= 0.1 ? 'almost bare' : 'bare or water';
        const down = t && t.q < t.p;
        const text = !t || !t.clear ? '<b>No single year stands out.</b> This spot goes up and down, so the two summers on screen are not proof of a lasting change.' : '<b>It changed between ' + t.last + ' and ' + t.first + '.</b> Before, it was mostly ' + word(t.p) + '. After, ' + (word(t.p) === word(t.q) ? (down ? 'clearly thinner' : 'clearly thicker') : 'mostly ' + word(t.q)) + '. ' + (down ? 'A sudden, lasting drop usually means people changed the land. Look up what was approved here around then.' : 'It has stayed greener since.');
        return '<p>' + text + '</p><svg class="xp-bars" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Plant score of this spot each summer"><line x1="0" x2="' + W + '" y1="' + Y(0.5) + '" y2="' + Y(0.5) + '" stroke-dasharray="3 3"/><line x1="0" x2="' + W + '" y1="72" y2="72"/>' + (t && t.clear ? '<line x1="' + (X(t.last) + X(t.first)) / 2 + '" x2="' + (X(t.last) + X(t.first)) / 2 + '" y1="4" y2="72" style="stroke:#1A2B1F;stroke-width:1.5"/>' : '') + dots + '<text x="0" y="86">' + y0 + '</text><text x="' + W + '" y="86" text-anchor="end">' + y1 + '</text></svg><p class="xp-small">Each dot is one summer. Above the dashed line is thick green. It reads one spot 30 m wide in the middle of the patch.</p>';
    };
    const spotLine = (s) => {
        const g = s.bit === 128, end = { 2: 'thin or dry plants', 3: 'no plants', 4: 'water' }[s.to];
        return '<b>' + area(s.km2) + (g ? ' turned green' : ' lost its green') + '</b> ' + esc(s.where) + '. ' + (g ? 'Was ' : 'Now ') + end + (s.use ? ', on ' + ON[s.use] : '');
    };
    return { analyse, cause, summers, yearHtml, turn, spotLine, area };
})();
