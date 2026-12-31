/* ============================================================
   EcoLens MapVoice — the map does the talking.

   The opening screen is the map and nothing else: today's biggest
   events are labelled where they are ("Cyclone Grace · winds 130
   km/h"), one row of buttons asks the map one question at a time
   (fires, storms, quakes…), and a tap flies there, draws the event
   and says one plain sentence. Every panel that used to sit on the
   map (steps, event list, key, layers, analyst) is still here, one
   tap away under "Tools" or "Read more".

   No new numbers: labels and sentences are assembled from the live
   records already loaded (GDACS, USGS, NASA FIRMS, Smithsonian, NWS),
   and every sentence names its source.

   Body classes: voice (this view), voice-deep (the long reading is
   open), voice-ask (the Ask bar is open).
   ============================================================ */

const MapVoice = (() => {
    'use strict';

    const svg = (p) => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
    const KINDS = {
        fire: { word: 'Fires', one: 'Fire', c: '#D9480F', icon: svg('<path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 .3 1.5 1 2 1.7 2C11.5 8.5 10.5 6 12 3z"/>'),
            note: 'Each dot is heat a satellite saw. Most are fires, some are farm burning or gas flares.', src: 'NASA FIRMS' },
        storm: { word: 'Storms', one: 'Storm', c: '#0B7285', icon: svg('<circle cx="12" cy="12" r="2.5"/><path d="M12 5c5 0 7.5 3 7.5 7M12 19c-5 0-7.5-3-7.5-7"/><path d="M12 5c-2 0-4-.5-5-2M12 19c2 0 4 .5 5 2"/>'),
            note: 'Solid line: where the storm has been. Dashed line: where it is forecast to go.', src: 'GDACS' },
        flood: { word: 'Floods', one: 'Flood', c: '#1864AB', icon: svg('<path d="M3 11c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 17c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M12 3v4"/>'),
            note: 'Floods on the world alert list, and flood warning areas in the United States.', src: 'GDACS, US National Weather Service' },
        quake: { word: 'Earthquakes', one: 'Earthquake', c: '#6741D9', icon: svg('<path d="M2 12h4l2-6 4 13 3-10 2 3h5"/>'),
            note: 'A bigger circle is a stronger earthquake.', src: 'USGS, GDACS' },
        dry: { word: 'Drought', one: 'Drought', c: '#A65A00', icon: svg('<circle cx="12" cy="9" r="4"/><path d="M12 2v1M5 9H4M20 9h-1M7 4l.5.5M17 4l-.5.5M3 18h5l2 3M12 18h9M14 18l-1.5 3"/>'),
            note: 'Shaded land is where crops are under stress. The shape comes from a computer model.', src: 'Copernicus drought observatory via GDACS' },
        volcano: { word: 'Volcanoes', one: 'Volcano', c: '#B4232A', icon: svg('<path d="M3 20l6-10h6l6 10z"/><path d="M10 10l2 3 2-3M12 6V3M8 6L7 4M16 6l1-2"/>'),
            note: 'Volcanoes on alert. Purple areas are ash in the air, from warnings written for pilots.', src: 'Smithsonian, GDACS, aviation warnings' },
    };
    const ORDER = ['fire', 'storm', 'flood', 'quake', 'dry', 'volcano'];
    const GDACS_KIND = { TC: 'storm', FL: 'flood', EQ: 'quake', TS: 'quake', DR: 'dry', VO: 'volcano', WF: 'fire' };
    // the map layers that speak for each kind
    const LAYERS = {
        fire: /^(fires-|hotspots-|fireperimeters-)/, storm: /^wh-tc-/, flood: /^floods-/, quake: /^earthquakes-/,
        dry: /^(wh-drought-|drought-)/, volcano: /^(volcanoes-|wh-ash-)/,
    };

    let map = null;
    let events = [];
    let shownPins = [];
    let kind = null;          // null: everything
    let focus = null;         // { record, place }
    let focusEvent = null;    // the labelled event that was tapped
    const hiddenBySolo = new Set();

    const el = (id) => document.getElementById(id);
    const on = () => document.body.classList.contains('voice');
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const num = (n) => Math.round(n).toLocaleString('en-US');
    const feats = (id) => { const s = map && map.getSource(id); return (s && s._data && s._data.features) || null; };
    const km = (a, b) => window.Understand && window.Understand.distKm ? window.Understand.distKm(a, b) : Infinity;
    const near = (lat, lon, r) => window.Gazetteer && window.Gazetteer.nearest ? window.Gazetteer.nearest(lat, lon, r || 400) : null;
    const ago = (t) => {
        const h = (Date.now() - new Date(t).getTime()) / 36e5;
        if (!isFinite(h) || h < 0) return '';
        return h < 1 ? 'less than an hour ago' : h < 36 ? Math.round(h) + (Math.round(h) === 1 ? ' hour ago' : ' hours ago') : Math.round(h / 24) + ' days ago';
    };
    const point = (g) => { let c = g && g.coordinates; while (Array.isArray(c) && Array.isArray(c[0])) c = c[0]; return Array.isArray(c) && isFinite(c[0]) ? c : null; };
    const nice = (s) => String(s || '').replace(/-\d{2,4}$/, '').toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
    // "Vietnam, Laos, Cambodia…" → what fits on a label
    const lands = (s, n) => { const l = String(s || '').split(',').map(x => x.trim()).filter(Boolean); return l.length <= n ? l.join(', ') : l.slice(0, n).join(', ') + ' and ' + (l.length - n) + ' more'; };
    const windOf = (p) => { const m = String(p.severity || '').match(/([\d.]+)\s*km\/h/i); return m ? Math.round(Number(m[1])) : null; };
    const magOf = (p) => { const m = String(p.severity || '').match(/Magnitude\s*([\d.]+)/i); return m ? Number(m[1]) : null; };

    // ============================================================
    //  What the map says: one list of events from the live records
    // ============================================================

    const collect = () => {
        const out = [];
        const add = (e) => { if (e.at && isFinite(e.at[0]) && isFinite(e.at[1])) out.push(e); };
        // the UN/EU alert list: storms, floods, quakes, drought, volcanoes, fires
        (feats('intel-gdacs-source') || []).forEach(f => {
            const p = f.properties || {}, k = GDACS_KIND[p.event_type];
            if (!k || !p.event_id) return;
            if (p.is_current === false && p.alert_level === 'Green') return;
            const level = p.alert_level === 'Red' ? 3 : p.alert_level === 'Orange' ? 2 : 1;
            const wind = windOf(p), mag = magOf(p), name = nice(p.event_name);
            const real = name && !/^\d|gdacs/i.test(name);
            let title = KINDS[k].one, sub = lands(p.country, 1);
            if (k === 'storm') {
                title = 'Storm ' + (real && !/^(one|two|three|four|five|six|seven|eight|nine|ten|\w+teen|twenty)/i.test(name) ? name : '(unnamed)');
                sub = wind ? 'winds ' + wind + ' km/h' : sub;
            }
            if (k === 'quake') title = p.event_type === 'TS' ? 'Tsunami alert' : mag ? 'Magnitude ' + mag.toFixed(1) : 'Earthquake';
            if (k === 'volcano') title = real ? name + ' volcano' : 'Volcano';
            if (k === 'dry') { title = 'Drought'; sub = lands(p.country, 1); }
            add({ key: 'g' + p.event_type + p.event_id, kind: k, level, title, sub, at: point(f.geometry),
                // a storm in progress outranks a slow drought of the same colour
                rank: level * 100 + (k === 'storm' ? 60 : k === 'dry' ? -40 : 0) + (Number(p.score) || 0) * 10 + (wind || 0) / 10, gdacs: p });
        });
        const has = (k, at, r) => out.some(e => e.kind === k && km(e.at, at) < r);
        (feats('earthquakes-source') || []).forEach(f => {
            const p = f.properties || {}, at = point(f.geometry);
            if (!at || !(p.mag >= 5.5) || has('quake', at, 150)) return;
            add({ key: 'q' + (p.code || p.id || at.join()), kind: 'quake', level: p.mag >= 7 ? 3 : p.mag >= 6 ? 2 : 1, title: 'Magnitude ' + Number(p.mag).toFixed(1),
                sub: String(p.place || '').replace(/^.*? of /, ''), at: at.slice(0, 2), rank: p.mag * 20, quake: p });
        });
        (window.EcoLensCurrentAlerts || []).forEach(a => {
            const at = [a.lng, a.lat];
            if (a.type === 'wildfire' && !has('fire', at, 250)) {
                const n = near(a.lat, a.lng, 500);
                add({ key: 'f' + a.id, kind: 'fire', level: 2, title: 'Strong fire', sub: n ? 'near ' + n.name : '', at, rank: 150 + Math.min(60, (a.frp || 0) / 20), alert: a });
            }
            if (a.type === 'volcano' && !has('volcano', at, 80)) add({ key: 'v' + a.id, kind: 'volcano', level: a.sev === 'critical' ? 3 : 2, title: a.title + ' volcano', sub: a.loc, at, rank: 170, alert: a });
            if (a.type === 'flood' && (a.sev === 'critical' || a.sev === 'high') && !has('flood', at, 250)) add({ key: 'w' + a.id, kind: 'flood', level: 2, title: a.plainTitle || a.title, sub: /[a-z]/i.test(String(a.loc || '').split(/[;,]/)[0]) ? String(a.loc).split(/[;,]/)[0] : (near(a.lat, a.lng, 300) ? 'near ' + near(a.lat, a.lng, 300).name : ''), at, rank: 120, alert: a });
        });
        events = out.sort((a, b) => b.rank - a.rank);
    };

    // ============================================================
    //  Labels on the map
    // ============================================================

    const wanted = () => {
        if (kind) return events.filter(e => e.kind === kind).slice(0, 60);
        // Everything: what is on a raised alert, then enough of the rest that no kind is silent
        const top = events.filter(e => e.level >= 2).slice(0, 26);
        ORDER.forEach(k => { if (!top.some(e => e.kind === k)) { const e = events.find(x => x.kind === k); if (e) top.push(e); } });
        return top;
    };

    const markerFor = (e) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mv-pin lv' + e.level;
        b.style.setProperty('--c', KINDS[e.kind].c);
        b.setAttribute('aria-label', e.title + (e.sub ? ', ' + e.sub : ''));
        b.innerHTML = '<i>' + KINDS[e.kind].icon + '</i><span><b>' + esc(e.title) + '</b>' + (e.sub ? '<small>' + esc(e.sub) + '</small>' : '') + '</span>';
        b.addEventListener('click', (ev) => { ev.stopPropagation(); pick(e); });
        return b;
    };

    // Labels never sit on each other: the bigger event speaks, the smaller
    // one keeps its symbol, and one hidden under another waits for a zoom.
    let sig = '';
    const layout = () => {
        if (!map || !on()) return;
        const show = !focus && !document.body.classList.contains('in-scene') && !document.body.classList.contains('then-open') && !window.EcoLensHistoryMode;
        const list = show ? wanted() : [];
        const now = list.map(e => e.key + e.title + e.sub).join('|');
        if (now !== sig) {
            sig = now;
            shownPins.forEach(p => p.marker.remove());
            shownPins = list.map(e => {
                const node = markerFor(e);
                const marker = new maplibregl.Marker({ element: node, anchor: 'left', offset: [-15, 0] }).setLngLat(e.at).addTo(map);
                return { e, node, marker, w: 0 };
            });
            // Marker nodes are added lowest rank last, so give the top ones the front
            shownPins.forEach((p, i) => { p.node.style.zIndex = String(100 - i); });
        }
        const boxes = [];
        const box = map.getContainer(), W = box.clientWidth, H = box.clientHeight;
        const chrome = window.innerWidth < 760 ? { top: 70, bottom: H - 74 } : { top: 74, bottom: H - 72 };
        const hit = (a) => boxes.some(b => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]);
        shownPins.forEach(p => {
            if (!p.w) { p.node.classList.remove('mute', 'gone', 'flip'); p.w = p.node.querySelector('span').offsetWidth || 110; }
            const s = map.project(p.marker.getLngLat());
            const icon = [s.x - 13, s.y - 13, s.x + 13, s.y + 13];
            const right = [s.x - 16, s.y - 17, s.x + 18 + p.w, s.y + 17], left = [s.x - 18 - p.w, s.y - 17, s.x + 16, s.y + 17];
            const fits = (b) => b[0] > 4 && b[2] < W - 4 && b[1] > chrome.top && b[3] < chrome.bottom && !hit(b);
            const gone = hit(icon);
            const r = !gone && fits(right), l = !gone && !r && fits(left);
            p.node.classList.toggle('gone', gone);
            p.node.classList.toggle('mute', !gone && !r && !l);
            p.node.classList.toggle('flip', l);
            if (!gone) boxes.push(r ? right : l ? left : icon);
        });
    };
    let lt = null;
    const soon = (ms) => { if (lt) return; lt = setTimeout(() => { lt = null; layout(); }, ms == null ? 120 : ms); };

    // ============================================================
    //  One question at a time
    // ============================================================

    // labels other modules write for the same events: one voice at a time
    const DOUBLES = ['annotation-labels', 'wh-tc-label'];
    const doubles = () => DOUBLES.forEach(id => {
        if (map && map.getLayer(id) && (map.getLayoutProperty(id, 'visibility') === 'none') !== on()) map.setLayoutProperty(id, 'visibility', on() ? 'none' : 'visible');
    });

    const solo = () => {
        if (!map || !map.getStyle()) return;
        doubles();
        const ids = map.getStyle().layers.map(l => l.id);
        const vis = (id) => map.getLayoutProperty(id, 'visibility') !== 'none';
        // give back what the last question hid, then hide what this one leaves out
        [...hiddenBySolo].forEach(id => {
            if (!kind || LAYERS[kind].test(id)) { hiddenBySolo.delete(id); if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); }
        });
        if (kind) ids.forEach(id => {
            const k = ORDER.find(x => LAYERS[x].test(id));
            if (k && k !== kind && vis(id)) { hiddenBySolo.add(id); map.setLayoutProperty(id, 'visibility', 'none'); }
        });
    };

    const setKind = (k) => {
        kind = k && k !== kind ? k : null;
        if (focus && window.Understand) window.Understand.close();
        solo();
        if (kind === 'quake' && window.HazardLayers) window.HazardLayers.setLayerVisibility('earthquakes', true);
        if (kind === 'volcano' && window.HazardLayers) window.HazardLayers.setLayerVisibility('volcanoes', true);
        renderChips();
        if (window.SidePanel) window.SidePanel.go('story');
        renderCard();
        layout();
        if (map.getZoom() > 4 && !wantedInView()) world();
    };
    const wantedInView = () => { const b = map.getBounds(); return wanted().some(e => b.contains(e.at)); };
    const worldZoom = () => { const b = map.getContainer(); return Math.max(Math.log2(b.clientWidth / 512), Math.log2(b.clientHeight / 512)) + 0.12; };
    const world = () => map.flyTo({ center: [map.getCenter().lng, 22], zoom: worldZoom(), pitch: 0, bearing: 0, duration: 1600, essential: true });

    let chipsHtml = '';
    const renderChips = () => {
        const host = el('mv-chips');
        if (!host) return;
        const html = '<button type="button" data-k="" class="' + (kind ? '' : 'on') + '" aria-pressed="' + !kind + '">Everything</button>' + ORDER.map(k => {
            const n = events.filter(e => e.kind === k).length;
            if (!n && k !== 'fire' && k !== kind) return '';
            return '<button type="button" data-k="' + k + '" class="' + (kind === k ? 'on' : '') + '" aria-pressed="' + (kind === k) + '" style="--c:' + KINDS[k].c + '"><i>' + KINDS[k].icon + '</i>' + KINDS[k].word + '</button>';
        }).join('');
        const note = el('mv-note');
        if (note) {
            const fires = kind === 'fire' ? feats('fires-source') : null;
            note.hidden = !kind;
            note.innerHTML = kind ? esc(KINDS[kind].note) + (fires && fires.length ? ' <b>' + num(fires.length) + '</b> loaded.' : '') + ' <small>' + esc(KINDS[kind].src) + '</small>' : '';
        }
        if (html === chipsHtml) return;
        chipsHtml = html;
        host.innerHTML = html;
    };

    // ============================================================
    //  A tap: fly, draw, one sentence
    // ============================================================

    const pick = (e) => {
        focusEvent = e;
        const U = window.Understand;
        if (window.SidePanel) window.SidePanel.go('story');
        if (e.gdacs && U) { U.open({ type: e.gdacs.event_type, id: e.gdacs.event_id, episode: e.gdacs.episode_id || undefined }); return; }
        const n = near(e.at[1], e.at[0], 80);
        if (window.SidePanel) window.SidePanel.go('story');
        map.flyTo({ center: e.at, zoom: e.kind === 'fire' ? 8.5 : 6.5, pitch: 0, duration: 1800, essential: true });
        if (U) U.openPlace({ lon: e.at[0], lat: e.at[1], name: e.kind === 'volcano' ? e.title : n ? n.name : e.sub || 'this place', region: n ? n.region : '',
            selectedKind: { fire: 'fires', quake: 'earthquakes', volcano: 'volcanoes', flood: 'floods' }[e.kind], quake: e.quake || null });
    };

    /** What the live records hold around a point, in one breath. */
    const around = (at) => {
        const out = [];
        const fires = feats('fires-source');
        if (!fires || !fires.length) out.push('Fire readings are still loading.');
        else {
            const c = Math.cos(at[1] * Math.PI / 180) || 0.01;
            const n = fires.filter(f => { const p = f.geometry && f.geometry.coordinates; return p && Math.abs(p[1] - at[1]) < 1 && Math.abs(p[0] - at[0]) * c < 1 && km(p, at) <= 100; }).length;
            out.push(n ? 'Satellites saw heat from fires at <b>' + num(n) + ' spot' + (n === 1 ? '' : 's') + '</b> within 100 km.' : 'No fire heat seen within 100 km.');
        }
        const q = (feats('earthquakes-source') || []).filter(f => { const p = point(f.geometry); return p && km(p, at) <= 200; }).map(f => f.properties.mag).filter(isFinite);
        if (q.length) out.push('Strongest recent earthquake within 200 km: <b>magnitude ' + Math.max(...q).toFixed(1) + '</b>.');
        const e = events.filter(x => x.gdacs).map(x => ({ x, d: km(x.at, at) })).sort((a, b) => a.d - b.d)[0];
        if (e) out.push(e.d <= 1000 ? 'Nearest world alert: <b>' + esc(KINDS[e.x.kind].one.toLowerCase()) + '</b>' + (e.x.gdacs.country ? ', ' + esc(lands(e.x.gdacs.country, 2)) : '') + ', about ' + num(Math.round(e.d / 10) * 10) + ' km away.' : '');
        return out.filter(Boolean).join(' ');
    };

    const LEVEL = { Red: ['Highest alert', '#C92A2A'], Orange: ['Middle alert', '#D9480F'], Green: ['Low alert', '#2F7D3E'] };
    const when = (d) => { const t = d instanceof Date ? d : new Date(d); return isNaN(t) ? '' : t.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'; };

    const eventCard = (r) => {
        const k = GDACS_KIND[r.type] || 'storm';
        const where = lands(r.country || (r.countries || []).join(', '), 3);
        let title = KINDS[k].one + (where ? ' in ' + where : ''), say = '', drawn = '';
        if (r.type === 'TC') {
            const e = events.find(x => x.gdacs && String(x.gdacs.event_id) === String(r.id));
            title = e ? e.title : 'Storm ' + nice(r.name);
            const w = r.latestObs && r.latestObs.windKmh;
            const n = r.latestObs && near(r.latestObs.lat, r.latestObs.lon, 300);
            const z = r.geometry && r.geometry.zones, hit = z && z['120'] && z['120'].towns && z['120'].towns.length ? z['120'].towns : null;
            say = (w ? 'Winds of <b>' + num(w) + ' km/h</b> when last measured' + (r.latestObs.time ? ', ' + esc(when(r.latestObs.time)) : '') : r.maxWindKmh ? 'Strongest winds over its life, measured or forecast: <b>' + num(r.maxWindKmh) + ' km/h</b>' : 'A storm on the world alert list') +
                (r.latestObs ? (n ? ', about ' + num(Math.round(km([r.latestObs.lon, r.latestObs.lat], [n.lon, n.lat]) / 10) * 10) + ' km from <b>' + esc(n.name) + '</b>' : ', out at sea') : '') + '. ' +
                (hit ? 'Its destructive wind area takes in <b>' + esc(hit.slice(0, 3).map(t => t.name).join(', ')) + '</b>' + (hit.length > 3 ? ' and ' + (hit.length - 3) + ' more places' : '') + '.'
                    : r.wire ? '' : 'No listed town is inside its destructive wind area.');
            drawn = r.wire ? 'Drawing its path…' : 'Solid line: where it has been. Dashed line: the forecast. Orange: strong winds along the whole path, past and forecast.';
        } else if (r.type === 'DR') {
            const from = r.from && !isNaN(new Date(r.from)) ? new Date(r.from).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
            say = 'The land is short of water and crops are under stress' + (from ? ', since <b>' + esc(from) + '</b>' : '') + '.';
            drawn = 'The dashed shape is the affected land, drawn by a computer model.';
        } else if (r.type === 'EQ') {
            const m = String((r.severity && r.severity.value) || '').match(/Magnitude\s*([\d.]+)\D+([\d.]+)\s*km/i);
            if (m) title = 'Magnitude ' + Number(m[1]).toFixed(1) + ' earthquake' + (where ? ', ' + where : '');
            say = (m ? 'It started <b>' + num(Number(m[2])) + ' km</b> underground' : 'An earthquake on the world alert list') + (r.from ? ', ' + ago(r.from) : '') + '.';
            drawn = r.geometry && r.geometry.area ? 'The outline is the affected area GDACS published. It shows where shaking may have been felt, not damage.' : '';
        } else if (r.type === 'FL') {
            say = 'Flooding is reported here' + (r.from ? ', starting <b>' + esc(when(r.from).split(',')[0]) + '</b>' : '') + '.';
            { const n = r.centroid && near(r.centroid[1], r.centroid[0], 60); if (n) title = 'Flood near ' + n.name + (where ? ', ' + where : ''); }
            drawn = 'Zoom in: flood water seen by satellite is coloured on the map where the sky was clear.';
        } else if (r.type === 'WF') {
            const ha = String((r.severity && r.severity.value) || '').match(/([\d.,]+)\s*ha/i);
            say = (ha ? 'About <b>' + num(Number(ha[1].replace(/,/g, ''))) + ' hectares</b> burnt' : 'A large forest fire on the world alert list') + (r.from ? ', first seen ' + esc(when(r.from).split(',')[0]) : '') + '.';
            drawn = 'The outline is the published fire area.';
            { const n = r.centroid && near(r.centroid[1], r.centroid[0], 60); if (n) title = 'Fire near ' + n.name + (where ? ', ' + where : ''); }
        } else if (r.type === 'VO') {
            title = nice(r.name) + ' volcano' + (where ? ', ' + where : '');
            say = 'This volcano is active and on the world alert list.';
        }
        const lv = LEVEL[r.alert];
        return { k, title, say, drawn, badge: lv, src: 'GDACS, the UN and EU disaster alert system' + (r.published ? ' · ' + when(r.published) : '') };
    };
    // "Official: WATCH / aviation ORANGE (Alaska Volcano Observatory)" → the level and who set it
    const volcanoWords = (a) => {
        const s = String(a.status || ''), lv = (s.match(/\b(WARNING|WATCH|ADVISORY)\b/i) || [])[1], by = (s.match(/\(([^)]+)\)/) || [])[1];
        return lv ? 'This volcano is on <b>' + lv[0].toUpperCase() + lv.slice(1).toLowerCase() + '</b>' + (by ? ', set by the ' + esc(by) : '') + '. ' + (/watch/i.test(lv) ? 'It is either more restless than usual and could erupt, or already erupting with limited danger.' : /warning/i.test(lv) ? 'A dangerous eruption is expected or under way.' : 'It is showing signs of unrest.') : a.plain;
    };
    const placeCard = (p) => {
        const fe = focusEvent && focusEvent.at && km(focusEvent.at, [p.lon, p.lat]) < 100 ? focusEvent : null;
        const k = p.selectedKind === 'fires' ? 'fire' : p.selectedKind === 'earthquakes' ? 'quake' : p.selectedKind === 'volcanoes' ? 'volcano' : p.selectedKind === 'floods' ? 'flood' : null;
        const at = [p.lon, p.lat];
        if (k === 'fire') {
            return { k, title: 'Fire near ' + p.name, say: around(at).split('. ')[0].replace(/\.?$/, '.') + (fe && fe.alert && fe.alert.frp ? ' This is one of the strongest burning right now.' : ''),
                drawn: 'Each red mark is one hot spot a satellite saw, not the size of the fire.', src: 'NASA FIRMS satellites' };
        }
        if (k === 'quake' && p.quake) {
            const q = p.quake;
            const d = q.depth_km != null ? q.depth_km : q.depth;
            return { k, title: 'Magnitude ' + Number(q.mag != null ? q.mag : q.magnitude).toFixed(1) + ' earthquake', say: (q.place ? esc(q.place) : 'Near ' + esc(p.name)) + (q.time ? ', ' + ago(Number(q.time) || q.time) : '') + '.' + (d != null && isFinite(d) ? ' It started ' + num(Number(d)) + ' km underground.' : ''),
                drawn: '', src: 'US Geological Survey' };
        }
        if (k && fe && fe.alert) return { k, title: fe.title, say: k === 'volcano' ? volcanoWords(fe.alert) : fe.alert.plain || esc(fe.sub), drawn: '', src: fe.alert.source };
        const w = window.Understand && window.Understand.week ? window.Understand.week() : null;
        const official = (w && w.warnings) || [];
        const status = !w || w.checked === 'pending' ? 'Checking for official warnings…'
            : w.checked === 'failed' ? 'The official warning service did not answer. Check your local authority.'
            : w.checked === 'unknown' ? 'EcoLens could not look up which country this is, so official warnings were not checked. That is not an all-clear: check your local authority, or open this place again in a moment.'
            : w.checked === 'not covered' ? 'EcoLens can read official weather warnings for Canada and the United States only. Here, check your local authority.'
            : official.length ? '' : 'No official weather warning found for this area. A quiet map is not an all-clear.';
        const more = !official.length && w && w.headline && !/^Reading/.test(w.headline) ? '<b>This week:</b> ' + esc(w.headline) + '. ' : '';
        return { k: null, title: p.how ? 'Around ' + p.name : p.name, region: p.how ? 'Opened from ' + p.how : p.region, short: p.name, warnings: official, say: more + around(at), status,
            drawn: w && w.drawn && !official.some(x => x.layer === w.shown) ? 'On the map: ' + w.drawn.charAt(0).toLowerCase() + w.drawn.slice(1).split('. ')[0].replace(/\.?$/, '.') : '',
            week: w, src: 'NASA FIRMS, USGS, GDACS' + (official.length ? ', official weather service' : '') };
    };

    // ---------- what is hitting the reader's country, on the card of any place ----------

    const PIN = svg('<path d="M12 21s7-6.500 7-11.500a7 7 0 0 0-14 0C5 14.500 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>');
    let home = null;     // the reader's own place, once it is known or guessed
    let nation = null;   // { key, name, cc, nat, evs }
    const countryRead = async (p) => {
        const key = p.lon + ',' + p.lat, R = window.Understand.region && window.Understand.region();
        if (!R || !R.cc || !window.Explain || (nation && nation.key === key)) return;
        const mine = nation = { key, name: R.country, cc: R.cc, nat: undefined, evs: undefined };
        const put = (k) => (v) => { mine[k] = v; if (nation === mine && focus && focus.place && !window.Explain.on()) renderCard(); };
        window.Explain.national(R.cc).then(put('nat'), () => put('nat')(null));
        window.Explain.countryNow(R.country).then(put('evs'), () => put('evs')(null));
    };
    const countryHtml = () => {
        if (!nation || !focus.place || nation.key !== focus.place.lon + ',' + focus.place.lat) return '';
        const N = nation, G = (N.nat && N.nat.groups) || [], E = N.evs || [];
        const row = (attr, k, t, sub) => '<button type="button" ' + attr + ' style="--c:' + KINDS[k].c + '"><i>' + KINDS[k].icon + '</i><span><b>' + esc(t) + '</b><small>' + esc(sub) + '</small></span><em>›</em></button>';
        const kindOf = (n) => /flood|surge|rain/i.test(n) ? 'flood' : /fire|smoke|air/i.test(n) ? 'fire' : 'storm';
        const when = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
        const rows = E.slice(0, 3).map((e, i) => { const n = e.at && near(e.at[1], e.at[0], 300); return row('data-mv="event" data-i="' + i + '"', GDACS_KIND[e.type] || 'storm', KINDS[GDACS_KIND[e.type] || 'storm'].one + (n ? ' near ' + n.name : ''), 'since ' + when(e.from)); })
            .concat(G.slice(0, E.length ? 3 : 4).map((g, i) => row('data-mv="warning" data-i="' + i + '"', kindOf(g.name), g.name, g.n + ' area' + (g.n === 1 ? '' : 's') + ' of the country')));
        const busy = N.nat === undefined || N.evs === undefined;
        return '<div class="mv-nation"><h3>Hitting ' + esc(N.name) + ' right now</h3>' + rows.join('') + (rows.length ? '<small>Tap one to see why it happens and who it hurts.</small>' : busy ? '' : '<p>Nothing on the lists EcoLens reads. That is not an all-clear.</p>') + (busy ? '<small>Checking…</small>' : '') + '</div>';
    };

    // ---------- "This week": the same card opens, on the same map ----------

    let wide = false, wideFor = '';
    const ASK = [
        ['floodzone', 'Could a river flood here?', 'Blue is where a rare river flood could reach, plus the rivers and lakes themselves. Darker is deeper. This world map covers big rivers only: a street with no blue can still flood from heavy rain, drains, creeks or the sea.', 'Copernicus GloFAS model'],
        ['rain7', 'How much rain this week?', 'Each square is the rain forecast for the next 7 days. Pale is a little, dark blue is a lot.', 'Open-Meteo forecast'],
        ['firedanger', 'Is it fire weather today?', 'Green is low, yellow and orange are higher, red is very high. It means fire could spread easily, not that something is burning.', 'Copernicus GWIS'],
        ['dryground', 'Is the ground dry?', 'Brown is drier than normal for this time of year. Blue is wetter.', 'Copernicus Global Drought Observatory'],
        ['faults', 'Could there be earthquakes?', 'The lines are cracks in the ground that have moved before and can move again. Some are not mapped yet.', 'GEM Global Active Faults'],
    ];
    const MEAN = {
        fire: 'Satellites notice heat from above. Most of these are fires; some are farmers burning fields or gas flares.',
        storm: 'The storm moves along the line. The map shows where it has been and where forecasters think it is going. Forecast paths can change.',
        flood: 'Water has covered land that is normally dry. Clouds can hide some of it from the satellite.',
        quake: 'The ground moved suddenly. Each whole step in magnitude is about 32 times more energy: 5 is felt, 7 can destroy buildings.',
        dry: 'It has rained too little for a long time. Crops, animals and rivers suffer first. A drought can last for months.',
        volcano: 'Scientists watch how restless the volcano is. The level can go up or down in a day.',
    };
    const ALERT = { Red: 'Highest alert: many people could be affected and countries may need outside help.', Orange: 'Middle alert: people there could be badly affected.', Green: 'Low alert: few people are expected to be harmed.' };
    const deg = (v) => Math.round(v) + '°';
    const wideHtml = (c) => {
        if (focus.record || c.k) {
            const z = focus.record && focus.record.geometry && focus.record.geometry.zones, t = z && z['120'] && z['120'].towns;
            return '<h3>What this means</h3><p>' + esc(MEAN[c.k] || '') + '</p>' + (focus.record && ALERT[focus.record.alert] ? '<p>' + ALERT[focus.record.alert] + '</p>' : '') +
                (t && t.length ? '<h3>Places in its destructive winds</h3><p>' + esc(t.slice(0, 8).map(x => x.name).join(', ')) + (t.length > 8 ? ' and ' + (t.length - 8) + ' more' : '') + '.</p>' : '');
        }
        const w = c.week || {}, x = w.wx;
        const on = ASK.find(a => a[0] === w.shown);
        return '<h3>The week ahead</h3><p>' + (x ? (x.rain >= 1 ? 'About <b>' + Math.round(x.rain) + ' mm</b> of rain' : 'Almost no rain') + ', highs near <b>' + deg(x.tmax) + '</b>, lows near <b>' + deg(x.tmin) + '</b>.' : 'Reading the forecast…') + '</p>' +
            ((w.news || []).length ? '<ul>' + w.news.slice(0, 3).map(n => '<li>' + esc(n) + '</li>').join('') + '</ul>' : '') +
            '<h3>Ask the map</h3><div class="mv-ask">' + ASK.map(a => '<button type="button" data-mv="layer" data-l="' + a[0] + '" aria-pressed="' + (w.shown === a[0]) + '" class="' + (w.shown === a[0] ? 'on' : '') + '">' + a[1] + '</button>' +
                (on === a ? '<p class="mv-ans">' + a[2] + ' <small>' + a[3] + '</small></p>' : '')).join('') + '</div>';
    };
    const showLayer = (key) => {
        if (window.Understand && window.Understand.layer) window.Understand.layer(key);
        renderCard();
        // the answer sits under its button: bring it into the card's view
        const a = document.querySelector('#mv-card .mv-ans');
        if (a) a.scrollIntoView({ block: 'nearest' });
    };
    // "Until Monday 7:21 p.m." says less than "until 7:21 p.m. today"
    const until = (t) => {
        const d = new Date(t); if (isNaN(d)) return '';
        const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), n = Math.round((day(d) - day(new Date())) / 864e5);
        return 'Until ' + d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }) + (n === 0 ? ' today' : n === 1 ? ' tomorrow' : ' on ' + d.toLocaleDateString('en-CA', { weekday: 'long' })) + '. ';
    };
    const warnHtml = (x, shown, name) => {
        const a = x.alert || {}, areas = a.areas || [], drawn = x.layer && x.layer === shown;
        const colour = a.colour === 'red' ? 'red' : a.colour === 'orange' ? 'orange' : 'yellow';
        return '<div class="mv-warn"><b>' + esc(x.title) + '</b><span>' + esc(until(a.until)) +
            (x.inside === true ? '<strong>The centre of ' + esc(name) + ' is inside the warned area.</strong> ' : x.inside === false ? '<strong>The centre of ' + esc(name) + ' is outside the warned area, but places nearby are in it.</strong> ' : '') +
            (drawn ? 'It is the ' + colour + ' shape on the map. ' : '') + '</span>' +
            (x.inside == null && areas.length ? '<span>Covers: ' + esc(areas.slice(0, 2).join('; ')) + '</span>' : '') +
            (x.link ? '<a href="' + esc(x.link) + '" target="_blank" rel="noopener">What to do: official page</a>' : '') + '</div>';
    };

    // Three ways in, before any reading: a swipe, a story, a tool.
    const hooksHtml = (p) => {
        const P = window.SidePanel, t = P && P.thumb(p); if (!P) return '';
        return '<button type="button" class="sd-hook" data-mv="then"><div class="sd-pic' + (t ? '' : ' none') + '">' + (t ? '<i style="background-image:url(\'' + esc(t.a) + '\')"></i><i style="background-image:url(\'' + esc(t.b) + '\')"></i><em>' + t.from + '</em><em>' + t.to + '</em>' : t === false ? '' : '<em>Finding old pictures…</em>') + '</div><span><b>See ' + esc(p.name) + ' change since the 1980s</b><small>Drag a line between then and now. Red is living plants.</small></span></button>' +
            '<div class="sd-pair"><button type="button" data-mv="explain"><b>The story of this place</b><small>Land, heat, animals, people</small></button><button type="button" data-mv="circle"><b>What is around you?</b><small>Schools, hospitals, green, height</small></button></div>';
    };
    const worldHtml = () => {
        const l = wanted().slice(0, 9);
        return '<h2>' + (kind ? KINDS[kind].word + ' in the world now' : 'Biggest in the world now') + '</h2><p>Tap one here or on the map. We show you what it did, why it happened and who it hurts.</p><div class="mv-nation bare">' + l.map((e, i) => '<button type="button" data-mv="pick" data-i="' + i + '" style="--c:' + KINDS[e.kind].c + '"><i>' + KINDS[e.kind].icon + '</i><span><b>' + esc(e.title) + '</b><small>' + esc(e.sub || '') + '</small></span><em>›</em></button>').join('') + '</div>' + (l.length ? '' : '<p class="xp-wait"><span></span>Reading the live lists…</p>');
    };

    const renderCard = () => {
        const card = el('mv-card');
        if (!card) return;
        const has = focus && (focus.record || focus.place);
        document.body.classList.toggle('voice-focus', !!has);
        card.hidden = false;
        const X = window.Explain;
        if (X && X.on() && (!has || X.keyOf(focus) !== X.key())) X.stop();
        if (window.SidePanel) window.SidePanel.about(has ? focus : null);
        const atHome = has && focus.place && home && focus.place.lon === home.lon && focus.place.lat === home.lat;
        const nav = '<div class="sd-nav">' + (home && !atHome ? '<button type="button" data-mv="home">‹ My area</button>' : '<span></span>') + (has ? '<button type="button" data-mv="close">Whole world</button>' : '') + '</div>';
        if (!has) { card.classList.remove('wide', 'telling'); card.innerHTML = nav + worldHtml(); return; }
        const c = focus.record ? eventCard(focus.record) : placeCard(focus.place);
        const K = c.k ? KINDS[c.k] : null;
        // a new subject starts short again
        const id = focus.record ? 'r' + focus.record.id : 'p' + focus.place.lon + ',' + focus.place.lat;
        if (id !== wideFor) { wideFor = id; wide = false; card.scrollTop = 0; }
        card.classList.toggle('wide', wide);
        card.style.setProperty('--c', K ? K.c : '#2F7D3E');
        const telling = X && X.on();
        card.classList.toggle('telling', !!telling);
        if (telling) {
            const at = X.state().i + '|' + X.state().view + '|' + X.key(), y = card.scrollTop;
            card.innerHTML = nav + '<div class="mv-top"><i>' + (K ? K.icon : PIN) + '</i><h2>' + esc(X.state().title || c.title) + '</h2><button type="button" class="mv-x" data-xp="stop" aria-label="Close this story">×</button></div>' + X.html();
            card.scrollTop = at === renderCard.at ? y : 0; renderCard.at = at;
            return;
        }
        if (focus.place && !c.k) countryRead(focus.place);
        card.innerHTML =
            nav + '<div class="mv-top"><i>' + (K ? K.icon : PIN) + '</i><h2>' + esc(c.title) + (c.region ? '<small>' + esc(c.region) + '</small>' : '') + '</h2></div>' +
            (c.badge ? '<span class="mv-badge" style="--b:' + c.badge[1] + '">' + c.badge[0] + '</span>' : '') +
            (c.warnings || []).slice(0, wide ? 9 : 2).map(x => warnHtml(x, c.week && c.week.shown, c.short || c.title)).join('') +
            (focus.place && !c.k ? hooksHtml(focus.place) : '') +
            '<p>' + c.say + '</p>' + (c.status ? '<p class="mv-drawn">' + esc(c.status) + '</p>' : '') +
            (c.drawn && !wide ? '<p class="mv-drawn">' + esc(c.drawn) + '</p>' : '') +
            (focus.place && !c.k ? countryHtml() : '') +
            (wide ? '<div class="mv-wide">' + wideHtml(c) + '</div>' : '') +
            '<div class="mv-act"><button type="button" class="mv-main" data-mv="explain">' + (focus.place && !c.k ? 'Explain this place' : 'Explain this event') + ' ›</button>' + (focus.place && !c.k ? '<button type="button" data-mv="more" aria-expanded="' + wide + '">' + (wide ? 'Show less' : 'This week') + '</button>' : '<button type="button" data-mv="next">Next event ›</button>') + '</div>' +
            '<div class="mv-src">Source: ' + esc(c.src) + (wide ? ' <button type="button" data-mv="full">All the data ›</button>' : '') + '</div>';
    };

    // The place being talked about must not sit under the card that talks about it.
    const keepClear = () => {
        if (window.SidePanel) return;   // the panel stands beside the map, never on it
        if (!on() || !focus || !focus.place || document.body.classList.contains('voice-deep') || map.isMoving()) return;
        const c = el('mv-card').getBoundingClientRect(), s = map.project([focus.place.lon, focus.place.lat]);
        if (!c.width || s.x < c.left - 40 || s.x > c.right + 40 || s.y < c.top - 50 || s.y > c.bottom) return;
        const phone = window.innerWidth < 760;
        const to = phone ? [window.innerWidth / 2, (70 + c.top) / 2] : [(c.right + window.innerWidth) / 2, window.innerHeight / 2];
        map.panBy([s.x - to[0], s.y - to[1]], { duration: 500 });
    };

    const next = () => {
        const list = wanted();
        if (!list.length) return;
        const r = focus && focus.record;
        const i = list.findIndex(e => focusEvent ? e.key === focusEvent.key : r && e.gdacs && String(e.gdacs.event_id) === String(r.id));
        pick(list[(i + 1) % list.length]);
    };

    // ============================================================
    //  Read more, tools, and the way back
    // ============================================================

    const deeper = () => {
        document.body.classList.add('voice-deep');
        if (window.Understand) window.Understand.deepen();
    };
    /** Back from the long reading to the card on the map. */
    const shallow = () => {
        document.body.classList.remove('voice-deep', 'voice-ask', 'dock-open');
        if (window.ThenView && window.ThenView.isOpen()) window.ThenView.close();
        if (window.TerrainLens && window.TerrainLens.isOpen()) window.TerrainLens.close();
        const r = focus && focus.record, p = focus && focus.place;
        if (window.Understand) {
            if (r) window.Understand.open({ type: r.type, id: r.id, episode: r.episode || undefined });
            else if (p) window.Understand.openPlace(p);
        }
    };
    const back = () => {
        document.body.classList.remove('voice-deep', 'voice-ask');
        if (window.ChromeShell) window.ChromeShell.toggleDrawer(false);
        if (window.Understand) window.Understand.close();
        if (map.getZoom() > worldZoom() + 0.4) world();
    };

    const setOn = (v) => {
        document.body.classList.toggle('voice', v);
        document.body.classList.remove('voice-deep', 'voice-ask', 'voice-focus');
        kind = null; solo();
        toggleTools(false);
        const U = window.Understand;
        if (!v) { shownPins.forEach(p => p.marker.remove()); shownPins = []; sig = ''; el('mv-card').hidden = true; if (U) U.setMode('investigate'); }
        else { if (U) { U.close(); U.setMode('understand'); } if (window.ChromeShell) window.ChromeShell.toggleDrawer(false); renderChips(); layout(); }
    };

    const click = (id) => { const b = el(id) || document.querySelector(id); if (b) b.click(); };
    const TOOLS = [
        ['list', 'Event list', '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>', () => window.ChromeShell.showEvents()],
        ['ask', 'Ask a question', '<path d="M4 5h16v11H9l-5 4z"/>', () => { document.body.classList.add('voice-ask'); const i = el('dock-input'); if (i) i.focus(); }],
        ['past', 'Replay past days', '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5M12 8v4l3 2"/>', () => window.ChromeShell.toggleHistory()],
        ['places', 'Places in 3D', '<path d="M3 20l6-11 4 6 2-3 6 8z"/>', () => window.ChromeShell.togglePlaces()],
        ['share', 'Share this view', '<path d="M12 15V4M8 8l4-4 4 4M5 13v7h14v-7"/>', () => click('mh-card')],
        ['make', 'Make a map', '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>', () => window.ChromeShell.sendToFlutter('openGenerateMap')],
        ['expert', 'Expert view', '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>', () => setOn(false)],
    ];
    const toggleTools = (v) => {
        const m = el('mv-tools');
        if (!m) return;
        m.hidden = typeof v === 'boolean' ? !v : !m.hidden;
        el('mv-tools-btn').setAttribute('aria-expanded', String(!m.hidden));
    };

    const build = () => {
        const add = (tag, id, html) => { const n = document.createElement(tag); n.id = id; if (html) n.innerHTML = html; document.body.appendChild(n); return n; };
        const chips = add('div', 'mv-foot', '<div id="mv-note" hidden></div><div id="mv-chips" role="group" aria-label="What to show on the map"></div>');
        chips.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) setKind(b.dataset.k || null); });
        const card = add('section', 'mv-card'); card.hidden = true; card.setAttribute('aria-live', 'polite');
        card.addEventListener('click', (e) => {
            if (window.Explain && window.Explain.on() && window.Explain.click(e)) return;
            const b = e.target.closest('[data-mv]'); if (!b) return;
            ({ close: back, home: () => { focusEvent = null; if (window.Explain) window.Explain.stop(); window.Understand.openPlace(home); map.flyTo({ center: [home.lon, home.lat], zoom: 6.4, pitch: 0, bearing: 0, duration: 1200, essential: true }); }, mine: () => { const l = b.dataset.l; focusEvent = null; if (window.Explain) window.Explain.stop(); window.Understand.openPlace(home); setTimeout(() => window.SidePanel.layer(l), 400); }, then: () => window.SidePanel.go('then'), circle: () => window.SidePanel.circle(), pick: () => pick(wanted()[+b.dataset.i]), more: () => { wide = !wide; renderCard(); keepClear(); }, full: deeper, next, explain: () => { const c = focus.record ? eventCard(focus.record) : null; window.Explain.start(focus, c); },
                event: () => { const e = nation.evs[+b.dataset.i]; focusEvent = null; window.Understand.open({ type: e.type, id: e.id, episode: e.episode || undefined }); },
                warning: () => window.Explain.startWarning(nation.nat.groups[+b.dataset.i], { iso2: nation.cc.toUpperCase(), name: nation.name }, nation.nat, focus.place), layer: () => showLayer(b.dataset.l) })[b.dataset.mv]();
        });
        if (window.SidePanel) window.SidePanel.build(card);
        const tools = add('div', 'mv-tools', TOOLS.map(t => '<button type="button" data-t="' + t[0] + '">' + svg(t[2]) + '<span>' + t[1] + '</span></button>').join(''));
        tools.hidden = true;
        tools.addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; toggleTools(false); TOOLS.find(t => t[0] === b.dataset.t)[3](); });
        const btn = add('button', 'mv-tools-btn', svg('<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>') + '<span>More</span>');
        btn.type = 'button'; btn.setAttribute('aria-expanded', 'false');
        btn.addEventListener('click', (e) => { e.stopPropagation(); toggleTools(); });
        document.addEventListener('click', (e) => { if (!e.target.closest('#mv-tools')) toggleTools(false); });
        const x = add('button', 'mv-ask-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close the question bar');
        x.addEventListener('click', () => { document.body.classList.remove('voice-ask', 'dock-open'); });
        const ex = add('button', 'mv-simple', '‹ Back to the simple map'); ex.type = 'button';
        ex.addEventListener('click', () => setOn(true));
        const dx = add('button', 'mv-list-x', 'Close the list ×'); dx.type = 'button';
        dx.addEventListener('click', () => window.ChromeShell.toggleDrawer(false));
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || !on()) return;
            if (!el('mv-tools').hidden) toggleTools(false);
            else if (document.body.classList.contains('voice-deep')) shallow();
            else if (focus) back();
        });
    };

    // The first screen is the reader's own place. A shared link wins; then the
    // browser's location if they allow it, then the last place they searched,
    // then the rough position of their internet connection.
    const openHome = async () => {
        if (/[#&](e|p)=/.test(location.hash)) return;
        const U = window.Understand;
        // listened for before the wait below, so a reader who is already typing a search is seen
        let touched = false, mine = null;
        ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(t => window.addEventListener(t, () => { touched = true; }, { once: true, capture: true }));
        for (let i = 0; i < 40 && !(U && U.isReady && U.isReady() && window.Gazetteer && window.Gazetteer.isReady()); i++) await new Promise(r => setTimeout(r, 250));
        // a place the reader searched for is never replaced by the start-up guess
        const free = () => on() && !window.__ecolensChose && !window.__ecolensShellFlew && (!focus || (mine && focus.place && focus.place.lon === mine.lon && focus.place.lat === mine.lat && !(window.Explain && window.Explain.on())));
        const show = (p, how) => { if (!free()) return; mine = home = p; p.how = how; U.openPlace(p); map.flyTo({ center: [p.lon, p.lat], zoom: 6.4, pitch: 0, bearing: 0, duration: 1200, essential: true }); };
        const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
        const named = (lat, lon) => { const n = near(lat, lon, 150); return n ? { lon: n.lon, lat: n.lat, name: n.name, region: n.region || '' } : null; };
        // The device's time zone names a city ("America/Vancouver"): nothing is sent anywhere.
        const fromClock = () => {
            let z = ''; try { z = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* old engines */ }
            const city = z.split('/').pop().replace(/_/g, ' '); if (!/\//.test(z) || /^(Etc|SystemV)/.test(z)) return null;
            // the same name can be on several continents: the clock's distance from UTC picks one
            const jan = -new Date(new Date().getFullYear(), 0, 1).getTimezoneOffset() / 60, t = window.Gazetteer.named(city).filter(x => Math.abs(x.lon / 15 - jan) < 3.5).sort((a, b) => b.pop - a.pop)[0];
            return t ? [{ lon: t.lon, lat: t.lat, name: t.name, region: t.region || '' }, 'a rough guess from your clock'] : null;
        };
        const last = read('ecolens-home'), ip = read('ecolens-home-view');
        const guess = last && isFinite(last.lon) ? [last, 'the last place you searched'] : ip && ip.center && named(ip.center[1], ip.center[0]) ? [named(ip.center[1], ip.center[0]), 'a rough guess from your internet connection'] : fromClock();
        if (guess) show(guess[0], guess[1]);
        if (navigator.geolocation) navigator.geolocation.getCurrentPosition((g) => { const p = named(g.coords.latitude, g.coords.longitude); if (p && !touched) show(p, 'your location'); }, () => 0, { timeout: 30000, maximumAge: 600000 });
    };

    const refresh = () => { collect(); if (kind) solo(); renderChips(); layout(); if (!focus && on()) renderCard(); };

    const init = () => {
        map = window.ecoMap;
        if (!map || !map.getStyle || !map.getStyle() || !el('masthead')) { setTimeout(init, 300); return; }
        build();
        document.addEventListener('ecolens:alerts', refresh);
        document.addEventListener('ecolens:gazetteer', refresh);
        document.addEventListener('ecolens:focus', (e) => {
            const d = e.detail || {};
            focus = d.record || d.place ? d : null;
            if (!focus) { focusEvent = null; document.body.classList.remove('voice-deep'); }
            if (!on()) return;
            // a tap on something else means the reader left the last label behind
            if (focus && focusEvent && focus.record && !(focusEvent.gdacs && String(focusEvent.gdacs.event_id) === String(focus.record.id))) focusEvent = null;
            if (focus && window.SidePanel && focus.record) window.SidePanel.go('story');
            renderCard();
            layout();
            keepClear();
        });
        let rt = null;
        map.on('sourcedata', (e) => { if (e.isSourceLoaded && /^(fires-source|intel-gdacs-source|earthquakes-source)$/.test(e.sourceId || '') && !rt) rt = setTimeout(() => { rt = null; refresh(); if (focus && focus.place && on()) renderCard(); }, 700); });
        map.on('zoom', () => soon());
        map.on('moveend', () => { soon(20); setTimeout(keepClear, 60); });
        map.on('resize', () => soon());
        // layers that arrive late still follow the question on screen
        map.on('styledata', () => { clearTimeout(init.t); init.t = setTimeout(kind ? solo : doubles, 300); });
        document.addEventListener('ecolens:explain', () => { if (on()) { renderCard(); if (!window.Explain.on()) layout(); } });
        refresh();
        openHome();
        console.log('[MapVoice] ready');
    };

    // before the shell builds itself, so it never opens its panels
    document.body.classList.add('voice');
    init();

    return { on, shallow, back, setKind, events: () => events, home: () => home, setOn };
})();

window.MapVoice = MapVoice;
