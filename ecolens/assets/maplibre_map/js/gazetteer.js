/* ============================================================
   Gazetteer — says where something is, anywhere on Earth:
   "35 km NE of Nyeri, Kenya", "near Kelowna, BC".

   data/gazetteer.json is built by ecolens/tools/scenes/build_gazetteer.py
   from GeoNames (CC BY 4.0): every place of 15,000 people or more, plus
   smaller towns where nothing bigger lies within 80 km. It replaces a
   hand-kept list of about 200 cities that was dense in North America
   and named African, Australian and South American fires after cities
   hundreds of kilometres away, or by bare coordinates.
   ============================================================ */

const Gazetteer = (() => {
    'use strict';

    let data = null;            // { names[], x[], y[], r[], pop[], regions[] }
    const grid = new Map();     // "lat,lon" 1-degree bucket -> indices

    const toR = Math.PI / 180;
    function km(lat1, lon1, lat2, lon2) {
        const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
        return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
    }
    function bearing(lat1, lon1, lat2, lon2) {
        const y = Math.sin((lon2 - lon1) * toR) * Math.cos(lat2 * toR);
        const x = Math.cos(lat1 * toR) * Math.sin(lat2 * toR) - Math.sin(lat1 * toR) * Math.cos(lat2 * toR) * Math.cos((lon2 - lon1) * toR);
        const deg = (Math.atan2(y, x) / toR + 360) % 360;
        return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
    }

    // One transient failure at start-up (a busy server, a dropped socket)
    // must not leave every event without its towns: three tries, backing off.
    const fetchRetry = (attempt = 0) => fetch('data/gazetteer.json')
        .then(r => { if (!r.ok) throw new Error('gazetteer ' + r.status); return r.json(); })
        .catch(e => { if (attempt >= 2) throw e; return new Promise(res => setTimeout(res, 1500 * (attempt + 1))).then(() => fetchRetry(attempt + 1)); });
    const ready = fetchRetry()
        .then(j => {
            const names = j.names.split('|');
            const n = names.length;
            const x = new Float32Array(n), y = new Float32Array(n);
            for (let i = 0; i < n; i++) {
                x[i] = j.xy[2 * i] / 100; y[i] = j.xy[2 * i + 1] / 100;
                const k = Math.floor(y[i]) + ',' + Math.floor(x[i]);
                let b = grid.get(k);
                if (!b) grid.set(k, b = []);
                b.push(i);
            }
            data = { names, x, y, r: j.r, pop: j.pop, regions: j.regions };
            try { document.dispatchEvent(new CustomEvent('ecolens:gazetteer')); } catch (e) { /* old engines */ }
            // Event cards built before the names arrived get rebuilt with them.
            setTimeout(() => { try { window.EcoLensEventIntelligence && window.EcoLensEventIntelligence.refresh(); } catch (e) { /* not up yet */ } }, 0);
            return true;
        })
        .catch(e => { console.warn('[Gazetteer] unavailable, falling back:', e.message); return false; });

    /**
     * The place to describe a point by. A bigger town wins over a closer
     * village only when it is not much farther (score = distance divided
     * by 1 + 0.6 x the size class, 0-4), so a point inside a metropolis is
     * named for the city, not a suburb that happens to sit a little closer,
     * while a fire in the countryside keeps the nearest town's name.
     */
    function nearest(lat, lon, maxKm = 400) {
        if (!data) return null;
        const la = Math.floor(lat), lo = Math.floor(lon);
        const cosLat = Math.max(0.05, Math.cos(lat * toR));
        let best = null, bestScore = Infinity;
        const seen = new Set();
        for (const ring of [1, 2, 4, Math.ceil(maxKm / 111)]) {
            const lonRing = Math.min(180, Math.ceil(ring / cosLat));
            for (let dy = -ring; dy <= ring; dy++) {
                for (let dx = -lonRing; dx <= lonRing; dx++) {
                    let lx = lo + dx;
                    if (lx < -180) lx += 360; else if (lx >= 180) lx -= 360;
                    const key = (la + dy) + ',' + lx;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const b = grid.get(key);
                    if (!b) continue;
                    for (const i of b) {
                        const d = km(lat, lon, data.y[i], data.x[i]);
                        if (d > maxKm) continue;
                        const score = d / (1 + 0.6 * data.pop[i]);
                        if (score < bestScore) { bestScore = score; best = { i, d }; }
                    }
                }
            }
            // Everything within ring*111 km has been seen; nothing farther
            // can score below its distance / 3.4.
            if (best && bestScore <= ring * 111 / 3.4) break;
        }
        if (!best) return null;
        const i = best.i;
        return { name: data.names[i], region: data.regions[data.r[i]], lat: data.y[i], lon: data.x[i], km: best.d };
    }

    /** "near Kelowna, BC" / "35 km NE of Nyeri, Kenya", or null when nothing lies within maxKm. */
    function label(lat, lon, maxKm = 400) {
        const p = nearest(lat, lon, maxKm);
        if (!p) return null;
        const where = p.name + ', ' + p.region;
        if (p.km < 8) return 'near ' + where;
        const d = p.km < 30 ? Math.round(p.km) : Math.round(p.km / 5) * 5;
        return d + ' km ' + bearing(p.lat, p.lon, lat, lon) + ' of ' + where;
    }

    /**
     * Every gazetteer place inside a bbox [west, south, east, north]:
     * [{ name, region, lon, lat, pop }] with pop the GeoNames size class
     * 0-4. Used by the event record to name the towns inside a published
     * hazard polygon (point-in-polygon runs on the caller's side).
     */
    function within(bbox) {
        if (!data) return [];
        const [w, s, e, n] = bbox;
        const out = [];
        for (let la = Math.floor(s); la <= Math.floor(n); la++) {
            for (let lo = Math.floor(w); lo <= Math.floor(e); lo++) {
                const b = grid.get(la + ',' + lo);
                if (!b) continue;
                for (const i of b) {
                    const x = data.x[i], y = data.y[i];
                    if (x < w || x > e || y < s || y > n) continue;
                    out.push({ name: data.names[i], region: data.regions[data.r[i]], lon: x, lat: y, pop: data.pop[i] });
                }
            }
        }
        return out;
    }

    /** Every listed town with exactly this name. */
    const named = (name) => { if (!data) return []; const n = name.toLowerCase(), out = []; data.names.forEach((x, i) => { if (x.toLowerCase() === n) out.push({ name: x, region: data.regions[data.r[i]], lon: data.x[i], lat: data.y[i], pop: data.pop[i] }); }); return out; };

    return { ready, nearest, label, within, named, isReady: () => !!data };
})();

window.Gazetteer = Gazetteer;
