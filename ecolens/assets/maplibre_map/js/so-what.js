/* ============================================================
   EcoLens SoWhat — the first thing a story owes its reader.

   The opening step of every event used to say that something had been
   reported and stop there. This file answers what a reader asks next:
   is this unusual, is it over, who is in the way, and what is it to me.

   Measured: rain, thaw, wind and the week ahead (Open-Meteo weather
   model), the usual rain for the same dates 1991 to 2020 (NASA POWER),
   listed towns (GeoNames), people shaken (USGS PAGER), people in the
   wind (GDACS). What it means for you is general knowledge, worded as
   "usually" and "can". Nothing here is an official warning or an order
   to move, and the text says so.
   ============================================================ */
window.SoWhat = (() => {
    'use strict';
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const sum = (a) => a.reduce((x, v) => x + (v || 0), 0);
    const memo = new Map();
    const once = (k, f) => { if (!memo.has(k)) { const p = f(); memo.set(k, p); p.catch(() => memo.delete(k)); } return memo.get(k); };
    const get = async (u, ms = 25000) => { for (let i = 0; ; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (i) throw e; await new Promise(z => setTimeout(z, 2500)); } } };

    // ten days back and seven ahead, at the event
    const weather = (c) => once('w' + c.join(), async () => {
        const j = await get('https://api.open-meteo.com/v1/forecast?latitude=' + c[1].toFixed(3) + '&longitude=' + c[0].toFixed(3) + '&daily=precipitation_sum,rain_sum,snowfall_sum,temperature_2m_max,wind_gusts_10m_max&hourly=snow_depth&past_days=10&forecast_days=7&timezone=UTC');
        const d = j.daily, days = d.time.map((t, i) => ({ t, wet: d.precipitation_sum[i], rain: d.rain_sum[i], snow: d.snowfall_sum[i], hot: d.temperature_2m_max[i], gust: d.wind_gusts_10m_max[i], deep: j.hourly.snow_depth[i * 24] }));
        return { past: days.slice(0, 11), next: days.slice(11) };   // the past includes today
    });
    // the same eleven dates in the thirty years 1991 to 2020
    const usual = (c, days) => once('u' + c.join() + days[0].t, async () => {
        const j = await get('https://power.larc.nasa.gov/api/temporal/daily/point?parameters=PRECTOTCORR&community=AG&longitude=' + c[0].toFixed(3) + '&latitude=' + c[1].toFixed(3) + '&start=19910101&end=20201231&format=JSON', 40000);
        const v = j.properties.parameter.PRECTOTCORR, end = days[days.length - 1].t, out = [];
        for (let y = 1991; y <= 2020; y++) {
            let t = 0, n = 0; const e = Date.UTC(y, +end.slice(5, 7) - 1, +end.slice(8, 10));
            for (let i = 0; i < days.length; i++) { const x = v[new Date(e - i * 864e5).toISOString().slice(0, 10).replace(/-/g, '')]; if (x != null && x > -900) { t += x; n++; } }
            if (n === days.length) out.push(t);
        }
        if (out.length < 20) throw new Error('no usual rain');
        return sum(out) / out.length;
    });

    const names = (t) => '<b>' + esc(t.slice(0, 3).map(x => x.name).join(', ')) + '</b>' + (t.length > 3 ? ' and ' + (t.length - 3) + ' more' : '');
    const mm = (v) => v < 1 ? 'under 1 mm' : 'about ' + num(v) + ' mm';
    const cap = (t) => t[0].toUpperCase() + t.slice(1);
    const who = (t, k) => t.length ? [esc(t[0].name) + (t.length > 1 ? ' and ' + (t.length - 1) + ' more town' + (t.length > 2 ? 's' : '') : '') + '.', 'Within ' + k + ' km of the pin' + (t.length > 1 ? ', also ' + esc(t.slice(1, 4).map(x => x.name).join(', ')) : '') + '. Nobody has published how many people are affected, so we do not guess.']
        : ['No listed town is close.', 'None within ' + k + ' km. Farms, small villages and camps are missing from the list, so someone may still be in the way.'];

    /** Everything the block needs. Each part may be missing; the block then says less, never guesses. */
    const read = async (kind, r, c, h) => {
        const safe = (p) => Promise.resolve(p).catch(() => null), x = { kind, r };
        if (kind === 'flood') { x.w = await safe(weather(c)); x.usual = x.w ? await safe(usual(c, x.w.past)) : null; x.towns = h.towns(c, 30); }
        else if (kind === 'fire') { x.w = await safe(weather(c)); x.towns = h.towns(c, 30); }
        else if (kind === 'dry') { const d = await safe(h.dry()); if (d && d.center) { x.site = h.dryName(d); [x.rain, x.w] = await Promise.all([safe(h.rain90(d.center)), safe(weather(d.center))]); } }
        else if (kind === 'quake') { x.us = await safe(h.usgs()); x.towns = h.towns(c, 50); }
        else if (kind === 'storm') { const z = (r.geometry && r.geometry.zones) || {}; x.zone = ['120', '90', '60'].find(k => z[k] && (z[k].towns || []).length); x.towns = x.zone ? z[x.zone].towns : []; x.people = r.population && r.population.exposed120 && r.population.exposed120.value; }
        else x.towns = h.towns(c, 50);
        return x;
    };

    const times = (q) => q >= 1.75 ? '<b>about ' + (q < 3 ? Math.round(q * 2) / 2 : Math.round(q)) + ' times</b> the usual' : q >= 1.3 ? '<b>more than usual</b>' : q >= 0.7 ? 'close to usual' : 'less than usual';
    const ROWS = {
        flood: (x) => {
            const o = [], p = x.w && x.w.past, n = x.w && x.w.next;
            if (p) {
                const wet = sum(p.map(d => d.wet)), q = x.usual > 3 ? wet / x.usual : null;
                const top = p.reduce((a, b) => b.deep > a.deep ? b : a), low = p.slice(p.indexOf(top)).reduce((a, b) => b.deep < a.deep ? b : a), melt = (top.deep || 0) - (low.deep || 0);
                o.push(['Is this unusual?', q == null ? (wet < 15 ? 'The rain was not.' : num(wet) + ' mm in 11 days.') : q >= 1.75 ? 'Yes.' : q >= 1.3 ? 'A bit.' : 'The rain was not.',
                    (q == null ? '' : num(wet) + ' mm fell here in 11 days. These dates usually bring about ' + num(x.usual) + ' mm, so it was ' + times(q) + '. ') +
                    (q != null && q < 1.3 || wet < 15 ? 'So the water may have come down a river, from melting snow, blocked ice or the sea. ' : q >= 1.75 ? 'Soil and drains can only take so much. The rest runs into streets and rivers. ' : '') +
                    (melt >= 0.05 ? 'About ' + num(melt * 100) + ' cm of snow also melted, and that adds water.' : '')]);
                const big = n.reduce((a, b) => (b.wet || 0) > (a.wet || 0) ? b : a), white = big.snow > 0 && (big.rain || 0) < big.wet / 2;
                o.push(['Is it over?', big.wet >= 20 ? (white ? 'Not yet: heavy snow is coming.' : 'Maybe not: more rain is coming.') : 'No heavy rain is coming this week.',
                    big.wet >= 20 ? (white ? 'About ' + num(big.snow) + ' cm is forecast for ' + day(big.t) + '. Snow holds its water for now, then lets it go when it thaws.' : num(big.wet) + ' mm is forecast for ' + day(big.t) + '. It would fall on ground that is already full.') : 'Big rivers can still rise for days after the rain stops, because the water takes time to travel.']);
            }
            o.push(['Who is in the way?', ...who(x.towns, 30)]);
            return o;
        },
        fire: (x) => {
            const o = [], n = x.w && x.w.next.slice(0, 3);
            if (n) {
                const g = n.reduce((a, b) => b.gust > a.gust ? b : a), wet = sum(n.map(d => d.wet));
                o.push(['Could it get worse?', wet >= 10 ? 'Rain may help.' : g.gust >= 50 ? 'Yes, it could.' : 'No strong wind is forecast.',
                    (wet >= 10 ? cap(mm(wet)) + ' is forecast over the next three days.' : 'Little help from rain: ' + mm(wet) + ' in the next three days.') + ' Gusts reach up to ' + num(g.gust) + ' km/h on ' + day(g.t) + (g.gust >= 50 ? '. Wind pushes flames and can carry sparks ahead of the fire.' : '. Fires can still spread on hot, dry, calm days.')]);
            }
            o.push(['Who is in the way?', ...who(x.towns, 30)]);
            return o;
        },
        dry: (x) => {
            const o = [];
            if (x.rain) o.push(['How bad is it?', x.rain.ratio < 85 ? 'Only ' + x.rain.ratio + '% of the usual rain.' : x.rain.ratio > 115 ? 'Rain is back above usual.' : 'Rain is near usual again.', 'At ' + esc(x.site) + ', one place on the drought list: ' + num(x.rain.last90) + ' mm in 90 days, usually ' + num(x.rain.normal90) + ' mm.' + (x.rain.ratio >= 85 ? ' Wells, soil and herds take much longer to recover than the sky.' : '')]);
            if (x.w) { const wet = sum(x.w.next.map(d => d.wet)); o.push(['Is help coming?', wet >= 25 ? 'Some rain is forecast.' : 'Not this week.', cap(mm(wet)) + ' is forecast there over the next six days. One good rain wets the top of the soil. Ending a drought takes weeks of it.']); }
            return o;
        },
        quake: (x) => {
            const o = [], p = x.us && x.us.p && x.us.p.people;
            if (p && p.length) {
                const hard = sum(p.slice(5)), felt = sum(p.slice(3)), R = x.us.p.round;
                o.push(['Was it dangerous?', hard >= 100 ? 'Yes, for ' + R(hard) + ' people.' : felt >= 100 ? 'Mostly a fright.' : 'Few people were near.',
                    hard >= 100 ? 'They live where the shaking was strong enough to crack walls or worse. How well their homes were built decides what happens next.' : felt >= 100 ? 'About ' + R(felt) + ' people live where it could be felt, but not where shaking usually breaks buildings. Weak buildings can still be hurt.' : 'The strong shaking missed the places where people live, by the USGS estimate.']);
            } else o.push(['Who was near?', ...who(x.towns, 50)]);
            o.push(['Is it over?', 'Not fully.', 'Smaller quakes usually follow for days or weeks. They can bring down what the first one cracked.']);
            return o;
        },
        storm: (x) => [...(x.r.latestObs && Date.now() - new Date(x.r.latestObs.time) > 48 * 36e5 ? [['Is it over?', 'Probably.', 'The last wind reading we have is from ' + day(x.r.latestObs.time) + '. When a storm is no longer measured it has usually faded, but its rain can go on.']] : []), ['Who is in the way?', x.people > 0 ? 'About ' + num(x.people) + ' people.' : x.towns.length ? x.towns.length + ' listed town' + (x.towns.length === 1 ? '' : 's') + '.' : 'Mostly open sea.',
            x.people > 0 ? 'They live along the part of its path, past and forecast, with wind over 120 km/h.' : x.towns.length ? names(x.towns) + ', where wind has reached or may reach ' + x.zone + ' km/h.' : 'No listed town is in its wind area. Ships, small islands and fishing boats still are.'],
        ['What does the most harm?', 'Often the water, not the wind.', 'Heavy rain and sea pushed onto land reach far outside the wind lines, and keep coming after the wind drops.']],
        other: (x) => [['Who is close?', ...who(x.towns, 50)]],
    };
    // general knowledge: near it, and far from it
    const YOU = {
        flood: ['Stay out of moving water, on foot and in a car. Knee-deep is enough to knock you over, and you cannot see a washed-out road. Boil or avoid tap water if officials say so.', 'Floods like this usually cost everyone: shut roads, late deliveries, dearer food and insurance. And any town with hard ground near a river can be next.', 'water', 'Has water been where I live?'],
        fire: ['If officials tell you to go, go early. Roads fill with smoke and cars. Smoke hurts lungs even far from the flames.', 'Smoke can travel hundreds of kilometres. The trees and plants that burnt were also storing carbon and holding soil in place.', 'cover', 'How much forest is near me?'],
        dry: ['Water may be limited. Older people, small farmers and herders usually feel it first.', 'What fails to grow there can cost more in your shop. Less river water can also mean less electricity from dams.', 'then', 'Is my area drying out?'],
        quake: ['Stay out of cracked buildings. If it shakes again: drop, cover, hold on. By the sea, a long or strong shake means go to high ground at once.', 'The same strength does very different harm in different places. Good building rules, and money to follow them, save most of the lives.', 'faults', 'Are there cracks near me?'],
        storm: ['Follow your own weather service, not this map. If you are told to leave the coast, leave.', 'Storms like this close ports and spoil crops, and that reaches shops far away. Warmer sea gives them more fuel.', 'water', 'Has water been where I live?'],
        other: ['Follow local officials, not this map. Ash hurts lungs and eyes: stay inside or cover your nose and mouth.', 'Ash can stop flights and spoil crops and water a long way downwind.', 'faults', 'Are there cracks near me?'],
    };

    const html = (kind, x, hasHome) => {
        const Y = YOU[kind] || YOU.other;
        let rows = '';
        if (!x) rows = '<p class="xp-wait"><span></span>Checking if this is normal, and what comes next…</p>';
        else if (!x.error) { try { rows = '<ul class="sw-l">' + (ROWS[kind] || ROWS.other)(x).map(r => '<li><small>' + r[0] + '</small><b>' + r[1] + '</b><span>' + r[2] + '</span></li>').join('') + '</ul>'; } catch (e) { console.warn('[SoWhat]', e.message); } }
        return '<h4 class="sw-h">So what?</h4>' + rows +
            '<div class="sw-y"><p><b>If you are near it.</b> ' + Y[0] + '</p><p><b>If you are far away.</b> ' + Y[1] + '</p>' + (hasHome ? '<button type="button" data-mv="mine" data-l="' + Y[2] + '">' + Y[3] + ' ›</button>' : '') + '</div>' +
            '<p class="xp-small">Not an official warning.' + (/flood|fire|dry/.test(kind) ? ' Rain, snow and wind come from a weather model and can be wrong.' : '') + '</p>';
    };
    return { read, html };
})();
