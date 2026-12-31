/* ============================================================
   EcoLens place record — what a place has lived through, read from
   public archives when the place opens, each line labelled:

   - The hottest, coldest, wettest and windiest days since 1940, and
     how often hot days come now against 1961–1990: ERA5 reanalysis
     via the Open-Meteo archive.  Modelled · reanalysis.  A read that
     long is heavy on the free tier, so each place's record is kept
     for three days and the long reads are spaced out.
   - What counts as unusual for this time of year (the days within 15
     days of today's date in 1991–2020): warm and cold days, gusts, a
     week's and three days' rain, snow. RegionWatch compares the
     forecast with it.  Modelled · reanalysis.
   - Rain of the last 90 days against the same dates in 1991–2020,
     from the same read (the Explain country lens uses it too, so the
     archive is read once per place).  Modelled · reanalysis.
   - The strongest earthquakes within 300 km since 1900: USGS ComCat.
     Observed.
   - Wildfires of 1,000 ha or more within 100 km since 2015, near
     British Columbia: BC Wildfire Service perimeters.  Observed.
   ============================================================ */

const PlaceRecord = (() => {
    'use strict';

    const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
    const USGS = 'https://earthquake.usgs.gov/fdsnws/event/1/';
    const LAG_DAYS = 6;               // ERA5 in the archive runs a few days behind
    const WINDOW = 90;
    const VARS = 'temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max,snowfall_sum';
    const STORE = 'ecolens-record4:';   // 4: summaries carry monthly heat and snow for the weather links
    const KEEP_MS = 30 * 86400000;    // a stored all-year summary is reused for a month
    const FRESH_MS = 2 * 86400000;    // its season and last-90-days parts for two days
    const QSTORE = 'ecolens-season2:';   // 2: carries the year-by-year rain
    const HEAVY = 'ecolens-om-heavy';
    const series = new Map();         // key -> Promise of the daily series, this session
    const pending = new Map();        // key -> Promise of a summary
    let memLog = [];                  // the long-read log when storage is unavailable

    const iso = (d) => d.toISOString().slice(0, 10);
    const keyOf = ([lon, lat]) => lat.toFixed(2) + ',' + lon.toFixed(2);
    const km = (a, b) => {
        const R = 6371, d2r = Math.PI / 180;
        const dLat = (b[1] - a[1]) * d2r, dLon = (b[0] - a[0]) * d2r;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * d2r) * Math.cos(b[1] * d2r) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    };
    const getJSON = async (url, ms = 30000) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    };
    const stored = (k) => {
        try {
            const v = JSON.parse(localStorage.getItem(STORE + k) || 'null');
            return v && Date.now() - Date.parse(v.readAt) < KEEP_MS ? v : null;
        } catch (e) { return null; }
    };
    const store = (k, v) => {
        try {
            localStorage.setItem(STORE + k, JSON.stringify(v));
            // keep the twenty most recent places
            const keys = Object.keys(localStorage).filter(x => x.startsWith(STORE));
            if (keys.length > 20) keys.map(x => [x, (JSON.parse(localStorage.getItem(x) || '{}').readAt) || '']).sort((a, b) => a[1].localeCompare(b[1])).slice(0, keys.length - 20).forEach(([x]) => localStorage.removeItem(x));
        } catch (e) { /* private mode or full */ }
    };

    // ---------- ERA5 since 1940, read in three parallel parts ----------

    // Open-Meteo's free tier counts each two weeks of data as one call: a
    // read since 1940 is about 2,240 calls, against 600 a minute, 5,000 an
    // hour and 10,000 a day for one connection. The long reads are spaced
    // out (one a minute, two an hour, four a day); this says how long until
    // the next one may go, in ms.
    // Each entry is [time, weighted calls]; older entries are a bare time (a full read).
    const FULL_W = 2240, HOUR_CAP = 4900, DAY_CAP = 9800;
    const heavyLog = () => {
        try { memLog = JSON.parse(localStorage.getItem(HEAVY) || '[]'); } catch (e) { /* keep the session log */ }
        return memLog.map(x => Array.isArray(x) ? x : [x, FULL_W]).filter(x => Date.now() - x[0] < 86400000).sort((a, b) => a[0] - b[0]);
    };
    const noteHeavy = (t, w) => {
        memLog = heavyLog().concat([[t, w || FULL_W]]);
        try { localStorage.setItem(HEAVY, JSON.stringify(memLog)); } catch (e) { /* private mode */ }
    };
    // How long until a read costing `cost` calls may go, in ms: a minute after
    // the last long read, and inside the hour's and the day's allowance.
    const waitMs = (cost) => {
        cost = cost || FULL_W;
        const l = heavyLog(), now = Date.now();
        let w = 0;
        const lastBig = l.filter(x => x[1] >= 400).pop();
        if (lastBig) w = Math.max(w, lastBig[0] + 65000 - now);
        const fits = (span, cap) => {
            // drop the oldest reads in the span until this one fits; wait until they leave it
            const inSpan = l.filter(x => now - x[0] < span);
            let used = inSpan.reduce((a, x) => a + x[1], 0), i = 0, until = 0;
            while (used + cost > cap && i < inSpan.length) { used -= inSpan[i][1]; until = inSpan[i][0] + span - now; i++; }
            return used + cost > cap ? span : until;
        };
        w = Math.max(w, fits(3600000, HOUR_CAP), fits(86400000, DAY_CAP));
        return Math.max(0, w);
    };

    const part = async (q, start, end) => {
        const r = await fetch(ARCHIVE + '?' + q + '&start_date=' + start + '&end_date=' + end, { signal: AbortSignal.timeout(45000) });
        if (r.status === 429) {
            let why = ''; try { why = (await r.json()).reason || ''; } catch (x) { /* no body */ }
            const e = new Error('the weather archive asked to wait (HTTP 429' + (why ? ': ' + why : '') + ')'); e.busy = true; e.concurrent = /concurrent/i.test(why); throw e;
        }
        if (!r.ok) throw new Error('weather archive HTTP ' + r.status);
        return r.json();
    };

    const readSeries = (center) => {
        const k = keyOf(center);
        if (series.has(k)) return series.get(k);
        const [lon, lat] = center;
        const end = new Date(); end.setUTCDate(end.getUTCDate() - LAG_DAYS);
        const q = 'latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) + '&daily=' + VARS + '&timezone=auto';
        const p = Promise.all([part(q, '1940-01-01', '1969-12-31'), part(q, '1970-01-01', '1999-12-31'), part(q, '2000-01-01', iso(end))]).then((parts) => {
            const s = { time: [], tmax: [], tmin: [], rain: [], gust: [], snow: [], lat: parts[0].latitude, lon: parts[0].longitude, elevation: parts[0].elevation };
            for (const j of parts) {
                const d = j.daily;
                s.time = s.time.concat(d.time); s.tmax = s.tmax.concat(d.temperature_2m_max); s.tmin = s.tmin.concat(d.temperature_2m_min);
                s.rain = s.rain.concat(d.precipitation_sum); s.gust = s.gust.concat(d.wind_gusts_10m_max); s.snow = s.snow.concat(d.snowfall_sum || []);
            }
            return s;
        });
        series.set(k, p);
        p.catch(() => series.delete(k));
        return p;
    };

    const extreme = (s, arr, higher) => {
        let bi = -1;
        for (let i = 0; i < arr.length; i++) {
            const v = arr[i];
            if (v == null) continue;
            if (bi < 0 || (higher ? v > arr[bi] : v < arr[bi])) bi = i;
        }
        return bi < 0 ? null : { date: s.time[bi], value: arr[bi] };
    };

    // Days at or above this place's own hot-day mark (the warmest 5% of
    // 1961–1990 days, rounded), per year then and in the last 30 full years.
    const hotDays = (s) => {
        const base = [];
        for (let i = 0; i < s.time.length; i++) {
            const y = +s.time[i].slice(0, 4);
            if (y >= 1961 && y <= 1990 && s.tmax[i] != null) base.push(s.tmax[i]);
        }
        if (base.length < 10000) return null;
        base.sort((a, b) => a - b);
        const mark = Math.round(base[Math.floor(0.95 * (base.length - 1))]);
        const to = Number(s.time[s.time.length - 1].slice(0, 4)) - 1, from = to - 29;
        let then = 0, now = 0;
        for (let i = 0; i < s.time.length; i++) {
            const v = s.tmax[i]; if (v == null || v < mark) continue;
            const y = +s.time[i].slice(0, 4);
            if (y >= 1961 && y <= 1990) then++;
            if (y >= from && y <= to) now++;
        }
        return { mark, then: Math.round(then / 30), now: Math.round(now / 30), from, to };
    };

    // Same shape as CountryLens' rain read: the last 90 days against the
    // same calendar window in each year 1991–2020.
    const rainVsNormal = (s) => {
        let e = s.time.length - 1;
        while (e >= 0 && s.rain[e] == null) e--;
        if (e < WINDOW) return null;
        const b = e - (WINDOW - 1);
        let last90 = 0, days = 0;
        for (let i = b; i <= e; i++) if (s.rain[i] != null) { last90 += s.rain[i]; days++; }
        const doy = (t) => { const d = new Date(t + 'T00:00:00Z'); return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000); };
        const d0 = doy(s.time[b]), d1 = doy(s.time[e]);
        const inWin = (d) => d0 <= d1 ? (d >= d0 && d <= d1) : (d >= d0 || d <= d1);
        const perYear = {};
        for (let i = 0; i < s.time.length; i++) {
            const y = +s.time[i].slice(0, 4);
            if (y < 1991 || y > 2020 || s.rain[i] == null || !inWin(doy(s.time[i]))) continue;
            perYear[y] = (perYear[y] || 0) + s.rain[i];
        }
        const years = Object.values(perYear);
        const normal90 = years.length ? years.reduce((a, c) => a + c, 0) / years.length : null;
        return { ok: true, last90: Math.round(last90), normal90: normal90 == null ? null : Math.round(normal90), ratio: normal90 ? Math.round(100 * last90 / normal90) : null,
            drierYears: normal90 == null ? null : years.filter(v => v < last90).length, ofYears: years.length, from: s.time[b], to: s.time[e], days,
            byYear: Object.entries(perYear).map(([y, v]) => [+y, Math.round(v)]).sort((a, b) => a[0] - b[0]),
            source: 'Open-Meteo historical weather API (ERA5 reanalysis, ~9 km cells); normal = mean of the same dates 1991–2020', status: 'Modelled · reanalysis' };
    };

    // ---------- this time of year: what counts as unusual now ----------
    //
    // The days within 15 days of today's date, 1991–2020, so "unusual" means
    // unusual for the season here, not for the year; records for the time of
    // year use every year since 1940. RegionWatch compares the forecast with it.
    const SEASON_HALF = 15;
    const quant = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))] : null;
    const r1 = (v) => v == null ? null : Math.round(v * 10) / 10;
    // The rain in the 7 days from today's date, in every past year: [[year, mm], ...]
    const weekByYear = (s, today) => {
        const at = new Map(); s.time.forEach((t, i) => at.set(t, i));
        const mmdd = iso(today).slice(5), out = [];
        for (let y = 1940; y < today.getUTCFullYear(); y++) {
            const i = at.get(y + '-' + mmdd);
            if (i == null || s.time[i + 6] == null || Date.parse(s.time[i + 6]) - Date.parse(s.time[i]) !== 6 * 86400000) continue;
            let sum = 0, ok = true;
            for (let k = 0; k < 7; k++) { const v = s.rain[i + k]; if (v == null) { ok = false; break; } sum += v; }
            if (ok) out.push([y, r1(sum)]);
        }
        return out;
    };
    const seasonStats = (s) => {
        const doyOf = (t) => { const d = new Date(t + 'T00:00:00Z'); return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000); };
        const today = new Date();
        const t0 = doyOf(iso(today));
        const near = (t) => { const dd = Math.abs(doyOf(t) - t0); return Math.min(dd, 365 - dd) <= SEASON_HALF; };
        const tmax = [], tmin = [], gust = [], week = [], three = [];
        let hottest = null, coldest = null, snowDays = 0;
        const snowYears = new Set();
        for (let i = 0; i < s.time.length; i++) {
            const t = s.time[i];
            if (!near(t)) continue;
            if (s.tmax[i] != null && (!hottest || s.tmax[i] > hottest.value)) hottest = { value: s.tmax[i], date: t };
            if (s.tmin[i] != null && (!coldest || s.tmin[i] < coldest.value)) coldest = { value: s.tmin[i], date: t };
            const y = +t.slice(0, 4);
            if (y < 1991 || y > 2020) continue;
            if (s.tmax[i] != null) tmax.push(s.tmax[i]);
            if (s.tmin[i] != null) tmin.push(s.tmin[i]);
            if (s.gust[i] != null) gust.push(s.gust[i]);
            if (s.snow[i] != null && s.snow[i] >= 1) { snowDays++; snowYears.add(y); }
            // the week's and the three days' rain that start on this day
            let w7 = 0, w3 = 0, whole = s.time[i + 6] != null && Date.parse(s.time[i + 6]) - Date.parse(t) === 6 * 86400000;
            for (let k = 0; whole && k < 7; k++) { const v = s.rain[i + k]; if (v == null) { whole = false; break; } w7 += v; if (k < 3) w3 += v; }
            if (whole) { week.push(w7); three.push(w3); }
        }
        if (tmax.length < 500 || week.length < 500) return null;
        [tmax, tmin, gust, week, three].forEach(a => a.sort((x, y) => x - y));
        const day = (k) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() + k); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
        return { label: day(-SEASON_HALF) + ' to ' + day(SEASON_HALF), years: '1991–2020', readOn: iso(today),
            tmaxP95: r1(quant(tmax, 0.95)), tmaxP99: r1(quant(tmax, 0.99)), tminP05: r1(quant(tmin, 0.05)), tminP01: r1(quant(tmin, 0.01)),
            hottest, coldest, gustP95: r1(quant(gust, 0.95)), gustP99: r1(quant(gust, 0.99)),
            // a week's rain at this time of year: the 10th, 25th, 50th, 75th, 90th, 95th and 99th percentiles
            week: [0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99].map(p => r1(quant(week, p))),
            threeP99: r1(quant(three, 0.99)), threeMax: r1(three[three.length - 1]),
            snowDaysPerYear: r1(snowDays / 30), snowYears: snowYears.size, weekByYear: weekByYear(s, today) };
    };

    // Rain per calendar month, { year: [12 totals in mm] }, complete months only,
    // so any season can be summed later without a second long read.
    const rainByMonth = (s) => {
        const out = {}, days = {};
        for (let i = 0; i < s.time.length; i++) {
            const v = s.rain[i];
            if (v == null) continue;
            const y = s.time[i].slice(0, 4), m = +s.time[i].slice(5, 7) - 1;
            if (!out[y]) { out[y] = new Array(12).fill(0); days[y] = new Array(12).fill(0); }
            out[y][m] += v; days[y][m]++;
        }
        for (const y of Object.keys(out)) out[y] = out[y].map((v, m) => days[y][m] >= new Date(Date.UTC(+y, m + 1, 0)).getUTCDate() - 1 ? Math.round(v) : null);
        return out;
    };

    // Average daily high per calendar month { year: [12] }, and snowfall per month { year: [12] } (cm), complete months only.
    const byMonth = (s, arr, how) => {
        const sum = {}, days = {};
        for (let i = 0; i < s.time.length; i++) {
            const v = arr[i];
            if (v == null) continue;
            const y = s.time[i].slice(0, 4), m = +s.time[i].slice(5, 7) - 1;
            if (!sum[y]) { sum[y] = new Array(12).fill(0); days[y] = new Array(12).fill(0); }
            sum[y][m] += v; days[y][m]++;
        }
        const out = {};
        for (const y of Object.keys(sum)) out[y] = sum[y].map((v, m) => days[y][m] >= new Date(Date.UTC(+y, m + 1, 0)).getUTCDate() - 1 ? (how === 'mean' ? Math.round(10 * v / days[y][m]) / 10 : Math.round(v)) : null);
        return out;
    };

    /**
     * The weather record of a place: { ok, hottest, coldest, wettest, windiest, hot, rain, rainByMonth, cell, first, last },
     * or { ok:false, busy:true, retryAt } when the archive allowance asks to wait, or { ok:false, error }.
     */
    const weather = (center) => {
        const k = keyOf(center);
        const hit = stored(k);
        if (hit) return Promise.resolve(hit);
        if (pending.has(k)) return pending.get(k);
        const wait = series.has(k) ? 0 : waitMs(FULL_W);
        if (wait > 0) return Promise.resolve({ ok: false, busy: true, retryAt: Date.now() + wait });
        if (!series.has(k)) noteHeavy(Date.now(), FULL_W);
        const p = readSeries(center).then((s) => {
            const res = { ok: true, readAt: new Date().toISOString(),
                hottest: extreme(s, s.tmax, true), coldest: extreme(s, s.tmin, false),
                wettest: extreme(s, s.rain, true), windiest: extreme(s, s.gust, true),
                hot: hotDays(s), rain: rainVsNormal(s), rainByMonth: rainByMonth(s), tmaxByMonth: byMonth(s, s.tmax, 'mean'), snowByMonth: byMonth(s, s.snow, 'sum'), season: seasonStats(s),
                cell: { lat: s.lat, lon: s.lon, elevation: s.elevation }, first: s.time[0], last: s.time[s.time.length - 1],
                source: 'ERA5 reanalysis (ECMWF Copernicus), daily values through the Open-Meteo historical weather API' };
            store(k, res);
            return res;
        }).catch((e) => e.busy ? { ok: false, busy: true, retryAt: Date.now() + 70000 } : { ok: false, error: e.message })
            .finally(() => pending.delete(k));
        pending.set(k, p);
        return p;
    };

    // ---------- the quick read: the same dates in every year since 1940 ----------
    //
    // What the week ahead is compared with needs only the weeks around today's
    // date in each year (and the last 90 days against 1991–2020), not every
    // day since 1940: about 410 weighted calls instead of 2,240, so it fits the
    // free allowance even when the all-year read has to wait.
    const qStored = (k) => {
        try {
            const v = JSON.parse(localStorage.getItem(QSTORE + k) || 'null');
            return v && Date.now() - Date.parse(v.readAt) < FRESH_MS ? v : null;
        } catch (e) { return null; }
    };
    const qStore = (k, v) => {
        try {
            localStorage.setItem(QSTORE + k, JSON.stringify(v));
            const keys = Object.keys(localStorage).filter(x => x.startsWith(QSTORE));
            if (keys.length > 30) keys.map(x => [x, (JSON.parse(localStorage.getItem(x) || '{}').readAt) || '']).sort((a, b) => a[1].localeCompare(b[1])).slice(0, keys.length - 30).forEach(([x]) => localStorage.removeItem(x));
        } catch (e) { /* private mode or full */ }
    };
    const quickPending = new Map();
    const pool = async (jobs, n) => {
        const out = new Array(jobs.length); let next = 0;
        await Promise.all(Array.from({ length: n }, async () => { while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); } }));
        return out;
    };
    const quick = (center) => {
        const k = keyOf(center);
        const hit = qStored(k);
        if (hit) return Promise.resolve(hit);
        if (quickPending.has(k)) return quickPending.get(k);
        const [lon, lat] = center;
        const today = new Date(); today.setUTCHours(0, 0, 0, 0);
        const last = new Date(today); last.setUTCDate(last.getUTCDate() - LAG_DAYS);
        const shift = (y, d) => { const x = new Date(Date.UTC(y, today.getUTCMonth(), today.getUTCDate())); x.setUTCDate(x.getUTCDate() + d); return x; };
        const thisYear = today.getUTCFullYear();
        const windows = [];
        let cost = 0;
        for (let y = 1940; y <= thisYear; y++) {
            const wide = (y >= 1991 && y <= 2020) || y === thisYear;
            let a = shift(y, wide ? -(LAG_DAYS + 89) : -SEASON_HALF), b = shift(y, SEASON_HALF + 6);
            if (b > last) b = last;
            if (a > b) continue;
            windows.push([iso(a), iso(b)]);
            cost += Math.max(1, ((b - a) / 86400000 + 1) / 14);
        }
        cost = Math.ceil(cost);
        const wait = waitMs(cost);
        if (wait > 0) return Promise.resolve({ ok: false, busy: true, retryAt: Date.now() + wait });
        noteHeavy(Date.now(), cost);
        const q = 'latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) + '&daily=' + VARS + '&timezone=auto';
        // a piece turned away by the per-minute limit waits for the next minute and goes again
        const piece = async (a, b, tries = 0) => {
            try { return await part(q, a, b); } catch (e) {
                // too many at once: a moment; the minute's allowance: the next minute
                if (e.busy && e.concurrent && tries < 5) { await new Promise(r => setTimeout(r, 800 + 700 * tries + Math.random() * 500)); return piece(a, b, tries + 1); }
                if (e.busy && tries < 2) { await new Promise(r => setTimeout(r, 61000)); return piece(a, b, tries + 1); }
                throw e;
            }
        };
        const p = pool(windows.map(([a, b]) => () => piece(a, b)), 4).then((parts) => {
            const s = { time: [], tmax: [], tmin: [], rain: [], gust: [], snow: [], lat: parts[0].latitude, lon: parts[0].longitude, elevation: parts[0].elevation };
            for (const j of parts) {
                const d = j.daily;
                for (let i = 0; i < d.time.length; i++) {
                    s.time.push(d.time[i]); s.tmax.push(d.temperature_2m_max[i]); s.tmin.push(d.temperature_2m_min[i]);
                    s.rain.push(d.precipitation_sum[i]); s.gust.push(d.wind_gusts_10m_max[i]); s.snow.push(d.snowfall_sum ? d.snowfall_sum[i] : null);
                }
            }
            const res = { ok: true, quick: true, readAt: new Date().toISOString(), season: seasonStats(s), rain: rainVsNormal(s),
                cell: { lat: s.lat, lon: s.lon, elevation: s.elevation }, calls: cost,
                source: 'ERA5 reanalysis (ECMWF Copernicus), the weeks around today\'s date in each year since 1940, through the Open-Meteo historical weather API' };
            qStore(k, res);
            return res;
        }).catch((e) => e.busy ? { ok: false, busy: true, retryAt: Date.now() + 70000 } : { ok: false, error: e.message })
            .finally(() => quickPending.delete(k));
        quickPending.set(k, p);
        return p;
    };

    /**
     * The best weather record on hand right now, without waiting: the all-year
     * summary with fresh season and rain parts from the quick read, or the
     * quick read alone, or whatever state the reads are in.
     */
    const merge = (full, q) => {
        if (full && full.ok) {
            const old = Date.now() - Date.parse(full.readAt) > FRESH_MS;
            const thin = !(full.season && full.season.weekByYear) || !(full.rain && full.rain.byYear);
            if (q && q.ok && (old || thin)) return Object.assign({}, full, { season: q.season, rain: q.rain });
            return full;
        }
        if (q && q.ok) return Object.assign({}, q, { fullWait: full && full.busy ? full.retryAt : null, fullError: full && full.error ? full.error : null });
        return full || q || null;
    };

    /** The strongest earthquakes within 300 km since 1900, and how many of M5.5 or more. */
    const quakes = async (center) => {
        const [lon, lat] = center;
        const q = 'format=geojson&latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3) + '&maxradiuskm=300&minmagnitude=5.5&starttime=1900-01-01';
        try {
            const [list, count] = await Promise.all([
                getJSON(USGS + 'query?' + q + '&orderby=magnitude&limit=3', 20000),
                getJSON(USGS + 'count?' + q, 20000).catch(() => null),
            ]);
            const top = (list.features || []).map((f) => {
                const p = f.properties || {}, c = f.geometry && f.geometry.coordinates;
                return { mag: p.mag, place: p.place || p.title || '', time: p.time ? new Date(p.time).toISOString() : null, lon: c && c[0], lat: c && c[1], km: c ? Math.round(km(center, c)) : null, url: p.url || null };
            });
            return { ok: true, top, count: count && count.count != null ? count.count : top.length, radiusKm: 300, minMag: 5.5, source: 'USGS ComCat earthquake catalogue' };
        } catch (e) { return { ok: false, error: e.message }; }
    };

    // ---------- wildfires, British Columbia ----------

    const nearBC = ([lon, lat]) => lon > -140.5 && lon < -112.5 && lat > 47.2 && lat < 61;
    const fires = async (center) => {
        if (!nearBC(center) || !window.Scenes || !window.Scenes.firesNear) return { ok: true, applies: false, list: [] };
        try {
            const list = await window.Scenes.firesNear(center, 100);
            return { ok: true, applies: true, list, radiusKm: 100, source: 'BC Wildfire Service, historical fire perimeters (1,000 ha or more, 2015 onward)' };
        } catch (e) { return { ok: false, applies: true, error: e.message }; }
    };

    /** CountryLens' rain read, from the shared series. */
    const rain = async (center) => {
        let w = await weather(center);
        if (!w.ok || Date.now() - Date.parse(w.readAt) > FRESH_MS) { const q = await quick(center); if (q.ok && q.rain) return q.rain; }
        if (!w.ok) throw new Error(w.busy ? 'the free weather archive allows a few long reads an hour; back in about ' + Math.max(1, Math.round((w.retryAt - Date.now()) / 60000)) + ' min' : w.error);
        if (!w.rain) throw new Error('not enough recent days in the archive');
        return w.rain;
    };

    // other long Open-Meteo reads (the river's 20 years) share the same allowance
    const budget = { wait: (cost) => waitMs(cost), note: (cost) => noteHeavy(Date.now(), cost) };
    return { weather, quick, merge, quakes, fires, rain, budget };
})();

window.PlaceRecord = PlaceRecord;
