/* ============================================================
   EcoLens country-today lens — what presses on this ground now, from
   live and published sources, each labelled:

   - Rain of the last 90 days against the 1991–2020 normal for the same
     dates (Open-Meteo archive, ERA5 reanalysis).  Modelled · reanalysis.
   - Fire hot spots within 100 km in the loaded window (NASA FIRMS,
     already on the map).  Observed · satellite.
   - Tropical cyclone tracks within 100 km since 1980 (IBTrACS, via
     storm-history.js).  Observed · best track.
   - Published climate projections for the spot (climate-outlook.js,
     World Bank CCKP), rendered into a host by that module.  Projected.
   ============================================================ */

const CountryLens = (() => {
    'use strict';

    let map = null;
    const cache = new Map();
    const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
    const LAG_DAYS = 6;               // ERA5 in the archive runs a few days behind
    const WINDOW = 90;

    const iso = (d) => d.toISOString().slice(0, 10);
    const getJSON = async (url, ms = 30000) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    };
    const soft = async (fn) => { try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: e.message }; } };
    const km = (a, b) => {
        const R = 6371, d2r = Math.PI / 180;
        const dLat = (b[1] - a[1]) * d2r, dLon = (b[0] - a[0]) * d2r;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * d2r) * Math.cos(b[1] * d2r) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    };

    // ---------- rain of the last 90 days vs the normal ----------

    const rainRead = async ([lon, lat]) => {
        const end = new Date(); end.setUTCDate(end.getUTCDate() - LAG_DAYS);
        const start = new Date(end); start.setUTCDate(start.getUTCDate() - (WINDOW - 1));
        const q = 'latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) + '&daily=precipitation_sum&timezone=UTC';
        const [recent, normal] = await Promise.all([
            getJSON(ARCHIVE + '?' + q + '&start_date=' + iso(start) + '&end_date=' + iso(end)),
            getJSON(ARCHIVE + '?' + q + '&start_date=1991-01-01&end_date=2020-12-31', 60000),
        ]);
        const rv = recent.daily.precipitation_sum.filter(v => v != null);
        const last90 = rv.reduce((a, b) => a + b, 0);
        // the same calendar window in each of the 30 normal years
        const nd = normal.daily.time, nv = normal.daily.precipitation_sum;
        const doy = (s) => { const d = new Date(s + 'T00:00:00Z'); return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000); };
        const d0 = doy(iso(start)), d1 = doy(iso(end));
        const inWin = (d) => d0 <= d1 ? (d >= d0 && d <= d1) : (d >= d0 || d <= d1);
        const perYear = {};
        for (let i = 0; i < nd.length; i++) {
            if (nv[i] == null) continue;
            const d = doy(nd[i]);
            if (!inWin(d)) continue;
            const y = nd[i].slice(0, 4);
            perYear[y] = (perYear[y] || 0) + nv[i];
        }
        const years = Object.values(perYear);
        const normal90 = years.length ? years.reduce((a, b) => a + b, 0) / years.length : null;
        const sorted = years.slice().sort((a, b) => a - b);
        const rank = normal90 == null ? null : sorted.filter(v => v < last90).length;   // how many normal years were drier
        return { last90: Math.round(last90), normal90: normal90 == null ? null : Math.round(normal90), ratio: normal90 ? Math.round(100 * last90 / normal90) : null,
            drierYears: rank, ofYears: years.length, from: iso(start), to: iso(end), days: rv.length,
            source: 'Open-Meteo historical weather API (ERA5 reanalysis, ~9 km cells); normal = mean of the same dates 1991–2020', status: 'Modelled · reanalysis' };
    };

    // ---------- fires near, from the layer already loaded ----------

    const firesNear = (center, radiusKm) => {
        const src = map && map.getSource('fires-source');
        const feats = (src && src._data && src._data.features) || [];
        let n = 0, strongest = 0, nearest = Infinity;
        for (const f of feats) {
            const g = f.geometry; if (!g || g.type !== 'Point') continue;
            const d = km(center, g.coordinates);
            if (d > radiusKm) continue;
            n++; nearest = Math.min(nearest, d);
            strongest = Math.max(strongest, Number(f.properties && f.properties.frp) || 0);
        }
        const hours = Number(window.EcoLensTimeWindowHours || 168);
        return { count: n, radiusKm, nearestKm: n ? Math.round(nearest) : null, strongestMW: Math.round(strongest * 10) / 10, windowText: hours <= 24 ? 'the last 24 hours' : hours <= 168 ? 'the last 7 days' : 'the last ' + Math.round(hours / 24) + ' days', loaded: feats.length > 0, source: 'NASA FIRMS (VIIRS / MODIS)', status: 'Observed · satellite' };
    };

    // ---------- public ----------

    const read = async ({ center }) => {
        const key = center.map(v => v.toFixed(3)).join(',');
        if (cache.has(key)) return cache.get(key);
        const [rainR, stormR] = await Promise.all([
            // the place record reads ERA5 once for the place; share it
            soft(() => window.PlaceRecord ? window.PlaceRecord.rain(center) : rainRead(center)),
            window.StormHistory ? soft(() => window.StormHistory.near({ center, radiusKm: 100, sinceSeason: 1980 })) : { ok: false, error: 'storm archive not loaded' },
        ]);
        const res = { ok: true, rain: rainR.ok ? Object.assign({ ok: true }, rainR.data) : { ok: false, error: rainR.error },
            fires: firesNear(center, 100), storms: stormR.ok ? stormR.data : { ok: false, error: stormR.error }, center, readAt: new Date().toISOString() };
        cache.set(key, res);
        return res;
    };

    const init = (m) => { map = m; console.log('[CountryLens] ready'); };

    return { init, read, firesNear };
})();

window.CountryLens = CountryLens;
