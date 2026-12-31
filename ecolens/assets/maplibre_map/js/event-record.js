/* ============================================================
   EcoLens event record — one record per event and place, with the
   provenance of every field, shared by Understand, Explore (Then),
   Explain and Investigate.

   Built from the GDACS per-event endpoints (all CORS-open, verified
   26 Oct 2026):
     events/geteventdata        the event, episodes, severity, resources
     polygons/getgeometry       wind swaths (120/90/60 km/h), per-step
                                radii, track lines, uncertainty cone
     export/gettimeline         JTWC advisories: observed and forecast
                                positions with wind in m/s
     export/getimpact           population inside the 120 km/h swath
     cyclonesurge/getdetails    the ECMWF bulletin: surge, rain, wind

   and from the EcoLens gazetteer (GeoNames) placed inside those
   polygons, which gives named towns per wind zone.

   Every value is wrapped as { value, status, source, field, url,
   published, fetched }. Status words are the six of the design:
   Observed, Reported, Modelled, Inferred, Projected, Unknown.
   ============================================================ */

const EventRecord = (() => {
    'use strict';

    const API = 'https://www.gdacs.org/gdacsapi/api/';
    const TYPES = { TC: 'Tropical cyclone', EQ: 'Earthquake', FL: 'Flood', VO: 'Volcano', DR: 'Drought', WF: 'Wildfire', TS: 'Tsunami' };
    const POLYTYPE = { FL: 'Affected', WF: 'area', DR: 'area', EQ: 'SMPInt', VO: 'area' };

    let current = null;
    let place = null;
    const cache = new Map();

    const utc = (s) => {
        if (!s) return null;
        const str = String(s);
        return new Date(/Z$|[+-]\d\d:\d\d$/.test(str) ? str : str + 'Z');
    };
    const ageText = (d) => {
        if (!d || isNaN(d)) return 'unknown';
        const min = Math.round((Date.now() - d.getTime()) / 60000);
        if (min < 1) return 'just now';
        if (min < 60) return min + ' min old';
        const h = Math.round(min / 60);
        if (h < 48) return h + ' h old';
        return Math.round(h / 24) + ' days old';
    };
    const prov = (value, o) => Object.assign({ value, fetched: new Date().toISOString() }, o);

    const getJSON = async (url, timeoutMs = 30000) => {
        if (cache.has(url)) return cache.get(url);
        const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
        const j = await r.json();
        cache.set(url, j);
        return j;
    };
    const soft = async (label, fn) => {
        try { return { ok: true, data: await fn() }; }
        catch (e) { console.warn('[EventRecord] ' + label + ':', e.message); return { ok: false, error: e.message }; }
    };

    // ---------- geometry helpers ----------

    const ringContains = (ring, x, y) => {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
            if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
        }
        return inside;
    };
    const polyContains = (geom, x, y) => {
        if (!geom) return false;
        const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
        for (const p of polys) {
            if (!p.length || !ringContains(p[0], x, y)) continue;
            let hole = false;
            for (let k = 1; k < p.length; k++) if (ringContains(p[k], x, y)) { hole = true; break; }
            if (!hole) return true;
        }
        return false;
    };
    const bboxOf = (geom) => {
        const b = [Infinity, Infinity, -Infinity, -Infinity];
        const walk = (c) => {
            if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); }
            else c.forEach(walk);
        };
        if (geom && geom.coordinates) walk(geom.coordinates);
        return b;
    };
    const km = (lat1, lon1, lat2, lon2) => {
        const R = 6371, toR = Math.PI / 180;
        const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
    };
    const bearingWord = (lat1, lon1, lat2, lon2) => {
        const toR = Math.PI / 180;
        const y = Math.sin((lon2 - lon1) * toR) * Math.cos(lat2 * toR);
        const x = Math.cos(lat1 * toR) * Math.sin(lat2 * toR) - Math.sin(lat1 * toR) * Math.cos(lat2 * toR) * Math.cos((lon2 - lon1) * toR);
        const deg = (Math.atan2(y, x) / toR + 360) % 360;
        return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(deg / 45) % 8];
    };

    /** Towns of the gazetteer inside a polygon. */
    const townsInside = (geom) => {
        const G = window.Gazetteer;
        if (!G || !G.within || !geom) return null;
        const b = bboxOf(geom);
        return G.within(b).filter(t => polyContains(geom, t.lon, t.lat));
    };

    // ---------- the cyclone record ----------

    const parseTimeline = (tl) => {
        const items = (tl && tl.channel && tl.channel.item) || [];
        return items.map(it => {
            const dateKey = Object.keys(it).find(k => /date|time/i.test(k) && !/datetime_forecast/.test(k) && it[k] && !/coordinates/.test(k));
            const t = dateKey ? utc(it[dateKey]) : null;
            return {
                advisory: Number(it.advisory_number) || null,
                lat: Number(it.latitude), lon: Number(it.longitude),
                windKmh: Math.round(Number(it.wind_speed) * 3.6),
                gustKmh: Math.round(Number(it.wind_gusts) * 3.6),
                observed: String(it.actual).toLowerCase() === 'true',
                status: Array.isArray(it.storm_status) ? it.storm_status[0] : (it.storm_status || ''),
                time: t && !isNaN(t) ? t.toISOString() : null,
                name: it.name || '',
            };
        }).filter(p => isFinite(p.lat) && isFinite(p.lon));
    };

    const scalar = (impact, name) => {
        try {
            for (const d of impact.datums || []) for (const dd of d.datum || []) for (const s of (dd.scalars && dd.scalars.scalar) || []) {
                if (s.name === name) return Number(s.value);
            }
        } catch (e) { /* shape changed */ }
        return null;
    };

    const buildTC = async (ev, geom, episode, pre) => {
        const p = ev.properties || {};
        const feats = (geom && geom.features) || [];
        const noType = (f) => !f.properties.featuretype;
        const swath = (cls) => feats.find(f => f.properties.Class === cls && noType(f));
        const red = swath('Poly_Red'), orange = swath('Poly_Orange'), green = swath('Poly_Green');
        const cone = feats.find(f => f.properties.Class === 'Poly_Cones');
        const track = feats.filter(f => /^Line_/.test(f.properties.Class || ''));
        const steps = feats.filter(f => f.properties.featuretype === 'PointRadii').map(f => ({
            feature: f, label: f.properties.polygonlabel,
        }));
        const windRadii = feats.filter(f => f.properties.featuretype === 'WindRadii');

        const res = (p.impacts && p.impacts[0] && p.impacts[0].resource) || {};
        const [tlR, impR, surgeR] = await Promise.all([
            pre ? (pre.timeline ? { ok: true, data: pre.timeline } : { ok: false, error: 'not in the EcoLens copy' })
                : res.timeline ? soft('timeline', () => getJSON(res.timeline, 20000)) : { ok: false, error: 'no timeline resource' },
            pre ? (pre.impact ? { ok: true, data: pre.impact } : { ok: false, error: 'not in the EcoLens copy' })
                : res.buffer74 ? soft('impact', () => getJSON(res.buffer74, 12000)) : { ok: false, error: 'no impact resource' },
            pre ? (pre.surge ? { ok: true, data: pre.surge } : { ok: false, error: 'not in the EcoLens copy' })
                : (() => {
                    const cs = p.cyclonesurge && p.cyclonesurge[0] && p.cyclonesurge[0].data;
                    const last = cs && (cs.find(b => b.last) || cs[0]);
                    return last ? soft('surge', () => getJSON(last.url, 12000)) : { ok: false, error: 'no surge bulletin' };
                })(),
        ]);

        const timeline = tlR.ok ? parseTimeline(tlR.data) : [];
        const observed = timeline.filter(t => t.observed);
        const forecast = timeline.filter(t => !t.observed);
        const latestObs = observed.length ? observed[observed.length - 1] : null;
        const pop74 = impR.ok ? scalar(impR.data, 'SUMPOP50.0') : null;
        const surge = surgeR.ok ? surgeR.data.properties || surgeR.data : null;

        const published = utc(p.datemodified);
        const gdacsUrl = 'https://www.gdacs.org/report.aspx?eventtype=TC&eventid=' + p.eventid;
        const zones = {
            '120': red && { geometry: red.geometry, label: '120 km/h', towns: townsInside(red.geometry) },
            '90': orange && { geometry: orange.geometry, label: '90 km/h', towns: townsInside(orange.geometry) },
            '60': green && { geometry: green.geometry, label: '60 km/h', towns: townsInside(green.geometry) },
        };
        // A town is listed once, in its strongest zone.
        const seen = new Set();
        for (const k of ['120', '90', '60']) {
            if (!zones[k] || !zones[k].towns) continue;
            zones[k].towns = zones[k].towns.filter(t => { const key = t.name + '|' + t.lon; if (seen.has(key)) return false; seen.add(key); return true; })
                .map(t => Object.assign({ zone: k }, t, closestApproach(t, timeline)));
            zones[k].towns.sort((a, b) => (b.pop - a.pop) || (a.trackKm - b.trackKm));
        }

        const sendai = Array.isArray(p.sendai) ? p.sendai : [];
        return {
            type: 'TC', typeLabel: TYPES.TC, id: String(p.eventid), episode: String(episode || p.episodeid),
            name: p.eventname || p.name, country: p.country || '', countries: (p.affectedcountries || []).map(c => c.countryname),
            iso2: p.affectedcountries && p.affectedcountries[0] && p.affectedcountries[0].iso2,
            alert: p.alertlevel || p.episodealertlevel, score: p.alertscore,
            severity: prov((p.severitydata && p.severitydata.severitytext) || '', { status: 'Modelled', source: 'GDACS (JRC)', field: 'severitydata.severitytext', url: gdacsUrl, published: published && published.toISOString() }),
            maxWindKmh: p.severitydata ? Math.round(p.severitydata.severity) : null,
            description: p.description || '',
            from: utc(p.fromdate), to: utc(p.todate), published,
            url: gdacsUrl, centroid: ev.geometry && ev.geometry.coordinates,
            geometry: { zones, cone: cone && cone.geometry, track, steps, windRadii },
            timeline, observed, forecast, latestObs,
            population: {
                exposed120: prov(pop74, { status: 'Modelled', source: 'GDACS impact model (JTWC 120 km/h buffer, population grid)', field: 'SUMPOP50.0', url: res.buffer74 || null,
                    definition: 'People living in grid cells inside the forecast 120 km/h wind swath, as modelled by GDACS for this episode. A forecast exposure, not a count of people harmed.',
                    precision: pop74 != null ? 'Published to the person; shown rounded to 0.1 million.' : null, ok: impR.ok, error: impR.error }),
            },
            surge: surge ? {
                bulletin: surge.bulletinid, episodeDate: surge.episodedate, source: surge.source || 'ECMWF',
                // GDACS writes -1 when the surge model produced no height for the bulletin
                maxHeightM: (surge.maxheight != null && surge.maxheight >= 0) ? surge.maxheight : null,
                maxRainMm: (surge.maxrain != null && surge.maxrain >= 0) ? surge.maxrain : null,
                maxWind: surge.maxwind, level: surge.alertelevel,
                status: 'Modelled',
                note: 'Surge height is relative to the tide model datum and must not be compared with ground heights without a datum conversion and an inundation model.',
                url: (p.cyclonesurge && p.cyclonesurge[0] && p.cyclonesurge[0].data && (p.cyclonesurge[0].data.find(b => b.last) || p.cyclonesurge[0].data[0]).url) || null,
            } : { status: 'Unknown', error: surgeR.error },
            confirmed: { records: sendai, status: sendai.length ? 'Reported' : 'Unknown',
                checked: 'GDACS Sendai impact records for event ' + p.eventid + ', episode ' + (episode || p.episodeid) + ', read ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
                text: sendai.length ? sendai.map(s => (s.sendaivalue || s.value || '') + ' ' + (s.sendaitype || s.type || '')).join('; ') : 'No reports available' },
            freshness: {
                feed: { label: 'event feed', at: published, text: ageText(published), source: 'GDACS' },
                forecast: { label: 'forecast', at: latestForecastTime(timeline, p), text: ageText(latestForecastTime(timeline, p)), source: 'JTWC advisory via GDACS' },
                surge: surge ? { label: 'surge bulletin', at: utc(surge.episodedate), text: ageText(utc(surge.episodedate)), source: 'ECMWF' } : null,
                ground: { label: 'ground data', text: 'towns GeoNames 2026 · population grid as used by GDACS', source: 'GeoNames, GDACS' },
            },
            resources: res,
            loadErrors: [tlR.ok ? null : 'timeline: ' + tlR.error, impR.ok ? null : 'impact: ' + impR.error, surgeR.ok ? null : 'surge: ' + surgeR.error].filter(Boolean),
        };
    };

    const latestForecastTime = (timeline, p) => {
        const t = timeline.map(x => x.time).filter(Boolean).sort();
        if (t.length) {
            // the advisory issue time is the last observed point, if present
            const obs = timeline.filter(x => x.observed && x.time).map(x => x.time).sort();
            return utc(obs.length ? obs[obs.length - 1] : t[0]);
        }
        return utc(p.todate) || utc(p.datemodified);
    };

    const closestApproach = (town, timeline) => {
        let best = null;
        for (const pt of timeline) {
            const d = km(town.lat, town.lon, pt.lat, pt.lon);
            if (!best || d < best.trackKm) best = { trackKm: Math.round(d), trackAt: pt.time, trackObserved: pt.observed, trackWindKmh: pt.windKmh };
        }
        return best || { trackKm: null };
    };

    // ---------- other GDACS hazards: footprint + towns ----------

    const buildOther = async (ev, geom, episode) => {
        const p = ev.properties || {};
        const feats = ((geom && geom.features) || []).filter(f => f.properties.Class !== 'Poly_Global');
        const area = feats.find(f => /^Poly_(Affected|area)$/i.test(f.properties.Class || '')) || feats.find(f => /^Poly_/.test(f.properties.Class || ''));
        const published = utc(p.datemodified);
        const gdacsUrl = 'https://www.gdacs.org/report.aspx?eventtype=' + p.eventtype + '&eventid=' + p.eventid;
        const sendai = Array.isArray(p.sendai) ? p.sendai : [];
        const towns = area ? townsInside(area.geometry) : null;
        if (towns) towns.sort((a, b) => b.pop - a.pop);
        return {
            type: p.eventtype, typeLabel: TYPES[p.eventtype] || p.eventtype, id: String(p.eventid), episode: String(episode || p.episodeid),
            name: p.eventname || p.name, country: p.country || '', countries: (p.affectedcountries || []).map(c => c.countryname),
            iso2: p.affectedcountries && p.affectedcountries[0] && p.affectedcountries[0].iso2,
            alert: p.alertlevel || p.episodealertlevel, score: p.alertscore,
            severity: prov((p.severitydata && p.severitydata.severitytext) || '', { status: 'Reported', source: 'GDACS (JRC)', field: 'severitydata.severitytext', url: gdacsUrl, published: published && published.toISOString() }),
            description: p.description || '', from: utc(p.fromdate), to: utc(p.todate), published, url: gdacsUrl,
            centroid: ev.geometry && ev.geometry.coordinates,
            geometry: { area: area && area.geometry, features: feats, basis: area ? (area.properties.polygonlabel || area.properties.Class) : null },
            towns, timeline: [], observed: [], forecast: [],
            population: {},
            confirmed: { records: sendai, status: sendai.length ? 'Reported' : 'Unknown',
                checked: 'GDACS Sendai impact records for event ' + p.eventid + ', read ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
                text: sendai.length ? sendai.map(s => (s.sendaivalue || s.value || '') + ' ' + (s.sendaitype || s.type || '')).join('; ') : 'No reports available' },
            freshness: {
                feed: { label: 'event feed', at: published, text: ageText(published), source: 'GDACS' },
                ground: { label: 'ground data', text: 'towns GeoNames 2026', source: 'GeoNames' },
            },
            loadErrors: [],
        };
    };

    // ---------- public ----------

    /** load({ type:'TC', id:'1001345', episode? }) → record (also stored as current). */
    const loadLive = async ({ type, id, episode }) => {
        const T = String(type || '').toUpperCase();
        const geomUrlFor = (ep) => API + 'polygons/getgeometry?eventtype=' + T + '&eventid=' + encodeURIComponent(id) + '&episodeid=' + encodeURIComponent(ep) +
            (T !== 'TC' && POLYTYPE[T] ? '&polygontype=' + POLYTYPE[T] : '');
        const evP = getJSON(API + 'events/geteventdata?eventtype=' + T + '&eventid=' + encodeURIComponent(id));
        // the geometry call starts at once when the episode is already known
        const earlyGeom = episode ? soft('geometry', () => getJSON(geomUrlFor(episode), 25000)) : null;
        const ev = await evP;
        const ep = episode || (ev.properties && ev.properties.episodeid);
        const geomR = await (earlyGeom || soft('geometry', () => getJSON(geomUrlFor(ep), 25000)));
        const geom = geomR.ok ? geomR.data : null;
        if (window.Gazetteer && window.Gazetteer.ready) { try { await window.Gazetteer.ready; } catch (e) { /* fall through */ } }
        const rec = T === 'TC' ? await buildTC(ev, geom, ep) : await buildOther(ev, geom, ep);
        if (!geomR.ok) rec.loadErrors.push('geometry: ' + geomR.error);
        rec.loadedAt = new Date().toISOString();
        current = rec;
        place = null;
        document.dispatchEvent(new CustomEvent('ecolens:record', { detail: rec }));
        return rec;
    };

    // ---------- the EcoLens copy of the GDACS record ----------
    // A scheduled Cloud Function copies each current Orange/Red event's and
    // each tropical cyclone's GDACS API responses into the public archive
    // every 30 minutes, because the GDACS API takes 20-90 s or does not
    // answer. The copy is read first; the live API is the fallback.
    const MIRROR = 'https://storage.googleapis.com/ecolens-archive-ecolens-ad854/archive/v1/gdacs/events/';
    const finish = (rec) => {
        rec.loadedAt = new Date().toISOString();
        current = rec;
        place = null;
        document.dispatchEvent(new CustomEvent('ecolens:record', { detail: rec }));
        return rec;
    };
    const fromBundle = async (T, b) => {
        if (window.Gazetteer && window.Gazetteer.ready) { try { await window.Gazetteer.ready; } catch (e) { /* fall through */ } }
        const rec = T === 'TC'
            ? await buildTC(b.eventdata, b.geometry, b.episode, { timeline: b.timeline, impact: b.impact, surge: b.surge })
            : await buildOther(b.eventdata, b.geometry, b.episode);
        if (!b.geometry) rec.loadErrors.push('geometry: not in the EcoLens copy');
        const at = utc(b.fetched_at);
        rec.freshness.mirror = { label: 'EcoLens copy', at, text: ageText(at), source: 'GDACS API, copied by EcoLens every 30 minutes' };
        rec.mirroredAt = b.fetched_at;
        return rec;
    };
    const load = async ({ type, id, episode }) => {
        const T = String(type || '').toUpperCase();
        const m = await soft('EcoLens copy', () => getJSON(MIRROR + T + encodeURIComponent(id) + '.json', 8000));
        const bundle = m.ok && m.data && m.data.eventdata ? m.data : null;
        if (bundle && (!episode || String(bundle.episode) === String(episode))) return finish(await fromBundle(T, bundle));
        try {
            return await loadLive({ type, id, episode });
        } catch (e) {
            if (!bundle) throw e;
            const rec = await fromBundle(T, bundle);
            rec.loadErrors.push('the live GDACS service did not answer (' + e.message + '); showing episode ' + bundle.episode + ' from the EcoLens copy');
            return finish(rec);
        }
    };

    // The alert as the GDACS wire carries it (EcoLens RSS mirror): enough to
    // put the event on the map and say what it is while the detail loads.
    const fromWire = (p, coords, generatedAt) => {
        const T = String(p.event_type || '').toUpperCase();
        const at = utc(generatedAt) || null;
        const sev = p.severity || '';
        const wind = sev.match(/(\d+(?:\.\d+)?)\s*km\/h/i);
        const pm = String(p.affected || '').match(/\bis\s+([\d.,]+)\s*(million|thousand)?/i);
        const popValue = pm ? Math.round(Number(pm[1].replace(/,/g, '')) * (/million/i.test(pm[2] || '') ? 1e6 : /thousand/i.test(pm[2] || '') ? 1e3 : 1)) : null;
        return {
            type: T, typeLabel: TYPES[T] || T, id: String(p.event_id), episode: String(p.episode_id || ''),
            name: p.event_name || p.headline || '', country: p.country || '', countries: p.country ? [p.country] : [], iso2: null,
            alert: p.alert_level, score: p.score,
            severity: prov(sev, { status: T === 'TC' ? 'Modelled' : 'Reported', source: 'GDACS alert wire (RSS), mirrored by EcoLens', field: 'severity' }),
            maxWindKmh: T === 'TC' && wind ? Math.round(Number(wind[1])) : null,
            description: p.affected || '', from: utc(p.from_date), to: utc(p.to_date), published: at,
            url: String(p.url || '').replace(/^http:/, 'https:'), centroid: coords,
            geometry: T === 'TC' ? { zones: {}, cone: null, track: [], steps: [], windRadii: [] } : { area: null, features: [], basis: null },
            timeline: [], observed: [], forecast: [], latestObs: null,
            population: T === 'TC' ? { exposed120: prov(popValue, { status: 'Modelled', source: 'GDACS alert wire text', field: 'population affected', url: null,
                definition: p.affected || 'not given on the wire', precision: popValue != null ? 'As written on the wire.' : null, ok: popValue != null, error: popValue == null ? 'not on the wire' : null }) } : {},
            surge: null,
            confirmed: { records: [], status: 'Unknown', checked: 'not read: the detailed GDACS record has not answered yet', text: 'Not read yet' },
            freshness: { feed: { label: 'alert wire', at, text: ageText(at), source: 'GDACS RSS via the EcoLens mirror' },
                ground: { label: 'ground data', text: 'towns GeoNames 2026', source: 'GeoNames' } },
            resources: {}, loadErrors: [], towns: T === 'TC' ? undefined : [], wire: true, loadedAt: new Date().toISOString(),
        };
    };

    /** The towns of a record, flattened, strongest zone first. */
    const towns = (rec) => {
        const r = rec || current;
        if (!r) return [];
        if (r.type === 'TC') {
            const z = r.geometry.zones;
            return ['120', '90', '60'].flatMap(k => (z[k] && z[k].towns) || []);
        }
        return r.towns || [];
    };

    const selectPlace = (t) => {
        place = t || null;
        document.dispatchEvent(new CustomEvent('ecolens:place', { detail: { record: current, place } }));
        return place;
    };

    /** Where the latest observed position is relative to a town, in words. */
    const relativePosition = (rec, t) => {
        const o = rec && rec.latestObs;
        if (!o || !t) return null;
        const d = km(t.lat, t.lon, o.lat, o.lon);
        return { km: Math.round(d), dir: bearingWord(t.lat, t.lon, o.lat, o.lon), at: o.time, windKmh: o.windKmh, status: o.status };
    };

    return { load, fromWire, current: () => current, place: () => place, selectPlace, towns, relativePosition, TYPES, utc, ageText, km, polyContains, bboxOf };
})();

window.EventRecord = EventRecord;
