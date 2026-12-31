/* ============================================================
   EcoLens storm history — past tropical cyclones near a place, from
   the IBTrACS best-track archive (NOAA NCEI, v04r01, since 1980).

   The archive is pre-indexed per basin by ecolens/tools/ibtracs/
   build_ibtracs.py into web/data/ibtracs/<BASIN>.json (6-hourly main
   track points, wind in knots as reported by the WMO agency). The
   browser loads only the basins whose extent reaches the place and
   lists every storm whose track passed within a radius, with its
   closest distance, the wind at that point and the date. Status:
   Observed · best track. A storm that passed near is not a storm
   that did damage; impacts live in the GDACS record, not here.
   ============================================================ */

const StormHistory = (() => {
    'use strict';

    // Production serves the map at /assets/assets/maplibre_map/ and web/ at the
    // site root; a local server rooted at ecolens/ serves it at ../../web/.
    const ROOT = /\/assets\/assets\//.test(location.pathname) ? '/' : '../../web/';
    const cache = new Map();
    let index = null;

    const km = (lat1, lon1, lat2, lon2) => {
        const R = 6371, toR = Math.PI / 180;
        const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
    };

    const getJSON = async (path) => {
        if (cache.has(path)) return cache.get(path);
        const r = await fetch(new URL(ROOT + path, location.href).href, { signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + path);
        const j = await r.json();
        cache.set(path, j);
        return j;
    };

    /**
     * near({ center:[lon,lat], radiusKm, sinceSeason }) →
     *   { ok, storms:[{ sid, name, season, basin, agency, maxKt, closestKm, windKt, at, hours }], basins, source, built, radiusKm }
     */
    const near = async ({ center, radiusKm = 100, sinceSeason = 1980 }) => {
        const [lon, lat] = center;
        try {
            index = index || await getJSON('data/ibtracs/index.json');
        } catch (e) {
            return { ok: false, error: 'storm archive not reachable (' + e.message + ')' };
        }
        const margin = radiusKm / 100 + 1;
        const basins = Object.entries(index.basins || {}).filter(([, b]) => {
            const [w, s, e, n] = b.bbox;
            return lon >= w - margin && lon <= e + margin && lat >= s - margin && lat <= n + margin;
        }).map(([k]) => k);
        const storms = [];
        for (const basin of basins) {
            let file;
            try { file = await getJSON('data/ibtracs/' + basin + '.json'); } catch (e) { continue; }
            for (const st of file.storms) {
                if (st.season < sinceSeason) continue;
                let best = null;
                for (const p of st.t) {
                    const d = km(lat, lon, p[1] / 100, p[0] / 100);
                    if (d <= radiusKm && (!best || d < best.closestKm)) best = { closestKm: Math.round(d), windKt: p[2], hours: p[3] };
                }
                if (!best) continue;
                const at = new Date(Date.parse(st.start) + best.hours * 3600000);
                storms.push({ sid: st.sid, name: st.name, season: st.season, basin: st.basin, agency: st.agency, maxKt: st.maxKt,
                    closestKm: best.closestKm, windKt: best.windKt, at: at.toISOString(), hours: best.hours });
            }
        }
        storms.sort((a, b) => b.season - a.season || a.closestKm - b.closestKm);
        return { ok: true, storms, basins, radiusKm, source: index.source, url: index.url, built: index.built, wind: index.wind };
    };

    const kmh = (kt) => kt > 0 ? Math.round(kt * 1.852) : null;
    const category = (kt) => kt < 0 ? 'wind not reported' : kt < 34 ? 'depression' : kt < 64 ? 'storm force' : kt < 96 ? 'hurricane force' : 'major hurricane force';

    /** The whole path of storms already found by near(): [{ sid, line:[[lon,lat],…] }]. */
    const paths = async (storms) => {
        const want = new Set(storms.map(s => s.sid)), out = [];
        for (const basin of new Set(storms.map(s => s.basin))) {
            let f; try { f = await getJSON('data/ibtracs/' + basin + '.json'); } catch (e) { continue; }
            f.storms.forEach(s => { if (want.has(s.sid)) out.push({ sid: s.sid, line: s.t.map(p => [p[0] / 100, p[1] / 100]) }); });
        }
        return out;
    };

    return { paths, near, kmh, category, ROOT };
})();

window.StormHistory = StormHistory;
