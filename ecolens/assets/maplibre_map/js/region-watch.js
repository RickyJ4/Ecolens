/* ============================================================
   EcoLens region watch — what is happening around a place this week,
   said in plain words and shown on the map.

   It reads the region the place belongs to (Metro Vancouver, the
   Province of Piura, Mombasa County: the administrative area 20 to 350
   km across, from OpenStreetMap through Nominatim, or a 50 km circle),
   then runs fixed rules over public data and keeps only what is
   unusual for this place at this time of year:

   - rain and snow coming this week, heat, cold and wind: the Open-Meteo
     forecast at the place and on a 7 × 7 grid over the region, against
     the place's own record for the time of year (PlaceRecord.season,
     ERA5 since 1940).  Forecast.
   - a dry or wet spell: the last 90 days against 1991–2020.  Modelled.
   - official warnings: Environment Canada (Canada), the US National
     Weather Service (United States).  Official.
   - a river running high: GloFAS river flow forecast through the
     Open-Meteo flood API, against the same weeks in 2006–2025.  Forecast.
   - elsewhere right now: one line per country from the GDACS alert wire
     already on the map.  Official.

   Sentences are fixed patterns filled with these numbers; nothing is
   written ahead of time or guessed, and a week with nothing unusual says
   so. Each finding can draw itself on the map.
   ============================================================ */

const RegionWatch = (() => {
    'use strict';

    let map = null;
    const NOMINATIM = 'https://nominatim.openstreetmap.org/reverse';
    const FORECAST = 'https://api.open-meteo.com/v1/forecast';
    const FLOOD = 'https://flood-api.open-meteo.com/v1/flood';
    const ECCC = 'https://api.weather.gc.ca/collections/weather-alerts/items';
    const NWS = 'https://api.weather.gov/alerts/active';
    const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/';
    const KEEP = { region: 30 * 86400000, forecast: 3 * 3600000, river: 14 * 86400000 };
    const GRID = 7;

    const iso = (d) => d.toISOString().slice(0, 10);
    const keyOf = ([lon, lat]) => lat.toFixed(2) + ',' + lon.toFixed(2);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const km = (a, b) => {
        const R = 6371, d2r = Math.PI / 180;
        const dLat = (b[1] - a[1]) * d2r, dLon = (b[0] - a[0]) * d2r;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * d2r) * Math.cos(b[1] * d2r) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    };
    const getJSON = async (url, ms = 25000, headers) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: headers || {} });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    };
    const stored = (k, keep) => {
        try {
            const v = JSON.parse(localStorage.getItem('ecolens-rw1:' + k) || 'null');
            return v && Date.now() - v.at < keep ? v.data : null;
        } catch (e) { return null; }
    };
    const store = (k, data) => {
        try { localStorage.setItem('ecolens-rw1:' + k, JSON.stringify({ at: Date.now(), data })); }
        catch (e) {
            // full: drop this module's oldest entries and try once more
            try {
                Object.keys(localStorage).filter(x => x.startsWith('ecolens-rw1:')).sort().slice(0, 10).forEach(x => localStorage.removeItem(x));
                localStorage.setItem('ecolens-rw1:' + k, JSON.stringify({ at: Date.now(), data }));
            } catch (e2) { /* private mode */ }
        }
    };
    const dayName = (t) => { const d = new Date(t + 'T12:00:00Z'); return isNaN(d) ? t : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); };
    const longDate = (t) => { const d = new Date(String(t).slice(0, 10) + 'T12:00:00Z'); return isNaN(d) ? String(t || '') : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); };
    const deg = (v) => (v < 0 ? '−' : '') + Math.abs(Math.round(v)) + ' °C';
    const mm = (v) => Math.round(v) + ' mm';
    const fmtN = (v) => Math.round(v).toLocaleString('en-CA');

    // ---------- geometry ----------

    const ringsOf = (g) => !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    const inRing = (pt, ring) => {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) inside = !inside;
        }
        return inside;
    };
    const inside = (pt, g) => ringsOf(g).some(poly => poly.length && inRing(pt, poly[0]) && !poly.slice(1).some(h => inRing(pt, h)));
    // keep a stored outline small: at most ~1,500 points per ring
    const thin = (g) => {
        const t = (ring) => { const step = Math.ceil(ring.length / 1500); if (step <= 1) return ring; const out = ring.filter((p, i) => i % step === 0); out.push(ring[ring.length - 1]); return out; };
        if (g.type === 'Polygon') return { type: 'Polygon', coordinates: g.coordinates.map(t) };
        if (g.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: g.coordinates.map(p => p.map(t)) };
        return null;
    };
    const circle = ([lon, lat], rKm) => {
        const ring = [];
        for (let i = 0; i <= 48; i++) {
            const a = i / 48 * 2 * Math.PI;
            ring.push([lon + rKm / (111 * Math.cos(lat * Math.PI / 180)) * Math.cos(a), lat + rKm / 111 * Math.sin(a)]);
        }
        return { type: 'Polygon', coordinates: [ring] };
    };
    const extentKm = (b) => { const [w, s, e, n] = b; const mid = (s + n) / 2; return Math.max((e - w) * 111 * Math.cos(mid * Math.PI / 180), (n - s) * 111); };

    // ---------- the region ----------

    const tidy = (name) => String(name || '').replace(/ Regional District$/, '').replace(/^Regional District of /, '').trim();
    let lastNominatim = 0;
    const reverse = async ([lon, lat], zoom) => {
        // Nominatim asks for at most one request a second
        const wait = lastNominatim + 1100 - Date.now();
        if (wait > 0) await sleep(wait);
        lastNominatim = Date.now();
        const j = await getJSON(NOMINATIM + '?format=jsonv2&zoom=' + zoom + '&polygon_geojson=1&polygon_threshold=0.005&accept-language=en&lat=' + lat.toFixed(4) + '&lon=' + lon.toFixed(4), 15000);
        if (!j || !j.boundingbox || !j.geojson) return null;
        const bb = j.boundingbox.map(Number);   // south, north, west, east
        const bbox = [bb[2], bb[0], bb[3], bb[1]];
        const a = j.address || {};
        return { name: tidy(j.name || a.county || a.state_district || a.state), bbox, km: extentKm(bbox), geom: (j.geojson.type === 'Polygon' || j.geojson.type === 'MultiPolygon') ? thin(j.geojson) : null,
            country: a.country || '', cc: (a.country_code || '').toLowerCase(), state: a.state || '' };
    };
    // The country alone: a far lighter question than a boundary, asked when the boundary lookup failed.
    const countryOnly = async ([lon, lat]) => {
        const wait = lastNominatim + 1100 - Date.now();
        if (wait > 0) await sleep(wait);
        lastNominatim = Date.now();
        const j = await getJSON(NOMINATIM + '?format=jsonv2&zoom=3&accept-language=en&lat=' + lat.toFixed(4) + '&lon=' + lon.toFixed(4), 12000);
        const a = (j && j.address) || {};
        return a.country_code ? { cc: String(a.country_code).toLowerCase(), country: a.country || '', state: a.state || '' } : null;
    };
    const regionFor = async (center, placeName) => {
        const k = 'region:' + keyOf(center);
        const hit = stored(k, KEEP.region);
        // a stored region without a country is trusted only when the lookup itself said "no country here" (open sea)
        if (hit && (hit.cc || hit.noCountry)) return hit;
        let pick = null, any = null, failed = false;
        for (const z of [8, 5]) {
            let r = null;
            try { r = await reverse(center, z); } catch (e) { r = null; failed = true; }
            if (!r) continue;
            any = any || r;
            if (r.geom && r.km >= 20 && r.km <= 350 && inside(center, r.geom)) { pick = r; break; }
            if (r.km > 350) break;   // the next level up is bigger still
        }
        const res = pick
            ? { name: pick.name, kind: 'area', bbox: pick.bbox, km: Math.round(pick.km), geom: pick.geom, country: pick.country, cc: pick.cc, state: pick.state }
            : { name: 'around ' + placeName, kind: 'circle', bbox: [center[0] - 0.45 / Math.cos(center[1] * Math.PI / 180), center[1] - 0.45, center[0] + 0.45 / Math.cos(center[1] * Math.PI / 180), center[1] + 0.45], km: 100,
                geom: circle(center, 50), country: any ? any.country : '', cc: any ? any.cc : '', state: any ? any.state : '' };
        res.source = pick ? 'OpenStreetMap boundary through Nominatim' : 'a 50 km circle around the place (no boundary of a useful size was found)';
        // A lookup that did not answer is not "outside Canada and the United States".
        if (!res.cc && failed) {
            let c = null;
            try { c = await countryOnly(center); } catch (e) { c = null; }
            // the country is never guessed from a nearby town: across a border that names the wrong one
            if (c) { res.cc = c.cc; res.country = c.country; res.state = res.state || c.state || ''; }
        }
        res.ccUnknown = !res.cc && failed;      // the lookup failed and nothing else could tell
        res.noCountry = !res.cc && !failed;     // the lookup answered: no country here
        // only a complete answer is kept for 30 days; a failed one is asked again on the next visit
        if (pick || !failed) store(k, res);
        return res;
    };

    // ---------- the forecast: the place and a grid over the region ----------

    const gridFor = (region, center) => {
        // the region's box with a margin, kept between ~60 and ~260 km across
        let [w, s, e, n] = region.bbox;
        const cos = Math.cos(center[1] * Math.PI / 180);
        const padX = (e - w) * 0.08, padY = (n - s) * 0.08;
        w -= padX; e += padX; s -= padY; n += padY;
        const minX = 0.6 / cos, minY = 0.6, maxX = 2.4 / cos, maxY = 2.4;
        const cx = (w + e) / 2, cy = (s + n) / 2;
        const hx = Math.min(maxX, Math.max(minX, e - w)) / 2, hy = Math.min(maxY, Math.max(minY, n - s)) / 2;
        return [cx - hx, cy - hy, cx + hx, cy + hy];
    };
    const forecastFor = async (region, center) => {
        const k = 'fc2:' + keyOf(center);
        const hit = stored(k, KEEP.forecast);
        if (hit) return hit;
        // region null: the place alone, at once, while the region boundary is still being looked up
        const g = region ? gridFor(region, center) : null;
        const lats = [center[1]], lons = [center[0]];
        // one point every ~10 km (the regional models' cell), 7 to 14 a side
        let nx = 0, ny = 0;
        if (g) {
            const cos = Math.cos(center[1] * Math.PI / 180);
            nx = Math.max(GRID, Math.min(14, Math.round((g[2] - g[0]) * cos / 0.1) + 1));
            ny = Math.max(GRID, Math.min(14, Math.round((g[3] - g[1]) / 0.1) + 1));
            for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
                lats.push(+(g[1] + (g[3] - g[1]) * i / (ny - 1)).toFixed(3));
                lons.push(+(g[0] + (g[2] - g[0]) * j / (nx - 1)).toFixed(3));
            }
        }
        const j = await getJSON(FORECAST + '?latitude=' + lats.join(',') + '&longitude=' + lons.join(',') +
            '&daily=precipitation_sum,snowfall_sum,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max,precipitation_probability_max&forecast_days=7&timezone=auto', 30000);
        const list = Array.isArray(j) ? j : [j];
        const sum = (a) => a.reduce((t, v) => t + (v || 0), 0);
        const pt = (x, i) => ({ lat: lats[i], lon: lons[i], elev: x.elevation, rain7: Math.round(sum(x.daily.precipitation_sum)), snow7: Math.round(sum(x.daily.snowfall_sum)),
            tmax: Math.max(...x.daily.temperature_2m_max.filter(v => v != null)), tmin: Math.min(...x.daily.temperature_2m_min.filter(v => v != null)),
            gust: Math.max(...x.daily.wind_gusts_10m_max.filter(v => v != null)),
            d: x.daily.precipitation_sum.map(v => v == null ? null : Math.round(v * 10) / 10), ds: x.daily.snowfall_sum.map(v => v == null ? null : Math.round(v * 10) / 10) });
        const p = list[0].daily;
        const place = Object.assign(pt(list[0], 0), { days: p.time.map((t, i) => ({ date: t, rain: p.precipitation_sum[i], snow: p.snowfall_sum[i], tmax: p.temperature_2m_max[i], tmin: p.temperature_2m_min[i], gust: p.wind_gusts_10m_max[i], chance: p.precipitation_probability_max[i] })) });
        const grid = !g ? [] : list.slice(1).map((x, i) => Object.assign(pt(x, i + 1), { inRegion: inside([lons[i + 1], lats[i + 1]], region.geom) }));
        const res = { place, grid, bbox: g, nx, ny, partial: !g, issued: new Date().toISOString(), source: 'Open-Meteo forecast (national weather services\' models, best match for each spot)' };
        if (g) store(k, res);
        return res;
    };

    // The European ensemble (51 runs, 0.25°) at the place: how sure the week's total is.
    const ENS = 'https://ensemble-api.open-meteo.com/v1/ensemble';
    const ensembleFor = async (center) => {
        const k = 'ens:' + keyOf(center);
        const hit = stored(k, KEEP.forecast);
        if (hit) return hit;
        const j = await getJSON(ENS + '?latitude=' + center[1].toFixed(4) + '&longitude=' + center[0].toFixed(4) + '&models=ecmwf_ifs025&daily=precipitation_sum&forecast_days=7&timezone=auto', 25000);
        const d = j.daily || {};
        const totals = Object.keys(d).filter(x => x.startsWith('precipitation_sum')).map(x => (d[x] || []).reduce((t, v) => t + (v || 0), 0)).filter(v => isFinite(v)).sort((a, b) => a - b);
        if (totals.length < 20) throw new Error('ensemble too small');
        const q = (p) => totals[Math.min(totals.length - 1, Math.round(p * (totals.length - 1)))];
        const res = { n: totals.length, p10: Math.round(q(0.1)), p50: Math.round(q(0.5)), p90: Math.round(q(0.9)), totals: totals.map(v => Math.round(v)), from: (d.time || [])[0], to: (d.time || [])[6],
            source: 'Open-Meteo ensemble API, ECMWF IFS 0.25° ensemble (51 runs)' };
        store(k, res);
        return res;
    };

    // ---------- official warnings ----------

    // a warning area touches the region: one of its corners is inside, or the place is inside it
    const touches = (g, region, center) => {
        if (!g) return false;
        if (inside(center, g)) return true;
        if (!region.geom) return true;
        for (const poly of ringsOf(g)) {
            const ring = poly[0] || [];
            const step = Math.max(1, Math.floor(ring.length / 150));
            for (let i = 0; i < ring.length; i += step) if (inside(ring[i], region.geom)) return true;
        }
        return false;
    };
    const alertsFor = async (region, center) => {
        if (region.cc === 'ca') return caAlerts(region, center);
        if (region.cc === 'us') return usAlerts(center);
        if (region.ccUnknown) {
            // The country could not be looked up. Ask both services rather than assume "abroad":
            // the US one refuses points it does not cover, the Canadian one only lists Canadian areas.
            try { return Object.assign(await usAlerts(center), { guessed: true }); } catch (e) { /* not a US point, or no answer */ }
            try { const c = await caAlerts(region, center); if (c.inBox) return Object.assign(c, { guessed: true }); } catch (e) { /* no answer */ }
            return { ok: false, unknown: true, error: 'the country lookup did not answer' };
        }
        return { ok: true, list: [], applies: false };
    };
    const caAlerts = async (region, center) => {
        {
            const [w, s, e, n] = region.bbox;
            const j = await getJSON(ECCC + '?f=json&limit=200&bbox=' + [w, s, e, n].map(v => v.toFixed(3)).join(','), 20000);
            const now = Date.now();
            const live = (j.features || []).filter(f => {
                const p = f.properties || {};
                return !/ended|cancel/i.test(p.status_en || '') && (!p.expiration_datetime || Date.parse(p.expiration_datetime) > now) && touches(f.geometry, region, center);
            });
            const groups = new Map();
            for (const f of live) {
                const p = f.properties;
                const key = p.alert_name_en || p.alert_short_name_en || 'alert';
                if (!groups.has(key)) groups.set(key, { name: key, type: p.alert_type || '', colour: (p.risk_colour_en || '').toLowerCase(), areas: [], until: p.expiration_datetime, text: p.alert_text_en || '', features: [] });
                const g = groups.get(key);
                if (p.feature_name_en && !g.areas.includes(p.feature_name_en)) g.areas.push(p.feature_name_en);
                if (f.geometry) g.features.push({ type: 'Feature', properties: { name: key }, geometry: f.geometry });
            }
            return { ok: true, list: Array.from(groups.values()), by: 'Environment and Climate Change Canada', url: 'https://weather.gc.ca/', inBox: (j.features || []).length };
        }
    };
    const usAlerts = async (center) => {
        {
            const j = await getJSON(NWS + '?point=' + center[1].toFixed(4) + ',' + center[0].toFixed(4), 20000, { Accept: 'application/geo+json' });
            const groups = new Map();
            for (const f of (j.features || [])) {
                const p = f.properties || {};
                const key = p.event || 'alert';
                if (!groups.has(key)) groups.set(key, { name: key, type: /warning/i.test(key) ? 'warning' : /watch/i.test(key) ? 'watch' : 'advisory', colour: p.severity === 'Extreme' ? 'red' : p.severity === 'Severe' ? 'orange' : 'yellow', areas: [], until: p.ends || p.expires, text: p.headline || '', features: [] });
                const g = groups.get(key);
                String(p.areaDesc || '').split(';').map(x => x.trim()).filter(Boolean).forEach(a => { if (!g.areas.includes(a)) g.areas.push(a); });
                if (f.geometry) g.features.push({ type: 'Feature', properties: { name: key }, geometry: f.geometry });
            }
            return { ok: true, list: Array.from(groups.values()), by: 'US National Weather Service', url: 'https://www.weather.gov/' };
        }
    };

    // ---------- the river ----------

    const riverFor = async (center) => {
        const k = 'river:' + keyOf(center);
        let hist = stored(k, KEEP.river);
        const q = 'latitude=' + center[1].toFixed(4) + '&longitude=' + center[0].toFixed(4);
        if (!hist) {
            // 20 years of daily flow is about 520 of the free archive's calls: it goes
            // after the place's weather read has had its minute, and is kept two weeks
            const B = window.PlaceRecord && window.PlaceRecord.budget;
            if (B) {
                await sleep(2500);
                for (let i = 0; i < 4; i++) { const w = B.wait(520); if (!w) break; if (w > 180000) throw new Error('the free archive allowance is used up for now'); await sleep(w + 1000); }
                B.note(520);
            }
            const last = new Date().getUTCFullYear() - 1;
            const h = await getJSON(FLOOD + '?' + q + '&daily=river_discharge&start_date=' + (last - 19) + '-01-01&end_date=' + last + '-12-31', 45000);
            const t = h.daily.time, v = h.daily.river_discharge;
            hist = { lat: h.latitude, lon: h.longitude, from: last - 19, to: last, t: [], v: [] };
            // keep only the values, rounded, to store compactly; day of year from the date
            for (let i = 0; i < t.length; i++) if (v[i] != null) { hist.t.push(t[i]); hist.v.push(Math.round(v[i])); }
            store(k, hist);
        }
        const f = await getJSON(FLOOD + '?' + q + '&daily=river_discharge,river_discharge_median,river_discharge_max&forecast_days=14&past_days=1', 20000);
        return { hist, fc: f.daily };
    };
    const riverRead = (r, center) => {
        if (!r || !r.hist || !r.hist.v.length || !r.fc) return null;
        const cellKm = km(center, [r.hist.lon, r.hist.lat]);
        const vals = r.hist.v.slice().sort((a, b) => a - b);
        const median = vals[Math.floor(vals.length / 2)];
        if (cellKm > 10 || median < 20) return null;   // no big river at this spot
        const doyOf = (t) => { const d = new Date(t + 'T00:00:00Z'); return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000); };
        const t0 = doyOf(iso(new Date()));
        const season = [];
        let top = null;
        for (let i = 0; i < r.hist.t.length; i++) {
            const v = r.hist.v[i];
            if (!top || v > top.value) top = { value: v, date: r.hist.t[i] };
            const dd = Math.abs(doyOf(r.hist.t[i]) - t0);
            if (Math.min(dd, 365 - dd) <= 20) season.push(v);
        }
        season.sort((a, b) => a - b);
        const q = (p) => season[Math.min(season.length - 1, Math.floor(p * (season.length - 1)))];
        const f = r.fc;
        const now = f.river_discharge[0];
        let peak = null;
        for (let i = 1; i < f.time.length; i++) {
            const v = f.river_discharge_median[i] != null ? f.river_discharge_median[i] : f.river_discharge[i];
            if (v != null && (!peak || v > peak.value)) peak = { value: v, date: f.time[i], high: f.river_discharge_max[i] };
        }
        if (!peak || now == null) return null;
        const share = season.filter(v => v < peak.value).length / season.length;
        return { now, peak, share, p90: q(0.9), p99: q(0.99), median: q(0.5), top, from: r.hist.from, to: r.hist.to, cellKm: Math.round(cellKm), lon: r.hist.lon, lat: r.hist.lat };
    };

    // ---------- load everything for a place ----------

    /** load(ctx, onUpdate) → the live state object; onUpdate(state) as each read lands. */
    const load = (ctx, onUpdate) => {
        const st = { key: keyOf(ctx.center), center: ctx.center, place: ctx.name, region: null, fc: null, alerts: null, river: null, errors: [] };
        lastState = st;
        const tell = () => { try { onUpdate(st); } catch (e) { console.warn('[RegionWatch] update failed', e); } };
        ensembleFor(ctx.center).then(e => { st.ens = e; tell(); }).catch(() => { st.ens = null; });
        // the place's own week first; the grid over the region follows once the boundary is known
        forecastFor(null, ctx.center).then(f => { if (!st.fc || st.fc.error) { st.fc = f; tell(); } }).catch(() => { /* the grid read reports errors */ });
        regionFor(ctx.center, ctx.name).then((region) => {
            st.region = region; tell();
            forecastFor(region, ctx.center).then(f => { st.fc = f; if (waiting && waiting.st === st) { const k = waiting.key; shown = null; show(st, k); } tell(); }).catch(e => { if (!st.fc || !st.fc.place) st.fc = { error: e.message }; st.errors.push('the forecast (' + e.message + ')'); tell(); });
            alertsFor(region, ctx.center).then(a => { st.alerts = a; tell(); }).catch(e => { st.alerts = { ok: false, error: e.message }; tell(); });
            // what matters here: the country's disaster record and what is going on now
            const prof = () => window.PlaceHazards ? window.PlaceHazards.profile(st, map).then(p => { if (lastState !== st) return; st.profile = p; tell(); }).catch(e => { st.profile = st.profile || { error: e.message, items: [] }; tell(); }) : null;
            if (!window.PlaceHazards) st.profile = { items: [] };
            prof(); setTimeout(prof, 9000); setTimeout(prof, 25000);
            // GDACS can be slow: after 12 s the week goes on without the country's record, which joins when it lands
            setTimeout(() => { if (lastState === st && st.profile === undefined) { st.profile = { items: [], late: true }; tell(); } }, 12000);
        }).catch(e => { st.region = { error: e.message }; st.profile = { items: [] }; tell(); });
        riverFor(ctx.center).then(r => { st.river = riverRead(r, ctx.center) || { none: true }; st.riverHist = st.river.none ? null : r.hist; tell(); }).catch(() => { st.river = { none: true }; tell(); });
        return st;
    };

    // ---------- the rules ----------

    const fracWords = (f) => f >= 1 ? 'more than all' : f >= 0.85 ? 'nearly all' : f >= 0.6 ? 'about two thirds' : f >= 0.4 ? 'about half' : f >= 0.25 ? 'about a third' : f >= 0.15 ? 'about a fifth' : f >= 0.05 ? 'a small part' : 'very little';
    const weekWords = (v, wq) => {
        if (!wq) return null;
        const [p10, p25, , p75, p90, p95, p99] = wq;
        return v >= p99 ? { rare: 3, t: 'one of the wettest weeks for this time of year (wetter than 99 in 100 since 1991)' }
            : v >= p95 ? { rare: 2, t: 'wetter than 95 in 100 weeks at this time of year' }
            : v >= p90 ? { rare: 1, t: 'wetter than 9 in 10 weeks at this time of year' }
            : v >= p75 ? { rare: 0, t: 'a wetter week than usual for this time of year' }
            : v >= p25 ? { rare: 0, t: 'about a normal week for this time of year' }
            : v >= p10 ? { rare: 0, t: 'a drier week than usual for this time of year', dry: true }
            : { rare: 1, t: 'one of the driest weeks for this time of year', dry: true };
    };
    // "near Squamish, BC" or "35 km E of North Bend, WA", from the gazetteer
    const where = (lat, lon) => window.Gazetteer && window.Gazetteer.label ? window.Gazetteer.label(lat, lon, 120) : null;
    const spotWords = (p, placeElev) => {
        const t = where(p.lat, p.lon);
        const high = p.elev != null && placeElev != null && p.elev > placeElev + 300;
        return (high ? 'on high ground' + (t ? ' ' + t : '') + ' (' + fmtN(p.elev) + ' m)' : t || 'in the region');
    };

    /**
     * findings(st, weather) → { headline, lede, items:[{ key, score, title, text, chip, layer }], pending:[] }
     * weather is PlaceRecord.weather(center) (may be busy or missing).
     */
    const findings = (st, weather) => {
        const items = [];
        const w = weather && weather.ok ? weather : null;
        const sea = w && w.season;
        const R = st.region && !st.region.error ? st.region : null;
        const rname = R ? R.name : 'the area';
        const fc = st.fc && !st.fc.error ? st.fc : null;
        const P = fc && fc.place;
        const pending = [];
        if (!R && !(st.region && st.region.error)) pending.push('the region');
        if (!st.fc) pending.push('the week\'s forecast');
        if (!weather || (weather.busy && !weather.ok)) pending.push('the record since 1940');
        if (R && st.profile === undefined) pending.push('what ' + (R.country || 'the country') + ' has faced recently');
        const pf = st.profile && !st.profile.error ? st.profile : null;
        const reg = fc ? fc.grid.filter(g => g.inRegion) : [];
        const regPts = reg.length >= 3 ? reg : (fc ? fc.grid : []);
        const regMax = (k) => regPts.reduce((b, g) => !b || g[k] > b[k] ? g : b, null);

        // 1. a dry or wet spell, the last 90 days
        const r90 = w && w.rain && w.rain.ratio != null ? w.rain : null;
        let spell = null;
        if (r90) {
            const wetter = r90.ofYears - r90.drierYears;
            // a spell is news only in a season that brings real rain: 56 mm against a usual 27 mm in a dry season is not
            const sizable = r90.normal90 >= 40 && Math.abs(r90.last90 - r90.normal90) >= 25;
            if (sizable && r90.ratio < 85 && r90.drierYears <= 3) spell = 'dry';
            else if (sizable && r90.ratio > 115 && wetter <= 3) spell = 'wet';
            if (spell) items.push({ key: 'spell', score: 55 + (3 - (spell === 'dry' ? r90.drierYears : wetter)) * 5,
                title: spell === 'dry' ? 'A dry spell: ' + r90.ratio + '% of the usual rain' : 'A wet spell: ' + r90.ratio + '% of the usual rain',
                text: 'The last 90 days brought ' + mm(r90.last90) + ' of rain to ' + esc(st.place) + ', against ' + mm(r90.normal90) + ' in an average year for these dates; ' +
                    (spell === 'dry' ? (r90.drierYears === 0 ? 'no year in 1991–2020 was this dry.' : 'only ' + r90.drierYears + ' of ' + r90.ofYears + ' years in 1991–2020 ' + (r90.drierYears === 1 ? 'was' : 'were') + ' drier.') : (wetter === 0 ? 'no year in 1991–2020 was this wet.' : 'only ' + wetter + ' of ' + r90.ofYears + ' years in 1991–2020 ' + (wetter === 1 ? 'was' : 'were') + ' wetter.')),
                chip: 'Record since 1940', layer: null });
        }

        // 2. rain coming this week
        let wk = null;
        if (P) {
            wk = sea ? weekWords(P.rain7, sea.week) : null;
            let three = 0, threeAt = null;
            for (let i = 0; i + 2 < P.days.length; i++) { const v = (P.days[i].rain || 0) + (P.days[i + 1].rain || 0) + (P.days[i + 2].rain || 0); if (v > three) { three = v; threeAt = P.days[i].date; } }
            const heavy = sea && sea.threeP99 && three >= sea.threeP99 && three >= 20;
            const wet = P.days.filter(d => (d.rain || 0) >= 1).length;
            const mx = regMax('rain7');
            const where = mx && mx.rain7 > P.rain7 * 1.5 ? ' Most rain falls ' + spotWords(mx, P.elev) + ': up to ' + mm(mx.rain7) + '.' : '';
            const typical = sea && sea.week ? ' A typical week here at this time of year brings about ' + mm(sea.week[2]) + '.' : '';
            items.push({ key: 'rain', score: heavy ? 78 : P.rain7 < 10 && !(wk && wk.dry && wk.rare) ? 26 : wk ? [30, 50, 62, 72][wk.rare] + (wk.dry ? -8 : 0) : 25,  // a few mm is never the story, however rare
                title: heavy ? 'Heavy rain coming: ' + mm(three) + ' in three days' : P.rain7 >= 1 ? 'Rain coming: about ' + mm(P.rain7) + ' this week' : 'A dry week ahead',
                text: (P.rain7 >= 1 ? 'About ' + mm(P.rain7) + ' of rain is forecast for ' + esc(st.place) + ' over the next 7 days, on ' + wet + ' of 7 days' + (heavy ? ', ' + mm(three) + ' of it in the three days from ' + dayName(threeAt) : '') + '.' : 'Almost no rain is forecast for ' + esc(st.place) + ' over the next 7 days.') +
                    (wk && P.rain7 >= 10 ? ' That is ' + wk.t + '.' : '') + typical + where +
                    (st.ens ? ' The European ensemble\'s ' + st.ens.n + ' runs put this week between ' + mm(st.ens.p10) + ' and ' + mm(st.ens.p90) + ' at ' + esc(st.place) + ' for 8 in 10 of them.' : ''),
                chip: 'Forecast', layer: 'rain7' });
        }

        // 3. snow: in town when it is rare, on high ground when there is a lot
        if (P) {
            const smx = regMax('snow7');
            if (P.snow7 >= 1) {
                const rare = sea && sea.snowYears != null && sea.snowYears <= 10;
                items.push({ key: 'snow', score: rare ? 64 : 38, title: 'Snow in the forecast for ' + st.place + ': about ' + P.snow7 + ' cm',
                    text: 'About ' + P.snow7 + ' cm of snow is forecast over the next 7 days.' + (sea && sea.snowYears != null ? ' At this time of year it snowed here in ' + sea.snowYears + ' of the 30 years 1991–2020.' : ''),
                    chip: 'Forecast', layer: 'snow7' });
            } else if (smx && smx.snow7 >= 15) {
                items.push({ key: 'snow', score: 33, title: 'Snow on high ground: up to ' + smx.snow7 + ' cm',
                    text: 'Up to ' + smx.snow7 + ' cm of snow is forecast ' + spotWords(smx, P.elev) + ' this week. Mountain snow is water stored for the drier months.',
                    chip: 'Forecast', layer: 'snow7' });
            }
        }

        // 4. heat and cold for the time of year
        if (P && sea) {
            const hot = P.days.reduce((b, d) => d.tmax != null && (!b || d.tmax > b.tmax) ? d : b, null);
            const cold = P.days.reduce((b, d) => d.tmin != null && (!b || d.tmin < b.tmin) ? d : b, null);
            if (hot && sea.hottest && hot.tmax >= sea.hottest.value) items.push({ key: 'heat', score: 86, title: 'Record warmth for the time of year: ' + deg(hot.tmax),
                text: 'A high of ' + deg(hot.tmax) + ' is forecast for ' + dayName(hot.date) + ', warmer than any day from ' + sea.label + ' since 1940 (the warmest: ' + deg(sea.hottest.value) + ' on ' + longDate(sea.hottest.date) + ').', chip: 'Forecast', layer: null });
            else if (hot && hot.tmax >= sea.tmaxP99) items.push({ key: 'heat', score: 68, title: 'Unusually warm: ' + deg(hot.tmax) + ' on ' + dayName(hot.date),
                text: 'Warmer than 99 in 100 days from ' + sea.label + ' in 1991–2020.', chip: 'Forecast', layer: null });
            else if (hot && hot.tmax >= sea.tmaxP95) items.push({ key: 'heat', score: 46, title: 'Warm for the time of year: ' + deg(hot.tmax),
                text: 'A high of ' + deg(hot.tmax) + ' on ' + dayName(hot.date) + ' is warmer than 95 in 100 days from ' + sea.label + ' in 1991–2020.', chip: 'Forecast', layer: null });
            if (cold && sea.coldest && cold.tmin <= sea.coldest.value) items.push({ key: 'cold', score: 84, title: 'Record cold for the time of year: ' + deg(cold.tmin),
                text: 'A low of ' + deg(cold.tmin) + ' is forecast for ' + dayName(cold.date) + ', colder than any night from ' + sea.label + ' since 1940.', chip: 'Forecast', layer: null });
            else if (cold && cold.tmin <= sea.tminP01) items.push({ key: 'cold', score: 66, title: 'Unusually cold: ' + deg(cold.tmin) + ' on ' + dayName(cold.date),
                text: 'Colder than 99 in 100 nights from ' + sea.label + ' in 1991–2020.', chip: 'Forecast', layer: null });
            else if (cold && cold.tmin <= sea.tminP05) items.push({ key: 'cold', score: 44, title: 'Cold for the time of year: ' + deg(cold.tmin),
                text: 'A low of ' + deg(cold.tmin) + ' on ' + dayName(cold.date) + ' is colder than 95 in 100 nights from ' + sea.label + ' in 1991–2020.', chip: 'Forecast', layer: null });
            // wind
            const gust = P.days.reduce((b, d) => d.gust != null && (!b || d.gust > b.gust) ? d : b, null);
            if (gust && w.windiest && gust.gust >= w.windiest.value) items.push({ key: 'wind', score: 85, title: 'Record gusts possible: ' + Math.round(gust.gust) + ' km/h',
                text: 'Gusts of ' + Math.round(gust.gust) + ' km/h are forecast for ' + dayName(gust.date) + ', as strong as the strongest here since 1940 (' + Math.round(w.windiest.value) + ' km/h, ' + longDate(w.windiest.date) + ').', chip: 'Forecast', layer: null });
            else if (gust && sea.gustP99 && gust.gust >= sea.gustP99) items.push({ key: 'wind', score: 62, title: 'Strong winds: gusts of ' + Math.round(gust.gust) + ' km/h',
                text: 'Gusts of ' + Math.round(gust.gust) + ' km/h on ' + dayName(gust.date) + ' are stronger than on 99 in 100 days from ' + sea.label + ' in 1991–2020.', chip: 'Forecast', layer: null });
        }

        // 5. official warnings
        const al = st.alerts && st.alerts.ok ? st.alerts : null;
        if (al && al.list.length) {
            const rank = (a) => (a.type === 'warning' ? 90 : 66) + (a.colour === 'red' ? 8 : a.colour === 'orange' ? 4 : 0);
            al.list.slice().sort((a, b) => rank(b) - rank(a)).forEach((a, i) => {
                const name = a.name.charAt(0).toUpperCase() + a.name.slice(1);
                items.push({ key: 'alert' + i, score: rank(a) - i, title: name + ' in effect',
                    text: name + ' for ' + a.areas.slice(0, 4).join(', ') + (a.areas.length > 4 ? ' and ' + (a.areas.length - 4) + ' more areas' : '') + (a.until ? ', until ' + new Date(a.until).toLocaleString('en-CA', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).replace(/\.$/, '') : '') + '. Issued by ' + al.by + '.',
                    chip: 'Official', layer: a.features.length ? 'alert:' + a.name : null, link: al.url, alert: a });
            });
        }

        // 6. the river
        const rv = st.river && !st.river.none ? st.river : null;
        if (rv && rv.peak.value >= rv.now * 1.25 && rv.share >= 0.75) {
            const rare = rv.share >= 0.99 ? 2 : rv.share >= 0.9 ? 1 : 0;
            items.push({ key: 'river', score: [40, 60, 80][rare], title: 'The river is rising: about ' + fmtN(rv.peak.value) + ' m³/s by ' + dayName(rv.peak.date),
                text: 'River flow at ' + esc(st.place) + ' is forecast to rise from about ' + fmtN(rv.now) + ' to ' + fmtN(rv.peak.value) + ' m³/s (the upper end of the forecasts: ' + fmtN(rv.peak.high) + '), higher than on ' + Math.round(rv.share * 100) + ' in 100 days at this time of year in ' + rv.from + '–' + rv.to + '. Higher flow is not a flood: this says nothing about banks, dikes or small creeks.',
                chip: 'Forecast', layer: 'river' });
        }

        // what is going on around the place now (drought, storm, flood, fire), each with its own map
        if (pf && pf.items) pf.items.forEach(x => items.push(x));
        items.sort((a, b) => b.score - a.score);
        const wxLine = P ? ' The week\'s weather: about ' + mm(P.rain7) + ' of rain, highs near ' + deg(P.tmax) + ' and lows near ' + deg(P.tmin) + '.' : '';

        // the headline: pairs that make a story first, then the strongest finding
        const rain = items.find(x => x.key === 'rain');
        let headline, lede = '', headLayer = null, told = [];
        if (spell === 'dry' && P && r90 && P.rain7 >= Math.max(10, sea && sea.week ? sea.week[1] : 10)) {
            const short = r90.normal90 - r90.last90;
            const smx = regMax('snow7');
            headline = 'Dry for months, and the rain is coming'; headLayer = 'rain7'; told = ['spell', 'rain'];
            lede = esc(st.place) + ' has had ' + r90.ratio + '% of its usual rain over the last 90 days. About ' + mm(P.rain7) + ' is forecast this week: ' + fracWords(P.rain7 / short) + ' of the ' + mm(short) + ' shortfall.' +
                (smx && smx.snow7 >= 15 ? ' Up to ' + smx.snow7 + ' cm of snow is forecast ' + spotWords(smx, P.elev) + '.' : '');
        } else if (spell === 'dry' && wk && wk.dry) {
            headline = 'The dry spell carries on'; headLayer = 'rain7'; told = ['spell', 'rain'];
            lede = esc(st.place) + ' has had ' + r90.ratio + '% of its usual rain over the last 90 days, and ' + (P.rain7 >= 1 ? 'only about ' + mm(P.rain7) : 'almost none') + ' is forecast this week.';
        } else if (spell === 'wet' && rain && rain.score >= 50) {
            headline = 'Already wet, and more rain is coming'; headLayer = 'rain7'; told = ['spell', 'rain'];
            lede = esc(st.place) + ' has had ' + r90.ratio + '% of its usual rain over the last 90 days, and about ' + mm(P.rain7) + ' more is forecast this week.';
        } else if (items.length && items[0].score >= 44) {
            headline = items[0].title;
            lede = items[0].text + (!/^(rain|snow|heat|cold|wind|spell)$/.test(items[0].key) ? wxLine : ''); headLayer = items[0].layer; told = [items[0].key];
        } else if (P) {
            // a normal week: the map shows what this country goes through most, not rain by default
            const u = pf && pf.usual;
            const cn = pf && pf.country;
            const why = { burnt: 'ground burnt this month, because wildfires are the disaster alerts that come nearest ' + esc(st.place) + ' at this time of year',
                floodzone: 'where a rare river flood could reach, because floods are the disaster alerts that come nearest ' + esc(st.place) + ' at this time of year',
                dryground: 'how dry the soil is, because droughts are the disaster alerts that come nearest ' + esc(st.place) + ' at this time of year',
                faults: 'the active faults nearby, because earthquakes are the disaster alerts that come nearest ' + esc(st.place) };
            // nothing local stands out: snow if it is coming, else the soil against normal, which means something anywhere in any season
            const snowIt = items.find(x => x.key === 'snow');
            const quiet = !u && pf ? (snowIt ? 'snow7' : 'dryground') : null;
            const waitingRec = !!(st.profile && st.profile.late);
            headline = (/^around /.test(rname) ? 'A normal week ' : 'A normal week for ') + rname; headLayer = u ? u.layer : quiet || (pf ? null : 'rain7'); told = u || quiet ? [] : ['rain'];
            lede = 'About ' + mm(P.rain7) + ' of rain, highs near ' + deg(P.tmax) + ' and lows near ' + deg(P.tmin) + ' are forecast for ' + esc(st.place) + '. Nothing in the forecast is unusual for this time of year' + (sea ? '' : ' as far as can be told before the record loads') + '.' +
                (u ? ' The map shows ' + why[u.layer] + ' (GDACS, since ' + new Date(pf.hist.from).getUTCFullYear() + ').' :
                 quiet === 'snow7' ? ' The map shows the snow expected this week.' : quiet && waitingRec ? ' The map shows how wet the soil is compared with normal while the country\'s disaster record loads.' : quiet ? ' No disaster alert has come near ' + esc(st.place) + ' at this time of year lately; the map shows how wet the soil is compared with normal.' : '');
        } else {
            headline = 'Reading the week for ' + rname + '…';
        }
        // the lead has no map of its own: draw the next finding that has one, else what the country faces most
        if (!headLayer && P) {
            const nx = items.find(x => x.layer && x.score >= 40 && !((x.key === 'rain' || x.key === 'snow') && x.score < 50));
            headLayer = nx ? nx.layer : (pf && pf.usual ? pf.usual.layer : null);
        }
        return { headline, lede, items, pending, region: R, headLayer, told };
    };

    // ---------- the map: each finding draws itself ----------

    let shown = null, onLayer = null, lastState = null, waiting = null;
    // Under the labels, but above every picture showing (the city's satellite
    // picture sits above the basemap's first labels, so "the first label" is not enough).
    const firstSymbol = () => {
        const ls = (map.getStyle() && map.getStyle().layers) || [];
        let last = -1;
        ls.forEach((l, i) => { if (l.type === 'raster' && !/^rw-/.test(l.id) && i > 1 && (!l.layout || l.layout.visibility !== 'none')) last = i; });
        for (let i = last + 1; i < ls.length; i++) if (ls[i].type === 'symbol' && ls[i].layout && ls[i].layout['text-field']) return ls[i].id;
        return undefined;
    };
    const drop = (id) => { if (!map) return; if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); };

    // Classed, sequential, opaque steps a reader can match to the key (YlGnBu, red kept for the top class).
    const YLGNBU = ['#FFFFD9', '#EDF8B1', '#C7E9B4', '#7FCDBB', '#41B6C4', '#1D91C0', '#225EA8', '#0C2C84', '#C51B8A'];
    const PUBU = ['#FFF7FB', '#ECE7F2', '#D0D1E6', '#A6BDDB', '#74A9CF', '#3690C0', '#0570B0', '#034E7B', '#6A51A3'];
    const CLASSES = {
        rain7: { breaks: [10, 25, 50, 75, 100, 150, 200, 300], colours: YLGNBU, unit: 'mm', min: 1 },
        rainDay: { breaks: [2, 5, 10, 20, 30, 50, 75, 100], colours: YLGNBU, unit: 'mm', min: 0.5 },
        snow7: { breaks: [2, 5, 10, 20, 30, 50, 80, 120], colours: PUBU, unit: 'cm', min: 0.5 },
        snowDay: { breaks: [1, 2, 5, 10, 15, 25, 40, 60], colours: PUBU, unit: 'cm', min: 0.3 },
    };
    let day = null, usual = null, quieted = [];
    const classesFor = (key) => CLASSES[(key === 'snow7' ? 'snow' : 'rain') + (day == null ? '7' : 'Day')];
    const valueOf = (p, key) => day == null ? (key === 'snow7' ? p.snow7 : p.rain7) : ((key === 'snow7' ? p.ds : p.d) || [])[day];
    const cellsData = (fc, key) => {
        const b = fc.bbox, dx = (b[2] - b[0]) / (fc.nx - 1) / 2, dy = (b[3] - b[1]) / (fc.ny - 1) / 2;
        return { type: 'FeatureCollection', features: fc.grid.map((p, i) => {
            const v = valueOf(p, key), x0 = lonsOf(fc, i), y0 = latsOf(fc, i);
            return { type: 'Feature', properties: { v: v == null ? -1 : v, elev: p.elev, i },
                geometry: { type: 'Polygon', coordinates: [[[x0 - dx, y0 - dy], [x0 + dx, y0 - dy], [x0 + dx, y0 + dy], [x0 - dx, y0 + dy], [x0 - dx, y0 - dy]]] } };
        }) };
    };
    // the grid points' own positions (the API answers with the model cell's, a little off)
    const lonsOf = (fc, i) => fc.bbox[0] + (fc.bbox[2] - fc.bbox[0]) * (i % fc.nx) / (fc.nx - 1);
    const latsOf = (fc, i) => fc.bbox[1] + (fc.bbox[3] - fc.bbox[1]) * Math.floor(i / fc.nx) / (fc.ny - 1);
    const stepPaint = (c) => { const e = ['step', ['get', 'v'], c.colours[0]]; c.breaks.forEach((b, i) => e.push(b, c.colours[i + 1])); return e; };
    // under the basemap's water (the sea masks the cells) and its roads and labels; above a satellite photo basemap
    const beforeRain = () => {
        const ls = (map.getStyle().layers || []).map(l => l.id);
        const photo = ls.indexOf('bm-photo');
        if (photo >= 0) return ls.slice(photo + 1).find(id => !/^rw-/.test(id));
        if (map.getLayer('water')) return 'water';
        return firstSymbol();
    };
    // while the rain is on: the city satellite picture and the fire dots step aside
    const quietOthers = () => {
        (map.getStyle().layers || []).forEach(l => {
            if (!/^(eo-event-scene|eo-event-clear|fires-|hotspots|fireperimeters)/.test(l.id)) return;
            if (map.getLayoutProperty(l.id, 'visibility') === 'none') return;
            try { map.setLayoutProperty(l.id, 'visibility', 'none'); quieted.push(l.id); } catch (e) { /* layer gone */ }
        });
    };
    const unquiet = () => {
        quieted.forEach(id => { try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); } catch (e) { /* layer gone */ } });
        quieted = [];
    };
    const valueAt = (fc, key, lon, lat) => {
        let best = null, bd = Infinity;
        fc.grid.forEach((p, i) => { const d = (lonsOf(fc, i) - lon) ** 2 + (latsOf(fc, i) - lat) ** 2; if (d < bd) { bd = d; best = p; } });
        return best ? valueOf(best, key) : null;
    };
    const drawLabels = (st, key) => {
        const fc = st.fc, u = classesFor(key).unit, r = (v) => v == null ? '–' : (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
        ['rw-towns', 'rw-labels'].forEach(drop);
        // the place, and the wettest spot anywhere in the grid (inside the region or not)
        const pv = day == null ? fc.place[key === 'snow7' ? 'snow7' : 'rain7'] : ((key === 'snow7' ? fc.place.ds : fc.place.d) || [])[day];
        let mx = null;
        fc.grid.forEach((p, i) => { const v = valueOf(p, key); if (v != null && (!mx || v > mx.v)) mx = { v, p, lon: lonsOf(fc, i), lat: latsOf(fc, i) }; });
        const feats = [{ type: 'Feature', properties: { label: st.place + ': ' + r(pv) + ' ' + u }, geometry: { type: 'Point', coordinates: st.center } }];
        if (mx && pv != null && mx.v > pv * 1.25 && km(st.center, [mx.lon, mx.lat]) > 8)
            feats.push({ type: 'Feature', properties: { label: (key === 'snow7' ? 'Most: ' : 'Wettest: ') + r(mx.v) + ' ' + u + '\n' + (mx.p.elev != null ? fmtN(mx.p.elev) + ' m up, ' : '') + ((window.Gazetteer && window.Gazetteer.label && window.Gazetteer.label(mx.lat, mx.lon, 120)) || '').replace(/, [^,]+$/, '') }, geometry: { type: 'Point', coordinates: [mx.lon, mx.lat] } });
        labels(feats);
        // towns people know, each with its cell's value; the map drops the ones that collide
        const towns = (window.Gazetteer && window.Gazetteer.within ? window.Gazetteer.within(fc.bbox) : [])
            .filter(t => km(st.center, [t.lon, t.lat]) > 6 && t.pop >= 1).sort((a, b) => b.pop - a.pop).slice(0, 10)
            .map((t, i) => ({ type: 'Feature', properties: { label: t.name + ' ' + r(valueAt(fc, key, t.lon, t.lat)), rank: i }, geometry: { type: 'Point', coordinates: [t.lon, t.lat] } }));
        map.addSource('rw-towns', { type: 'geojson', data: { type: 'FeatureCollection', features: towns } });
        map.addLayer({ id: 'rw-towns', type: 'symbol', source: 'rw-towns',
            layout: { 'text-field': ['get', 'label'], 'text-size': 11.5, 'text-font': ['Noto Sans Bold'], 'symbol-sort-key': ['get', 'rank'], 'text-variable-anchor': ['center', 'top', 'bottom'], 'text-radial-offset': 0.6, 'text-padding': 4 },
            paint: { 'text-color': '#1B2A3A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } }, 'rw-labels');
    };
    const drawCells = (st, key) => {
        const fc = st.fc, c = classesFor(key);
        ['rw-shade', 'rw-grid'].forEach(drop);
        const before = beforeRain();
        map.addSource('rw-grid', { type: 'geojson', data: cellsData(fc, key) });
        map.addLayer({ id: 'rw-grid', type: 'fill', source: 'rw-grid',
            paint: { 'fill-color': stepPaint(c), 'fill-opacity': ['case', ['<', ['get', 'v'], c.min], 0, 0.72], 'fill-outline-color': 'rgba(255,255,255,0.35)' } }, before);
        // the shape of the ground over the cells: why the mountains get more
        if (map.getSource('terrain-source') && !map.getLayer('bm-relief')) {
            try { map.addLayer({ id: 'rw-shade', type: 'hillshade', source: 'terrain-source', paint: { 'hillshade-shadow-color': 'rgba(0,0,0,0.22)', 'hillshade-highlight-color': 'rgba(255,255,255,0)', 'hillshade-accent-color': 'rgba(0,0,0,0.08)', 'hillshade-exaggeration': 0.35 } }, before); } catch (e) { /* no shading */ }
        }
        if (!cellClick) {
            cellClick = true;
            map.on('click', 'rw-grid', (e) => {
                const f = e.features && e.features[0], s = lastState;
                if (!f || !s || !s.fc || !s.fc.grid[f.properties.i]) return;
                const p = s.fc.grid[f.properties.i], k = shown === 'snow7' ? 'snow7' : 'rain7', u = k === 'snow7' ? 'cm' : 'mm';
                const days = (k === 'snow7' ? p.ds : p.d) || [], names = (s.fc.place.days || []).map(d => dayName(d.date).split(' ')[0]);
                new maplibregl.Popup({ closeButton: true, maxWidth: '260px' }).setLngLat(e.lngLat).setHTML(
                    '<div class="rw-pop"><b>' + (k === 'snow7' ? Math.round(p.snow7) + ' cm of snow' : Math.round(p.rain7) + ' mm of rain and snow as water') + '</b> over 7 days' +
                    '<small>' + days.map((v, i) => (names[i] || '') + ' ' + (v == null ? '–' : Math.round(v)) ).join(' · ') + ' ' + u + '</small>' +
                    '<small>Ground about ' + fmtN(p.elev) + ' m above sea · one forecast point, about ' + Math.round(km([lonsOf(s.fc, 0), latsOf(s.fc, 0)], [lonsOf(s.fc, 1), latsOf(s.fc, 1)])) + ' km apart · Open-Meteo, issued ' + new Date(s.fc.issued).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '</small></div>').addTo(map);
            });
            map.on('mouseenter', 'rw-grid', () => { map.getCanvas().style.cursor = 'pointer'; });
            map.on('mouseleave', 'rw-grid', () => { map.getCanvas().style.cursor = ''; });
        }
    };
    let cellClick = false;
    // The forecast picture must sit above the satellite pictures. The city picture
    // (and its sharper median, seconds later) can arrive after the forecast is
    // drawn and would land on top of it: lift it back above them.
    const lift = () => {
        if (!map || !map.getLayer('rw-grid')) return;
        quietOthers();
        const b = beforeRain();
        ['rw-grid', 'rw-shade'].forEach(id => { if (map.getLayer(id) && id !== b) { try { map.moveLayer(id, b); } catch (e) { /* layer gone */ } } });
    };
    const RAMPS = {
        rain7: { stops: [[0, [255, 255, 255, 0]], [5, [200, 230, 255, 50]], [15, [150, 205, 240, 110]], [30, [80, 160, 230, 150]], [60, [30, 100, 200, 175]], [100, [60, 50, 170, 190]], [180, [130, 30, 160, 200]], [300, [190, 20, 120, 210]], [450, [120, 0, 60, 220]]], unit: 'mm', label: 'Rain forecast over the next 7 days' },
        snow7: { stops: [[0, [255, 255, 255, 0]], [1, [204, 235, 255, 110]], [5, [140, 200, 255, 160]], [15, [90, 150, 240, 195]], [40, [120, 90, 220, 215]], [80, [160, 60, 200, 230]], [150, [90, 20, 140, 240]]], unit: 'cm', label: 'Snow forecast over the next 7 days' },
    };
    const colourAt = (ramp, v) => {
        const s = ramp.stops;
        if (v <= s[0][0]) return s[0][1];
        for (let i = 1; i < s.length; i++) if (v <= s[i][0]) { const [a, ca] = s[i - 1], [b, cb] = s[i]; const t = (v - a) / (b - a); return ca.map((c, k) => c + (cb[k] - c) * t); }
        return s[s.length - 1][1];
    };
    // the 7 × 7 forecast as one smooth picture over the grid's box: full
    // strength inside the region, faint outside it for context
    const outline = (R) => {
        if (!R || !R.geom) return;
        map.addSource('rw-outline', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: R.geom } });
        map.addLayer({ id: 'rw-outline', type: 'line', source: 'rw-outline', paint: { 'line-color': '#1F5B34', 'line-width': 1.3, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } }, firstSymbol());
    };
    const labels = (feats) => {
        map.addSource('rw-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
        map.addLayer({ id: 'rw-labels', type: 'symbol', source: 'rw-labels',
            layout: { 'text-field': ['get', 'label'], 'text-size': 13, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true, 'text-anchor': 'center', 'text-max-width': 16 },
            paint: { 'text-color': '#1F5B34', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2.2 } });
    };
    const fitRegion = (st, b) => {
        const box = b || (st.region && st.region.bbox);
        if (!box) return;
        map.fitBounds([[box[0], box[1]], [box[2], box[3]]], { padding: { top: 130, bottom: 130, left: 60, right: (window.innerWidth > 1100 ? 440 : 0) + 100 }, maxZoom: 10, pitch: 0, bearing: 0, duration: 1200 });
    };
    const yesterday = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); return iso(d); };
    const gibs = (layer, time, level, ext) => GIBS + layer + '/default/' + time + '/GoogleMapsCompatible_Level' + level + '/{z}/{y}/{x}.' + (ext || 'png');
    // ---------- hazard maps that cover the whole world (WMS, CORS-open) ----------
    const today = () => iso(new Date());
    let gdoLatest = null;
    // the Global Drought Observatory publishes every 10 days, a few weeks behind: read the last date it lists
    const gdoTime = () => gdoLatest || (gdoLatest = fetch('https://drought.emergency.copernicus.eu/api/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities', { signal: AbortSignal.timeout(15000) })
        .then(r => r.text()).then(x => { const m = /<Name>smang<\/Name>[\s\S]*?<Extent name="time"[^>]*>[^<]*?\/(\d{4}-\d\d-\d\d)\/P10D/.exec(x); if (!m) throw new Error('no date'); return m[1]; })
        .catch(() => { gdoLatest = null; const d = new Date(); d.setUTCDate(d.getUTCDate() - 25); const day = d.getUTCDate() >= 21 ? 21 : d.getUTCDate() >= 11 ? 11 : 1; return d.toISOString().slice(0, 8) + String(day).padStart(2, '0'); }));
    const wms = (base, layers, ver, t, extra) => base + '?SERVICE=WMS&REQUEST=GetMap&VERSION=' + ver + '&LAYERS=' + layers + (ver === '1.3.0' ? '&CRS=EPSG:3857' : '&SRS=EPSG:3857') +
        '&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&STYLES=&FORMAT=image/png&TRANSPARENT=true' + (t ? '&TIME=' + t : '') + (extra || '');
    let hazTime = null, faultsMine = false, faultNear = null;
    const HAZ = {
        dryground: { label: 'Soil moisture compared with normal', attribution: 'Copernicus Global Drought Observatory (EC JRC)', maxzoom: 8, opacity: 0.75, wide: true, time: gdoTime,
            url: (t) => wms('https://drought.emergency.copernicus.eu/api/wms', 'smang', '1.1.1', t) },
        firedanger: { label: 'Fire danger from the weather', attribution: 'Fire Weather Index, ECMWF via Copernicus GWIS', maxzoom: 8, opacity: 0.6, wide: true, time: () => today(),
            url: (t) => wms('https://maps.effis.emergency.copernicus.eu/gwis', 'ecmwf.fwi', '1.1.1', t) },
        floodzone: { label: 'Where a rare river flood could reach', attribution: 'GloFAS / Copernicus EMS flood hazard map (1-in-100-year)', maxzoom: 13, opacity: 0.7,
            url: () => wms('https://ows.globalfloods.eu/glofas-ows/ows.py', 'FloodHazard100y', '1.3.0', null) },
        riverhigh: { label: 'Rivers forecast above flood levels', attribution: 'GloFAS forecast, Copernicus EMS', maxzoom: 10, opacity: 1, wide: true, time: () => today() + 'T00:00Z',
            url: (t) => wms('https://ows.globalfloods.eu/glofas-ows/ows.py', 'RPGM,RPGH', '1.3.0', t) },
        burnt: { label: 'Ground burnt in the last 30 days', attribution: 'Copernicus GWIS near-real-time burnt areas (MODIS, VIIRS)', maxzoom: 12, opacity: 0.85, wide: true,
            url: () => wms('https://maps.effis.emergency.copernicus.eu/gwis', 'nrt.ba.month', '1.1.1', null) },
        floodwater: { label: 'Flood water seen by satellite, latest two days', attribution: 'NASA MODIS Near Real-Time Global Flood Product via NASA GIBS', maxzoom: 9, opacity: 0.9, wide: true,
            url: () => 'floodonly://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Combined_Flood_2-Day/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png' },
    };
    // the region's box with half its size again around it: the space pictures stay about the region
    const around = (st) => { const b = (st.fc && st.fc.bbox) || (st.region && st.region.bbox); if (!b) return undefined; const w = (b[2] - b[0]) / 2, h = (b[3] - b[1]) / 2; return [b[0] - w, Math.max(-85, b[1] - h), b[2] + w, Math.min(85, b[3] + h)]; };

    const hide = () => {
        waiting = null;
        if (!map) return;
        ['rw-towns', 'rw-labels', 'rw-shade', 'rw-grid', 'rw-alerts-line', 'rw-alerts', 'rw-outline'].forEach(drop);
        unquiet(); day = null;
        if (window.EOLayers) ['rw-rainday', 'rw-snowcover', 'rw-haz'].forEach(k => window.EOLayers.hide(k));
        if (faultsMine && window.WorldHazards) { faultsMine = false; faultNear = null; window.WorldHazards.setFaults(false); }
        const was = shown; shown = null;
        if (was && onLayer) onLayer(null);
    };

    /** show(st, key, keep): draw one finding's layer; the same key again hides it, unless keep (then it refits). */
    const show = (st, key, keep) => {
        if (!map) return;
        if (shown === key) {
            if (!keep) { hide(); return; }
            lift();
            const fc = st.fc && !st.fc.error ? st.fc : null;
            if ((key === 'rain7' || key === 'snow7') && fc && fc.bbox) fitRegion(st, fc.bbox);
            if (onLayer) onLayer(key);
            return;
        }
        hide();
        const fc = st.fc && !st.fc.error ? st.fc : null;
        const R = st.region && !st.region.error ? st.region : null;
        // the region's grid is still on its way: draw it as soon as it lands
        if ((key === 'rain7' || key === 'snow7') && !(fc && fc.bbox)) { waiting = { st, key }; shown = key; if (onLayer) onLayer(key); return; }
        waiting = null;
        try {
            if ((key === 'rain7' || key === 'snow7') && fc && fc.bbox && fc.nx) {
                const b = fc.bbox;
                quietOthers();
                drawCells(st, key);
                outline(R);
                labels([]); drawLabels(st, key);
                fitRegion(st, b);
            } else if (key === 'rainday') {
                // "default" is the latest day NASA has published, usually yesterday or the day before
                window.EOLayers.show('rw-rainday', { tiles: [gibs('IMERG_Precipitation_Rate', 'default', 6)], maxzoom: 6, opacity: 0.62, where: 'hazards', bounds: around(st), label: 'Rain measured from space, latest day published', attribution: 'NASA GPM IMERG via NASA GIBS' });
                outline(R);
                fitRegion(st);
            } else if (key === 'snowcover') {
                window.EOLayers.show('rw-snowcover', { tiles: [gibs('VIIRS_NOAA20_CorrectedReflectance_BandsM3-I3-M11', yesterday(), 9, 'jpg')], maxzoom: 9, opacity: 1, where: 'hazards', bounds: around(st), label: 'Satellite picture in false colour, ' + yesterday(), attribution: 'NASA VIIRS (NOAA-20) corrected reflectance via NASA GIBS' });
                outline(R);
                fitRegion(st);
            } else if (key === 'faults' && window.WorldHazards) {
                if (!faultsMine) { faultsMine = true; window.WorldHazards.setFaults(true); }
                outline(R);
                fitRegion(st, around(st));
                const c = st.center || (R && R.bbox && [(R.bbox[0] + R.bbox[2]) / 2, (R.bbox[1] + R.bbox[3]) / 2]);
                // the faults load for the view once the map has moved there
                let done = false;
                const go = () => { if (done) return; done = true; window.WorldHazards.refreshFaults().then(() => {
                    if (shown !== 'faults') return;
                    faultNear = c ? window.WorldHazards.nearestFault(c[0], c[1]) : null;
                    if (onLayer) onLayer(key);
                }); };
                map.once('moveend', go); setTimeout(go, 2500);
            } else if (HAZ[key]) {
                const h = HAZ[key];
                Promise.resolve(h.time ? h.time() : null).then((t) => {
                    if (shown !== key) return;
                    hazTime = t;
                    window.EOLayers.show('rw-haz', { tiles: [h.url(t)], tileSize: 256, maxzoom: h.maxzoom, opacity: h.opacity, where: 'hazards', label: h.label + (t ? ', ' + t : ''), attribution: h.attribution });
                    if (onLayer) onLayer(key);
                });
                outline(R);
                fitRegion(st, h.wide ? around(st) : null);
            } else if (key.startsWith('alert:') && st.alerts && st.alerts.ok) {
                const a = st.alerts.list.find(x => 'alert:' + x.name === key);
                if (!a || !a.features.length) return;
                const col = a.colour === 'red' ? '#C92A2A' : a.colour === 'orange' ? '#E8590C' : '#F2B705';
                map.addSource('rw-alerts', { type: 'geojson', data: { type: 'FeatureCollection', features: a.features } });
                map.addLayer({ id: 'rw-alerts', type: 'fill', source: 'rw-alerts', paint: { 'fill-color': col, 'fill-opacity': 0.25 } }, firstSymbol());
                map.addLayer({ id: 'rw-alerts-line', type: 'line', source: 'rw-alerts', paint: { 'line-color': col, 'line-width': 2 } }, firstSymbol());
                const bb = [180, 90, -180, -90];
                a.features.forEach(f => ringsOf(f.geometry).forEach(p => p[0].forEach(([x, y]) => { bb[0] = Math.min(bb[0], x); bb[1] = Math.min(bb[1], y); bb[2] = Math.max(bb[2], x); bb[3] = Math.max(bb[3], y); })));
                fitRegion(st, bb[0] < bb[2] ? bb : null);
            } else if (key === 'river' && st.river && !st.river.none) {
                const rv = st.river;
                labels([{ type: 'Feature', properties: { label: 'River: ' + fmtN(rv.now) + ' → ' + fmtN(rv.peak.value) + ' m³/s' }, geometry: { type: 'Point', coordinates: [rv.lon, rv.lat] } }]);
                map.easeTo({ center: [rv.lon, rv.lat], zoom: Math.max(map.getZoom(), 10.5), duration: 1000 });
            } else return;
        } catch (e) { console.warn('[RegionWatch] layer failed', e); hide(); return; }
        lift();
        shown = key;
        if (onLayer) onLayer(key);
    };

    /** The map key's rows for the layer on, as { swatch, text }. */
    const keyRows = () => {
        if (!shown) return [];
        const grad = (k) => 'background:linear-gradient(90deg,' + RAMPS[k].stops.slice(1).map(s => 'rgba(' + s[1].slice(0, 3).join(',') + ',' + (s[1][3] / 255).toFixed(2) + ')').join(',') + ')';
        if (shown === 'rain7' || shown === 'snow7') {
            const c = classesFor(shown), fc = lastState && lastState.fc, days = fc && fc.place && fc.place.days;
            const steps = 'background:linear-gradient(90deg,' + c.colours.map((col, i) => col + ' ' + (i * 100 / c.colours.length).toFixed(1) + '% ' + ((i + 1) * 100 / c.colours.length).toFixed(1) + '%').join(',') + ');width:54px';
            const bins = ['under ' + c.breaks[0]].concat(c.breaks.slice(0, -1).map((b, i) => b + '–' + c.breaks[i + 1]), [c.breaks[c.breaks.length - 1] + '+']).join(' · ');
            const when = !days ? 'over the next 7 days' : day == null ? dayName(days[0].date) + ' to ' + dayName(days[days.length - 1].date) : 'on ' + dayName(days[day].date);
            const what = shown === 'snow7' ? 'Snow expected ' + when + ', cm' : 'Rain and snow (as water) expected ' + when + ', mm';
            const sp = fc && fc.nx ? Math.round(km([lonsOf(fc, 0), latsOf(fc, 0)], [lonsOf(fc, 1), latsOf(fc, 1)])) : 10;
            return [{ swatch: steps, text: what + ': ' + bins + '.' + (shown === 'rain7' && usual != null && day == null ? (usual < 1 ? ' A usual week here now: almost no rain.' : ' A usual week here now: about ' + Math.round(usual) + ' mm.') : '') },
                { swatch: 'background:rgba(44,127,184,.66);outline:1px solid rgba(255,255,255,.6)', text: 'Each square is one forecast point, about ' + sp + ' km apart (Open-Meteo, the best model for each spot' + (fc && fc.issued ? ', issued ' + new Date(fc.issued).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '') + '). Tap one for its days.' },
                { swatch: 'border:1.5px dashed #1F5B34', text: 'The region the week is read for' }];
        }
        if (shown === 'rainday') return [{ swatch: 'background:linear-gradient(90deg,rgb(0,118,78),rgb(78,195,0),rgb(239,237,0),rgb(255,122,26),rgb(255,38,38))', text: 'Rain measured from space on the latest day published, usually yesterday: green about 2 mm in the day, yellow 30 mm, orange 70 mm, red 130 mm or more; grey, almost none (NASA GPM IMERG, about 10 km cells, shown around the region)' }];
        if (shown === 'snowcover') return [{ swatch: 'background:linear-gradient(90deg,#3FD0E8 0 25%,#F4F4F4 25% 50%,#3E6B35 50% 75%,#9A7B55 75%)', text: 'Satellite picture from yesterday in false colour (NASA VIIRS, 375 m): snow and ice bright blue, cloud white (high ice cloud can look blue too), forest green, bare ground brown, water black' }];
        if (shown === 'dryground') return [{ swatch: 'background:linear-gradient(90deg,#A6611A 0 20%,#E9A649 20% 40%,#FCE3BD 40% 55%,#FFFFFF 55% 65%,#C9E2F2 65% 80%,#2C7FB8 80%);border:1px solid #ddd;width:54px', text: 'How wet the soil is compared with normal for these 10 days' + (hazTime ? ' (to ' + dayName(hazTime) + ')' : '') + ': dark brown much drier, orange drier, pale a little drier, clear about normal, blue wetter. A model index from the Copernicus Global Drought Observatory, not an official drought declaration.' }];
        if (shown === 'firedanger') return [{ swatch: 'background:linear-gradient(90deg,#9FE2BF 0 18%,#FFEB78 18% 36%,#F6A142 36% 54%,#E3242B 54% 72%,#8B0000 72% 88%,#3B0A0A 88%);width:54px', text: 'Fire danger today from the weather (Fire Weather Index): green low, yellow moderate, orange high, red very high, dark red extreme. It says hot, dry, windy weather favours fire, not that anything is burning (ECMWF via Copernicus GWIS).' }];
        if (shown === 'floodzone') return [{ swatch: 'background:linear-gradient(90deg,#BFD9FF 0 33%,#5B8CFF 33% 66%,#1B3FCC 66%);width:54px', text: 'Where a rare river flood (about once in 100 years) could reach, and how deep: pale under 1 m, blue 1 to 3 m, dark blue deeper. A global model at about 90 m for rivers only: it leaves out the sea, storm drains, dikes and small creeks.' }];
        if (shown === 'riverhigh') return [{ swatch: 'background:linear-gradient(90deg,#F5E626 0 50%,#E3242B 50%);width:36px;border-radius:6px', text: 'River gauges forecast to run high in the coming days: yellow above the flow reached about once in 2 years, red about once in 5 years; a triangle up means still rising, down falling. No marks nearby: no big river here is forecast that high (GloFAS forecast).' }];
        if (shown === 'burnt') return [{ swatch: 'background:#FF0000;border:1px solid #B00', text: 'Red: ground mapped as burnt in the last 30 days from MODIS and VIIRS satellite pictures (about 500 m; Copernicus GWIS). Small or quick fires can be missed; where there is no red, no burn was big enough to map this month.' }];
        if (shown === 'floodwater') return [{ swatch: 'background:linear-gradient(90deg,#D62728 0 60%,rgba(240,190,40,.5) 60%)', text: 'Flood water seen by NASA MODIS over the latest two days (about 250 m) in red; pale yellow is ground that floods most years. Usual rivers, lakes and the sea are left out. No red: no flood big enough to see, or cloud hid it.' }];
        if (shown === 'faults') {
            const nf = faultNear;
            const near = nf ? ' Nearest to the place: ' + (nf.props.n || 'a fault with no name in the database') + ', about ' + Math.max(1, Math.round(nf.km)) + ' km away; it ' + ((window.WorldHazards && window.WorldHazards.FAULT_WORDS[nf.props.k]) || 'moves') + '.' : (window.WorldHazards && window.WorldHazards.data().faults.features.length ? ' No mapped active fault in view.' : '');
            return [{ swatch: 'background:linear-gradient(90deg,#B3261E 0 25%,#7A1F5C 25% 50%,#1D6FA3 50% 75%,#2B8A3E 75%);height:4px;margin-top:6px', text: 'Active faults, where the ground has moved in the last several thousand years and can move again: red pushes together, plum a plate dives under another, blue pulls apart, green slides sideways (GEM Global Active Faults, CC BY-SA 4.0). The database is incomplete: no line does not mean no fault.' + near }];
        }
        if (shown.startsWith('alert:')) return [{ swatch: 'background:rgba(242,183,5,.35);border:2px solid #E8590C', text: 'Areas under the ' + shown.slice(6) + ' (official)' }];
        if (shown === 'river') return [{ swatch: 'background:#1F5B34', text: 'River flow now and the forecast peak (GloFAS, about 5 km cells)' }];
        return [];
    };

    // ---------- elsewhere right now: one line per country ----------

    const elsewhere = (n = 3, exceptCountry) => {
        const src = map && map.getSource('intel-gdacs-source');
        const feats = (src && src._data && src._data.features) || [];
        // red and orange first; on a quiet day the notable green ones: storms,
        // earthquakes of M6 or more, floods, droughts, volcanoes (not small fires)
        const mag = (p) => { const m = /Magnitude ([\d.]+)/.exec(p.event_name || p.headline || ''); return m ? +m[1] : 0; };
        const notable = (p) => p.alert_level === 'Red' || p.alert_level === 'Orange' || ['TC', 'FL', 'DR', 'VO', 'TS'].includes(p.event_type) || (p.event_type === 'EQ' && mag(p) >= 6);
        const rank = (p) => (p.alert_level === 'Red' ? 300 : p.alert_level === 'Orange' ? 200 : 0) + ({ TC: 60, FL: 50, VO: 45, DR: 40, TS: 70 }[p.event_type] || 0) + (p.event_type === 'EQ' ? mag(p) * 8 : 0) + (Number(p.score) || 0) / 10;
        const kind = { TC: 'tropical cyclone', FL: 'flood', DR: 'drought', EQ: 'earthquake', WF: 'wildfire', VO: 'volcano', TS: 'tsunami' };
        const byCountry = new Map();
        feats.map(f => f.properties).filter(p => p && p.event_id && p.is_current !== false && notable(p))
            .sort((a, b) => rank(b) - rank(a)).forEach(p => {
                const c = String(p.country || '').split(',')[0].trim() || (p.event_type === 'TC' ? 'At sea' : 'Unknown');
                if (exceptCountry && c === exceptCountry) return;
                if (!byCountry.has(c)) byCountry.set(c, p);
            });
        return Array.from(byCountry.entries()).slice(0, n).map(([country, p]) => ({ country, alert: p.alert_level, ev: { type: p.event_type, id: p.event_id, episode: p.episode_id || undefined },
            line: (p.event_type === 'EQ' && mag(p) ? 'magnitude ' + mag(p).toFixed(1) + ' earthquake' : (kind[p.event_type] || 'event') + (p.event_name && p.event_type === 'TC' ? ' ' + p.event_name : '')) + ', ' +
                (p.alert_level === 'Red' || p.alert_level === 'Orange' ? p.alert_level.toLowerCase() + ' alert' : 'low impact expected') }));
    };

    const init = (m, cb) => { map = m; onLayer = cb || null; console.log('[RegionWatch] ready'); };

    /** setDay(i | null): one day of the week on the map, or the 7-day total. */
    const setDay = (d) => {
        day = d == null ? null : d;
        const st = lastState;
        if (!map || !st || !st.fc || !st.fc.nx || (shown !== 'rain7' && shown !== 'snow7')) return;
        const src = map.getSource('rw-grid');
        if (src) { src.setData(cellsData(st.fc, shown)); const c = classesFor(shown); map.setPaintProperty('rw-grid', 'fill-color', stepPaint(c)); map.setPaintProperty('rw-grid', 'fill-opacity', ['case', ['<', ['get', 'v'], c.min], 0, 0.72]); }
        drawLabels(st, shown);
        if (onLayer) onLayer(shown);
    };
    return { init, load, findings, show, hide, lift, keyRows, elsewhere, setDay, day: () => day, setUsual: (v) => { usual = v; }, shown: () => shown, state: () => lastState, _: { alertsFor } /* for the regression harness */ };
})();

window.RegionWatch = RegionWatch;
