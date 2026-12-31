/* ============================================================
   EcoEyes quake detail — what an earthquake did on the ground,
   from the USGS products published for it (all CORS-open):

   - ShakeMap: the estimated shaking (Modified Mercalli Intensity) on a
     grid (coverage_mmi_low_res.covjson), drawn cell by cell in the
     USGS colours, with the 1-step contour lines (cont_mmi.json) and the
     rupture outline (rupture.json). Estimated, not measured.
   - PAGER: people living in each shaking band (exposures.json), towns
     with their estimated shaking (cities.json), the loss alert level
     (alerts.json). A model, labelled as one; never a death count.
   - Aftershock forecast (oaf forecast.json): chances for the next day,
     week, month, shown only while the forecast has not expired.
   - Did You Feel It?: how many people reported the shaking.

   No product, no drawing: a quake without a ShakeMap gets no shaking
   area at all, rather than a circle sized by magnitude.
   ============================================================ */

const QuakeDetail = (() => {
    'use strict';

    // USGS ShakeMap intensity colours and the plain words of the scale
    const MMI = [
        null,
        { r: 'I', c: '#FFFFFF', w: 'Not felt' },
        { r: 'II', c: '#BFCCFF', w: 'Weak: felt by a few people at rest' },
        { r: 'III', c: '#A0E6FF', w: 'Weak: felt indoors, like a passing truck' },
        { r: 'IV', c: '#80FFFF', w: 'Light: felt by most indoors, no damage' },
        { r: 'V', c: '#7AFF93', w: 'Moderate: felt by everyone, very light damage' },
        { r: 'VI', c: '#FFFF00', w: 'Strong: light damage likely' },
        { r: 'VII', c: '#FFC800', w: 'Very strong: moderate damage' },
        { r: 'VIII', c: '#FF9100', w: 'Severe: moderate to heavy damage' },
        { r: 'IX', c: '#FF0000', w: 'Violent: heavy damage' },
        { r: 'X', c: '#C80000', w: 'Extreme: very heavy damage' },
    ];
    const MIN_BAND = 4;   // weaker shaking is not coloured (it would cover whole countries)
    let map = null, token = 0, open = null;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const getJSON = async (url, ms = 20000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
    const two = (n) => { if (!n) return '0'; const p = Math.pow(10, Math.max(0, Math.floor(Math.log10(n)) - 1)); return (Math.round(n / p) * p).toLocaleString('en-GB'); };
    const band = (v) => Math.max(1, Math.min(10, Math.round(v)));
    const fmtDate = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const product = (p, type) => p.products && p.products[type] && p.products[type][0];
    const file = (pr, name) => pr && pr.contents && pr.contents[name] && pr.contents[name].url;

    // ---------- the map ----------

    const firstAbove = () => {
        const ls = (map.getStyle().layers || []).map(l => l.id);
        return ['earthquakes-glow', 'earthquakes-circle'].find(id => ls.includes(id)) || (map.getStyle().layers.find(l => l.type === 'symbol') || {}).id;
    };
    const clearMap = () => {
        if (!map) return;
        ['qk-rupture', 'qk-lines', 'qk-bands'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        ['qk-rupture', 'qk-lines', 'qk-bands'].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
    };
    // the coverage grid as an image, one pixel per ShakeMap cell, in the band colours
    const bandsImage = (cov) => {
        const ax = cov.domain.axes, nx = ax.x.num, ny = ax.y.num;
        const vals = cov.ranges.MMI.values;
        const cv = document.createElement('canvas'); cv.width = nx; cv.height = ny;
        const ctx = cv.getContext('2d'), img = ctx.createImageData(nx, ny);
        const seen = new Set();
        for (let row = 0; row < ny; row++) for (let col = 0; col < nx; col++) {
            const v = vals[row * nx + col];
            if (v == null || v < MIN_BAND - 0.5) continue;
            const b = band(v); seen.add(b);
            const hex = MMI[b].c, o = ((ny - 1 - row) * nx + col) * 4;   // the grid starts in the south
            img.data[o] = parseInt(hex.slice(1, 3), 16); img.data[o + 1] = parseInt(hex.slice(3, 5), 16); img.data[o + 2] = parseInt(hex.slice(5, 7), 16); img.data[o + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        const dx = (ax.x.stop - ax.x.start) / (nx - 1) / 2, dy = (ax.y.stop - ax.y.start) / (ny - 1) / 2;
        const w = ax.x.start - dx, e = ax.x.stop + dx, s = ax.y.start - dy, n = ax.y.stop + dy;
        return { url: cv.toDataURL('image/png'), coords: [[w, n], [e, n], [e, s], [w, s]], bbox: [w, s, e, n], seen: Array.from(seen).sort((a, b) => a - b) };
    };

    // ---------- the words ----------

    const pagerHtml = (exp, cities, alerts) => {
        const parts = [];
        const pe = exp && exp.population_exposure;
        if (pe) {
            const by = pe.aggregated_exposure || [];
            const strong = by.slice(5).reduce((t, v) => t + (v || 0), 0);   // VI and up
            const felt = by.slice(3).reduce((t, v) => t + (v || 0), 0);     // IV and up
            parts.push('<p><b>About ' + two(strong) + ' people</b> live where shaking was strong or worse (VI and up); about ' + two(felt) + ' where it was at least light (IV). <i class="qk-chip">USGS PAGER model</i></p>');
            parts.push('<details class="qk-more"><summary>People in each band</summary><ul>' + by.map((v, i) => v && i + 1 >= MIN_BAND ? '<li><i class="qk-sw" style="background:' + MMI[i + 1].c + '"></i>' + MMI[i + 1].r + ' ' + esc(MMI[i + 1].w.split(':')[0]) + ': about ' + two(v) + '</li>' : '').join('') + '</ul></details>');
        }
        const al = alerts && alerts.fatality;
        if (al && al.level) {
            const likely = (al.bins || []).slice().sort((a, b) => b.probability - a.probability)[0];
            parts.push('<p>USGS loss alert: <b class="qk-alert qk-' + esc(al.level) + '">' + esc(al.level) + '</b>' +
                (alerts.economic && alerts.economic.level ? ' (economic: ' + esc(alerts.economic.level) + ')' : '') + '.</p>' +
                (likely ? '<details class="qk-more"><summary>What the alert means</summary><p>The PAGER model\'s most likely range is ' + esc(likely.min) + ' to ' + esc(likely.max) + ' deaths (a ' + Math.round(likely.probability * 100) + '% chance). It is a model estimate made within hours, not a count; reported figures from the country always win.</p></details>' : ''));
        }
        const list = cities && cities.onepager_cities ? cities.onepager_cities : cities && cities.all_cities ? cities.all_cities.filter(c => c.on_map) : [];
        if (list.length) {
            const top = list.filter(c => c.mmi >= MIN_BAND - 0.5).sort((a, b) => b.mmi - a.mmi).slice(0, 8);
            if (top.length) parts.push('<p class="qk-towns">' + top.map(c => '<span><i class="qk-sw" style="background:' + MMI[band(c.mmi)].c + '"></i><b>' + esc(c.name) + '</b> ' + esc(MMI[band(c.mmi)].w.split(':')[0].toLowerCase()) + ' (' + MMI[band(c.mmi)].r + ')</span>').join('') + '</p>');
        }
        return parts.join('');
    };
    const oafHtml = (fc) => {
        if (!fc || !fc.forecast || !(fc.expireTime > Date.now())) return '';
        const now = Date.now();
        const win = fc.forecast.find(f => f.label === '1 Week' && f.timeEnd > now) || fc.forecast.find(f => f.timeEnd > now);
        if (!win) return '';
        const b5 = win.bins.find(b => b.magnitude === 5), b3 = win.bins.find(b => b.magnitude === 3);
        const pct = (p) => p >= 0.99 ? 'almost certain' : p < 0.01 ? 'under 1%' : Math.round(p * 100) + '%';
        return '<p><b>Aftershocks</b>, ' + esc(win.label.toLowerCase()) + ' from ' + fmtDate(win.timeStart) + ': chance of one of M5 or more <b>' + (b5 ? pct(b5.probability) : '–') + '</b>' +
            (b3 ? '; quakes of M3 or more, likely ' + b3.p95minimum + ' to ' + b3.p95maximum : '') + '. <i class="qk-chip">USGS aftershock forecast</i></p>';
    };

    // ---------- the key card ----------

    const renderKey = (q, seen, note) => {
        let k = document.getElementById('qk-key');
        if (!k) { k = document.createElement('div'); k.id = 'qk-key'; document.body.appendChild(k); }
        k.innerHTML = '<div class="qk-top"><b>Shaking, estimated</b><button type="button" class="qk-x" aria-label="Clear the shaking map">×</button></div>' +
            '<div class="qk-name">M' + Number(q.mag).toFixed(1) + ' · ' + esc(q.place || '') + '</div>' +
            (seen.length ? seen.slice().reverse().map(b => '<div class="qk-row"><i class="qk-sw" style="background:' + MMI[b].c + '"></i><span><b>' + MMI[b].r + '</b> ' + esc(MMI[b].w) + '</span></div>').join('') +
                '<div class="qk-row"><i class="qk-line"></i><span>Lines: each step of shaking</span></div>' +
                (map.getLayer('qk-rupture') ? '<div class="qk-row"><i class="qk-rup"></i><span>Where the fault broke (rupture model)</span></div>' : '') +
                '<p class="qk-note">Weaker shaking (III and below) is not coloured. ' + esc(note) + '</p>'
                : '<p class="qk-note">' + esc(note) + '</p>');
        k.querySelector('.qk-x').addEventListener('click', () => close());
        document.body.classList.add('quake-on');
    };

    // ---------- public ----------

    /** open(props, lon, lat, host): fetch the USGS products and draw them; host gets the words. */
    const openQuake = async (props, lon, lat, host) => {
        if (!map || !props) return;
        // the same quake again (the panel re-rendered): put the words back, keep the map
        if (open && open.key && open.key === (props.detail || props.place)) { const h = host && host.isConnected ? host : document.getElementById('u-quake'); if (h && open.html) h.innerHTML = open.html; return; }
        const tok = ++token;
        clearMap();
        open = { props, key: props.detail || props.place, html: '' };
        const say = (html) => {
            if (tok !== token) return;
            open.html = html;
            const h = host && host.isConnected ? host : document.getElementById('u-quake');
            if (h) h.innerHTML = html;
        };
        say('<div class="ei-section-label">Shaking on the ground · USGS</div><p class="qk-wait">Reading the USGS products for this quake…</p>');
        if (!props.detail) { say('<div class="ei-section-label">Shaking on the ground · USGS</div><p class="qk-note">USGS lists no detail page for this quake yet.</p>'); renderKey(props, [], 'No shaking map is published for this quake, so none is drawn.'); return; }
        let d;
        try { d = await getJSON(props.detail); } catch (e) { say('<div class="ei-section-label">Shaking on the ground · USGS</div><p class="qk-note">USGS did not answer (' + esc(e.message) + ').</p>'); return; }
        if (tok !== token) return;
        const p = d.properties || {};
        const sm = product(p, 'shakemap'), pager = product(p, 'losspager'), oaf = product(p, 'oaf'), dyfi = product(p, 'dyfi');
        const [cov, lines, rup, exp, cities, alerts, fc] = await Promise.all([
            file(sm, 'download/coverage_mmi_low_res.covjson') ? getJSON(file(sm, 'download/coverage_mmi_low_res.covjson'), 30000).catch(() => null) : null,
            file(sm, 'download/cont_mmi.json') ? getJSON(file(sm, 'download/cont_mmi.json')).catch(() => null) : null,
            file(sm, 'download/rupture.json') ? getJSON(file(sm, 'download/rupture.json')).catch(() => null) : null,
            file(pager, 'json/exposures.json') ? getJSON(file(pager, 'json/exposures.json')).catch(() => null) : null,
            file(pager, 'json/cities.json') ? getJSON(file(pager, 'json/cities.json')).catch(() => null) : null,
            file(pager, 'json/alerts.json') ? getJSON(file(pager, 'json/alerts.json')).catch(() => null) : null,
            file(oaf, 'forecast.json') ? getJSON(file(oaf, 'forecast.json')).catch(() => null) : null,
        ]);
        if (tok !== token) return;
        let seen = [], bbox = null;
        const before = firstAbove();
        if (cov && cov.ranges && cov.ranges.MMI) {
            const im = bandsImage(cov);
            seen = im.seen; bbox = im.bbox;
            map.addSource('qk-bands', { type: 'image', url: im.url, coordinates: im.coords });
            map.addLayer({ id: 'qk-bands', type: 'raster', source: 'qk-bands', paint: { 'raster-opacity': 0.5, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, before);
        }
        if (lines && lines.features) {
            const whole = { type: 'FeatureCollection', features: lines.features.filter(f => f.properties && Math.abs(f.properties.value - Math.round(f.properties.value)) < 0.01 && f.properties.value >= MIN_BAND) };
            map.addSource('qk-lines', { type: 'geojson', data: whole });
            map.addLayer({ id: 'qk-lines', type: 'line', source: 'qk-lines', paint: { 'line-color': '#5C4B1A', 'line-opacity': 0.55, 'line-width': 1 } }, before);
        }
        if (rup && rup.features && rup.features.some(f => f.geometry && /Polygon/.test(f.geometry.type))) {
            map.addSource('qk-rupture', { type: 'geojson', data: rup });
            map.addLayer({ id: 'qk-rupture', type: 'line', source: 'qk-rupture', paint: { 'line-color': '#1B1B1B', 'line-width': 2.2 } }, before);
        }
        if (bbox) {
            try { map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: { top: 110, bottom: 120, left: 360, right: (window.innerWidth > 1100 ? 440 : 0) + 60 }, maxZoom: 9, duration: 1200 }); } catch (e) { /* small screens */ }
        }
        const felt = dyfi && dyfi.properties && Number(dyfi.properties.numResp);
        const smVer = sm && sm.updateTime ? fmtDate(sm.updateTime) : null;
        const note = sm ? 'Estimated from the quake\'s size, depth and the ground, adjusted with seismometer readings and felt reports; not measured everywhere. USGS ShakeMap' + (smVer ? ', updated ' + smVer : '') + '.'
            : 'USGS has not published a shaking map for this quake (it does for larger or widely felt quakes), so no shaking area is drawn.';
        renderKey(props, seen, note);
        say('<div class="ei-section-label">Shaking on the ground · USGS</div>' +
            (sm ? '<p>The coloured bands on the map are the <b>estimated shaking</b>' + (seen.length ? ', strongest ' + MMI[seen[seen.length - 1]].r + ' (' + esc(MMI[seen[seen.length - 1]].w.toLowerCase()) + ')' : '') + '. <i class="qk-chip">USGS ShakeMap, estimate</i></p>' : '<p class="qk-note">' + esc(note) + '</p>') +
            pagerHtml(exp, cities, alerts) + oafHtml(fc) +
            (felt ? '<p><b>' + felt.toLocaleString('en-GB') + ' people</b> reported feeling it to USGS "Did You Feel It?".</p>' : '') +
            (Number(props.tsunami) === 1 ? '<p class="qk-tsu">Tsunami warning centres are looking at this quake. Follow <a href="https://www.tsunami.gov" target="_blank" rel="noopener">tsunami.gov</a> or your national centre, not this map.</p>' : '') +
            '<p class="qk-src"><a href="' + esc(p.url || props.url || 'https://earthquake.usgs.gov') + '" target="_blank" rel="noopener">USGS event page</a></p>');
        // the mapped active faults near the quake: where the ground has moved before
        if (window.WorldHazards) {
            if (!faultsAsked) { faultsAsked = true; window.WorldHazards.setFaults(true); }
            await window.WorldHazards.refreshFaults();
            if (tok !== token) return;
            const nf = window.WorldHazards.nearestFault(lon, lat);
            if (nf && nf.km < 100) say(open.html.replace('<p class="qk-src">', '<p>Nearest mapped active fault: <b>' + esc(nf.props.n || 'a fault with no name in the database') + '</b>, about ' + Math.max(1, Math.round(nf.km)) + ' km from the epicentre; it ' + esc(window.WorldHazards.FAULT_WORDS[nf.props.k] || 'moves') + '. Being near a fault does not prove this fault moved. <i class="qk-chip">GEM Global Active Faults</i></p><p class="qk-src">'));
        }
    };
    let faultsAsked = false;
    const close = () => {
        token++;
        if (faultsAsked && window.WorldHazards) { faultsAsked = false; window.WorldHazards.setFaults(false); }
        clearMap();
        const k = document.getElementById('qk-key'); if (k) k.remove();
        document.body.classList.remove('quake-on');
        open = null;
    };

    const init = (m) => {
        map = m;
        // another selection, or closing it, clears the shaking map
        document.addEventListener('ecolens:selected', (e) => { const t = e.detail && e.detail.hazardType; if (open && t !== 'earthquakes') close(); });
    };
    /** The same USGS products as plain data, for the Explain story: nothing is drawn. */
    const pieces = async (detailUrl) => {
        const p = (await getJSON(detailUrl)).properties || {}, sm = product(p, 'shakemap'), pg = product(p, 'losspager'), oaf = product(p, 'oaf');
        const get = (pr, name) => file(pr, name) ? getJSON(file(pr, name), 30000).catch(() => null) : null;
        const [cov, exp, cities, fc] = await Promise.all([get(sm, 'download/coverage_mmi_low_res.covjson'), get(pg, 'json/exposures.json'), get(pg, 'json/cities.json'), get(oaf, 'forecast.json')]);
        const list = cities ? cities.all_cities || cities.onepager_cities || [] : [];
        return { image: cov && cov.ranges && cov.ranges.MMI ? bandsImage(cov) : null, people: exp && exp.population_exposure ? exp.population_exposure.aggregated_exposure || [] : [], cities: list,
            forecast: fc && fc.forecast && fc.expireTime > Date.now() ? fc.forecast : null, url: p.url, band, round: two };
    };

    return { pieces, init, open: openQuake, close, isOpen: () => !!open, MMI };
})();

window.QuakeDetail = QuakeDetail;
