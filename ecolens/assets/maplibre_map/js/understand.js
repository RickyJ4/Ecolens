/* ============================================================
   EcoLens Understand — the first door to an event.

   One product, three questions on a bar every screen shares:
     1 What's happening      this panel, this map
     2 How it changed        ThenView: every summer since 1984, decades side by side
     3 Why here              where two layers meet on this ground
   The analyst, layers, replay and comparison sit behind one Expert tools
   switch, so a first-time reader meets three questions, not a toolbox.

   The panel reads like a short report: a headline with the place in
   it; "Should I be worried?" answered as status + forecast
   uncertainty + action, assembled from the record's own fields; the
   selected town; three defined, traceable cards; what the satellites
   show; three questions that are also pins on the map; and
   context-aware actions. Every number has a Method.

   Map vocabulary (never colour alone): orange outline = forecast wind
   area, not damage; solid track = observed, dashed = forecast; blue
   ring = the selected place; yellow pin = a question to open, never
   danger; grey dashes = administrative boundaries from the basemap.
   ============================================================ */

const Understand = (() => {
    'use strict';

    let map = null;
    let record = null;
    let town = null;
    let ctxPlace = null;       // a place without an event (search)
    let step = 1;
    let mode = 'understand';
    let pins = [];
    let latestScenes = null;
    let openQuestion = null;
    let elevation = null;
    let infra = null;          // OSMInfra result for the current place
    let stormsNear = null;     // StormHistory result for the current place
    let placeRec = null;       // PlaceRecord reads for a place without an event
    let nowNode = null, nowKey = null;   // the live "right now" block, built once per place
    let localOffer = null;     // the reader's own place, found after they started reading an event
    let wired = false;

    const el = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const fmtM = (n) => n == null ? '—' : (n >= 1e6 ? (Math.round(n / 1e5) / 10) + ' M' : n >= 1000 ? Math.round(n / 1000) + ' k' : String(n));
    const fmtT = (iso) => { const d = iso instanceof Date ? iso : new Date(iso); return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'; };
    const SEV = { Red: ['Major', '#C92A2A'], Orange: ['Serious', '#E8590C'], Green: ['Minor', '#2F9E44'] };
    const POP = ['small town', 'town', 'large town', 'city', 'major city'];
    const sendToFlutter = (ev, data) => { try { if (window.EcoLensBridge && window.EcoLensBridge.sendToFlutter) window.EcoLensBridge.sendToFlutter(ev, data || {}); else if (window.parent !== window) window.parent.postMessage({ source: 'ecolens-map', event: ev, data: data || {} }, '*'); } catch (e) { /* no shell */ } };

    // ============================================================
    //  Shell: step bar, mode, status bar, panel
    // ============================================================

    const buildShell = () => {
        if (el('step-bar')) return;
        document.body.classList.add('has-stepbar');
        const bar = document.createElement('nav');
        bar.id = 'step-bar';
        bar.setAttribute('aria-label', 'Steps');
        bar.innerHTML =
            '<span class="sb-ctx" id="sb-ctx">Pick an event or a place</span>' +
            '<ol class="sb-steps">' +
            [['1', 'What\'s happening', 'Now'], ['2', 'How it changed', 'Change'], ['3', 'Why here', 'Why here'], ['4', 'Ask the analyst', 'Ask']]
                .map((s, i) => '<li><button type="button" data-step="' + (i + 1) + '" class="' + (i === 0 ? 'on' : '') + '" aria-label="' + s[1] + '"><b>' + s[0] + '</b><span>' + s[1] + '<small></small></span><i class="sb-short">' + s[2] + '</i></button></li>').join('') +
            '</ol>' +
            '<button type="button" class="sb-expert" data-expert="1" title="Layers, replay, comparison and the analyst">Expert tools</button>';
        document.body.appendChild(bar);
        bar.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => goStep(Number(b.dataset.step))));
        bar.querySelector('[data-expert]').addEventListener('click', () => setMode(mode === 'investigate' ? 'understand' : 'investigate'));

        const panel = document.createElement('aside');
        panel.id = 'understand-panel';
        panel.hidden = true;
        panel.setAttribute('aria-label', 'Event');
        document.body.appendChild(panel);

        const status = document.createElement('div');
        status.id = 'u-status';
        status.hidden = true;
        document.body.appendChild(status);
    };

    let ready = false;
    const setMode = (m) => {
        mode = m === 'investigate' ? 'investigate' : 'understand';
        document.body.classList.toggle('mode-understand', mode === 'understand');
        document.body.classList.toggle('mode-investigate', mode === 'investigate');
        const ex = document.querySelector('#step-bar [data-expert]');
        if (ex) { ex.textContent = mode === 'investigate' ? '‹ Simple view' : 'Expert tools'; ex.classList.toggle('on', mode === 'investigate'); }
        if (mode === 'investigate' && window.ChromeShell) window.ChromeShell.toggleFlyout(true);
        if (mode === 'understand' && window.ChromeShell) window.ChromeShell.toggleFlyout(false);
        if (window.MapExtras) window.MapExtras.renderKey();
        writeState();
    };

    const setStep = (n) => {
        step = n;
        document.querySelectorAll('#step-bar [data-step]').forEach(b => b.classList.toggle('on', Number(b.dataset.step) === n));
        renderHints();
        writeState();
    };

    /** The place everything downstream works on. */
    const context = () => {
        if (town) return { center: [town.lon, town.lat], name: town.name, region: town.region, record, town, iso2: record && record.iso2 };
        if (ctxPlace) return { center: [ctxPlace.lon, ctxPlace.lat], name: ctxPlace.name, region: ctxPlace.region, record, town: null, iso2: ctxPlace.iso2 };
        if (record && record.centroid) {
            const near = window.Gazetteer && window.Gazetteer.nearest(record.centroid[1], record.centroid[0], 300);
            return { center: near ? [near.lon, near.lat] : record.centroid, name: near ? near.name : record.name, region: near && near.region, record, town: null, iso2: record.iso2 };
        }
        if (map) {
            const c = map.getCenter();
            const near = window.Gazetteer && window.Gazetteer.nearest(c.lat, c.lng, 300);
            return { center: near ? [near.lon, near.lat] : [c.lng, c.lat], name: near ? near.name : 'this place', region: near && near.region, record: null, town: null };
        }
        return null;
    };

    const goStep = (n, opts) => {
        const ctx = context();
        if (n === 1) {
            setStep(1);
            if (window.ThenView && window.ThenView.isOpen()) window.ThenView.close();
            if (window.TerrainLens && window.TerrainLens.isOpen()) window.TerrainLens.close();
            if (record || ctxPlace) { hideLensDrawings(true); showPanel(); render(); showGround(); renderStatus(); } else { close(); if (window.ChromeShell) window.ChromeShell.showEvents(); }
            return;
        }
        if (!ctx) return;
        if (n !== 3) hideLensDrawings(false);
        if (n === 2 && window.ThenView) { setStep(2); if (window.TerrainLens && window.TerrainLens.isOpen()) window.TerrainLens.close(); window.ThenView.open(opts ? Object.assign({}, ctx, opts) : ctx); }
        if (n === 3) { setStep(3); if (window.ThenView && window.ThenView.isOpen()) window.ThenView.close(); renderExplain(); showPanel(); explainEnter(); }
        if (n === 4) {
            setStep(4);
            // on a phone the sheet would cover the answer
            if (window.innerWidth < 760 && el('understand-panel')) el('understand-panel').hidden = true;
            if (window.ThenView && window.ThenView.isOpen()) window.ThenView.close();
            // The Ask bar finds the place after "in", and words like "recent" make it a
            // worldwide wire question, so the question names the hazards and the place.
            const lead = record ? ({ TC: 'Cyclones, ', DR: 'Drought, ', VO: 'Volcanoes, ' }[record.type] || '') : '';
            const q = lead + (lead ? 'fires' : 'Fires') + ', floods, earthquakes and official alerts in ' + ctx.name;
            if (window.AtlasDock && window.AtlasDock.submit) { try { window.AtlasDock.setOpen(true); } catch (e) { /* older dock */ } window.AtlasDock.submit(q, { place: { lat: ctx.center[1], lon: ctx.center[0], label: ctx.name, fullName: [ctx.name, ctx.region].filter(Boolean).join(', ') } }); }
            else { setMode('investigate'); if (window.ChromeShell) window.ChromeShell.toggleFlyout(true); }
        }
    };

    // Each step says what is behind it, in this place's own numbers once they are read,
    // and the step after the current one is marked as the next one.
    const renderHints = () => {
        const bar = el('step-bar');
        if (!bar) return;
        const ctx = (record || ctxPlace) ? context() : null;
        const g = change && change.green && change.green.ok && change.green.early && change.green.late ? change.green : null;
        let top = null;
        if (ctx && change) { try { top = computeRelations()[0] || null; } catch (e) { /* a read still arriving */ } }
        const hints = {
            1: !ctx ? '' : record ? (record.type === 'TC' ? 'Its path and the towns in it' : 'Where it is and what is near') : (pulseHeadline || 'Today, seen from space'),
            2: !ctx ? '' : g ? 'Green ground ' + Math.round(g.early.median) + '% → ' + Math.round(g.late.median) + '%' : 'Every year since 1984',
            3: !ctx ? '' : top ? (top.hint || top.title) : 'Heat, rain and building',
            4: !ctx ? '' : 'Questions about ' + ctx.name,
        };
        bar.querySelectorAll('[data-step]').forEach(b => {
            const n = Number(b.dataset.step);
            const s = b.querySelector('small');
            if (s) s.textContent = hints[n] || '';
            b.classList.toggle('next', !!ctx && n === step + 1);
        });
    };

    // The step bar previews steps 2 and 3, so their Landsat reads start a moment
    // after the first screen's own requests are out.
    const prefetchChange = () => {
        const tok = openToken;
        setTimeout(() => {
            const c = context();
            if (tok === openToken && c && (record || ctxPlace)) loadChange(c.center.join(','));
        }, 2500);
    };

    // ---------- status bar ----------

    // The legend: every symbol on the map, in words, with the dates of the pictures.
    let keyChoice = null;
    const keyIsOpen = () => keyChoice != null ? keyChoice : (!!record && window.innerWidth >= 1100);
    const seenLayer = (id) => !!(map && map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
    const AREA = { DR: ['rgba(194,94,0,.14)', '#A04E00', 'drought area · model'], WF: ['rgba(142,27,18,.12)', '#8E1B12', 'published fire area'], FL: ['rgba(28,126,214,.12)', '#1C7ED6', 'published flood area · model'],
        EQ: ['rgba(103,65,217,.12)', '#6741D9', 'published affected area'] };
    const areaOf = (r) => AREA[r && r.type] || ['rgba(28,126,214,.12)', '#1C7ED6', 'published affected area'];
    const legendHtml = () => {
        const sw = (style) => '<i class="uk-sw" style="' + style + '"></i>';
        const tc = record && record.type === 'TC';
        const head = (record && record.wire ? '<i class="uk-dot"></i>Alert position · exact area still loading'
            : tc ? sw('background:rgba(232,89,12,.3);border:2px solid #9A2A06') + 'Forecast wind areas, not damage'
            : record ? sw('background:' + areaOf(record)[0] + ';border:2px ' + (record.type === 'DR' ? 'dashed ' : 'solid ') + areaOf(record)[1]) + (record.type === 'DR' ? 'Drought area from a model, not damage' : 'Published affected area, not damage')
            : 'Map key') +
            ' <button type="button" class="u-link-sm" data-key-toggle="1">' + (keyIsOpen() ? 'hide ▴' : 'show ▾') + '</button>';
        if (!keyIsOpen()) return '<div class="uk-head">' + head + '</div>';
        const rows = [];
        const row = (icon, text) => rows.push('<div class="uk-row">' + icon + '<span>' + text + '</span></div>');
        if (record && record.wire) {
            row('<i class="uk-dot"></i>', 'Event position as published on the GDACS alert wire');
        } else if (tc) {
            row(sw('background:rgba(232,89,12,.45);border:2px solid #9A2A06'), '120 km/h winds or more forecast');
            row(sw('background:rgba(255,146,43,.32);border:2px solid #C2410C'), '90 km/h or more');
            row(sw('background:rgba(255,192,120,.32);border:1.5px dashed #E8590C'), '60 km/h or more');
            if (record.geometry.cone) row(sw('background:rgba(92,103,125,.12);border:1.5px dashed #5C677D'), 'Forecast cone: where the centre may go');
            row('<i class="uk-line"></i>', 'Observed track');
            row('<i class="uk-line fc"></i>', 'Forecast track');
            row('<i class="uk-ramp"></i>', 'Wind at each fix (Saffir–Simpson classes, km/h): under 63, 63–118, 119–153, 154–177, 178–208, 209–251, 252 and over');
        } else if (record) {
            row(sw('background:' + areaOf(record)[0] + ';border:2px ' + (record.type === 'DR' ? 'dashed ' : 'solid ') + areaOf(record)[1]), record.type === 'DR' ? 'Area GDACS publishes for this drought (Copernicus drought model: crops under stress)' : 'Published affected area');
        }
        if (town || ctxPlace) row('<i class="k-ring"></i>', 'Selected place');
        // what is under everything, and whether the recent picture is covered by a lens
        const lensCover = window.EOLayers && (window.EOLayers.list() || []).some(l => /^event-(lidar|landcover)/.test(l.key) && seenLayer('eo-' + l.key));
        const bmRow = window.Basemap && window.Basemap.keyRow();
        if (bmRow && !lensCover) row(sw(bmRow.swatch), esc(bmRow.text));
        if (record) row('<i class="k-pin"></i>', 'A question to open');
        if (record && spaceDay) row(sw('background:linear-gradient(135deg,#f1f3f5,#9aa5b1)'), 'Picture under the areas: NASA VIIRS, ' + esc(window.EOCatalog.fmtDate(spaceDay + 'T12:00:00Z')) + ', cloud and smoke as seen that day');
        const groundSeen = groundScene && !lensCover && map && map.getLayer('eo-event-scene') && map.getLayoutProperty('eo-event-scene', 'visibility') !== 'none' && map.getZoom() >= 8.5;
        if (groundScene && !groundSeen && !lensCover && !bmRow && map && map.getZoom() < 8.5) row(sw('background:linear-gradient(135deg,#F4FAF0,#BCDDE4)'), 'Under everything: the street map; the satellite picture of the place shows from city zoom in');
        if (groundSeen) row(sw('background:linear-gradient(135deg,#6B8F5E,#C9B79C)'), groundScene.mosaic
            ? 'Satellite picture from city zoom in (Sentinel-2): clear days ' + esc(window.EOCatalog.fmtDate(groundScene.first)) + ' to ' + esc(window.EOCatalog.fmtDate(groundScene.last)) + ', clouds taken out'
            : (record ? 'From city zoom in: ' : 'Picture: ') + 'Sentinel-2, ' + esc(window.EOCatalog.fmtDate(groundScene.datetime)) + (groundScene.cloud != null ? ', ' + groundScene.cloud + '% cloud' : ''));
        if (recMarker) row('<i class="uk-dot"></i>', 'Earthquake from the place record, at its epicentre');
        if (firesShown) row(sw('background:rgba(247,103,7,.3);border:1.5px solid #C2410C'), 'Wildfire of 1,000 ha or more since 2015 (BC Wildfire Service)');
        if (seenLayer('tl-quick') && terrainQuick && window.TerrainLens && window.TerrainLens.heightAt) {
            const lg = lowGround();
            if (lg) row(sw('background:linear-gradient(90deg,#4682B4,#7DAFA0,#B9CDA0,#F5F0E4)'), 'Ground height from the Copernicus 30 m grid: ' + (lg.relative ? 'the lowest fifth in blue (below ' + Math.round(lg.cut) + ' m)' : 'blue is under 3 m, then 10, 30 and 100 m'));
        }
        if (relShown) row('<i class="uk-relring"></i>', 'Purple ring: the places in the connection you opened');
        if (window.RegionWatch && !record) window.RegionWatch.keyRows().forEach(k => row(sw(k.swatch), esc(k.text)));
        if (window.WorldHazards) window.WorldHazards.keyRows().forEach(k => row(sw(k.swatch), esc(k.text)));
        // what the explain lenses drew, read from the map so the key never lags
        if (map && map.getLayer('wild-pts')) {
            const wl = window.WildlifeLens && window.WildlifeLens.legend && window.WildlifeLens.legend();
            if (wl && wl.rows.length) {
                rows.push('<div class="uk-sub">Each dot: one sighting of a threatened species, recorded on GBIF since ' + wl.since + ' (' + num(wl.drawn) + ' drawn of ' + num(wl.total) + ' within ' + wl.radiusKm + ' km)</div>');
                wl.rows.forEach(r => row('<i class="uk-dot" style="background:' + esc(r.color) + '"></i>', '<b>' + esc(r.name) + '</b>' + (r.category ? ', ' + esc(r.category.toLowerCase()) : '') + ': ' + num(r.n) + ' sighting' + (r.n === 1 ? '' : 's')));
            } else row('<i class="uk-dot" style="background:#868E96"></i>', 'Sightings of threatened species (GBIF records)');
            if (map.getLayer('wild-prot')) row('<i class="uk-tri">▲</i>', 'Protected land, as mapped in OpenStreetMap (name at its centre)');
        }
        if (map && map.getLayer('osm-infra-pts')) {
            const src = map.getSource('osm-infra');
            const seen = new Map();
            ((src && src._data && src._data.features) || []).forEach(f => { if (!seen.has(f.properties.kind)) seen.set(f.properties.kind, f.properties); });
            seen.forEach(p => row('<i class="uk-dot" style="background:' + esc(p.color) + '"></i>', esc(p.label) + ' (OpenStreetMap, mapped, not complete)'));
        }
        if (window.EOLayers && (window.EOLayers.list() || []).some(l => /^event-landcover/.test(l.key))) row(sw('background:linear-gradient(90deg,#006400 0 20%,#fa0000 20% 40%,#f096ff 40% 60%,#ffff4c 60% 80%,#0064c8 80%)'), 'Land cover, ESA WorldCover 2021: dark green trees, red built-up, pink crops, yellow grass, blue water, grey bare ground');
        if (window.EOLayers && (window.EOLayers.list() || []).some(l => /^event-lidar/.test(l.key) && seenLayer('eo-' + l.key))) row(sw('background:linear-gradient(90deg,#2b2b2b,#d8d8d8)'), 'Relief from national lidar: the shape of the ground, lit from the north-west');
        if (seenLayer('u-relief')) row(sw('background:linear-gradient(90deg,#1E2A36,#ffffff)'), 'Relief from global elevation data (about 30 m): the shape of the ground, lit from the north-west');
        if (heatShown && change && change.heat && change.heat.ok) row(sw('background:linear-gradient(90deg,#000004,#781c6d,#ed6925,#fcffa4)'), 'Ground temperature on ' + esc(longDate(change.heat.date)) + ': dark ' + change.heat.range[0] + ' °C, yellow ' + change.heat.range[1] + ' °C or more (Landsat)');
        return '<div class="uk-head">' + head + '</div><div class="uk-body">' + rows.join('') + '</div>';
    };

    // Rain this week, over the years: shown with the forecast picture on the map.
    const yearBars = (data, opts) => {
        // data: [[year, mm, kind]] kind 'now' for this year; opts: { median, W, H }
        const W = opts.W || 292, H = opts.H || 78, n = data.length;
        if (!n) return '';
        const max = Math.max(...data.map(d => d[1]), opts.median || 0, 1);
        const gap = n > 60 ? 0.6 : 1.5, bw = Math.max(1, (W - 4 - gap * (n - 1)) / n);
        const Y = (v) => H - 14 - (H - 22) * v / max;
        let svg = '<svg class="ry-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(opts.label || 'rain by year') + '">';
        data.forEach((d, i) => {
            const x = 2 + i * (bw + gap), y = Y(d[1]);
            svg += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0.8, H - 14 - y).toFixed(1) + '" rx="' + (bw > 4 ? 1.5 : 0) + '" fill="' + (d[2] === 'now' ? (opts.nowColour || '#1F5B34') : '#9CC3E6') + '"><title>' + d[0] + (d[2] === 'now' ? ' ' + (opts.nowWord || '') : '') + ': ' + Math.round(d[1]) + ' mm</title></rect>';
        });
        if (opts.median != null) svg += '<line x1="2" x2="' + (W - 2) + '" y1="' + Y(opts.median).toFixed(1) + '" y2="' + Y(opts.median).toFixed(1) + '" stroke="#5C677D" stroke-dasharray="3 3" stroke-width="1"/>';
        svg += '<text x="2" y="' + (H - 2) + '" font-size="9" fill="#5C677D">' + data[0][0] + '</text><text x="' + (W - 2) + '" y="' + (H - 2) + '" font-size="9" fill="#1F5B34" font-weight="700" text-anchor="end">' + esc(opts.endLabel || data[n - 1][0]) + '</text></svg>';
        return svg;
    };
    // Compared with past years: part of the week's explanation in the panel (not a map toggle).
    const yearsHtml = () => {
        if (record || !ctxPlace) return '';
        const w = wxNow(), ctx = context();
        const P = pulse && pulse.fc && !pulse.fc.error ? pulse.fc.place : null;
        const sea = w && w.ok ? w.season : null, r = w && w.ok ? w.rain : null;
        const name = esc(ctx ? ctx.name : 'here');
        const mm = (v) => Math.round(v) + ' mm';
        const parts = [];
        // 1. this week's forecast against the same 7 days in every year since 1940
        if (P && sea && sea.weekByYear && sea.weekByYear.length >= 20) {
            const wy = sea.weekByYear, f = P.rain7;
            const more = wy.filter(d => d[1] > f).length, wettest = wy.reduce((b, d) => !b || d[1] > b[1] ? d : b, null);
            const from = P.days && P.days[0] ? longDate(P.days[0].date).replace(/ \d{4}$/, '') : 'today';
            parts.push('<h4>This week against the same 7 days since ' + wy[0][0] + '</h4>' +
                yearBars(wy.map(d => [d[0], d[1]]).concat([[new Date().getUTCFullYear(), f, 'now']]), { median: sea.week ? sea.week[2] : null, endLabel: 'this week', nowWord: 'forecast', label: 'Rain in the 7 days from ' + from + ', each year' }) +
                '<p class="ry-t"><b>About ' + mm(f) + '</b> is forecast for ' + name + ' in the 7 days from ' + esc(from) + '. ' +
                (more === 0 ? 'No year since ' + wy[0][0] + ' had as much rain in these 7 days.'
                    : more <= 10 ? 'Only ' + more + ' of ' + wy.length + ' years since ' + wy[0][0] + ' had more in these 7 days.'
                    : wy.length - more <= 10 ? 'Only ' + (wy.length - more) + ' of ' + wy.length + ' years since ' + wy[0][0] + ' had less in these 7 days.'
                    : more + ' of ' + wy.length + ' years since ' + wy[0][0] + ' had more in these 7 days.') +
                (wettest ? ' The wettest was ' + wettest[0] + ', with ' + mm(wettest[1]) + '.' : '') +
                (sea.week ? ' Dashed line: a usual week here, about ' + mm(sea.week[2]) + '.' : '') + '</p>' +
                (pulse.ens && pulse.ens.totals && sea.week ? (() => {
                    const e = pulse.ens, top = e.totals.filter(v => v > sea.week[4]).length;
                    return '<p class="ry-t">How sure: the ' + e.n + ' runs of the European ensemble put the week at <b>' + mm(e.p10) + ' to ' + mm(e.p90) + '</b> here for 8 in 10 of them; <b>' + Math.round(100 * top / e.n) + '%</b> of the runs make it wetter than 9 in 10 weeks at this time of year (more than ' + mm(sea.week[4]) + ').</p>';
                })() : ''));
        }
        // 2. the last 90 days against the same dates in each year 1991–2020
        if (r && r.byYear && r.byYear.length >= 20) {
            const yr = Number(String(r.to).slice(0, 4));
            const drier = r.byYear.filter(d => d[1] < r.last90).length;
            parts.push('<h4>The last 90 days against ' + r.byYear[0][0] + '–' + r.byYear[r.byYear.length - 1][0] + '</h4>' +
                yearBars(r.byYear.map(d => [d[0], d[1]]).concat([[yr, r.last90, 'now']]), { median: r.normal90, endLabel: String(yr), nowColour: r.ratio < 85 ? '#E8590C' : r.ratio > 115 ? '#1C7ED6' : '#1F5B34', nowWord: '(last 90 days)', label: 'Rain over the same 90 days, each year' }) +
                '<p class="ry-t"><b>' + mm(r.last90) + '</b> fell in the 90 days to ' + esc(longDate(r.to)) + ', ' + r.ratio + '% of the average for these dates (dashed line, ' + mm(r.normal90) + '). ' +
                (drier === 0 ? 'No year in ' + r.byYear[0][0] + '–' + r.byYear[r.byYear.length - 1][0] + ' was this dry.' : drier <= 5 ? 'Only ' + drier + ' of ' + r.byYear.length + ' years ' + (drier === 1 ? 'was' : 'were') + ' drier.' : (r.byYear.length - drier) <= 5 ? 'Only ' + (r.byYear.length - drier) + ' of ' + r.byYear.length + ' years ' + (r.byYear.length - drier === 1 ? 'was' : 'were') + ' wetter.' : drier + ' of ' + r.byYear.length + ' years were drier.') + '</p>');
        }
        if (!parts.length) return '';
        return '<div class="u-years"><div class="u-years-k">Compared with past years</div>' + parts.join('') +
            '<p class="ry-src">Past years: ERA5 reanalysis (modelled, ~10 km cell) through Open-Meteo. This week: Open-Meteo forecast.</p></div>';
    };
    const renderYears = () => { const c = el('rw-years'); if (c) c.remove(); document.body.classList.remove('rw-years-on'); };

    const renderStatus = () => {
        renderYears();
        const s = el('u-status');
        if (!s) return;
        if (!record && !ctxPlace) { s.hidden = true; return; }
        const ctx = context();
        const f = record && record.freshness;
        const sat = [record && spaceDay ? 'NASA VIIRS picture ' + window.EOCatalog.fmtDate(spaceDay + 'T12:00:00Z') : null,
            groundScene ? (groundScene.mosaic ? 'Sentinel-2 clear passes ' + window.EOCatalog.fmtDate(groundScene.first) + ' to ' + window.EOCatalog.fmtDate(groundScene.last) : 'Sentinel-2 ' + window.EOCatalog.fmtDate(groundScene.datetime)) + ' (city zoom)' : (latestScenes && !latestScenes.error ? null : 'satellite not loaded yet')].filter(Boolean).join(' · ') || 'no clear Sentinel-2 frame in 90 days';
        const dates = f ? [
            f.forecast ? 'forecast ' + f.forecast.text : null,
            f.feed ? (record.wire ? 'alert wire ' : 'event feed ') + f.feed.text : null,
            f.mirror ? 'EcoLens copy ' + f.mirror.text : null,
            sat,
            f.ground ? 'ground data: ' + f.ground.text : null,
        ].filter(Boolean).join(' · ') : sat;
        const stale = f && f.forecast && f.forecast.at && (Date.now() - f.forecast.at.getTime()) > 12 * 3600000;
        s.innerHTML =
            '<div class="us-cell"><b>You are looking at</b><span>' + esc(record ? 'Live events today · ' + (ctx && ctx.name ? ctx.name + ' selected · ' : '') + (record.type === 'TC' ? 'forecast, not damage' : 'published area, not damage') : ctx.name + ' · no event selected') + '</span></div>' +
            '<div class="us-cell' + (stale ? ' stale' : '') + '"><b>Data dates</b><span>' + esc(dates) + (stale ? ' · forecast older than 12 h, check for a newer advisory' : '') + '</span></div>' +
            '<div class="us-cell"><b>Source</b><span>' + esc(record ? 'GDACS · JTWC · ECMWF · Planetary Computer' : 'GeoNames · Planetary Computer · ERA5 · USGS') + ' · <button type="button" class="u-link-sm" data-mode-go="investigate">details</button></span></div>';
        s.hidden = !record;
        const d = s.querySelector('[data-mode-go]'); if (d) d.addEventListener('click', () => { setMode('investigate'); goStep(4); });
        let key = el('u-key');
        if (!key) { key = document.createElement('div'); key.id = 'u-key'; document.body.appendChild(key); }
        key.innerHTML = legendHtml();
        key.classList.toggle('open', keyIsOpen());
        key.hidden = false;
        key.querySelector('[data-key-toggle]').addEventListener('click', () => { keyChoice = !keyIsOpen(); renderStatus(); });
        document.body.style.setProperty('--u-status-h', (record ? s.offsetHeight : 0) + 'px');
    };

    // ============================================================
    //  Open an event
    // ============================================================

    let openToken = 0, wireRetry = null;
    const MIRROR_GEOJSON = 'https://storage.googleapis.com/ecolens-archive-ecolens-ad854/archive/v1/gdacs/current.geojson';
    // The event as the alert wire carries it: from the EcoLens mirror (0.3 s),
    // else from the feature already on the map.
    const wireFor = async (type, id) => {
        const match = (f) => f && f.properties && String(f.properties.event_id) === String(id) && String(f.properties.event_type || '').toUpperCase() === String(type || '').toUpperCase();
        try {
            const r = await fetch(MIRROR_GEOJSON, { signal: AbortSignal.timeout(8000) });
            const j = await r.json();
            const f = (j.features || []).find(match);
            if (f) return { props: f.properties, coords: f.geometry && f.geometry.coordinates, generatedAt: j.generated_at };
        } catch (e) { /* fall back to the map's copy */ }
        const src = map && map.getSource('intel-gdacs-source');
        const f = ((src && src._data && src._data.features) || []).find(match);
        return f ? { props: f.properties, coords: f.geometry && f.geometry.coordinates, generatedAt: null } : null;
    };

    const open = async ({ type, id, episode, townName }) => {
        buildShell();
        showPanel();
        const token = ++openToken;
        clearTimeout(wireRetry);
        el('understand-panel').innerHTML = '<div class="u-loading"><div class="u-spin"></div>Reading the published record for this event…<small>GDACS event ' + esc(id) + ': geometry, advisories, exposure, surge bulletin.</small></div>';
        const wire = await wireFor(type, id);
        if (token !== openToken) return null;
        if (wire && Array.isArray(wire.coords)) applyRecord(window.EventRecord.fromWire(wire.props, wire.coords, wire.generatedAt), { townName, refit: true });
        const tryFull = async (attempt) => {
            try {
                const full = await window.EventRecord.load({ type, id, episode });
                if (token !== openToken) return;
                if (record && record.wire && step !== 1) {
                    // the reader has moved on to Explore or Explain: swap the record in quietly
                    record = full; drawEvent(); renderStatus(); if (step === 3) renderExplain(); writeState();
                } else applyRecord(full, { townName, refit: true });
            } catch (e) {
                if (token !== openToken) return;
                if (record && record.wire) {
                    record.wireError = e.message; record.wireTriedAt = new Date();
                    if (step === 1) render();
                    if (attempt < 20) wireRetry = setTimeout(() => tryFull(attempt + 1), 60000);
                    return;
                }
                el('understand-panel').innerHTML = '<div class="u-loading">The GDACS record for this event could not be read (' + esc(e.message) + '), and the event is not on the EcoLens alert mirror either. Nothing is shown rather than something guessed.<br><button type="button" class="u-btn" id="u-retry">Try again</button></div>';
                const b = el('u-retry'); if (b) b.addEventListener('click', () => open({ type, id, episode, townName }));
            }
        };
        if (record && record.wire) { tryFull(0); return record; }
        await tryFull(0);
        return record;
    };

    const applyRecord = (rec, { townName, refit }) => {
        record = rec;
        ctxPlace = null;
        town = null;
        openQuestion = null;
        elevation = null;
        infra = null;
        latestScenes = null;
        clearLenses();
        const towns = window.EventRecord.towns(record);
        if (townName) town = towns.find(t => t.name === townName) || null;
        if (!town && towns.length) town = towns[0];
        if (window.Scenes && window.Scenes.closePanel) { try { window.Scenes.close(); window.Scenes.closePanel(); } catch (e) { /* no panel */ } }
        quietOtherHazards(true);
        drawEvent();
        if (window.ThenView && window.ThenView.isOpen()) window.ThenView.close();
        if (window.TerrainLens && window.TerrainLens.isOpen()) window.TerrainLens.close();
        if (refit) fitEvent();
        setStep(1);
        render();
        renderStatus();
        document.body.classList.add('understand-open');
        loadSatellites();
        loadElevation();
        loadStorms();
        prefetchChange();
        writeState();
        tell();
        return record;
    };

    /** A place with no event: search result or map click. */
    // Everything a lens drew (lidar, scenes, facilities, terrain grid) belongs
    // to step 3 of one place; it is wiped when the step or the place changes.
    const hideLensDrawings = (keepScene) => {
        if (window.SpeciesView && window.SpeciesView.isOpen()) window.SpeciesView.close(true);
        if (window.EOLayers) (window.EOLayers.list() || []).forEach(l => { if (/^event-/.test(l.key) && !(keepScene && (l.key === 'event-scene' || l.key === 'event-clear'))) window.EOLayers.hide(l.key); });
        if (window.OSMInfra) window.OSMInfra.clear();
        if (window.TerrainLens && window.TerrainLens.clearQuickGrid) window.TerrainLens.clearQuickGrid();
        if (window.WildlifeLens) window.WildlifeLens.clear();
        clearRelation();
        clearRecordMarks();
        if (window.RegionWatch) window.RegionWatch.hide();
        hideRelief();
        heatShown = false;
        clearStoryShapes(); storyKey = null; storyDrawn.heat = storyDrawn.wild = storyDrawn.cover = false;
        renderStory();
    };
    const clearLenses = () => {
        hideLensDrawings(false);
        infra = null; wild = null; country = null; terrainQuick = null; explainKey = null; groundScene = null; mosaicKey = null; change = null;
        storyDismissed = false;
    };

    const openPlace = (p) => {
        openToken++; clearTimeout(wireRetry);
        buildShell();
        record = null;
        town = null;
        ctxPlace = p;
        latestScenes = null;
        elevation = null;
        stormsNear = null;
        placeRec = null; nowNode = null; nowKey = null; localOffer = null;
        clearLenses();
        if (window.ThenView && window.ThenView.isOpen()) window.ThenView.close();
        if (window.TerrainLens && window.TerrainLens.isOpen()) window.TerrainLens.close();
        if (!p.quake && window.QuakeDetail && window.QuakeDetail.isOpen()) window.QuakeDetail.close();
        relief(true);
        clearEvent();
        showPanel();
        document.body.classList.add('understand-open');
        drawTown();
        setStep(1);
        loadRecord();
        loadPulse();
        render();
        renderStatus();
        showGround();
        loadSatellites();
        loadElevation();
        loadStorms();
        // How it changed opens on two decade pictures; finding their passes is a
        // catalogue search, cheap, so it starts now and the step opens without it
        if (window.PlaceChange) window.PlaceChange.decades([p.lon, p.lat]).catch(() => { /* the step reports it */ });
        prefetchChange();
        writeState();
        tell();
    };

    const close = () => {
        openToken++; clearTimeout(wireRetry);
        const p = el('understand-panel');
        if (p) p.hidden = true;
        document.body.classList.remove('understand-open');
        const s = el('u-status'); if (s) s.hidden = true;
        const k = el('u-key'); if (k) k.hidden = true;
        if (window.EOLayers) window.EOLayers.hideAll('event-');
        if (window.OSMInfra) window.OSMInfra.clear();
        if (window.WorldHazards) window.WorldHazards.hideEvent();
        clearEvent();
        quietOtherHazards(false);
        relief(false);
        record = null; town = null; ctxPlace = null; pulse = null; pulseHeadline = null;
        if (window.RegionWatch) window.RegionWatch.hide();
        const ctx = el('sb-ctx'); if (ctx) ctx.textContent = 'Pick an event or a place';
        renderHints();
        writeState();
        tell();
    };

    const showPanel = () => {
        const p = el('understand-panel');
        if (p) p.hidden = false;
        document.body.classList.add('understand-open');
    };

    const selectTown = (t) => {
        town = t;
        window.EventRecord.selectPlace(t);
        elevation = null;
        infra = null;
        latestScenes = null;
        if (window.OSMInfra) window.OSMInfra.clear();
        drawTown();
        drawPins();
        render();
        renderStatus();
        loadSatellites();
        loadElevation();
        loadStorms();
        if (map && t) map.easeTo({ center: [t.lon, t.lat], zoom: Math.max(map.getZoom(), 8.5), duration: 900 });
        writeState();
    };

    // ============================================================
    //  Async enrichments
    // ============================================================

    const loadSatellites = async () => {
        const ctx = context();
        if (!ctx || !window.EOCatalog) return;
        const key = ctx.center.join(',');
        try {
            const r = await window.EOCatalog.latest({ center: ctx.center, days: 90, maxCloud: 60 });
            const now = context();
            if (!now || now.center.join(',') !== key) return;
            latestScenes = r;
        } catch (e) {
            latestScenes = { error: e.message };
        }
        showGround();
        render();
        renderStatus();
    };

    const loadElevation = async () => {
        const ctx = context();
        if (!ctx || !window.TerrainLens || !window.TerrainLens.sample) return;
        const key = ctx.center.join(',');
        try {
            const r = await window.TerrainLens.sample(ctx.center[0], ctx.center[1]);
            const now = context();
            if (!now || now.center.join(',') !== key) return;
            elevation = r;
        } catch (e) { elevation = { error: e.message }; }
        render();
    };

    // ============================================================
    //  Panel
    // ============================================================

    const statusChip = (s) => '<i class="u-st u-st-' + esc(String(s || 'Unknown').split(' ')[0].toLowerCase()) + '">' + esc(s || 'Unknown') + '</i>';

    const headline = () => {
        if (!record) return ctxPlace ? esc(ctxPlace.name) + (ctxPlace.region ? ', ' + esc(ctxPlace.region) : '') : '';
        const r = record;
        if (r.type === 'TC') {
            if (town) return esc(r.typeLabel + ' ' + r.name) + ': ' + esc(town.name) + ' is inside the forecast ' + esc(town.zone) + ' km/h wind area';
            return esc(r.typeLabel + ' ' + r.name) + ': winds ' + (r.maxWindKmh ? 'up to ' + r.maxWindKmh + ' km/h' : '') + ' forecast' + (r.country ? ' for ' + esc(r.country) : '');
        }
        return esc(r.typeLabel) + (r.name ? ': ' + esc(r.name) : '') + (town ? ' · ' + esc(town.name) + ' is inside the published affected area' : '');
    };

    const wireNote = (r) => 'This is the alert as the GDACS wire carries it' + (r.freshness.feed.at ? ', as of ' + esc(fmtT(r.freshness.feed.at)) : '') +
        '. The wind areas, the track and the towns inside come from the detailed GDACS record, which ' +
        (r.wireError ? 'has not answered (' + esc(r.wireError) + '). EcoLens tries again every minute' + (r.wireTriedAt ? ', last at ' + esc(fmtT(r.wireTriedAt)) : '') + '.' : 'is loading.') +
        ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener">GDACS report</a>';

    const worried = () => {
        if (!record) return '';
        const r = record;
        const parts = [];
        if (r.wire) {
            parts.push('GDACS lists a <b>' + esc(r.alert || '') + ' alert</b> for this ' + esc(r.typeLabel.toLowerCase()) + (r.country ? ' in ' + esc(r.country) : '') + (r.severity.value ? ': ' + esc(r.severity.value) : '') + '.');
            if (r.description) parts.push(esc(r.description) + ' (GDACS model).');
            parts.push('Damage reports have not been read yet. Check the latest official guidance for your district.');
            return parts.join(' ');
        }
        if (r.type === 'TC') {
            const rel = town && window.EventRecord.relativePosition(r, town);
            if (rel) parts.push('The storm\'s latest observed position was <b>' + rel.km + ' km ' + rel.dir + ' of ' + esc(town.name) + '</b>' + (rel.at ? ' at ' + fmtT(rel.at) : '') + (rel.windKmh ? ', with winds of ' + rel.windKmh + ' km/h' : '') + '.');
            else if (r.latestObs) parts.push('Latest observed position: ' + r.latestObs.lat.toFixed(1) + '°, ' + r.latestObs.lon.toFixed(1) + '°' + (r.latestObs.time ? ' at ' + fmtT(r.latestObs.time) : '') + (r.latestObs.windKmh ? ', winds ' + r.latestObs.windKmh + ' km/h' : '') + '.');
            if (town) parts.push('Winds of <b>' + esc(town.zone) + ' km/h or more are forecast</b> for the area around ' + esc(town.name) + (town.trackKm != null ? '; the forecast track passes ' + town.trackKm + ' km away' + (town.trackAt ? ' around ' + fmtT(town.trackAt) : '') : '') + '. The track can still shift.');
            else parts.push('Winds of 60 km/h or more are forecast for the highlighted area. The track can still shift.');
            if (r.surge && r.surge.maxRainMm != null) parts.push('The ECMWF bulletin ' + esc(r.surge.bulletin) + ' gives up to <b>' + Math.round(r.surge.maxRainMm) + ' mm of rain</b>' + (r.surge.maxHeightM != null ? ' and a surge of ' + (Math.round(r.surge.maxHeightM * 10) / 10) + ' m (tide datum)' : '') + '.');
        } else if (town) {
            parts.push(esc(town.name) + ' lies inside the area GDACS has published for this ' + esc(r.typeLabel.toLowerCase()) + '. An outline says "inside", not "harmed".');
        }
        parts.push(r.confirmed.records.length ? 'Reported impacts so far: ' + esc(r.confirmed.text) + '.' : '<b>No confirmed damage reports are available</b> in the record checked (' + esc(r.confirmed.checked) + ').');
        parts.push('Check the latest official guidance for your district.');
        return parts.join(' ');
    };

    const methodHtml = (title, rows) =>
        '<details class="u-method"><summary>Method</summary><div class="u-method-body"><b>' + esc(title) + '</b>' +
        rows.map(([k, v]) => '<div><span>' + esc(k) + '</span><em>' + v + '</em></div>').join('') + '</div></details>';

    const cards = () => {
        if (!record) return '';
        const r = record;
        const out = [];
        if (r.type === 'TC') {
            const p = r.population.exposed120;
            out.push('<div class="u-card"><div class="u-card-k">People exposed ' + statusChip('Modelled') + '</div>' +
                '<div class="u-card-v">' + (p.value != null ? esc(fmtM(p.value)) : '<span class="u-na">unavailable</span>') + '</div>' +
                '<div class="u-card-d">' + (p.value != null ? 'estimate: residents of grid cells inside the forecast 120 km/h wind swath' : 'the GDACS impact export could not be read') + '</div>' +
                methodHtml('People exposed', [['Definition', esc(p.definition)], ['Source', esc(p.source) + ', field ' + esc(p.field)], ['Precision', esc(p.precision || 'not published')], ['Trace', p.url ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener">impact export</a>' : 'none'], ['Fetched', esc(p.fetched.slice(0, 16).replace('T', ' ')) + ' UTC']]) + '</div>');
            const z = r.geometry.zones;
            const n120 = (z['120'] && z['120'].towns || []).length, n90 = (z['90'] && z['90'].towns || []).length;
            const known = z['120'] && z['120'].towns !== null;
            out.push('<div class="u-card"><div class="u-card-k">Places at risk ' + statusChip('Modelled') + '</div>' +
                '<div class="u-card-v">' + (known ? (n120 + n90) : '<span class="u-na">unavailable</span>') + '</div>' +
                '<div class="u-card-d">' + (known ? 'towns inside the 90 km/h area, ' + n120 + ' of them inside 120 km/h' : 'the wind-zone geometry could not be read') + '</div>' +
                methodHtml('Places at risk', [['Definition', 'Gazetteer towns whose centre lies inside the published 90 km/h wind swath for this episode. The EcoLens gazetteer is GeoNames: every place of 15,000 people or more, plus smaller towns where nothing bigger lies within 80 km. Villages below that are not counted.'], ['Source', 'GDACS polygons/getgeometry, Poly_Orange "90 km/h"; GeoNames (CC BY 4.0)'], ['Method', 'Point in polygon, computed in the browser just now'], ['Trace', '<a href="' + esc(r.url) + '" target="_blank" rel="noopener">GDACS report</a>']]) + '</div>');
        } else if (r.towns) {
            out.push('<div class="u-card"><div class="u-card-k">Places inside the area ' + statusChip('Reported') + '</div><div class="u-card-v">' + r.towns.length + '</div><div class="u-card-d">gazetteer towns inside the published ' + esc(r.geometry.basis || 'affected area') + '</div>' +
                methodHtml('Places inside the area', [['Definition', 'Gazetteer towns (GeoNames, 15,000 or more people, plus smaller towns where nothing bigger lies within 80 km) whose centre lies inside the polygon GDACS published for this episode.'], ['Source', 'GDACS polygons/getgeometry; GeoNames'], ['Method', 'Point in polygon, in the browser']]) + '</div>');
        }
        out.push('<div class="u-card"><div class="u-card-k">Confirmed damage ' + statusChip(r.confirmed.status === 'Reported' ? 'Reported' : 'Unknown') + '</div>' +
            '<div class="u-card-v u-card-v-text">' + esc(r.confirmed.records.length ? r.confirmed.text : r.wire ? 'Not read yet' : 'No reports available') + '</div>' +
            '<div class="u-card-d">' + (r.confirmed.records.length ? 'as recorded by GDACS from official sources' : (r.wire ? 'the detailed GDACS record has not answered yet' : 'verified reports only; none is in the record yet')) + '</div>' +
            methodHtml('Confirmed damage', [['Definition', 'Impacts recorded in the Sendai Framework indicator fields of the GDACS event (deaths, injured, evacuated, buildings damaged), each with its source. Not modelled exposure.'], ['Checked', esc(r.confirmed.checked)], ['What "no reports" means', 'No verified report had reached the record when it was read. It does not mean nothing happened.']]) + '</div>');
        return '<div class="u-cards">' + out.join('') + '</div>';
    };

    const placeCard = () => {
        const ctx = context();
        if (!ctx) return '';
        const towns = record ? window.EventRecord.towns(record) : [];
        const el1 = elevation && elevation.value != null
            ? '<div class="u-pc-row"><span>Ground height</span><b>' + Math.round(elevation.value) + ' m above sea level</b><small>' + esc(String(elevation.product || '').split(' · ')[0]) + ', 30 m cell, ' + esc(elevation.vertical) + ' · ' + statusChip('Observed') + '</small></div>'
            : elevation && elevation.error ? '<div class="u-pc-row"><span>Ground height</span><b class="u-na">unavailable</b><small>' + esc(elevation.error) + '</small></div>'
            : '<div class="u-pc-row"><span>Ground height</span><b class="u-na">reading…</b></div>';
        let head;
        if (town) {
            head = '<div class="u-pc-head"><span class="u-pc-ring"></span><div><b>' + esc(town.name) + '</b><small>' + esc(town.region || '') + ' · ' + esc(POP[town.pop] || 'town') + '</small></div>' +
                (record && record.type === 'TC' ? '<i class="u-zone">' + esc(town.zone) + ' km/h area</i>' : '') + '</div>';
        } else {
            head = '<div class="u-pc-head"><span class="u-pc-ring"></span><div><b>' + esc(ctx.name) + '</b><small>' + esc(ctx.region || '') + '</small></div></div>';
        }
        const rows = [];
        if (town && record && record.type === 'TC' && town.trackKm != null) rows.push('<div class="u-pc-row"><span>Forecast track</span><b>' + town.trackKm + ' km away</b><small>closest ' + (town.trackAt ? fmtT(town.trackAt) : 'time not given') + (town.trackWindKmh ? ' · ' + town.trackWindKmh + ' km/h at that point' : '') + ' · ' + statusChip(town.trackObserved ? 'Observed' : 'Projected') + '</small></div>');
        rows.push(el1);
        const pick = towns.length > 1
            ? '<details class="u-pick"><summary>Choose another place (' + towns.length + ' towns inside the published area)</summary><div class="u-pick-list">' +
                towns.slice(0, 40).map(t => '<button type="button" data-town="' + esc(t.name) + '|' + t.lon + '"' + (town && t.name === town.name ? ' class="on"' : '') + '>' + esc(t.name) + '<small>' + esc(record.type === 'TC' ? t.zone + ' km/h' : (POP[t.pop] || '')) + '</small></button>').join('') + '</div></details>'
            : '';
        return '<section class="u-place">' + head + rows.join('') +
            (record ? '<div class="u-links"><small>Inside the forecast area. Three relationships here are worth opening:</small><button type="button" class="u-link" data-go="terrain">Low ground around the town: terrain screening</button><button type="button" class="u-link" data-go="then">How this ground changed, 1984 to now</button><button type="button" class="u-link" data-go="scenes">What the satellites show now</button></div>' : '') +
            pick + '</section>';
    };

    const satellites = () => {
        if (!latestScenes) return '<section class="u-sat" id="u-sat"><h3>What the satellites show</h3><div class="u-muted">Searching the Sentinel-2, Sentinel-1 and Landsat catalogues for this place…</div></section>';
        if (latestScenes.error) return '<section class="u-sat" id="u-sat"><h3>What the satellites show</h3><div class="u-muted">The satellite catalogue could not be reached (' + esc(latestScenes.error) + ').</div></section>';
        const row = (s, product, why) => {
            if (!s) return null;
            return '<div class="u-sat-row"><div><b>' + esc(window.EOCatalog.prettyPlatform(s.platform)) + '</b><small>' + esc(window.EOCatalog.fmtDateTime(s.datetime)) + (s.cloud != null ? ' · ' + s.cloud + '% cloud' : ' · through cloud') + ' · ' + s.gsd + ' m · ' + statusChip('Observed') + '</small><em>' + esc(why) + '</em></div>' +
                '<button type="button" class="u-btn-sm" data-scene="' + esc(s.sensor) + '|' + esc(s.id) + '|' + product + '">Show</button></div>';
        };
        const s2 = latestScenes.sentinel2 && latestScenes.sentinel2[0];
        const s1 = latestScenes.sentinel1 && latestScenes.sentinel1[0];
        const ls = latestScenes.landsat && latestScenes.landsat[0];
        const rows = [
            row(s2, 'truecolor', 'optical, 10 m: what the ground looked like on that pass'),
            row(s1, 'vv', 'radar, 10 m: water and flattened ground show dark, cloud or not'),
            row(ls, 'truecolor', 'the long record, 30 m: compare with any year since 1984'),
        ].filter(Boolean);
        const nextS2 = s2 ? new Date(new Date(s2.datetime).getTime() + 5 * 86400000) : null;
        const nextS1 = s1 ? new Date(new Date(s1.datetime).getTime() + 12 * 86400000) : null;
        const next = [nextS2 ? 'Sentinel-2 by ' + window.EOCatalog.fmtDate(nextS2) : null, nextS1 ? 'Sentinel-1 by ' + window.EOCatalog.fmtDate(nextS1) : null].filter(Boolean).join(' · ');
        const shown = window.EOLayers ? window.EOLayers.get('event-scene') : null;
        return '<section class="u-sat" id="u-sat"><h3>What the satellites show</h3>' +
            (rows.length ? rows.join('') : '<div class="u-muted">No clear scene in the last 90 days over this point. Unavailable, not "nothing".</div>') +
            (next ? '<div class="u-muted">Next passes, nominal: ' + esc(next) + '. Chains update when they land.</div>' : '') +
            (shown ? '<div class="u-shown">On the map: ' + esc(shown.label) + ' <button type="button" class="u-link-sm" data-hide-scene="1">hide</button></div>' : '') +
            (record && record.type === 'TC' && s2 ? '<button type="button" class="u-btn" data-go="beforeafter">Compare before and after the storm</button>' : '') +
            '</section>';
    };

    const questions = () => {
        if (!record) return '';
        const r = record;
        const qs = [];
        if (r.type === 'TC' && !r.wire) {
            const z = r.geometry.zones;
            const list = (k) => ((z[k] && z[k].towns) || []).slice(0, 12).map(t => '<button type="button" class="u-town" data-town="' + esc(t.name) + '|' + t.lon + '">' + esc(t.name) + '</button>').join('');
            qs.push({ key: 'towns', q: 'Which towns, and how sure are we?',
                a: '<div class="u-q-a">' + (z['120'] ? '<div><b>120 km/h:</b> ' + (list('120') || 'none in the gazetteer') + '</div>' : '') + (z['90'] ? '<div><b>90 km/h:</b> ' + (list('90') || 'none in the gazetteer') + '</div>' : '') + (z['60'] ? '<div><b>60 km/h:</b> ' + ((z['60'].towns || []).length + ' more towns') + '</div>' : '') +
                    '<small>Evidence: GDACS episode ' + esc(r.episode) + ' wind swaths; GeoNames gazetteer. Confidence ●●○: the swath is a forecast; towns below the gazetteer threshold are missing. Next: the next JTWC advisory.</small></div>' });
            const s = r.surge;
            qs.push({ key: 'rain', q: 'Where do these numbers come from?',
                a: '<div class="u-q-a"><div><b>People exposed</b> is the GDACS population model summed over the forecast 120 km/h swath (field SUMPOP50). <b>Places at risk</b> is the EcoEyes gazetteer (GeoNames, 15,000 people or more plus smaller towns where nothing bigger is near) placed inside the published 90 km/h swath in your browser. <b>Confirmed damage</b> is the Sendai impact record only. Every card has a Method link with the trace.</div><div><b>Rain and sea:</b> ' + (s && s.maxRainMm != null ? 'The ECMWF bulletin gives up to <b>' + Math.round(s.maxRainMm) + ' mm of rain</b> over the event and a maximum surge of <b>' + (Math.round(s.maxHeightM * 10) / 10) + ' m</b> on the tide-model datum (' + esc(s.level) + ' level). ' + statusChip('Modelled') + '<br><small>' + esc(s.note) + ' Where that water goes depends on the ground: open the terrain screening for ' + esc(context().name) + '.</small>' : 'No surge or rain bulletin is in the record for this episode. ' + statusChip('Unknown')) + '</div>' });
        }
        qs.push({ key: 'change', q: 'What happens next, and what happened before?',
            a: '<div class="u-q-a">' + (r.type === 'TC' && r.forecast.length ? '<div><b>Next:</b> the forecast track continues to ' + esc(fmtT(r.forecast[r.forecast.length - 1].time)) + '; a new JTWC advisory lands every six hours and this record updates with it. ' + statusChip('Projected') + '</div>' : '') +
                '<div><b>Before:</b> ' + (stormsNear === null ? 'reading the IBTrACS archive…' : stormsNear.ok ? (stormsNear.storms.length + ' cyclone tracks passed within 100 km of ' + esc(context().name) + ' since 1980' + (stormsNear.storms.length ? ', most recently ' + esc(stormsNear.storms[0].name === 'UNNAMED' || stormsNear.storms[0].name === 'NOT_NAMED' ? 'an unnamed storm' : stormsNear.storms[0].name.charAt(0) + stormsNear.storms[0].name.slice(1).toLowerCase()) + ' in ' + stormsNear.storms[0].season : '') + '. ' + statusChip('Observed')) : 'storm archive unavailable. ' + statusChip('Unknown')) + '</div>' +
                '<div>Landsat has looked at this ground since 1984 and Sentinel-2 since 2015. The Explore step puts two real, season-matched frames side by side and measures a change only when you ask it to.</div><button type="button" class="u-btn-sm" data-go="then">Open the comparison and the storm history</button></div>' });
        return '<section class="u-qs"><h3>Questions on the map</h3>' + qs.map((q, i) =>
            '<details class="u-q" data-q="' + q.key + '"' + (openQuestion === q.key ? ' open' : '') + '><summary><i class="u-pin-ico">' + (i + 1) + '</i>' + esc(q.q) + '</summary>' + q.a + '</details>').join('') + '</section>';
    };

    const actions = () => {
        const ctx = context();
        return '<div class="u-actions">' +
            '<button type="button" class="u-btn u-btn-primary" data-go="investigate">Dig deeper with the analyst<small>' + esc(ctx ? ctx.name : '') + (record ? ' · ' + esc(record.name) + ' selected' : '') + '</small></button>' +
            '<button type="button" class="u-btn" data-go="explain">Explain<small>relationships for this place</small></button>' +
            '<button type="button" class="u-btn" data-go="stories">Stories<small>reports for this place, by verification</small></button>' +
            '</div>';
    };

    const render = () => {
        const p = el('understand-panel');
        if (!p || p.hidden) return;
        if (step === 3) { renderExplain(); return; }
        const r = record;
        const sev = r && SEV[r.alert] || ['', '#5C677D'];
        const ctxEl = el('sb-ctx');
        if (ctxEl) ctxEl.textContent = r ? r.typeLabel + ' ' + r.name + (context() ? ' · ' + context().name : '') : (context() ? context().name : '');
        p.innerHTML =
            '<div class="u-head">' +
                '<button type="button" class="u-back" data-go="back">‹ ' + (document.body.classList.contains('voice') ? 'Map' : 'Events') + '</button>' +
                (r ? '<span class="u-badge" style="--c:' + sev[1] + '">' + esc((sev[0] || r.alert) + (r.type === 'TC' ? ' storm' : r.type === 'FL' ? ' flood' : r.type === 'EQ' ? ' earthquake' : r.type === 'WF' ? ' fire' : ' event')) + '</span><span class="u-kind">' + esc(r.typeLabel) + (r.country ? ' · ' + esc(r.country) : '') + '</span>' : '<span class="u-kind">Place</span>') +
            '</div>' +
            '<h2 class="u-h">' + headline() + '</h2>' +
            (r && r.wire ? '<div class="u-wire">' + wireNote(r) + '</div>' : '') +
            (r && !r.wire ? '<small class="u-pub">Published by GDACS ' + esc(fmtT(r.published)) + ' · episode ' + esc(r.episode) + ' · <a href="' + esc(r.url) + '" target="_blank" rel="noopener">report</a></small>' : '') +
            (r ? '<section class="u-worried"><h3>Should I be worried?</h3><p>' + worried() + '</p><a class="u-btn u-btn-guid" href="' + esc(r.url) + '" target="_blank" rel="noopener">Latest official guidance · ' + esc((town && town.region) || r.country || 'your district') + '</a><small class="u-wording">Wording is assembled from the current GDACS, JTWC and ECMWF records when you open this, never written ahead of time.</small></section>' : '') +
            (r && !r.wire && window.WorldHazards && window.WorldHazards.eventNote() ? (() => { const n = window.WorldHazards.eventNote(); return '<section class="u-wh"><h3>' + esc(n.title) + '</h3><p>' + n.html + '</p><small class="u-wording">' + esc(n.note) + '</small></section>'; })() : '') +
            (r && localOffer ? localOfferStrip() : '') +
            (!r && ctxPlace && ctxPlace.quake ? '<section class="u-quake" id="u-quake"></section>' : '') +
            (!r && ctxPlace ? '<section class="u-pulse" id="u-pulse">' + pulseInner() + '</section>' + '<div id="u-ph-host"></div>' +
                '<section class="u-now"><div id="u-now"></div></section>' +
                '<section class="u-rec" id="u-record">' + recordInner() + '</section>' +
                storiesHtml() + lookHtml() + elsewhereHtml() : '') +
            placeCard() +
            cards() +
            satellites() +
            questions() +
            actions() +
            (r && r.loadErrors.length ? '<div class="u-muted u-errors">Not reached on this load: ' + esc(r.loadErrors.join('; ')) + '. Shown as unavailable, not as zero.</div>' : '');
        wirePanel(p);
        // The live block is built once per place and moved back in on each
        // render, so it neither re-reads the feeds nor flashes.
        const now = el('u-now');
        if (now && ctxPlace && window.Scenes && window.Scenes.renderNow) {
            const k = ctxPlace.lon + ',' + ctxPlace.lat;
            if (!nowNode || nowKey !== k) { nowNode = document.createElement('div'); nowKey = k; refreshNow(); }
            nowNode.id = 'u-now';
            now.replaceWith(nowNode);
        }
        const rec = el('u-record'); if (rec) wireRecord(rec);
        const pu = el('u-pulse'); if (pu) wirePulse(pu);
        renderProfile();
        const qh = el('u-quake'); if (qh && ctxPlace && ctxPlace.quake && window.QuakeDetail) window.QuakeDetail.open(ctxPlace.quake, ctxPlace.lon, ctxPlace.lat, qh);
        p.querySelectorAll('[data-big-event]').forEach(big => big.addEventListener('click', () => open(JSON.parse(big.dataset.bigEvent))));
    };

    // ---------- this week in the region (RegionWatch) ----------

    let pulse = null, pulseHeadline = null;
    const loadPulse = () => {
        pulse = null; pulseHeadline = null;
        const ctx = context();
        if (!ctx || record || !window.RegionWatch) return;
        const st = window.RegionWatch.load(ctx, (s) => { if (pulse === s && !record) { renderPulse(); tell(); if (step === 3 && s.riverHist && !s.__linked) { s.__linked = true; renderExplain(); } } });
        pulse = st;
    };
    /** The open place's week for the card on the map: official warnings first. */
    const week = () => {
        if (!pulse || record || !window.RegionWatch) return null;
        const f = window.RegionWatch.findings(pulse, wxNow());
        const a = pulse.alerts;
        // is the searched point itself inside the warned area? null when the warning came without a shape
        const at = [pulse.center[0], pulse.center[1]];
        const inRing = (r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > at[1]) !== (r[j][1] > at[1]) && at[0] < (r[j][0] - r[i][0]) * (at[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
        const inPoly = (p) => inRing(p[0]) && !p.slice(1).some(inRing);
        const inside = (al) => { const g = ((al && al.features) || []).map(x => x.geometry).filter(x => x && /Polygon$/.test(x.type)); return g.length ? g.some(x => x.type === 'Polygon' ? inPoly(x.coordinates) : x.coordinates.some(inPoly)) : null; };
        const fp = pulse.fc && !pulse.fc.error ? pulse.fc.place : null;
        return { warnings: f.items.filter(x => /^alert\d/.test(x.key)).map(x => ({ title: x.title, link: x.link, alert: x.alert, layer: x.layer, inside: inside(x.alert) })), headline: f.region || pulse.fc ? f.headline : null,
            news: f.items.filter(x => !/^alert\d/.test(x.key) && x.key !== 'rain' && x.score >= 38).map(x => x.title), wx: fp ? { rain: fp.rain7, tmax: fp.tmax, tmin: fp.tmin } : null, shown: window.RegionWatch.shown(),
            checked: !a ? 'pending' : a.ok ? (a.applies === false ? 'not covered' : 'yes') : a.unknown ? 'unknown' : 'failed',
            drawn: window.RegionWatch.shown() ? (window.RegionWatch.keyRows() || []).map(r => r.text).filter(Boolean)[0] || '' : '' };
    };
    const pulseInner = () => {
        if (!pulse || !window.RegionWatch) return '';
        const f = window.RegionWatch.findings(pulse, wxNow());
        pulseHeadline = f.region || pulse.fc ? f.headline : null;
        // The map opens telling the week's story: the headline's own layer is drawn once,
        // as soon as its data is in, unless the reader has already chosen something.
        if (f.headLayer && !pulse.__auto && !record && step === 1 && !window.RegionWatch.shown() && pulse.profile !== undefined &&
            ((f.headLayer !== 'rain7' && f.headLayer !== 'snow7') || (pulse.fc && pulse.fc.nx))) {
            pulse.__auto = true; pulse.__autoKey = f.headLayer;
            const st0 = pulse, k0 = f.headLayer;
            setTimeout(() => { if (pulse === st0 && step === 1 && !record && !window.RegionWatch.shown()) { window.RegionWatch.show(st0, k0); renderPulse(); renderStatus(); } }, 0);
        } else if (f.headLayer && pulse.__auto && pulse.__autoKey && pulse.__autoKey !== f.headLayer && !record && step === 1 &&
            window.RegionWatch.shown() === pulse.__autoKey && ((f.headLayer !== 'rain7' && f.headLayer !== 'snow7') || (pulse.fc && pulse.fc.nx))) {
            const st0 = pulse, k0 = f.headLayer;
            pulse.__autoKey = k0;
            setTimeout(() => { if (pulse === st0 && step === 1 && !record) { window.RegionWatch.show(st0, k0); renderPulse(); renderStatus(); } }, 0);
        }
        const on = window.RegionWatch.shown();
        const R = f.region;
        const btn = (layer, label) => '<button type="button" class="u-btn-sm' + (on === layer ? ' on' : '') + '" data-rw="' + esc(layer) + '">' + (on === layer ? 'Hide on the map' : esc(label)) + '</button>';
        const rows = f.items.filter(x => !f.told.includes(x.key) && x.score >= 30).slice(0, 4).map(x =>
            '<div class="u-pulse-row"><div><b>' + esc(x.title) + '</b><p>' + x.text + '</p><small>' + statusChip(x.chip) + '</small></div>' +
            (x.layer ? btn(x.layer, 'Show on the map') : x.ev ? '<button type="button" class="u-btn-sm" data-big-event="' + esc(JSON.stringify(x.ev)) + '">Open it</button>' : x.link ? '<a class="u-btn-sm" href="' + esc(x.link) + '" target="_blank" rel="noopener">Official page</a>' : '') + '</div>').join('');
        // rain leads only when the rain is the story: otherwise its charts stay out of the way
        const rainStory = f.told.includes('rain') || f.told.includes('spell') || f.told.includes('snow') || on === 'rain7' || on === 'snow7' || f.items.some(x => (x.key === 'rain' || x.key === 'snow') && x.score >= 50);
        const fc = pulse.fc && !pulse.fc.error ? pulse.fc : null;
        const snowy = fc && (fc.grid.some(g => g.snow7 > 0) || fc.grid.some(g => g.tmin < 2));
        const wxp = wxNow();
        if (window.RegionWatch.setUsual) window.RegionWatch.setUsual(wxp && wxp.ok && wxp.season && wxp.season.week ? wxp.season.week[2] : null);
        // the week day by day at the place: tap a day to map it
        const dsel = window.RegionWatch.day ? window.RegionWatch.day() : null;
        const pdays = fc && fc.place && fc.place.days ? fc.place.days : [];
        const dmax = Math.max(1, ...pdays.map(d => d.rain || 0));
        const dayStrip = rainStory && pdays.length && fc.nx ? '<div class="u-days"><div class="u-days-k">Day by day in ' + esc(pulse.place) + ' <small>tap a day to map it</small></div><div class="u-days-bars">' +
            pdays.map((d, i) => '<button type="button" class="u-day' + (dsel === i && on === 'rain7' ? ' on' : '') + '" data-rw-day="' + i + '" title="' + esc(longDate(d.date)) + ': ' + Math.round(d.rain || 0) + ' mm' + (d.chance != null ? ', ' + d.chance + '% chance of rain' : '') + '">' +
                '<span class="u-day-v">' + Math.round(d.rain || 0) + '</span><i style="height:' + Math.max(3, Math.round(46 * (d.rain || 0) / dmax)) + 'px"></i><span class="u-day-n">' + esc(new Date(d.date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })) + '</span></button>').join('') +
            '<button type="button" class="u-day u-day-all' + (dsel == null && on === 'rain7' ? ' on' : '') + '" data-rw-day="all"><span class="u-day-v">' + Math.round(fc.place.rain7) + '</span><span class="u-day-n">7 days</span></button></div>' +
            '<small class="u-days-s">mm of rain and snow (as water) each day, Open-Meteo forecast</small></div>' : '';
        const explore = fc ? '<div class="u-pulse-explore"><span>Explore the map</span>' + btn('rain7', 'Rain this week') + (snowy ? btn('snow7', 'Snow this week') : '') +
            btn('rainday', 'Latest rain, from space') + (snowy ? btn('snowcover', 'Snow on the ground, from space') : '') + '</div>' +
            '<div class="u-pulse-explore"><span>Hazards here</span>' + btn('dryground', 'Is the ground dry?') + btn('firedanger', 'Fire danger today') + btn('riverhigh', 'Rivers forecast high') + btn('floodzone', 'Where a rare flood could reach') + btn('floodwater', 'Flood water seen from space') + btn('burnt', 'Ground burnt this month') + btn('faults', 'Faults near here') + '</div>' : '';
        return '<div class="u-pulse-k">This week in ' + esc(R ? R.name : '…') + '</div>' +
            '<h3 class="u-pulse-h">' + esc(f.headline) + '</h3>' +
            (f.lede ? '<p class="u-pulse-lede">' + f.lede + '</p>' : '') +
            (f.headLayer ? '<div class="u-pulse-lead">' + btn(f.headLayer, 'Show it on the map') + (f.items[0] && f.items[0].ev && f.told.includes(f.items[0].key) ? ' <button type="button" class="u-btn-sm" data-big-event="' + esc(JSON.stringify(f.items[0].ev)) + '">Open the event</button>' : '') + '</div>' : '') +
            (rainStory ? yearsHtml() : '') + rows + dayStrip + explore +
            (f.pending.length ? '<div class="u-rec-wait"><span class="u-spin"></span>Reading ' + esc(f.pending.join(', ')) + '…</div>' : '') +
            '<details class="u-rec-how"><summary>How this was worked out</summary><p>' +
                'The week: the Open-Meteo forecast for ' + esc(pulse.place) + ' and for 49 points over ' + esc(R ? R.name : 'the region') + (R ? ' (' + esc(R.source) + ')' : '') + '. ' +
                '"Unusual" compares it with the same weeks of the year here in 1991–2020, and records for the time of year with every year since 1940 (ERA5 reanalysis). ' +
                'A line appears only when the numbers pass a fixed test, such as wetter than 9 in 10 weeks at this time of year; the sentences are filled in from the numbers when you open the place, never written ahead of time. ' +
                'Warnings come from Environment Canada or the US National Weather Service where they apply; river flow from the GloFAS model through the Open-Meteo flood API. Forecasts change; check again tomorrow.</p></details>';
    };
    const renderPulse = () => {
        const host = el('u-pulse');
        if (!host || record) return;
        host.innerHTML = pulseInner();
        wirePulse(host);
        renderProfile();
        renderHints();
    };
    // what the country has faced recently, under the week
    const renderProfile = () => {
        const h = el('u-ph-host');
        if (!h || !window.PlaceHazards) return;
        const pf = pulse && pulse.profile;
        const k = pf ? pf.at + ':' + (pf.country || '') : '';
        if (h.dataset.k === k) return;
        h.dataset.k = k;
        h.innerHTML = pf ? window.PlaceHazards.html(pf) : '';
        h.querySelectorAll('[data-big-event]').forEach(b => b.addEventListener('click', () => open(JSON.parse(b.dataset.bigEvent))));
    };
    const wirePulse = (host) => {
        host.querySelectorAll('[data-rw-day]').forEach(b => b.addEventListener('click', () => {
            if (!pulse || !window.RegionWatch) return;
            if (window.RegionWatch.shown() !== 'rain7') window.RegionWatch.show(pulse, 'rain7', true);
            window.RegionWatch.setDay(b.dataset.rwDay === 'all' ? null : +b.dataset.rwDay);
            renderPulse(); renderStatus();
        }));
        host.querySelectorAll('[data-rw]').forEach(b => b.addEventListener('click', () => {
            if (!pulse || !window.RegionWatch) return;
            window.RegionWatch.show(pulse, b.dataset.rw);
            renderPulse();
        }));
        host.querySelectorAll('[data-big-event]').forEach(b => b.addEventListener('click', () => open(JSON.parse(b.dataset.bigEvent))));
    };

    // Elsewhere right now: one line per country from the GDACS wire, so a quiet
    // week at home still leads somewhere.
    const elsewhereHtml = () => {
        const list = window.RegionWatch ? window.RegionWatch.elsewhere(3, pulse && pulse.region && pulse.region.country) : [];
        if (!list.length) return biggestEventStrip();
        return '<section class="u-else"><h3>Elsewhere right now</h3>' + list.map(x => {
            const sev = SEV[x.alert] || ['', '#5C677D'];
            return '<button type="button" class="u-else-r" data-big-event="' + esc(JSON.stringify(x.ev)) + '"><span class="u-badge" style="--c:' + sev[1] + '">' + esc(x.alert || '') + '</span><span><b>' + esc(x.country) + '</b><small>' + esc(x.line) + '</small></span><i>›</i></button>';
        }).join('') + '</section>';
    };

    // The biggest alert on the wire, offered from a local first screen so
    // nobody misses the world's event because they opened their own town.
    const biggestEvent = () => {
        const src = map && map.getSource('intel-gdacs-source');
        const feats = (src && src._data && src._data.features) || [];
        const rank = (p) => (p.alert_level === 'Red' ? 300 : p.alert_level === 'Orange' ? 200 : 0) + (Number(p.score) || 0) + (p.event_type === 'TC' ? 5 : 0);
        return feats.map(f => f.properties).filter(p => p && p.event_id && p.alert_level !== 'Green' && p.is_current !== false).sort((a, b) => rank(b) - rank(a))[0] || null;
    };
    const biggestEventStrip = () => {
        const b = biggestEvent();
        if (!b) return '';
        const ev = { type: b.event_type, id: b.event_id, episode: b.episode_id || undefined };
        const sev = SEV[b.alert_level] || ['', '#5C677D'];
        return '<button type="button" class="u-big" data-big-event="' + esc(JSON.stringify(ev)) + '"><span class="u-badge" style="--c:' + sev[1] + '">' + esc(b.alert_level || '') + '</span><span><b>Biggest event on the wire now</b><small>' + esc(b.headline || ((b.event_type === 'TC' ? 'Tropical cyclone ' : '') + (b.event_name || b.event_type) + (b.country ? ' · ' + b.country : ''))) + '</small></span><i>Understand it ›</i></button>';
    };

    // ---------- a place without an event: its record, its stories ----------

    const distKm = (a, b) => {
        const R = 6371, d2r = Math.PI / 180;
        const dLat = (b[1] - a[1]) * d2r, dLon = (b[0] - a[0]) * d2r;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * d2r) * Math.cos(b[1] * d2r) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    };
    const longDate = (t) => { const d = new Date(String(t).slice(0, 10) + 'T12:00:00Z'); return isNaN(d) ? String(t || '') : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); };
    const deg = (v) => (v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + ' °C';
    const panelOffset = () => (window.innerWidth > 1100 && !mapFirst() ? 220 : 0);

    // The reader's place, flown to from wherever the map is.
    const arrive = (p, how) => {
        openPlace(p);
        map.flyTo({ center: [p.lon, p.lat], zoom: 11, pitch: 0, bearing: 0, duration: 2400, essential: true, offset: [-panelOffset(), 0] });
        if (how) console.log('[Understand] opened local place from ' + how + ': ' + p.name);
    };

    const nowOpts = { flat: true, compact: true, note: 'Counted from the live layers within 50 km (alerts within 600 km). A quiet reading is not an all-clear: these feeds miss smoke without a fire, small floods and anything not yet reported.' };
    const refreshNow = () => {
        if (nowNode && ctxPlace && !record && window.Scenes && window.Scenes.renderNow) window.Scenes.renderNow(nowNode, [ctxPlace.lon, ctxPlace.lat], 50, nowOpts);
    };

    // The best weather record on hand: the all-year read, the quick read, or their state.
    const wxNow = () => !placeRec ? null : window.PlaceRecord && window.PlaceRecord.merge ? window.PlaceRecord.merge(placeRec.weather, placeRec.quick) : placeRec.weather;
    const loadRecord = () => {
        const ctx = context();
        if (!ctx || record || !window.PlaceRecord) return;
        const key = ctx.center.join(',');
        placeRec = { key, weather: null, quick: null, quakes: null, fires: null };
        const land = (k) => (v) => { if (!placeRec || placeRec.key !== key || record) return; placeRec[k] = v; if (step === 1) renderRecord(); else if (step === 3 && (k === 'weather' || k === 'fires')) renderExplain(); };
        // When the free archive asks to wait, the record loads by itself once it may.
        const weatherLand = land('weather');
        const readWeather = (tries) => window.PlaceRecord.weather(ctx.center).then((v) => {
            weatherLand(v);
            if (v.busy && tries < 4) setTimeout(() => { if (placeRec && placeRec.key === key && !record) readWeather(tries + 1); }, Math.max(5000, v.retryAt - Date.now() + 1500));
        });
        // the weeks around today in every year since 1940: what the week ahead is compared with
        const quickLand = land('quick');
        const readQuick = (tries) => window.PlaceRecord.quick ? window.PlaceRecord.quick(ctx.center).then((v) => {
            quickLand(v);
            if (v.busy && tries < 3) setTimeout(() => { if (placeRec && placeRec.key === key && !record) readQuick(tries + 1); }, Math.max(5000, v.retryAt - Date.now() + 1500));
        }) : null;
        readQuick(0);
        readWeather(0);
        window.PlaceRecord.quakes(ctx.center).then(land('quakes'));
        window.PlaceRecord.fires(ctx.center).then(land('fires'));
    };

    const recordInner = () => {
        const ctx = context();
        const pr = placeRec || {};
        const w = wxNow(), q = pr.quakes, f = pr.fires, st = stormsNear;
        const rows = [];
        const row = (ico, title, sub, status, btn, label) => rows.push('<div class="u-rec-row"><span class="sc-ico sc-ico-' + ico + ' u-rec-ico"></span><div><b>' + title + '</b><small>' + sub + ' · ' + statusChip(status) + '</small></div>' + (btn ? '<button type="button" class="u-btn-sm" data-rec="' + btn + '">' + (label || 'Show') + '</button>' : '') + '</div>');
        if (w && w.ok) {
            const r = w.rain;
            if (r && r.ratio != null) {
                const rank = r.ratio < 100
                    ? (r.drierYears === 0 ? '; no year in 1991–2020 was this dry over these dates' : '; ' + r.drierYears + ' of those ' + r.ofYears + ' years ' + (r.drierYears === 1 ? 'was' : 'were') + ' drier')
                    : (r.ofYears - r.drierYears === 0 ? '; no year in 1991–2020 was this wet over these dates' : '; ' + (r.ofYears - r.drierYears) + ' of those ' + r.ofYears + ' years ' + (r.ofYears - r.drierYears === 1 ? 'was' : 'were') + ' wetter');
                row(r.ratio < 85 ? 'dry' : 'rain', 'The last 90 days brought ' + r.ratio + '% of the usual rain', r.last90 + ' mm, against ' + r.normal90 + ' mm on average for the same dates in 1991–2020' + rank + '. To ' + esc(longDate(r.to)), 'Modelled', pulse ? 'rain7' : null, 'Rain this week');
            }
            if (w.hottest) row('heat', 'Hottest day since 1940: ' + deg(w.hottest.value), esc(longDate(w.hottest.date)), 'Modelled');
            if (w.hot) row('heat', 'Days of ' + w.hot.mark + ' °C or more: ' + w.hot.then + ' a year in 1961–1990, ' + w.hot.now + ' a year now',
                '"now" is ' + w.hot.from + '–' + w.hot.to + '; ' + w.hot.mark + ' °C is the warmest 5% of days here in 1961–1990', 'Modelled');
            if (w.wettest) row('rain', 'Wettest day since 1940: ' + Math.round(w.wettest.value) + ' mm of rain', esc(longDate(w.wettest.date)), 'Modelled');
            if (w.windiest) row('wind', 'Strongest gusts since 1940: ' + Math.round(w.windiest.value) + ' km/h', esc(longDate(w.windiest.date)), 'Modelled');
            if (w.coldest) row('air', 'Coldest since 1940: ' + deg(w.coldest.value), esc(longDate(w.coldest.date)), 'Modelled');
            // only the quick read so far: the records for this time of year
            const sea = w.season;
            if (!w.hottest && sea) {
                if (sea.hottest) row('heat', 'Warmest day for the time of year since 1940: ' + deg(sea.hottest.value), esc(longDate(sea.hottest.date)) + ' · days from ' + esc(sea.label), 'Modelled');
                if (sea.coldest) row('air', 'Coldest night for the time of year since 1940: ' + deg(sea.coldest.value), esc(longDate(sea.coldest.date)) + ' · nights from ' + esc(sea.label), 'Modelled');
                if (sea.week) row('rain', 'A usual week at this time of year: about ' + Math.round(sea.week[2]) + ' mm of rain', 'half of weeks from ' + esc(sea.label) + ' in 1991–2020 brought between ' + Math.round(sea.week[1]) + ' and ' + Math.round(sea.week[3]) + ' mm', 'Modelled');
            }
        }
        if (q && q.ok) {
            const t = q.top[0];
            if (t) row('quake', 'Strongest earthquake within 300 km since 1900: M' + Number(t.mag).toFixed(1),
                esc(longDate(t.time)) + ' · ' + esc(t.place) + (t.km != null ? ' · ' + t.km + ' km away' : '') + (q.count > 1 ? ' · ' + q.count + ' of M5.5 or more in all' : ''), 'Observed', 'quake');
            else row('quake', 'No earthquake of M5.5 or more within 300 km since 1900', 'USGS catalogue', 'Observed');
        }
        if (f && f.ok && f.applies) {
            const big = f.list[0];
            if (big) row('fire', f.list.length + ' wildfire' + (f.list.length === 1 ? '' : 's') + ' of 1,000 ha or more within 100 km since 2015',
                'the largest: the ' + big.year + ' fire ' + esc(big.fire || '') + ', ' + Math.round(big.hectares).toLocaleString('en-CA') + ' ha, ' + big.km + ' km away', 'Observed', 'fire');
            else row('fire', 'No wildfire of 1,000 ha or more within 100 km since 2015', 'BC Wildfire Service perimeters', 'Observed');
        }
        if (st && st.ok && st.storms.length) {
            const s0 = st.storms[0];
            const nm = s0.name === 'UNNAMED' || s0.name === 'NOT_NAMED' ? 'an unnamed storm' : s0.name.charAt(0) + s0.name.slice(1).toLowerCase();
            row('wind', st.storms.length + ' tropical cyclone track' + (st.storms.length === 1 ? '' : 's') + ' within 100 km since 1980', 'the latest: ' + esc(nm) + ' in ' + s0.season + ' · IBTrACS best tracks', 'Observed');
        }
        const waiting = [!w ? 'the weather record since 1940' : null, !q ? 'the earthquake catalogue' : null].filter(Boolean);
        const hrs = (t) => { const m = Math.max(1, Math.round((t - Date.now()) / 60000)); return m < 90 ? m + ' min' : Math.round(m / 60) + ' h'; };
        const cell = w && w.ok && w.cell;
        return '<h3>What ' + esc(ctx ? ctx.name : 'this place') + ' has lived through</h3>' +
            rows.join('') +
            (waiting.length ? '<div class="u-rec-wait"><span class="u-spin"></span>Reading ' + waiting.join(' and ') + '…</div>' : '') +
            (w && w.ok && w.fullWait ? '<div class="u-muted">The all-year records (hottest, wettest and windiest days since 1940) come in by themselves ' + (w.fullWait - Date.now() < 180000 ? 'in a minute or two.' : 'in about ' + hrs(w.fullWait) + ': the free weather archive allows four full reads a day from one connection, and each place is kept for a month after.') + '</div>' : '') +
            (w && w.ok && w.quick && !w.fullWait && !w.fullError && !(pr.weather) ? '<div class="u-rec-wait"><span class="u-spin"></span>Reading the all-year records since 1940…</div>' : '') +
            (w && !w.ok && w.busy ? '<div class="u-muted">The weather record since 1940 comes in by itself in about ' + hrs(w.retryAt) + ': the free weather archive allows only so many reads a day from one connection.</div>' : '') +
            (w && !w.ok && !w.busy ? '<div class="u-muted">The weather archive did not answer (' + esc(w.error) + '). Unavailable, not zero.</div>' : '') +
            (q && !q.ok ? '<div class="u-muted">The earthquake catalogue did not answer (' + esc(q.error) + ').</div>' : '') +
            (rows.length ? '<details class="u-rec-how"><summary>How these were read</summary><p>' +
                'Weather lines: the ERA5 reanalysis (ECMWF, Copernicus) through the Open-Meteo historical weather API' + (cell ? ', for the model cell at ' + cell.lat.toFixed(2) + '°, ' + cell.lon.toFixed(2) + '° (' + Math.round(cell.elevation) + ' m), daily values from ' + esc(longDate(w.first)) + ' to ' + esc(longDate(w.last)) : '') +
                '. A model cell is roughly 10 to 25 km across and smooths local extremes, so a thermometer in town may have read a few degrees differently. ' +
                'Earthquakes: the USGS ComCat catalogue, magnitude 5.5 or more within 300 km since 1900; older records are less complete. ' +
                'Storms: IBTrACS best tracks since 1980. Fires, in and near British Columbia: BC Wildfire Service perimeters of 1,000 ha or more since 2015.</p></details>' : '');
    };
    const renderRecord = () => {
        const host = el('u-record');
        if (!host || record) return;
        host.innerHTML = recordInner();
        wireRecord(host);
        renderPulse();
        renderYears();
    };

    let recMarker = null, firesShown = false;
    const clearRecordMarks = () => {
        if (recMarker) { recMarker.remove(); recMarker = null; }
        if (firesShown && window.Scenes && window.Scenes.showPastFires) { window.Scenes.showPastFires(false); firesShown = false; }
    };
    const fitWith = (b) => {
        const c = context(); if (!c) return;
        map.fitBounds([[Math.min(b[0], c.center[0]), Math.min(b[1], c.center[1])], [Math.max(b[2], c.center[0]), Math.max(b[3], c.center[1])]],
            { padding: { top: 140, bottom: 170, left: 110, right: (window.innerWidth > 1100 ? 440 : 0) + 50 }, maxZoom: 10, pitch: 0, duration: 1400 });
    };
    const wireRecord = (host) => {
        host.querySelectorAll('[data-rec]').forEach(b => b.addEventListener('click', async () => {
            const pr = placeRec || {};
            if (b.dataset.rec === 'rain7' && pulse && window.RegionWatch) { window.RegionWatch.show(pulse, 'rain7', true); renderPulse(); return; }
            if (b.dataset.rec === 'quake' && pr.quakes && pr.quakes.top && pr.quakes.top[0]) {
                const t = pr.quakes.top[0];
                if (recMarker) recMarker.remove();
                const m = document.createElement('div');
                m.className = 'u-rec-pin';
                m.innerHTML = '<b>M' + Number(t.mag).toFixed(1) + '</b><span>' + esc(String(t.time || '').slice(0, 4)) + '</span>';
                recMarker = new maplibregl.Marker({ element: m }).setLngLat([t.lon, t.lat]).addTo(map);
                fitWith([t.lon, t.lat, t.lon, t.lat]);
                renderStatus();
            }
            if (b.dataset.rec === 'fire' && pr.fires && pr.fires.list && pr.fires.list[0] && window.Scenes && window.Scenes.showPastFires) {
                await window.Scenes.showPastFires(true);
                firesShown = true;
                fitWith(pr.fires.list[0].bbox);
                renderStatus();
            }
        }));
    };

    const storiesNear = () => {
        const ctx = context();
        if (!ctx || !window.StoryPins || !window.StoryPins.onMap) return [];
        return ((window.StoryPins && window.StoryPins.places) || [])
            .map(p => ({ p, km: Math.round(distKm(ctx.center, [p.lon, p.lat])) })).filter(x => x.km <= 150).sort((a, b) => a.km - b.km).slice(0, 3);
    };
    const storyHere = () => { const s = storiesNear(); return s.length && s[0].km <= 25; };
    const storiesHtml = () => {
        const near = storiesNear();
        if (!near.length) return '';
        const away = (k) => k < 1 ? 'here' : k + ' km away';
        return '<section class="u-stories"><h3>Stories from around here</h3>' +
            near.map(x => '<button type="button" class="u-story" data-story="' + esc(x.p.id) + '"><small>' + esc(x.p.kicker || '') + ' · ' + away(x.km) + '</small><b>' + esc(x.p.name) + '</b><span>' + esc(x.p.dek || '') + '</span></button>').join('') +
            '</section>';
    };

    const lookHtml = () => {
        const ctx = context();
        if (!ctx) return '';
        const scenes = window.Scenes && window.Scenes.near ? window.Scenes.near(ctx.center, 60) : [];
        return '<section class="u-look"><h3>Look closer</h3><div class="u-look-grid">' +
            '<button type="button" class="u-look-b" data-look="then"><b>' + esc(ctx.name) + ' 20 years ago</b><span>Slide a real Landsat frame over today\'s</span></button>' +
            '<button type="button" class="u-look-b" data-look="ground"><b>Where water settles first</b><span>The low ground, from the Copernicus 30 m height grid</span></button>' +
            '<button type="button" class="u-look-b" data-look="wild"><b>Wildlife and habitat</b><span>Threatened species seen here, and protected land</span></button>' +
            scenes.map(s => '<button type="button" class="u-look-b" data-scene3d="' + esc(s.id) + '"><b>' + esc(s.name) + ' in 3D</b><span>' + esc(s.km < 1 ? 'Here' : s.km + ' km away') + ': ' + esc(s.dek) + '</span></button>').join('') +
            '</div></section>';
    };

    const localOfferStrip = () => '<button type="button" class="u-big u-local" data-local="1"><span class="u-badge" style="--c:#1C7ED6">Near you</span><span><b>' + esc(localOffer.name) + (localOffer.region ? ', ' + esc(localOffer.region) : '') + '</b><small>What your place has lived through, and what is happening there now</small></span><i>Open ›</i></button>';

    // ---------- Explain: the lenses ----------

    const loadStorms = async () => {
        const ctx = context();
        if (!ctx || !window.StormHistory) return;
        stormsNear = null;
        const key = ctx.center.join(',');
        const r = await window.StormHistory.near({ center: ctx.center, radiusKm: 100 });
        const now = context();
        if (!now || now.center.join(',') !== key) return;
        stormsNear = r;
        if (step === 1) { if (record) render(); else renderRecord(); }
    };

    const loadInfra = async () => {
        const ctx = context();
        if (!ctx || !window.OSMInfra || infra) return;
        infra = { pending: true };
        const key = ctx.center.join(',');
        const r = await window.OSMInfra.read({ center: ctx.center });
        const now = context();
        if (!now || now.center.join(',') !== key) return;
        infra = r;
        // drawn when asked (a card's or a layer's Show), not all at once: 150 labelled
        // dots on arrival buried the map
        if (step === 3) renderExplain();
    };

    const infraFound = () => {
        const ctx = context();
        if (!infra || infra.pending) return 'Reading OpenStreetMap for the area…';
        if (!infra.ok) return 'OpenStreetMap could not be reached (' + infra.error + '). No facility is listed rather than a guessed one.';
        const K = window.OSMInfra.KINDS;
        const parts = Object.entries(infra.facilities).filter(([, l]) => l.length).map(([k, l]) => l.length + ' ' + K[k].label.toLowerCase());
        let s = (infra.total ? parts.join(', ') : 'no facilities of these kinds') + ' mapped within about 13 km of ' + ctx.name + '; ' + infra.roads + ' main road segments and ' + infra.bridges + ' bridges mapped.';
        if (record && record.type === 'TC') {
            const z = record.geometry.zones;
            const in120 = z['120'] && window.OSMInfra.inside(infra, z['120'].geometry);
            if (in120) {
                const n = Object.values(in120).reduce((a, l) => a + l.length, 0);
                const hosp = (in120.hospital || []).filter(f => f.named).slice(0, 4).map(f => f.name);
                s += ' Inside the forecast 120 km/h area: ' + n + ' of them' + (hosp.length ? ', including ' + hosp.join(', ') : '') + '. "Inside" is a forecast intersection, not a failure.';
            }
        }
        return s;
    };

    const lidarLine = () => {
        const ctx = context();
        const src = ctx && window.EOCatalog.lidarAt ? window.EOCatalog.lidarAt(ctx.center[0], ctx.center[1]) : null;
        if (!src) return { text: 'No public lidar ground is published for this country; the 30 m Copernicus DEM is the fallback and is labelled as such.', src: null };
        return { text: 'Lidar ground exists here: ' + src.name + ' (' + src.detail + ', heights on ' + src.vertical + '), ' + src.how + '.', src };
    };

    // Relief for every place: national lidar where a country publishes it, else
    // the map's own hillshade from the global elevation tiles (SRTM and others,
    // about 30 m), so a town without lidar is not left on a flat map.
    const showRelief = () => {
        if (!map || map.getLayer('u-relief')) return;
        try {
            if (!map.getSource('u-relief-dem')) map.addSource('u-relief-dem', { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Elevation: Mapzen terrain tiles (SRTM, NED, ETOPO1 and others)' });
            const ls = map.getStyle().layers || [];
            let last = -1;
            ls.forEach((l, i) => { if (l.type === 'raster' && i > 1 && (!l.layout || l.layout.visibility !== 'none')) last = i; });
            const before = ls.slice(last + 1).find(l => l.type === 'symbol');
            map.addLayer({ id: 'u-relief', type: 'hillshade', source: 'u-relief-dem', paint: { 'hillshade-exaggeration': 0.55, 'hillshade-shadow-color': '#1E2A36', 'hillshade-highlight-color': '#FFFFFF', 'hillshade-accent-color': '#3D4A57' } }, before && before.id);
        } catch (e) { console.warn('[Understand] relief failed', e); }
    };
    const hideRelief = () => { if (map && map.getLayer('u-relief')) map.removeLayer('u-relief'); };

    const showLidar = async () => {
        const ctx = context();
        const src = ctx && window.EOCatalog.lidarAt(ctx.center[0], ctx.center[1]);
        if (!src) { showRelief(); return; }
        if (src.tiles) {
            window.EOLayers.show('event-lidar', { tiles: src.tiles, label: src.name + ' · ' + src.detail, attribution: src.attribution || src.name, where: 'hazards', maxzoom: 19, tileSize: 256 });
            toast(src.name + ' on the map · ' + src.detail + '. ' + statusPlain('Observed'));
            return;
        }
        if (src.iso === 'US') {
            const [lon, lat] = ctx.center;
            const scenes = await window.EOCatalog.lidarScenes([lon - 0.15, lat - 0.15, lon + 0.15, lat + 0.15]);
            if (!scenes.length) { toast('No 3DEP lidar tile is listed for this spot yet.'); return; }
            scenes.slice(0, 6).forEach((s, i) => window.EOLayers.show('event-lidar-' + i, { scene: s, product: 'dsm', opacity: 0.85, where: 'hazards', label: 'USGS 3DEP lidar surface, ' + (s.surveyed ? s.surveyed.join(' to ') : s.date) }));
            toast('USGS 3DEP lidar surface model, 2 m, survey ' + (scenes[0].surveyed ? scenes[0].surveyed.join(' to ') : scenes[0].date) + '.');
        }
    };
    const statusPlain = (s) => s;

    // ---------- Explain: six lenses, drawn on entry ----------

    let wild = null, country = null, terrainQuick = null, terrainNone = false, explainKey = null;
    let change = null;         // PlaceChange reads for step 3: { key, green, heat, lc, rain }
    let heatShown = false;

    const bearingWord = (dx, dy) => {
        const a = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
        return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(a / 45) % 8];
    };
    // Plain facts from the 30 m grid: range, low share, where the low ground is.
    const terrainWords = (g) => {
        if (!g || !g.data || !g.w) return null;
        let n = 0, lt3 = 0, lt10 = 0, min = Infinity, max = -Infinity, sum = 0, minI = -1;
        for (let i = 0; i < g.data.length; i++) { const v = g.data[i]; if (isNaN(v) || v <= -100) continue; n++; sum += v; if (v < 3) lt3++; if (v < 10) lt10++; if (v < min) { min = v; minI = i; } if (v > max) max = v; }
        if (!n) return null;
        const latMid = (g.bbox[1] + g.bbox[3]) / 2;
        const cellKmX = (g.bbox[2] - g.bbox[0]) * 111 * Math.cos(latMid * Math.PI / 180) / g.w, cellKmY = (g.bbox[3] - g.bbox[1]) * 111 / g.h;
        const cx = g.w / 2, cy = g.h / 2, mx = minI % g.w, my = Math.floor(minI / g.w);
        const dist = Math.sqrt(((mx - cx) * cellKmX) ** 2 + ((my - cy) * cellKmY) ** 2);
        return { min: Math.round(min), max: Math.round(max), mean: Math.round(sum / n), pctLt3: Math.round(100 * lt3 / n), pctLt10: Math.round(100 * lt10 / n),
            lowDir: bearingWord(mx - cx, cy - my), lowKm: Math.round(dist), km: Math.round(g.w * cellKmX) };
    };

    const explainEnter = () => {
        const ctx = context();
        if (!ctx || !map) return;
        const key = ctx.center.join(',');
        if (explainKey !== key) { wild = null; country = null; terrainQuick = null; explainKey = key; }
        if (!storyKey) map.easeTo({ center: ctx.center, zoom: Math.max(map.getZoom(), 10.6), pitch: 0, bearing: 0, duration: 900 });
        // 1. the ground, at once: height classes from the Copernicus 30 m grid
        if ((!terrainQuick || !map.getLayer('tl-quick')) && window.TerrainLens && window.TerrainLens.quickGrid) {
            window.TerrainLens.quickGrid(ctx).then((g) => { const c = context(); if (c && c.center.join(',') === key && (g || !terrainQuick)) { terrainQuick = g || null; terrainNone = !g; liftGrid(); renderStatus(); if (step === 3) renderExplain(); } });
        }
        // 2. lidar hillshade wherever a country publishes one
        const lid = window.EOCatalog && window.EOCatalog.lidarAt ? window.EOCatalog.lidarAt(ctx.center[0], ctx.center[1]) : null;
        if (lid && lid.tiles) showLidar(); else showRelief();
        // 3. facilities, wildlife and the country's pressures, drawn as each arrives
        loadInfra();
        loadWild(key);
        loadCountry(key);
        // 4. how the ground changed and where it heats up (Landsat, PlaceChange)
        loadChange(key);
    };

    const loadChange = (key) => {
        if (!window.PlaceChange || (change && change.key === key)) return;
        const ctx = context();
        change = { key, green: null, heat: null, lc: null, rain: null };
        const live = () => change && change.key === key;
        const put = (k) => (v) => { if (!live()) return; change[k] = v; if (step === 3) renderExplain(); else renderHints(); };
        const fail = (k) => (e) => { if (!live()) return; change[k] = { ok: false, error: e.message }; if (step === 3) renderExplain(); else renderHints(); };
        window.PlaceChange.greenSeries(ctx.center).then(put('green'), fail('green'));
        window.PlaceChange.heatTrees(ctx.center).then(put('heat'), fail('heat'));
        window.PlaceChange.landCover(ctx.center).then(put('lc'), fail('lc'));
        if (window.PlaceRecord) window.PlaceRecord.weather(ctx.center).then(put('rain'), fail('rain'));
    };

    // Ground temperature from the Landsat pass behind the heat card, under the labels.
    const showHeat = (on) => {
        const ht = change && change.heat && change.heat.ok ? change.heat : null;
        if (on && ht && window.EOLayers) {
            window.EOLayers.show('event-heat', { tiles: [ht.tiles], maxzoom: 14, opacity: 0.78, where: 'hazards', label: 'Ground temperature, ' + ht.date, attribution: 'Landsat surface temperature · USGS via Microsoft Planetary Computer' });
            heatShown = true;
            keyChoice = true;
            const c = context();
            if (c) map.easeTo({ center: c.center, zoom: Math.min(13, Math.max(map.getZoom(), 11.6)), duration: 900 });
        } else {
            if (window.EOLayers) window.EOLayers.hide('event-heat');
            heatShown = false;
        }
        renderStatus();
    };

    // Rain over the compared months of season-year y, or null if a month is missing.
    // In the tropics the clear season is usually the dry one, so the rain that
    // matters is the twelve months up to its end.
    const seasonRain = (rbm, sea, y) => {
        if (!sea.months) { const a = rbm[y]; return a && a.every(v => v != null) ? a.reduce((t, v) => t + v, 0) : null; }
        if (sea.tropics) {
            let t = 0;
            for (let k = 0; k < 12; k++) {
                let m = sea.months[sea.months.length - 1] - k, yy = y;
                while (m < 1) { m += 12; yy--; }
                const v = rbm[yy] && rbm[yy][m - 1];
                if (v == null) return null;
                t += v;
            }
            return t;
        }
        let t = 0;
        for (const m of sea.months) {
            const yy = sea.months[0] > sea.months[sea.months.length - 1] && m >= sea.months[0] ? y - 1 : y;
            const v = rbm[yy] && rbm[yy][m - 1];
            if (v == null) return null;
            t += v;
        }
        return t;
    };
    const pearson = (xs, ys) => {
        const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
        let sxy = 0, sxx = 0, syy = 0;
        for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
        return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
    };
    // Each year a dot: rain over the season across, green ground up; the driest and wettest five marked.
    const scatterSvg = (pts, dry, wet, wordS) => {
        const W = 300, H = 132, l = 34, r = 8, t = 10, b = 30;
        const xs = pts.map(p => p.mm), ys = pts.map(p => p.g);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.floor(Math.min(...ys) / 5) * 5, y1 = Math.ceil(Math.max(...ys) / 5) * 5;
        const X = (v) => l + (v - x0) / ((x1 - x0) || 1) * (W - l - r), Y = (v) => t + (1 - (v - y0) / ((y1 - y0) || 1)) * (H - t - b);
        const isD = new Set(dry.map(p => p.y)), isW = new Set(wet.map(p => p.y));
        let svg = '<svg class="u-scatter" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Green ground against rain, one dot per ' + wordS + '">';
        svg += '<line x1="' + l + '" x2="' + (W - r) + '" y1="' + (H - b) + '" y2="' + (H - b) + '" class="us-ax"/><line x1="' + l + '" x2="' + l + '" y1="' + t + '" y2="' + (H - b) + '" class="us-ax"/>';
        svg += '<text x="' + (l - 4) + '" y="' + (Y(y1) + 4) + '" class="us-yl">' + y1 + '%</text><text x="' + (l - 4) + '" y="' + (Y(y0) + 1) + '" class="us-yl">' + y0 + '%</text>';
        svg += '<text x="' + l + '" y="' + (H - 12) + '" class="us-xl" text-anchor="start">' + Math.round(x0) + ' mm</text><text x="' + (W - r) + '" y="' + (H - 12) + '" class="us-xl" text-anchor="end">' + Math.round(x1) + ' mm</text>';
        svg += '<text x="' + ((l + W - r) / 2) + '" y="' + (H - 2) + '" class="us-xl">rain over the ' + wordS + ' →</text>';
        pts.forEach(p => { svg += '<circle cx="' + X(p.mm) + '" cy="' + Y(p.g) + '" r="4" class="us-d' + (isD.has(p.y) ? ' dry' : isW.has(p.y) ? ' wet' : '') + '"><title>' + p.y + ': ' + Math.round(p.mm) + ' mm, ' + p.g + '% green</title></circle>'; });
        return svg + '</svg><div class="u-scatter-key"><span><i class="dry"></i>5 driest</span><span><i class="wet"></i>5 wettest</span><span><i></i>other years</span></div>';
    };

    const drawWild = () => {
        if (step !== 3 || !wild || wild.pending || !window.WildlifeLens) return;
        window.WildlifeLens.draw(wild, infra && infra.ok ? infra.protected : []);
    };
    const loadWild = async (key) => {
        // a read whose Red List part failed is asked again when the lens is opened again
        const partial = wild && !wild.pending && wild.gbif && (wild.gbif.ok === false || wild.gbif.threatenedOk === false);
        if ((wild && !partial) || !window.WildlifeLens) return;
        wild = { pending: true };
        const r = await window.WildlifeLens.read({ center: context().center });
        const c = context();
        if (!c || c.center.join(',') !== key) return;
        wild = r;
        if (step === 3) renderExplain();
    };
    const loadCountry = async (key) => {
        if (country || !window.CountryLens) return;
        country = { pending: true };
        const r = await window.CountryLens.read({ center: context().center });
        const c = context();
        if (!c || c.center.join(',') !== key) return;
        country = r;
        if (step === 3) renderExplain();
    };

    const num = (n) => Number(n || 0).toLocaleString('en-GB');

    const terrainFound = (ctx, lidar) => {
        const t = terrainWords(terrainQuick);
        if (!t) return { html: 'Reading the Copernicus 30 m grid for the window around ' + esc(ctx.name) + '… ' + esc(lidar.text), status: 'Observed' };
        let s = 'Within about ' + t.km + ' km of <b>' + esc(ctx.name) + '</b> the ground runs from <b>' + t.min + ' m</b> to <b>' + t.max + ' m</b> above sea level (average ' + t.mean + ' m). ';
        if (t.pctLt10 > 0) s += '<b>' + t.pctLt10 + '%</b> of it lies under 10 m and <b>' + t.pctLt3 + '%</b> under 3 m: the ground where surge and river floods pool first. ';
        else s += 'None of it is under 10 m, so storm surge cannot reach it; water here follows the valleys and the drains. ';
        s += 'The lowest ground is ' + (t.lowKm >= 1 ? 'about ' + t.lowKm + ' km to the ' + t.lowDir : 'at the centre') + '. The height classes are on the map now (blue is lowest). ' + esc(lidar.text);
        return { html: s, status: 'Observed' };
    };

    const wildFound = (ctx) => {
        if (!wild || wild.pending) return { html: 'Reading GBIF species records, OpenStreetMap protected land and ESA WorldCover habitat for ' + esc(ctx.name) + '…', status: 'Observed' };
        const parts = [];
        const g = wild.gbif;
        if (g && g.ok) {
            const top = g.classes.slice(0, 3).map(c => esc(c.word) + ' (' + num(c.count) + ')').join(', ');
            parts.push('<p><b>' + num(g.total) + '</b> species records since ' + g.since + ' within about ' + g.radiusKm + ' km' + (top ? ', mostly ' + top : '') + '. ' + statusChip('Observed · records') + '</p>');
            if (g.threatened.length) {
                parts.push('<p>' + (g.threatenedRecords != null ? '<b>' + num(g.threatenedRecords) + '</b> of them are sightings of ' : 'Among them are sightings of ') + '<b>' + (g.threatenedFloor ? 'at least ' : '') + g.threatened.length + '</b> species on the IUCN Red List' + (g.threatenedFloor ? ' (the species tally did not answer, so the counts below come from the first 300 sightings and are a minimum)' : '') + ':</p><ul class="u-sp">' +
                    g.threatened.slice(0, 8).map(t => '<li><b>' + esc(t.vernacular || t.sci) + '</b>' + (t.vernacular ? ' <em>' + esc(t.sci) + '</em>' : '') + (t.code ? ' <i class="u-iucn u-iucn-' + esc(t.code) + '">' + esc(t.category || t.code) + '</i>' : '') + ' · ' + num(t.count) + ' record' + (t.count === 1 ? '' : 's') +
                        (window.SpeciesView ? ' <button type="button" class="u-sp-go" data-species="' + esc(t.key) + '">Where it travels ›</button>' : '') + '</li>').join('') + '</ul>' +
                    '<p class="u-muted">The Red List status is the species\' worldwide one: an animal or garden plant introduced here keeps the status of its home range.' + (window.SpeciesView ? ' Where it travels: every record of the species, month by month, across its whole range, and when it is seen here.' : '') + '</p>');
            } else if (g.threatenedOk === false) parts.push('<p><b>The Red List part of GBIF did not answer</b> (' + esc((g.missing || []).join(' and ')) + '), so threatened species are not listed. This is a failed read, not an empty record. Open another lens and come back to try again.</p>');
            else parts.push('<p>No sighting of a Red List species is recorded here since ' + g.since + '. Absence of a record is not absence of the animal.</p>');
        } else parts.push('<p>GBIF could not be read' + (g && g.error ? ' (' + esc(g.error) + ')' : '') + '. No species is listed rather than a guessed one.</p>');
        if (infra && infra.ok) {
            const pl = infra.protected || [];
            if (pl.length) {
                let inside = null;
                if (record && record.type === 'TC' && record.geometry.zones['120']) inside = pl.filter(p => window.EventRecord.polyContains(record.geometry.zones['120'].geometry, p.lon, p.lat)).length;
                parts.push('<p><b>' + pl.length + '</b> protected area' + (pl.length === 1 ? '' : 's') + ' mapped within about 13 km: ' + pl.slice(0, 5).map(p => esc(p.name || 'unnamed ' + p.kind)).join(', ') + (pl.length > 5 ? ' and ' + (pl.length - 5) + ' more' : '') + '.' +
                    (inside != null ? ' <b>' + inside + '</b> of them lie inside the forecast 120 km/h area: exposed habitat, not damage.' : '') + ' ' + statusChip('Mapped') + '</p>');
            } else parts.push('<p>No protected area is mapped in OpenStreetMap within about 13 km. Unmapped is not unprotected.</p>');
        } else parts.push('<p class="u-muted">Protected land: reading OpenStreetMap…</p>');
        const c = wild.cover;
        if (c && c.ok) {
            parts.push('<p>Habitat in the ' + c.windowKm + ' km window (' + esc(c.product) + '):</p><div class="u-cover">' + c.classes.map(k => '<i style="width:' + k.pct + '%;background:' + k.color + '" title="' + esc(k.name) + ' ' + k.pct + '%"></i>').join('') + '</div>' +
                '<div class="u-cover-key">' + c.classes.slice(0, 5).map(k => '<span><b style="background:' + k.color + '"></b>' + esc(k.name) + ' ' + k.pct + '% · ' + k.km2 + ' km²</span>').join('') + '</div>');
        } else parts.push('<p class="u-muted">Habitat classes: ' + (c && c.error ? 'not read (' + esc(c.error) + ')' : 'not read') + '.</p>');
        return { html: parts.join(''), status: null };
    };

    const countryFound = (ctx) => {
        if (!country || country.pending) return { html: 'Reading the rainfall record, the fire layer and the storm archive for ' + esc(ctx.name) + '…', status: 'Modelled' };
        const parts = [];
        const r = country.rain;
        if (r && r.ok && r.normal90 != null) {
            const word = r.ratio < 50 ? 'far drier than normal' : r.ratio < 80 ? 'drier than normal' : r.ratio <= 120 ? 'about normal' : r.ratio <= 160 ? 'wetter than normal' : 'far wetter than normal';
            parts.push('<p>Rain in the ' + r.days + ' days to ' + esc(r.to) + ': <b>' + r.last90 + ' mm</b> against a normal of <b>' + r.normal90 + ' mm</b> for these dates, <b>' + word + '</b> (' + r.ratio + '%). ' +
                (r.drierYears != null ? (r.drierYears === 0 ? 'None of the ' + r.ofYears + ' normal years was drier.' : r.drierYears === r.ofYears ? 'Every one of the ' + r.ofYears + ' normal years was drier.' : r.drierYears + ' of the ' + r.ofYears + ' normal years were drier than this.') : '') + ' ' + statusChip('Modelled · reanalysis') + '</p>');
        } else parts.push('<p>Rainfall could not be read' + (r && r.error ? ' (' + esc(r.error) + ')' : '') + '.</p>');
        const f = country.fires;
        if (f) parts.push('<p>' + (f.loaded ? (f.count ? '<b>' + num(f.count) + '</b> fire hot spot' + (f.count === 1 ? '' : 's') + ' within 100 km in ' + f.windowText + ', nearest ' + f.nearestKm + ' km away, strongest ' + f.strongestMW + ' MW.' : 'No fire hot spot within 100 km in ' + f.windowText + '.') : 'The fire layer has not loaded yet.') + ' ' + statusChip('Observed · satellite') + '</p>');
        const st = country.storms;
        if (st && st.ok) {
            const latest = st.storms[0];
            parts.push('<p>' + (st.storms.length ? '<b>' + st.storms.length + '</b> tropical cyclone track' + (st.storms.length === 1 ? '' : 's') + ' within 100 km since 1980' + (latest ? ', the latest ' + esc(latest.name === 'NOT_NAMED' || latest.name === 'UNNAMED' ? 'an unnamed storm' : latest.name.charAt(0) + latest.name.slice(1).toLowerCase()) + ' in ' + esc(latest.season) : '') + '.' : 'No tropical cyclone track within 100 km since 1980.') + ' ' + statusChip('Observed · best track') + '</p>');
        }
        parts.push('<p class="u-muted">Published projections for this spot (scenarios, never mixed with the observed record):</p><div id="u-climate" class="u-now"></div>');
        return { html: parts.join(''), status: null };
    };

    // ---------- relationships: where two layers meet on this ground ----------
    // Each card is an overlay of two measured or mapped layers, computed here
    // and shown only when the data shows it, so another place gives another list.

    const FAC_LABEL = { hospital: 'hospital', clinic: 'clinic or health post', school: 'school', fire: 'fire station', police: 'police station', power: 'power plant or substation', water: 'water works', shelter: 'shelter' };
    const lowGround = () => {
        const t = terrainWords(terrainQuick);
        if (!t) return null;
        const relative = t.min > 100;
        const cut = relative ? t.min + 0.2 * (t.max - t.min) : 10;
        const b = terrainQuick.bbox;
        return { t, relative, cut,
            label: relative ? 'the lowest fifth of the ground here (below ' + Math.round(cut) + ' m)' : 'ground under 10 m',
            H: (lon, lat) => window.TerrainLens.heightAt(terrainQuick, lon, lat),
            inGrid: (lon, lat) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3] };
    };
    const isLow = (lg, lon, lat) => { const h = lg.H(lon, lat); return isFinite(h) && h > -100 && h < lg.cut; };
    const namesOf = (arr, n = 4) => Array.from(new Set(arr.filter(x => x.named !== false && x.name && x.name !== '(unnamed)').map(x => x.name))).slice(0, n).map(esc).join(', ');
    const facPoint = (f) => ({ lon: f.lon, lat: f.lat, label: f.named ? f.name : (FAC_LABEL[f.kind] || f.kind) });

    const computeRelations = () => {
        const out = [];
        const ctx = context();
        const lg = terrainQuick && window.TerrainLens && window.TerrainLens.heightAt ? lowGround() : null;
        const facilities = infra && infra.ok ? Object.values(infra.facilities).flat() : [];
        const thr = wild && wild.gbif && wild.gbif.ok ? (wild.gbif.points || []) : [];
        const prot = infra && infra.ok ? (infra.protected || []) : [];
        const z120 = record && record.type === 'TC' && record.geometry.zones && record.geometry.zones['120'];
        // facilities on the lowest ground
        if (lg && facilities.length) {
            const inside = facilities.filter(f => lg.inGrid(f.lon, f.lat));
            const low = inside.filter(f => isLow(lg, f.lon, f.lat));
            if (inside.length && low.length) {
                const crit = low.filter(f => /hospital|clinic|shelter|fire|water|power/.test(f.kind));
                out.push({ key: 'low-fac', score: 40 + Math.min(40, 100 * low.length / inside.length) + (crit.length ? 15 : 0),
                    title: 'Facilities on the lowest ground',
                    html: '<b>' + low.length + ' of the ' + inside.length + '</b> facilities mapped in this window stand on ' + lg.label +
                        (crit.length ? ', among them ' + crit.length + ' hospital, clinic, shelter, fire, water or power site' + (crit.length === 1 ? '' : 's') + (namesOf(crit) ? ' (' + namesOf(crit) + ')' : '') : '') +
                        '. That is the ground where water collects first.',
                    status: 'Inferred', method: 'OpenStreetMap facility points sampled on the Copernicus 30 m elevation grid.', points: low.map(facPoint) });
            }
        }
        // this quarter's rain on this ground, or against the fires
        const r = country && country.rain && country.rain.ok ? country.rain : null;
        if (r && r.normal90 != null) {
            const head = 'Rain in the last 90 days was <b>' + r.ratio + '% of normal</b> (' + r.last90 + ' mm against ' + r.normal90 + ' mm for these dates)';
            if (r.ratio >= 130 && lg) {
                out.push({ key: 'rain-ground', score: 30 + Math.min(40, (r.ratio - 100) / 5), title: 'A wet quarter on this ground',
                    html: head + '. ' + (lg.relative
                        ? 'The ground falls ' + (lg.t.max - lg.t.min) + ' m across the window, so runoff gathers in the lowest ground, about ' + lg.t.lowKm + ' km to the ' + lg.t.lowDir + ' of ' + esc(ctx.name) + '.'
                        : lg.t.pctLt10 + '% of the window lies under 10 m, where wet ground drains slowly.'),
                    status: 'Inferred', method: 'ERA5 rainfall anomaly (Open-Meteo) read against the Copernicus 30 m grid.', points: [] });
            } else if (r.ratio <= 70) {
                const f = country.fires;
                out.push({ key: 'dry-fire', score: 30 + Math.min(40, (100 - r.ratio) / 2) + (f && f.count ? Math.min(20, f.count / 5) : 0),
                    title: 'A dry quarter' + (f && f.count ? ' and fires nearby' : ''),
                    html: head + (f && f.count ? ', and satellites saw <b>' + f.count + ' fire hot spot' + (f.count === 1 ? '' : 's') + '</b> within 100 km in ' + f.windowText + ', the nearest ' + f.nearestKm + ' km away.' : '. Satellites saw no fire hot spot within 100 km in ' + (f ? f.windowText : 'the loaded window') + '.') + ' Dry fuel is what lets a fire spread.',
                    status: 'Inferred', method: 'ERA5 rainfall anomaly (Open-Meteo) beside NASA FIRMS detections.', points: [] });
            }
        }
        // the storm's 120 km/h area over facilities
        if (z120 && facilities.length) {
            const inz = facilities.filter(f => window.EventRecord.polyContains(z120.geometry, f.lon, f.lat));
            if (inz.length) {
                const hosp = inz.filter(f => f.kind === 'hospital' || f.kind === 'clinic');
                out.push({ key: 'storm-fac', score: 70 + Math.min(25, inz.length / 4), title: 'Facilities inside the 120 km/h area',
                    html: '<b>' + inz.length + '</b> mapped facilities lie inside the forecast 120 km/h wind area' + (hosp.length ? ', ' + hosp.length + ' of them hospitals or clinics' + (namesOf(hosp) ? ' (' + namesOf(hosp) + ')' : '') : '') + '. Inside is a forecast overlap, not damage.',
                    status: 'Modelled', method: 'OpenStreetMap facilities intersected with the GDACS wind swath.', points: inz.map(facPoint) });
            }
        }
        // the storm's 120 km/h area over habitat
        if (z120 && (thr.length || prot.length)) {
            const tz = thr.filter(p => window.EventRecord.polyContains(z120.geometry, p.lon, p.lat));
            const pz = prot.filter(p => window.EventRecord.polyContains(z120.geometry, p.lon, p.lat));
            if (tz.length || pz.length) out.push({ key: 'storm-wild', score: 55 + Math.min(20, tz.length), title: 'Habitat inside the 120 km/h area',
                html: (tz.length ? '<b>' + tz.length + '</b> sighting' + (tz.length === 1 ? '' : 's') + ' of threatened or near-threatened species' + (pz.length ? ' and ' : '') : '') + (pz.length ? '<b>' + pz.length + '</b> protected area' + (pz.length === 1 ? '' : 's') : '') + ' lie inside the forecast 120 km/h wind area. Exposed habitat, not harm.',
                status: 'Modelled', method: 'GBIF sightings and OpenStreetMap protected areas intersected with the GDACS wind swath.',
                points: tz.map(p => ({ lon: p.lon, lat: p.lat, label: p.species })).concat(pz.map(p => ({ lon: p.lon, lat: p.lat, label: p.name || p.kind }))) });
        }
        // threatened wildlife on the lowest ground
        if (lg && thr.length) {
            const inside = thr.filter(p => lg.inGrid(p.lon, p.lat));
            const low = inside.filter(p => isLow(lg, p.lon, p.lat));
            if (low.length) {
                const species = Array.from(new Set(low.map(p => p.species).filter(Boolean)));
                out.push({ key: 'wild-low', score: 25 + Math.min(30, low.length * 2), title: 'Threatened species on the lowest ground',
                    html: '<b>' + low.length + ' of ' + inside.length + '</b> sightings of threatened or near-threatened species in this window were on ' + lg.label + (species.length ? ': ' + species.slice(0, 4).map(x => '<em>' + esc(x) + '</em>').join(', ') : '') + '. That ground is where water stands first after heavy rain.',
                    status: 'Inferred', method: 'GBIF sightings since ' + (wild.gbif.since || 2016) + ' sampled on the Copernicus 30 m grid.', points: low.map(p => ({ lon: p.lon, lat: p.lat, label: p.species })) });
            }
        }
        // places on the lowest ground
        if (lg && window.Gazetteer && window.Gazetteer.within) {
            const towns = window.Gazetteer.within(terrainQuick.bbox).filter(t => isLow(lg, t.lon, t.lat));
            if (towns.length) out.push({ key: 'towns-low', score: 35 + towns.length * 3, title: 'Places on the lowest ground',
                html: towns.slice(0, 6).map(t => '<b>' + esc(t.name) + '</b>').join(', ') + (towns.length > 6 ? ' and ' + (towns.length - 6) + ' more' : '') + (towns.length === 1 ? ' sits' : ' sit') + ' on ' + lg.label + '.',
                status: 'Inferred', method: 'GeoNames places sampled on the Copernicus 30 m grid.', points: towns.map(t => ({ lon: t.lon, lat: t.lat, label: t.name })) });
        }
        // this event against the record
        const st = country && country.storms && country.storms.ok ? country.storms : null;
        if (st && st.storms.length) {
            const latest = st.storms[0];
            const nm = (x) => x.name === 'NOT_NAMED' || x.name === 'UNNAMED' ? 'an unnamed storm' : x.name.charAt(0) + x.name.slice(1).toLowerCase();
            out.push({ key: 'storm-history', score: (record && record.type === 'TC' ? 45 : 20) + Math.min(20, st.storms.length * 2), title: 'Storms that came this way before',
                html: '<b>' + st.storms.length + '</b> tropical cyclone track' + (st.storms.length === 1 ? '' : 's') + ' passed within ' + st.radiusKm + ' km since 1980; the most recent was ' + esc(nm(latest)) + ' in ' + esc(latest.season) + ', ' + latest.closestKm + ' km away.' + (record && record.type === 'TC' ? ' ' + esc(record.name) + ' adds to that record.' : ''),
                status: 'Observed', method: 'IBTrACS best tracks since 1980, closest 6-hourly fix.', points: [] });
        }
        // where the ground heats up: hard ground against dense plants, one clear summer pass
        const wx0 = wxNow();
        const wx = wx0 && wx0.ok ? wx0 : (change && change.rain && change.rain.ok ? change.rain : null);
        const ht = change && change.heat && change.heat.ok ? change.heat : null;
        if (ht && ht.diff != null && ht.diff >= 2) {
            const hot = wx && wx.hottest ? ' The hottest day here since 1940 was <b>' + deg(wx.hottest.value) + '</b> on ' + esc(longDate(wx.hottest.date)) + '.' : '';
            out.push({ key: 'heat-trees', score: 45 + Math.min(35, ht.diff * 2.5) + (hot ? 8 : 0), title: 'Where the ground heats up', hint: 'Hard ground ' + ht.diff + ' °C hotter than green',
                html: 'On ' + esc(longDate(ht.date)) + ', ground with no plants on it (roofs, roads, bare soil) was <b>' + ht.diff + ' °C hotter</b> at the surface than ground under dense plants: <b>' + ht.bareC + ' °C</b> against <b>' + ht.greenC + ' °C</b>, in the ' + ht.window.km + ' km square.' + hot,
                status: 'Observed', method: ht.method, points: [], layer: 'heat' });
        }
        // weather and its effects here: each link tested year by year (weather-links.js)
        const gs = change && change.green && change.green.ok && !change.green.partial ? change.green : null;
        if (window.WeatherLinks && wx0 && wx0.ok && wx0.rainByMonth) {
            const links = window.WeatherLinks.compute({ weather: wx0, green: gs, river: pulse && pulse.riverHist, fires: placeRec && placeRec.fires, center: context().center });
            links.forEach((x, i) => out.push({ key: x.key, score: x.score, title: x.title, hint: x.title + ': ' + window.WeatherLinks.VERDICT[x.verdict].chip.toLowerCase(), link: true,
                html: x.html + '<span class="wl-why">' + x.why + '</span>' + (x.caveat ? '<span class="wl-why">' + x.caveat + '</span>' : '') +
                    (i === 0 ? '<details class="wl-how"><summary>When is a link called a cause?</summary><p>' + window.WeatherLinks.HOW + '</p></details>' : ''),
                chart: x.chart, status: 'Inferred', method: x.method, points: [] }));
        }
        // built-up ground, first and last yearly land-cover map
        const lcv = change && change.lc && change.lc.ok ? change.lc : null;
        if (lcv) {
            const bu = lcv.rows.find(r => r.cls === 7), tr = lcv.rows.find(r => r.cls === 2);
            if (bu && bu.d >= 0.3) out.push({ key: 'built', score: 30 + Math.min(30, bu.d * 8), title: 'More built-up ground',
                html: 'Built-up ground in the ' + lcv.window.km + ' km square grew from <b>' + bu.a + '</b> to <b>' + bu.b + ' km²</b> between ' + lcv.from + ' and ' + lcv.to + (tr && tr.d <= -0.2 ? ', while trees went from ' + tr.a + ' to ' + tr.b + ' km²' : '') + '. Roofs and paving shed rain faster than soil and hold the day\'s heat.',
                status: 'Modelled', method: lcv.source + '. ' + lcv.caveat, points: [] });
        }
        return out.sort((a, b) => b.score - a.score);
    };
    const relationsPending = () => [!terrainQuick && !terrainNone && 'the elevation grid', (!infra || infra.pending) && 'OpenStreetMap', (!wild || wild.pending) && 'the species records', (!country || country.pending) && 'the rainfall record',
        (!change || !change.green || !change.heat) && 'the Landsat record'].filter(Boolean);

    let relShown = null;
    const clearRelation = () => {
        if (!map) return;
        ['u-rel-label', 'u-rel'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        if (map.getSource('u-rel')) map.removeSource('u-rel');
        const was = relShown;
        relShown = null;
        if (was) renderStatus();
    };
    const drawRelation = (rel, noMove) => {
        clearRelation();
        if (!map || !rel || !rel.points.length) return;
        map.addSource('u-rel', { type: 'geojson', data: { type: 'FeatureCollection', features: rel.points.map(p => ({ type: 'Feature', properties: { label: p.label || '' }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) } });
        map.addLayer({ id: 'u-rel', type: 'circle', source: 'u-rel', paint: { 'circle-radius': 9, 'circle-color': 'rgba(112,72,232,0.14)', 'circle-stroke-color': '#7048E8', 'circle-stroke-width': 2.5 } });
        map.addLayer({ id: 'u-rel-label', type: 'symbol', source: 'u-rel', minzoom: 10, layout: { 'text-field': ['get', 'label'], 'text-size': 11, 'text-offset': [0, 1.3], 'text-anchor': 'top', 'text-font': ['Noto Sans Bold'], 'text-optional': true }, paint: { 'text-color': '#5F3DC4', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } });
        relShown = rel.key;
        renderStatus();
        const lons = rel.points.map(p => p.lon), lats = rel.points.map(p => p.lat);
        if (noMove) return;
        if (rel.points.length > 1) map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { top: 140, bottom: 170, left: 80, right: window.innerWidth > 1100 ? 480 : 40 }, maxZoom: 14, pitch: 0, duration: 900 });
        else map.easeTo({ center: [lons[0], lats[0]], zoom: Math.max(map.getZoom(), 13), duration: 900 });
    };


    // ---------- Why here on the map: the card being read is the map being shown ----------
    //
    // Step 3 opens on its strongest card already drawn; tapping a card, or scrolling
    // the panel to it, redraws the map for that card, and the caption on the map
    // says what is drawn and what each colour means. Only what the card's own data
    // holds is drawn.

    let storyKey = null, storyDismissed = false, storyRels = [], storyMore = false, storyInputAt = 0;
    const storyDrawn = { heat: false, wild: false, cover: false, fires: false };
    const STORY_SRC = 'u-story';
    const clearStoryShapes = () => {
        if (!map) return;
        ['u-story-label', 'u-story-pin', 'u-story-line'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        if (map.getSource(STORY_SRC)) map.removeSource(STORY_SRC);
    };
    const storyShapes = (features) => {
        clearStoryShapes();
        if (!map || !features.length) return;
        map.addSource(STORY_SRC, { type: 'geojson', data: { type: 'FeatureCollection', features } });
        map.addLayer({ id: 'u-story-line', type: 'line', source: STORY_SRC, filter: ['==', ['geometry-type'], 'LineString'],
            paint: { 'line-color': ['coalesce', ['get', 'color'], '#FFFFFF'], 'line-width': 2.6, 'line-dasharray': [3, 2] } });
        map.addLayer({ id: 'u-story-pin', type: 'circle', source: STORY_SRC, filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'nodot']]],
            paint: { 'circle-radius': 8, 'circle-color': '#1C7ED6', 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 3 } });
        map.addLayer({ id: 'u-story-label', type: 'symbol', source: STORY_SRC, filter: ['all', ['==', ['geometry-type'], 'Point'], ['has', 'label']],
            layout: { 'text-field': ['get', 'label'], 'text-size': 12.5, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-max-width': 16, 'text-allow-overlap': true },
            paint: { 'text-color': '#1F5B34', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 } });
    };
    const kmBox = (c, km) => { const dy = km / 110.574, dx = km / (111.32 * Math.cos(c[1] * Math.PI / 180)); return [c[0] - dx, c[1] - dy, c[0] + dx, c[1] + dy]; };
    const ringLine = (c, km) => { const pts = []; for (let i = 0; i <= 72; i++) { const a = i / 72 * 2 * Math.PI; pts.push([c[0] + km / (111.32 * Math.cos(c[1] * Math.PI / 180)) * Math.sin(a), c[1] + km / 110.574 * Math.cos(a)]); } return pts; };
    const storyFit = (b, maxZoom) => {
        const phone = window.innerWidth < 760;
        const pad = phone ? { top: 170, bottom: Math.round(window.innerHeight * 0.62) + 16, left: 18, right: 18 } : { top: 130, bottom: 110, left: 360, right: window.innerWidth > 1100 ? 470 : 40 };
        try { map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: pad, maxZoom: maxZoom || 13, pitch: 0, bearing: 0, duration: 900 }); } catch (e) { /* box too small for the padding */ }
    };
    // the lowest cell of the 30 m grid (rows run north to south)
    const lowestPoint = () => {
        const g = terrainQuick;
        if (!g || !g.data) return null;
        let mi = -1, mv = Infinity;
        for (let i = 0; i < g.data.length; i++) { const v = g.data[i]; if (isNaN(v) || v <= -100) continue; if (v < mv) { mv = v; mi = i; } }
        if (mi < 0) return null;
        const b = g.bbox;
        return { lon: b[0] + ((mi % g.w) + 0.5) * (b[2] - b[0]) / g.w, lat: b[3] - (Math.floor(mi / g.w) + 0.5) * (b[3] - b[1]) / g.h, h: Math.round(mv) };
    };
    const squareOf = (ctx) => window.PlaceChange && window.PlaceChange.windowFor ? window.PlaceChange.windowFor(ctx.center) : null;
    const squareShapes = (ctx, label) => {
        const sq = squareOf(ctx);
        if (!sq) return [];
        const out = [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: sq.feature.geometry.coordinates[0] } }];
        if (label) out.push({ type: 'Feature', properties: { label, nodot: 1 }, geometry: { type: 'Point', coordinates: [ctx.center[0], sq.bbox[3]] } });
        return out;
    };

    // The relief and the height grid drawn on entering Why here cover any picture a
    // card brings (land cover, ground heat): set them aside while such a card is shown.
    const LENS_UNDER = /^(eo-event-lidar|u-relief|tl-quick)/;
    const lensVis = (on) => {
        if (!map) return;
        (map.getStyle().layers || []).forEach(l => { if (LENS_UNDER.test(l.id)) { try { map.setLayoutProperty(l.id, 'visibility', on ? 'visible' : 'none'); } catch (e) { /* layer gone */ } } });
    };
    const storyClear = () => {
        clearStoryShapes();
        lensVis(true);
        if (relShown) clearRelation();
        if (storyDrawn.heat) { storyDrawn.heat = false; if (window.EOLayers) window.EOLayers.hide('event-heat'); heatShown = false; }
        if (storyDrawn.wild) { storyDrawn.wild = false; if (window.WildlifeLens) window.WildlifeLens.clear(); }
        if (storyDrawn.cover) { storyDrawn.cover = false; if (window.EOLayers) (window.EOLayers.list() || []).forEach(l => { if (/^event-landcover/.test(l.key)) window.EOLayers.hide(l.key); }); }
        if (storyDrawn.fires) { storyDrawn.fires = false; if (firesShown && window.Scenes && window.Scenes.showPastFires) { window.Scenes.showPastFires(false); firesShown = false; } }
        storyKey = null;
    };

    const storyShow = (rel, move) => {
        const ctx = context();
        if (!map || !rel || !ctx) return;
        storyClear();
        storyKey = rel.key;
        const k = rel.key;
        if (k === 'heat-trees' || k === 'built') lensVis(false);
        if (k === 'heat-trees') {
            const ht = change && change.heat && change.heat.ok ? change.heat : null;
            if (ht && window.EOLayers) {
                window.EOLayers.show('event-heat', { tiles: [ht.tiles], maxzoom: 14, opacity: 0.78, where: 'hazards', label: 'Ground temperature, ' + ht.date, attribution: 'Landsat surface temperature · USGS via Microsoft Planetary Computer' });
                heatShown = true; storyDrawn.heat = true;
            }
            storyShapes(squareShapes(ctx, ''));
            const sq = squareOf(ctx); if (move && sq) storyFit(sq.bbox, 13.4);
        } else if (k === 'rain-ground') {
            const lp = lowestPoint();
            storyShapes(lp ? [{ type: 'Feature', properties: { label: 'Lowest ground here, ' + num(lp.h) + ' m: runoff gathers here' }, geometry: { type: 'Point', coordinates: [lp.lon, lp.lat] } }] : []);
            if (move && terrainQuick) storyFit(terrainQuick.bbox, 12.6);
        } else if (k === 'dry-fire' || k === 'storm-history') {
            const km = k === 'dry-fire' ? 100 : ((country && country.storms && country.storms.radiusKm) || 100);
            storyShapes([{ type: 'Feature', properties: { color: k === 'dry-fire' ? '#C2410C' : '#5C677D' }, geometry: { type: 'LineString', coordinates: ringLine(ctx.center, km) } },
                { type: 'Feature', properties: { label: km + ' km from ' + ctx.name, nodot: 1 }, geometry: { type: 'Point', coordinates: [ctx.center[0], ctx.center[1] + km / 110.574] } }]);
            if (move) storyFit(kmBox(ctx.center, km), 9);
        } else if (k === 'built') {
            showLandCover(); storyDrawn.cover = true;
            storyShapes(squareShapes(ctx, ''));
            const sq = squareOf(ctx); if (move && sq) storyFit(sq.bbox, 13.2);
        } else if (k === 'dry-green' || k === 'link-heat-green') {
            storyShapes(squareShapes(ctx, 'green ground is measured in this square'));
            const sq = squareOf(ctx); if (move && sq) storyFit(sq.bbox, 13);
        } else if (k === 'link-river') {
            const h = pulse && pulse.riverHist;
            if (h && isFinite(h.lon)) {
                storyShapes([{ type: 'Feature', properties: { label: 'River flow is read here (GloFAS model cell)' }, geometry: { type: 'Point', coordinates: [h.lon, h.lat] } }]);
                if (move) storyFit(kmBox([h.lon, h.lat], 25), 11);
            }
        } else if (k === 'link-fire') {
            storyShapes([{ type: 'Feature', properties: { color: '#C2410C' }, geometry: { type: 'LineString', coordinates: ringLine(ctx.center, 100) } },
                { type: 'Feature', properties: { label: '100 km from ' + ctx.name, nodot: 1 }, geometry: { type: 'Point', coordinates: [ctx.center[0], ctx.center[1] + 100 / 110.574] } }]);
            if (window.Scenes && window.Scenes.showPastFires) { window.Scenes.showPastFires(true); firesShown = true; storyDrawn.fires = true; }
            if (move) storyFit(kmBox(ctx.center, 100), 9);
        } else if (rel.points && rel.points.length) {
            if ((k === 'wild-low' || k === 'storm-wild') && wild && !wild.pending && window.WildlifeLens && !map.getLayer('wild-pts')) { drawWild(); storyDrawn.wild = true; }
            drawRelation(rel, !move);
        }
        renderStory();
        renderStatus();
    };

    // what the caption says is on the map, and the key for it
    const storyKeyFor = (rel) => {
        const ctx = context();
        const sw = (style) => '<i class="us-sw" style="' + style + '"></i>';
        const lg = terrainQuick && window.TerrainLens && window.TerrainLens.heightAt ? lowGround() : null;
        const lowRow = lg ? [sw('background:#4682B4'), lg.relative ? 'Blue: the lowest fifth of the ground (below ' + num(Math.round(lg.cut)) + ' m)' : 'Blue: ground under 3 m, then paler for 10, 30 and 100 m'] : null;
        const sq = squareOf(ctx);
        const sqRow = sq ? ['<i class="us-sq"></i>', 'Dashed square: the ' + sq.km + ' km area the card measures'] : null;
        const ring = (n) => ['<i class="uk-relring"></i>', 'Purple rings: the ' + n + ' in this card'];
        const k = rel.key;
        if (k === 'heat-trees' && change && change.heat && change.heat.ok) {
            const h = change.heat;
            return { see: 'Ground temperature from Landsat on ' + esc(longDate(h.date)) + '. Roofs, roads and bare soil glow yellow; ground under trees and parks stays dark.',
                rows: [[sw('background:linear-gradient(90deg,#000004,#781c6d,#ed6925,#fcffa4);width:44px'), 'dark ' + h.range[0] + ' °C → yellow ' + h.range[1] + ' °C or more'], sqRow] };
        }
        if (k === 'rain-ground') return { see: 'Where this wet quarter\'s rain runs to: the ground falls toward the blue, and the pin marks the lowest point in the window.', rows: [lowRow, [sw('background:#1C7ED6;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #1C7ED6'), 'Lowest point of the 30 m grid']] };
        if (k === 'dry-fire') return { see: 'Fire hot spots seen by satellite, and the 100 km ring the card counts them in.', rows: [[sw('background:#F76707;border-radius:50%'), 'Fire seen from space (NASA FIRMS)'], [sw('border:2px dashed #C2410C;background:none;border-radius:50%'), '100 km from ' + esc(ctx.name)]] };
        if (k === 'storm-history') return { see: 'The ring is how far the storm archive was searched around ' + esc(ctx.name) + '.', rows: [[sw('border:2px dashed #5C677D;background:none;border-radius:50%'), 'Search radius of the storm archive']] };
        if (k === 'built') return { see: 'Land cover from ESA WorldCover. Built-up ground is red; watch where it meets green at the edge of town.',
            rows: [[sw('background:linear-gradient(90deg,#fa0000 0 25%,#006400 25% 50%,#ffff4c 50% 75%,#f096ff 75%);width:44px'), 'red built-up, dark green trees, yellow grass, pink crops'], sqRow] };
        if (k === 'dry-green') return { see: 'The square where green ground is read every year. The chart in the card sets each year\'s green against its rain.', rows: [sqRow] };
        if (k === 'link-heat-green') return { see: 'The square where green ground is read every year. The chart in the card sets each year\'s green against its heat.', rows: [sqRow] };
        if (k === 'link-river') return { see: 'The pin is the model cell where the river\'s flow is read. The chart in the card is the river\'s year: rain by month, and the flow that follows.', rows: [[sw('background:#1C7ED6;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #1C7ED6'), 'River flow read here (GloFAS)']] };
        if (k === 'link-fire') return { see: 'Wildfires of 1,000 ha or more since 2015, and the 100 km ring the card counts them in.', rows: [[sw('background:rgba(247,103,7,.3);border:1.5px solid #C2410C'), 'Wildfire of 1,000 ha or more (BC Wildfire Service)'], [sw('border:2px dashed #C2410C;background:none;border-radius:50%'), '100 km from ' + esc(ctx.name)]] };
        if (k === 'wild-low' || k === 'storm-wild') return { see: 'Each dot is a sighting of a Red List species, one colour per species. The purple rings are the ones this card is about.',
            rows: (((window.WildlifeLens && window.WildlifeLens.legend && window.WildlifeLens.legend()) || {}).rows || []).map(r => [sw('background:' + r.color + ';border-radius:50%'), esc(r.name) + (r.category ? ', ' + esc(r.category.toLowerCase()) : '')])
                .concat([ring(rel.points.length + ' sighting' + (rel.points.length === 1 ? '' : 's')), k === 'wild-low' ? lowRow : null]) };
        if (k === 'low-fac') return { see: 'Facilities from OpenStreetMap that stand on the lowest ground.', rows: [ring(rel.points.length + ' facilit' + (rel.points.length === 1 ? 'y' : 'ies')), lowRow] };
        if (k === 'towns-low') return { see: 'Named places that sit on the lowest ground.', rows: [ring(rel.points.length + ' place' + (rel.points.length === 1 ? '' : 's')), lowRow] };
        if (k === 'storm-fac') return { see: 'Facilities inside the forecast 120 km/h wind area.', rows: [ring(rel.points.length + ' facilit' + (rel.points.length === 1 ? 'y' : 'ies'))] };
        return { see: '', rows: [] };
    };

    const renderStory = () => {
        let box = el('u-story');
        if (!box) { box = document.createElement('div'); box.id = 'u-story'; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Why here on the map'); document.body.appendChild(box); }
        const rel = step === 3 && storyKey ? storyRels.find(r => r.key === storyKey) : null;
        document.body.classList.toggle('story-on', !!rel);
        if (!rel) { box.hidden = true; return; }
        box.hidden = false;
        const i = storyRels.indexOf(rel), n = storyRels.length;
        const kf = storyKeyFor(rel);
        let all = '';
        if (storyMore) { const prev = keyChoice; keyChoice = true; const h = legendHtml(); keyChoice = prev; const at = h.indexOf('<div class="uk-body">'); all = at >= 0 ? '<div class="us-all">' + h.slice(at) + '</div>' : ''; }
        box.innerHTML =
            '<div class="us-top"><span class="us-k">Why here, on the map</span>' +
                (n > 1 ? '<span class="us-nav"><button type="button" data-story-go="-1" aria-label="Previous card"' + (i <= 0 ? ' disabled' : '') + '>‹</button><em>' + (i + 1) + ' of ' + n + '</em><button type="button" data-story-go="1" aria-label="Next card"' + (i >= n - 1 ? ' disabled' : '') + '>›</button></span>' : '') +
                '<button type="button" class="us-x" data-story-x="1" aria-label="Hide">×</button></div>' +
            '<div class="us-t">' + esc(rel.title) + '</div>' +
            (kf.see ? '<p class="us-see">' + kf.see + '</p>' : '') +
            (kf.rows.filter(Boolean).length ? '<div class="us-rows">' + kf.rows.filter(Boolean).map(r => '<div class="us-row">' + r[0] + '<span>' + r[1] + '</span></div>').join('') + '</div>' : '') +
            '<button type="button" class="us-more" data-story-more="1">' + (storyMore ? 'Hide the other map symbols ▴' : 'Everything else on the map ▾') + '</button>' + all;
        box.querySelectorAll('[data-story-go]').forEach(b => b.addEventListener('click', () => {
            const x = storyRels[i + Number(b.dataset.storyGo)];
            if (!x) return;
            storyShow(x, true); markCards(true);
        }));
        const x = box.querySelector('[data-story-x]'); if (x) x.addEventListener('click', () => { storyDismissed = true; storyClear(); renderStory(); renderStatus(); markCards(false); });
        const m = box.querySelector('[data-story-more]'); if (m) m.addEventListener('click', () => { storyMore = !storyMore; renderStory(); });
    };
    // the card on the map is marked in the panel, without rebuilding it
    const markCards = (scroll) => {
        const p = el('understand-panel');
        if (!p) return;
        let on = null;
        p.querySelectorAll('.u-rel-onmap').forEach(b => b.remove());
        p.querySelectorAll('.u-rel[data-card]').forEach(c => {
            const yes = c.dataset.card === storyKey;
            c.classList.toggle('on', yes);
            const b = c.querySelector('[data-rel]'); if (b) b.hidden = yes;
            if (yes) { on = c; c.insertAdjacentHTML('afterbegin', '<span class="u-rel-onmap">On the map now</span>'); }
        });
        if (scroll && on) { storyInputAt = 0; on.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    };
    // scrolling the panel to a card draws that card (only scrolls the reader made)
    const wireStoryScroll = (p) => {
        if (p.__story) return;
        p.__story = true;
        const mark = () => { storyInputAt = Date.now(); };
        ['wheel', 'touchmove', 'keydown', 'pointerdown'].forEach(t => p.addEventListener(t, mark, { passive: true }));
        let t = null;
        p.addEventListener('scroll', () => {
            if (step !== 3 || storyDismissed || Date.now() - storyInputAt > 1500) return;
            clearTimeout(t);
            t = setTimeout(() => {
                const pr = p.getBoundingClientRect(), aim = pr.top + pr.height * 0.32;
                let best = null, bd = Infinity;
                p.querySelectorAll('.u-rel[data-card]').forEach(c => {
                    const r = c.getBoundingClientRect();
                    if (r.bottom < pr.top + 50 || r.top > pr.bottom - 60) return;
                    const d = Math.abs(r.top - aim);
                    if (d < bd) { bd = d; best = c; }
                });
                if (!best || best.dataset.card === storyKey || bd > pr.height * 0.45) return;
                const x = storyRels.find(r => r.key === best.dataset.card);
                if (x) { storyShow(x, true); markCards(false); }
            }, 350);
        }, { passive: true });
    };

    const renderExplain = () => {
        const p = el('understand-panel');
        const ctx = context();
        if (!p || !ctx) return;
        p.hidden = false;
        const lidar = lidarLine();
        const coastal = !!(record && record.type === 'TC');
        const tf = terrainFound(ctx, lidar), wf = wildFound(ctx), cf = countryFound(ctx);
        const lenses = [
            { key: 'terrain', title: 'Terrain and water', q: 'Where is the low ground, and where would water collect?', first: coastal, html: tf.html,
                why: 'Low, flat ground near the coast or a river is where rain and surge pool; the screening shows relief, not a flood extent.',
                unknown: 'Elevation is not flood risk: no drainage, no defences, no soil, no rainfall-runoff model are in it. Heights are above the EGM2008 geoid, surge is on a tide datum; they are not comparable without conversion.',
                next: 'Open the elevation screening, draw a transect through the town, read the profile and its provenance.',
                buttons: [['terrain', 'Open the elevation screening']].concat(lidar.src ? [['lidar', 'Show lidar ground']] : []) },
            { key: 'change', title: 'Environmental change', q: 'What has changed on this ground, measured?', first: !coastal && !record,
                html: (change && change.green && change.green.ok && change.green.early && change.green.late ? 'Green ground in the ' + change.green.window.km + ' km square: about <b>' + Math.round(change.green.early.median) + '%</b> in ' + change.green.early.from + '–' + change.green.early.to + ', about <b>' + Math.round(change.green.late.median) + '%</b> in ' + change.green.late.from + '–' + change.green.late.to + ' (Landsat, every ' + change.green.season.word + '). ' : '') + 'How it changed shows the first ten summers beside the last ten, a reading for every year since 1984, and where the ground changed for good.',
                why: 'Lost mangrove, new built-up land or a river that moved changes who is exposed and how water behaves.',
                unknown: 'A satellite sees surfaces, not causes; single summers swing with the weather; cloud hides ground; a 30 m pixel is larger than a house.',
                next: 'Open How it changed, compare the decades, then show where green was lost or gained for good.',
                buttons: [['change', 'Open How it changed']] },
            { key: 'infra', title: 'Infrastructure and connectivity', q: 'What roads, hospitals and power sit inside the area, and what depends on what?', html: esc(infraFound()),
                why: 'A hospital inside the wind area is exposed; a hospital whose only road crosses low ground is dependent. An intersection says "inside", never "will fail".',
                unknown: 'OpenStreetMap completeness varies by place' + (infra && infra.ok && infra.timestamp ? ' (data as of ' + infra.timestamp.slice(0, 10) + ')' : '') + '; a missing feature on the map is not a missing feature on the ground, and a mapped hospital says nothing about its generator or its road.',
                next: 'The mapped facilities are on the map; ask the analyst which of them sit on ground under 3 m or depend on a single road.',
                buttons: [['infra', 'Show mapped facilities'], ['analyst', 'Ask the analyst']] },
            { key: 'wild', title: 'Wildlife, habitat and protected land', q: 'What lives here, what is protected, and what habitat is exposed?', html: wf.html,
                why: 'A storm, a flood or a fire over a wetland, a mangrove belt or a reserve is a hit on the animals that depend on it, and on the people who fish, graze and farm around it.',
                unknown: 'Sightings record where people looked, not where animals are: towns and parks are over-represented, remote ground under-recorded. The Red List category is global, not local. Protected land is as mapped, not as gazetted.',
                next: 'Show the sightings and the reserves on the map, then take the question to the people who manage the land.',
                buttons: [['wild', 'Show sightings and protected land'], ['cover', 'Show the land-cover map']] },
            { key: 'country', title: 'Pressures on this ground today', q: 'Is it dry, is it burning, has it been hit before, and what do the projections say?', first: !coastal && !!record, html: cf.html,
                why: 'A storm on parched ground, a fire season after a dry quarter, or a flood where the drains failed before: the same event lands differently depending on what came before it.',
                unknown: 'Reanalysis rain is a 9 km model estimate, not a gauge; the fire layer sees heat, not smoke or cause; a storm track that passed near is not a record of damage; projections are scenarios.',
                next: 'Compare the rainfall anomaly with the fire count and the storm history; then ask the analyst for the drought and fire-weather context.',
                buttons: [['analyst', 'Ask the analyst']] },
            { key: 'settle', title: 'Settlements and livelihoods', q: 'Who lives here, and on what?',
                html: esc(record && record.type === 'TC' ? ((window.EventRecord.towns(record).length) + ' gazetteer towns inside the published wind area; ' + (record.population.exposed120.value != null ? fmtM(record.population.exposed120.value) + ' people modelled inside the 120 km/h swath' : 'population exposure unavailable') + '.') : 'Gazetteer towns and ESA WorldCover land cover (10 m, 2021) for the area.'),
                why: 'Risk is not equal: fishing hamlets, delta farms and a city ward face the same wind with different means to recover.',
                unknown: 'Population grids are modelled; livelihoods are not in any of these datasets. Communities know; this lens only frames the question.',
                next: 'Show the land-cover layer and the towns; take the question to people who live there, with consent.',
                buttons: [['settle', 'Show land cover and towns']] },
        ];
        const rels = computeRelations();
        storyRels = rels;
        if (storyKey && !rels.some(r => r.key === storyKey)) storyClear();
        if (step === 3 && !storyKey && !storyDismissed && rels.length) storyShow(rels[0], true);
        const pend = relationsPending();
        const relKeys = new Set(rels.map(x => x.key));
        const tw = terrainWords(terrainQuick);
        const rainR = country && country.rain && country.rain.ok ? country.rain : null;
        // the layers in the order this place's data makes them matter
        const LS = {
            terrain: coastal ? 90 : (tw && tw.pctLt10 > 15) ? 70 : relKeys.has('rain-ground') ? 60 : 40,
            infra: relKeys.has('storm-fac') ? 80 : relKeys.has('low-fac') ? 60 : 40,
            wild: relKeys.has('storm-wild') ? 70 : (wild && wild.gbif && wild.gbif.ok && wild.gbif.threatened.length) ? 55 : (infra && infra.ok && (infra.protected || []).length) ? 50 : 30,
            country: (rainR && (rainR.ratio >= 150 || rainR.ratio <= 60)) || (country && country.fires && country.fires.count > 20) ? 65 : 35,
            settle: record && record.type === 'TC' ? 50 : relKeys.has('towns-low') ? 45 : 25,
            change: 35,
        };
        lenses.sort((a, b) => (LS[b.key] || 0) - (LS[a.key] || 0));
        const ctxEl = el('sb-ctx');
        if (ctxEl) ctxEl.textContent = 'Why here · ' + ctx.name + (record ? ' · ' + record.typeLabel + ' ' + record.name : '');
        const relCard = (x) => '<div class="u-rel' + (storyKey === x.key ? ' on' : '') + '" data-card="' + x.key + '"' + (storyKey === x.key ? '' : ' title="Show this on the map"') + '>' + (storyKey === x.key ? '<span class="u-rel-onmap">On the map now</span>' : '') + '<div class="u-rel-t"><b>' + esc(x.title) + '</b>' + statusChip(x.status) + '</div><p>' + x.html + '</p>' + (x.chart || '') + '<small>' + esc(x.method) + '</small>' +
            '<button type="button" class="u-link-sm" data-rel="' + x.key + '"' + (storyKey === x.key ? ' hidden' : '') + '>Show this on the map</button></div>';
        p.innerHTML =
            '<div class="u-head"><button type="button" class="u-back" data-go="step1">‹ What\'s happening</button><span class="u-kind">Why here</span></div>' +
            '<h2 class="u-h">Why here: ' + esc(ctx.name) + '</h2>' +
            '<section class="u-rels">' +
                (rels.length ? rels.map(relCard).join('')
                    : '<p class="u-muted">' + (pend.length ? 'Reading ' + pend.join(', ') + '…' : 'None of the overlays tested here finds a connection on this ground.') + '</p>') +
                (rels.length && pend.length ? '<p class="u-muted">Still reading ' + pend.join(', ') + '; more connections may appear.</p>' : '') +
                '<details class="u-rels-how"><summary>What is tested, and what is not</summary><p>Facilities, places and Red List sightings against the lowest ground; this quarter\'s rain against the shape of the ground and the fires nearby; a storm\'s 120 km/h area against facilities and habitat; this event against storms since 1980; summer ground heat under plants against hard ground; green ground against each summer\'s rain; built-up ground between the first and last yearly land-cover maps. A card appears only when the data shows the connection. An overlap says two things share ground, not that one caused the other.</p></details>' +
            '</section>' +
            '<h3 class="u-layers-h">The layers</h3>' +
            lenses.map((l, i) => '<section class="u-lens' + (i === 0 ? ' first' : '') + '" data-lens-key="' + l.key + '"><div class="u-lens-k">' + esc(l.title) + '</div><h3>' + esc(l.q) + '</h3>' +
                '<div class="u-lens-found">' + l.html + '</div>' +
                l.buttons.map(bt => '<button type="button" class="u-btn-sm" data-lens="' + bt[0] + '">' + esc(bt[1]) + '</button>').join(' ') +
                '<details class="u-lens-more"><summary>Why it matters, limits, what next</summary><dl><dt>Why it matters</dt><dd>' + esc(l.why) + '</dd><dt>What remains uncertain</dt><dd>' + esc(l.unknown) + '</dd><dt>What to investigate next</dt><dd>' + esc(l.next) + '</dd></dl></details>' +
                '</section>').join('') +
            actions();
        wirePanel(p);
        renderHints();
        const pick = (key) => { const x = rels.find(r => r.key === key); if (!x || storyKey === x.key) return; storyDismissed = false; storyShow(x, true); renderExplain(); };
        p.querySelectorAll('[data-rel]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); pick(b.dataset.rel); }));
        p.querySelectorAll('.u-rel[data-card]').forEach(c => c.addEventListener('click', (e) => { if (e.target.closest('button, a, summary, details, svg')) return; pick(c.dataset.card); }));
        wireStoryScroll(p);
        renderStory();
        const host = el('u-climate');
        if (host && window.ClimateOutlook && window.ClimateOutlook.render) window.ClimateOutlook.render(host, { center: ctx.center, name: ctx.name });
    };

    // ---------- wiring ----------

    const wirePanel = (p) => {
        p.querySelectorAll('[data-town]').forEach(b => b.addEventListener('click', () => {
            const [name, lon] = b.dataset.town.split('|');
            const t = window.EventRecord.towns(record).find(x => x.name === name && String(x.lon) === lon);
            if (t) { selectTown(t); if (window.ThenView && window.ThenView.isOpen()) window.ThenView.open(context()); }
        }));
        p.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => {
            const g = b.dataset.go;
            if (g === 'back') { if (window.MapVoice && window.MapVoice.on()) { window.MapVoice.shallow(); return; } close(); if (window.ChromeShell) window.ChromeShell.showEvents(); }
            if (g === 'step1') goStep(1);
            if (g === 'then') goStep(2);
            if (g === 'explain') goStep(3);
            if (g === 'investigate') goStep(4);
            if (g === 'terrain') { setStep(3); if (window.TerrainLens) window.TerrainLens.open(context()); }
            if (g === 'scenes') { const s = el('u-sat'); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
            if (g === 'beforeafter') beforeAfter();
            if (g === 'stories') { sendToFlutter('openCommunity', { place: context() && context().name, event: record && record.name }); toast('Community stories for this place open in the app, labelled by verification status.'); }
        }));
        p.querySelectorAll('[data-scene]').forEach(b => b.addEventListener('click', async () => {
            const [sensor, id, product] = b.dataset.scene.split('|');
            const list = latestScenes && latestScenes[sensor];
            const s = Array.isArray(list) ? list.find(x => x.id === id) : null;
            if (!s) return;
            window.EOLayers.show('event-scene', { scene: s, product, where: 'hazards' });
            render(); renderStatus();
        }));
        p.querySelectorAll('[data-hide-scene]').forEach(b => b.addEventListener('click', () => { window.EOLayers.hide('event-scene'); window.EOLayers.hide('event-clear'); render(); }));
        p.querySelectorAll('[data-lens]').forEach(b => b.addEventListener('click', () => {
            const k = b.dataset.lens;
            if (k === 'terrain' && window.TerrainLens) window.TerrainLens.open(context());
            if (k === 'change') goStep(2);
            if (k === 'infra') {
                if (infra && infra.ok) { window.OSMInfra.draw(infra); toast(infra.total + ' mapped facilities on the map, from OpenStreetMap as of ' + String(infra.timestamp || '').slice(0, 10) + '. Mapped, not complete.'); }
                else if (infra && infra.pending) toast('Still asking OpenStreetMap; the facilities appear as soon as a server answers.');
                else { infra = null; loadInfra(); renderExplain(); toast('Asking OpenStreetMap again…'); }
            }
            if (k === 'analyst') goStep(4);
            if (k === 'lidar') showLidar();
            if (k === 'settle') showLandCover();
            if (k === 'cover') showLandCover();
            if (k === 'wild') {
                if (wild && !wild.pending) {
                    // the other lenses (relief, land cover, heights) go, so the dots read on the plain picture
                    hideLensDrawings(true); storyDismissed = true;
                    drawWild(); keyChoice = true; renderStatus(); markCards(false);
                    toast('Each dot is one sighting of a threatened species; the key names them. A sighting is a record, not a census.');
                } else toast('The species records have not arrived yet.');
            }
        }));
        p.querySelectorAll('[data-species]').forEach(b => b.addEventListener('click', () => {
            const g = wild && wild.gbif && wild.gbif.ok ? wild.gbif : null;
            const t = g && g.threatened.find(x => String(x.key) === b.dataset.species);
            const c = context();
            if (!t || !c || !window.SpeciesView) return;
            window.SpeciesView.open({ key: t.key, name: t.vernacular || t.sci, sci: t.sci, code: t.code, category: t.category, cls: t.cls, classKey: t.classKey }, { center: c.center, name: c.name }, () => renderStatus());
            renderStatus();
        }));
        p.querySelectorAll('details.u-q').forEach(d => d.addEventListener('toggle', () => { if (d.open) lightQuestion(d.dataset.q); else if (openQuestion === d.dataset.q) lightQuestion(null); }));
        p.querySelectorAll('[data-look]').forEach(b => b.addEventListener('click', () => {
            if (b.dataset.look === 'then') goStep(2, { span: 20 });
            else goStep(3);
        }));
        p.querySelectorAll('[data-story]').forEach(b => b.addEventListener('click', () => {
            const sp = window.StoryPins && (window.StoryPins.places || []).find(x => x.id === b.dataset.story);
            if (!sp) return;
            map.flyTo({ center: [sp.lon, sp.lat], zoom: Math.max(map.getZoom(), 12), duration: 1400, essential: true, offset: [-panelOffset(), 0] });
            map.once('moveend', () => window.StoryPins.openCard(sp));
        }));
        p.querySelectorAll('[data-scene3d]').forEach(b => b.addEventListener('click', () => { if (window.Scenes) window.Scenes.open(b.dataset.scene3d); }));
        p.querySelectorAll('[data-local]').forEach(b => b.addEventListener('click', () => { const h = localOffer; localOffer = null; if (h) arrive(h); }));
    };

    const toast = (msg) => {
        let t = el('u-toast');
        if (!t) { t = document.createElement('div'); t.id = 'u-toast'; document.body.appendChild(t); }
        t.textContent = msg; t.hidden = false;
        clearTimeout(t._t); t._t = setTimeout(() => { t.hidden = true; }, 3500);
    };

    const showLandCover = async () => {
        const ctx = context();
        if (!ctx) return;
        try {
            const [lon, lat] = ctx.center;
            const scenes = await window.EOCatalog.search({ sensor: 'worldcover', bbox: [lon - 0.2, lat - 0.2, lon + 0.2, lat + 0.2], limit: 4, extraQuery: { 'esa_worldcover:product_version': { eq: '2.0.0' } } });
            if (!scenes.length) { toast('No WorldCover tile is listed for this place.'); return; }
            scenes.slice(0, 4).forEach((s, i) => window.EOLayers.show('event-landcover-' + i, { scene: s, product: 'map', opacity: 0.7, where: 'hazards', label: 'ESA WorldCover 2021, 10 m land cover' }));
            toast('ESA WorldCover 2021 on the map: 10 m land cover, classified from Sentinel-1 and Sentinel-2.');
        } catch (e) { toast('Land cover could not be loaded: ' + e.message); }
    };

    const beforeAfter = async () => {
        const ctx = context();
        if (!ctx || !record || !window.EOSwipe) return;
        try {
            const [lon, lat] = ctx.center;
            const bbox = [lon - 0.1, lat - 0.1, lon + 0.1, lat + 0.1];
            const startISO = record.from ? record.from.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
            const before = await window.EOCatalog.search({ sensor: 'sentinel2', bbox, end: startISO, maxCloud: 30, limit: 10, coversPoint: ctx.center });
            const after = latestScenes && latestScenes.sentinel2 && latestScenes.sentinel2[0];
            if (!before.length || !after) { toast('No clear Sentinel-2 pair exists yet for this place; the next pass is listed above.'); return; }
            if (before[0].id === after.id) { toast('Only one clear scene exists since the event began; wait for the next pass.'); return; }
            map.easeTo({ center: ctx.center, zoom: Math.max(map.getZoom(), 11), duration: 800 });
            window.EOSwipe.start({ left: { scene: before[0], product: 'truecolor' }, right: { scene: after, product: 'truecolor' } });
            toast('Left: before (' + before[0].date + '). Right: latest (' + after.date + '). Both Sentinel-2 true colour.');
        } catch (e) { toast('Comparison failed: ' + e.message); }
    };

    // ============================================================
    //  Map drawing
    // ============================================================

    // While one event is open in Understand mode, the other live layers
    // (fires, quakes) fade back so the event reads first; they return on close.
    const QUIET = ['fires', 'hotspots', 'fireperimeters', 'earthquakes', 'volcanoes', 'airquality', 'floods', 'drought'];
    let quieted = null;   // the pills that were on before the event opened
    const quietOtherHazards = (on) => {
        if (!window.HazardLayers || !window.HazardLayers.setLayerVisibility) return;
        if (on) {
            if (quieted) return;
            quieted = [];
            for (const t of QUIET) {
                if (record && record.type === 'WF' && /fire/.test(t)) continue;
                if (record && record.type === 'EQ' && t === 'earthquakes') continue;
                if (record && record.type === 'VO' && t === 'volcanoes') continue;
                if (record && record.type === 'FL' && t === 'floods') continue;
                const cb = el('toggle-' + t);
                if (cb && cb.checked) quieted.push(t);
                try { window.HazardLayers.setLayerVisibility(t, false); } catch (e) { /* absent */ }
            }
        } else if (quieted) {
            for (const t of quieted) { try { window.HazardLayers.setLayerVisibility(t, true); } catch (e) { /* absent */ } }
            quieted = null;
        }
    };

    const SRCS = ['u-zones', 'u-cone', 'u-track', 'u-steps', 'u-towns', 'u-town', 'u-space'];
    const LAYERS = ['u-space', 'u-zone-fill', 'u-zone60-line', 'u-zone-label', 'u-cone-fill', 'u-cone-label', 'u-zone120-fill', 'u-zone-line', 'u-zone120-line', 'u-cone', 'u-track-case', 'u-track-obs', 'u-track-fc', 'u-steps', 'u-steps-label', 'u-towns', 'u-towns-label', 'u-town-ring', 'u-town-label', 'u-admin'];

    const clearEvent = () => {
        if (!map) return;
        LAYERS.forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        SRCS.forEach(id => { if (map.getSource(id)) map.removeSource(id); });
        pins.forEach(p => p.remove()); pins = [];
    };

    const beforeId = () => {
        const layers = (map.getStyle() && map.getStyle().layers) || [];
        const s = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']) || layers.find(l => l.type === 'symbol');
        return s && s.id;
    };

    const vectorSourceName = () => {
        const srcs = (map.getStyle() && map.getStyle().sources) || {};
        return Object.keys(srcs).find(k => srcs[k].type === 'vector');
    };

    // ---------- pictures under the event, and relief ----------

    let spaceDay = null, groundScene = null;
    // Yesterday's NASA VIIRS picture (NOAA-20, 375 m, daily, CORS-open via
    // GIBS) under the wind areas: the cloud, smoke and flood water as seen
    // that day. Visible below zoom 9; Sentinel-2 takes over from there.
    // In the map-first view the drawn event stands on the plain map; the cloud
    // picture and the numbered questions come with "Read more".
    const mapFirst = () => document.body.classList.contains('voice') && !document.body.classList.contains('voice-deep');
    const tell = () => { try { document.dispatchEvent(new CustomEvent('ecolens:focus', { detail: { record, place: ctxPlace } })); } catch (e) { /* old engines */ } };
    const showSpace = () => {
        if (!map || !record || mapFirst() || map.getLayer('u-space')) return;
        spaceDay = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        map.addSource('u-space', { type: 'raster', tileSize: 256, maxzoom: 9,
            tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/' + spaceDay + '/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg'],
            attribution: 'Satellite picture: NASA GIBS / NOAA-20 VIIRS, ' + spaceDay });
        const below = ['u-admin', 'u-cone-fill', 'u-zone-fill', 'u-zone120-fill', beforeId()].find(x => x && map.getLayer(x));
        map.addLayer({ id: 'u-space', type: 'raster', source: 'u-space', maxzoom: 9, paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 200 } }, below);
    };
    // The latest clear Sentinel-2 frame of the selected place, from city zoom in.
    const showGround = () => {
        if (!map || !window.EOLayers || step === 2 || mapFirst()) return;
        if (window.Basemap && !window.Basemap.wantsGround()) return;
        if (!record && ctxPlace) { showMosaic(); return; }
        const list = latestScenes && Array.isArray(latestScenes.sentinel2) ? latestScenes.sentinel2 : [];
        const s = list.find(x => x.cloud != null && x.cloud <= 20) || list.find(x => x.cloud != null && x.cloud <= 40);
        if (!s) return;
        if (window.EOLayers.get && window.EOLayers.get('event-scene')) { groundScene = groundScene || s; return; }
        window.EOLayers.show('event-scene', { scene: s, product: 'truecolor', where: 'hazards', minzoom: 9 });
        groundScene = s;
        sinkGround();
        liftGrid();
        if (window.RegionWatch && window.RegionWatch.lift) window.RegionWatch.lift();
    };
    // The basemap picker: the recent picture only under "Satellite, this season".
    document.addEventListener('ecolens:basemap', () => {
        if (!map || !window.EOLayers) return;
        if (window.Basemap && window.Basemap.wantsGround()) { if (record || ctxPlace) { mosaicKey = null; showGround(); } }
        else { window.EOLayers.hide('event-scene'); window.EOLayers.hide('event-clear'); groundScene = null; mosaicKey = null; }
        renderStatus();
    });
    // A place's picture: each spot from the clearest recent pass, across the whole view.
    let mosaicKey = null, mosaicBusy = false;
    const showMosaic = async () => {
        const ctx = context();
        if (!ctx || !window.EOCatalog || !window.EOCatalog.s2Mosaic) return;
        const key = ctx.center.join(',');
        if (mosaicKey === key && (mosaicBusy || window.EOLayers.get('event-scene'))) return;
        mosaicKey = key; mosaicBusy = true;
        let m = null;
        try { m = await window.EOCatalog.s2Mosaic({ center: ctx.center }); } catch (e) { m = null; } finally { mosaicBusy = false; }
        const now = context();
        if (!now || now.center.join(',') !== key || record || step === 2) { if (mosaicKey === key) mosaicKey = null; return; }
        if (!m) { mosaicKey = null; return; }
        const label = 'Sentinel-2 · ' + m.passes.length + ' clear passes, ' + window.EOCatalog.fmtDate(m.first) + ' to ' + window.EOCatalog.fmtDate(m.last) + ', under ' + m.maxCloud + '% cloud, combined pixel by pixel';
        const attribution = 'Sentinel-2 mosaic ' + m.first.slice(0, 10) + ' to ' + m.last.slice(0, 10) + ' · ' + m.source;
        window.EOLayers.show('event-scene', { tiles: m.tiles, label, attribution, minzoom: 9, maxzoom: 16, where: 'hazards' });
        groundScene = { mosaic: true, count: m.passes.length, first: m.first, last: m.last, maxCloud: m.maxCloud, datetime: m.last };
        sinkGround();
        liftGrid();
        if (window.RegionWatch && window.RegionWatch.lift) window.RegionWatch.lift();
        renderStatus();
        if (step === 1) render();
        // The fast picture takes each spot from the least cloudy pass, so a
        // passing cloud can survive in it. Once it is drawn, the median of
        // up to six passes goes over it around the place (3 to 7 s a tile),
        // and cloud and smoke that came and went drop out.
        // (The map repaints for its animated markers, so 'idle' never comes:
        // wait for the fast picture's tiles instead, at most 20 s.)
        let tries = 0;
        const clearer = () => {
            const c = context();
            if (!c || c.center.join(',') !== key || record || !window.EOLayers.get('event-scene') || window.EOLayers.get('event-clear')) return;
            let ready = false;
            try { ready = map.isSourceLoaded('eo-event-scene-src') && !map.isMoving(); } catch (e) { ready = false; }
            if (!ready && ++tries < 20) { setTimeout(clearer, 1000); return; }
            window.EOLayers.show('event-clear', { tiles: [m.tiles[0] + '&pixel_selection=median&exitwhenfull=false&skipcovered=false&items_limit=6'], label, attribution,
                minzoom: 10, maxzoom: 16, bounds: m.bbox, where: 'hazards' });
            liftGrid();
            if (window.RegionWatch && window.RegionWatch.lift) window.RegionWatch.lift();
        };
        setTimeout(clearer, 1500);
    };
    // The Explain elevation grid sits right above the ground picture.
    const liftGrid = () => {
        if (!map || !map.getLayer('tl-quick') || !map.getLayer('eo-event-scene')) return;
        const ids = map.getStyle().layers.map(l => l.id);
        const si = Math.max(ids.indexOf('eo-event-scene'), ids.indexOf('eo-event-clear')), gi = ids.indexOf('tl-quick');
        if (gi > si) return;
        const next = ids.slice(si + 1).find(id => id !== 'tl-quick');
        try { map.moveLayer('tl-quick', next); } catch (e) { /* layer gone */ }
    };
    // Pictures go under the wind areas, the boundaries and the cone, never over them.
    const sinkGround = () => {
        if (!map || !map.getLayer('eo-event-scene')) return;
        const below = ['u-space', 'u-admin', 'u-cone-fill', 'u-zone-fill', 'u-zone120-fill'].find(x => map.getLayer(x));
        if (below) { try { map.moveLayer('eo-event-scene', below); } catch (e) { /* layer gone */ } }
    };
    // Stronger relief while an event or place is open; the basemap's own value comes back on close.
    let reliefSaved, reliefOn = false;
    const relief = (on) => {
        if (!map || !map.getLayer('hillshade-layer')) return;
        try {
            if (on) {
                if (!reliefOn) { reliefSaved = map.getPaintProperty('hillshade-layer', 'hillshade-exaggeration'); reliefOn = true; }
                map.setPaintProperty('hillshade-layer', 'hillshade-exaggeration', ['interpolate', ['linear'], ['zoom'], 3, 0.55, 8, 0.75, 13, 0.55]);
            } else if (reliefOn) {
                map.setPaintProperty('hillshade-layer', 'hillshade-exaggeration', reliefSaved);
                reliefOn = false;
            }
        } catch (e) { /* hillshade absent on this basemap */ }
    };

    const drawEvent = () => {
        clearEvent();
        if (!record) return;
        const fc = (features) => ({ type: 'FeatureCollection', features });
        const under = beforeId();
        // administrative boundaries from the basemap, so a district reads as a district
        const vs = vectorSourceName();
        if (vs && !map.getLayer('u-admin')) {
            try {
                map.addLayer({ id: 'u-admin', type: 'line', source: vs, 'source-layer': 'boundary', minzoom: 5,
                    filter: ['all', ['>=', ['to-number', ['get', 'admin_level']], 3], ['<=', ['to-number', ['get', 'admin_level']], 6], ['!=', ['get', 'maritime'], 1]],
                    paint: { 'line-color': '#5C677D', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 10, 1.4], 'line-dasharray': [3, 2], 'line-opacity': 0.8 } }, under);
            } catch (e) { /* basemap without boundaries */ }
        }
        if (record.type === 'TC') {
            const z = record.geometry.zones;
            const zones = ['60', '90', '120'].filter(k => z[k]).map(k => ({ type: 'Feature', properties: { zone: k }, geometry: z[k].geometry }));
            map.addSource('u-zones', { type: 'geojson', data: fc(zones) });
            if (record.geometry.cone) {
                map.addSource('u-cone', { type: 'geojson', data: fc([{ type: 'Feature', properties: {}, geometry: record.geometry.cone }]) });
                map.addLayer({ id: 'u-cone-fill', type: 'fill', source: 'u-cone', paint: { 'fill-color': '#5C677D', 'fill-opacity': 0.07 } }, under);
                map.addLayer({ id: 'u-cone', type: 'line', source: 'u-cone', paint: { 'line-color': '#5C677D', 'line-width': 1.2, 'line-dasharray': [3, 2], 'line-opacity': 0.85 } }, under);
            }
            // nested swaths: each fill adds to the one below, so the core reads darkest
            map.addLayer({ id: 'u-zone-fill', type: 'fill', source: 'u-zones', paint: {
                'fill-color': ['match', ['get', 'zone'], '120', '#E8590C', '90', '#FF922B', '#FFC078'],
                // full wash at storm scale; at town scale the picture underneath must read
                'fill-opacity': ['interpolate', ['linear'], ['zoom'],
                    7, ['match', ['get', 'zone'], '120', 0.26, '90', 0.2, 0.16],
                    10, ['match', ['get', 'zone'], '120', 0.07, '90', 0.05, 0.04]] } }, under);
            map.addLayer({ id: 'u-zone60-line', type: 'line', source: 'u-zones', filter: ['==', ['get', 'zone'], '60'], paint: { 'line-color': '#E8590C', 'line-width': 1.3, 'line-dasharray': [3, 2] } }, under);
            map.addLayer({ id: 'u-zone-line', type: 'line', source: 'u-zones', filter: ['!=', ['get', 'zone'], '60'], paint: {
                'line-color': ['match', ['get', 'zone'], '120', '#9A2A06', '#C2410C'], 'line-width': ['match', ['get', 'zone'], '120', 2.6, 1.9] } }, under);
            // labels on top so they win placement over basemap names
            map.addLayer({ id: 'u-zone-label', type: 'symbol', source: 'u-zones', layout: {
                'symbol-placement': 'line', 'text-field': ['concat', ['get', 'zone'], ' km/h winds forecast'], 'text-size': 11.5, 'text-font': ['Noto Sans Bold'],
                'symbol-spacing': 360, 'text-keep-upright': true, 'text-max-angle': 30, 'text-letter-spacing': 0.02 },
                paint: { 'text-color': ['match', ['get', 'zone'], '120', '#7A1F00', '90', '#9A2A06', '#B5400A'], 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 } });
            if (record.geometry.cone) {
                map.addLayer({ id: 'u-cone-label', type: 'symbol', source: 'u-cone', layout: {
                    'symbol-placement': 'line', 'text-field': 'forecast cone · where the centre may go', 'text-size': 10.5, 'text-font': ['Noto Sans Italic'],
                    'symbol-spacing': 480, 'text-keep-upright': true, 'text-max-angle': 30 },
                    paint: { 'text-color': '#495057', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } });
            }
            const pts = record.timeline.slice().sort((a, b) => (a.advisory || 0) - (b.advisory || 0) || String(a.time).localeCompare(String(b.time)));
            const obs = pts.filter(p => p.observed), fcst = pts.filter(p => !p.observed);
            const line = (arr) => arr.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: arr.map(p => [p.lon, p.lat]) } }] : [];
            // the forecast line starts where the observations end
            const fcLine = line(obs.length ? [obs[obs.length - 1]].concat(fcst) : fcst);
            map.addSource('u-track', { type: 'geojson', data: fc(line(obs).map(f => Object.assign(f, { properties: { kind: 'obs' } })).concat(fcLine.map(f => Object.assign(f, { properties: { kind: 'fc' } })))) });
            map.addLayer({ id: 'u-track-case', type: 'line', source: 'u-track', paint: { 'line-color': '#FFFFFF', 'line-width': 6, 'line-opacity': 0.9 } });
            map.addLayer({ id: 'u-track-obs', type: 'line', source: 'u-track', filter: ['==', ['get', 'kind'], 'obs'], paint: { 'line-color': '#1F5B34', 'line-width': 3 } });
            map.addLayer({ id: 'u-track-fc', type: 'line', source: 'u-track', filter: ['==', ['get', 'kind'], 'fc'], paint: { 'line-color': '#1F5B34', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
            const WIND = ['step', ['coalesce', ['get', 'wind'], 0], '#74C0FC', 63, '#20C997', 119, '#FCC419', 154, '#FD7E14', 178, '#F03E3E', 209, '#C2255C', 252, '#862E9C'];
            map.addSource('u-steps', { type: 'geojson', data: fc(pts.map(p => ({ type: 'Feature', properties: {
                label: (p.time ? fmtT(p.time).replace(' UTC', '').replace(',', '') : '') + (p.windKmh ? ' · ' + p.windKmh + ' km/h' : '') + (p.observed ? '' : ' · forecast'),
                observed: !!p.observed, wind: p.windKmh || null }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }))) });
            map.addLayer({ id: 'u-steps', type: 'circle', source: 'u-steps', paint: {
                'circle-radius': ['interpolate', ['linear'], ['coalesce', ['get', 'wind'], 0], 0, 3.5, 250, 7.5],
                'circle-color': WIND,
                'circle-stroke-color': ['case', ['get', 'observed'], '#1F5B34', '#868E96'],
                'circle-stroke-width': ['case', ['get', 'observed'], 2, 1.5],
                'circle-opacity': ['case', ['get', 'observed'], 1, 0.8] } });
            map.addLayer({ id: 'u-steps-label', type: 'symbol', source: 'u-steps', minzoom: 4.5, layout: {
                'text-field': ['get', 'label'], 'text-size': 11, 'text-offset': [1.1, 0], 'text-anchor': 'left', 'text-font': ['Noto Sans Regular'], 'text-optional': true, 'text-padding': 4 },
                paint: { 'text-color': ['case', ['get', 'observed'], '#1F5B34', '#5C677D'], 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.8 } });
            const towns = window.EventRecord.towns(record);
            map.addSource('u-towns', { type: 'geojson', data: fc(towns.map(t => ({ type: 'Feature', properties: { name: t.name, zone: t.zone, pop: t.pop }, geometry: { type: 'Point', coordinates: [t.lon, t.lat] } }))) });
            map.addLayer({ id: 'u-towns', type: 'circle', source: 'u-towns', layout: { visibility: 'none' }, paint: { 'circle-radius': ['+', 3, ['get', 'pop']], 'circle-color': '#E8590C', 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 } });
            map.addLayer({ id: 'u-towns-label', type: 'symbol', source: 'u-towns', layout: { visibility: 'none', 'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'], 'text-optional': true }, paint: { 'text-color': '#7A2E00', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.5 } });
        } else if (record.geometry.area) {
            map.addSource('u-zones', { type: 'geojson', data: fc([{ type: 'Feature', properties: {}, geometry: record.geometry.area }]) });
            const ar = areaOf(record);
            map.addLayer({ id: 'u-zone120-fill', type: 'fill', source: 'u-zones', paint: { 'fill-color': ar[1], 'fill-opacity': record.type === 'DR' ? 0.1 : 0.08 } }, under);
            map.addLayer({ id: 'u-zone-line', type: 'line', source: 'u-zones', paint: Object.assign({ 'line-color': ar[1], 'line-width': 2 }, record.type === 'DR' ? { 'line-dasharray': [3, 2] } : {}) }, under);
            map.addLayer({ id: 'u-zone-label', type: 'symbol', source: 'u-zones', layout: { 'symbol-placement': 'line', 'text-field': ar[2], 'text-size': 11, 'text-font': ['Noto Sans Bold'], 'symbol-spacing': 360, 'text-keep-upright': true, 'text-max-angle': 30 },
                paint: { 'text-color': ar[1], 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 } });
            const towns = record.towns || [];
            map.addSource('u-towns', { type: 'geojson', data: fc(towns.map(t => ({ type: 'Feature', properties: { name: t.name, pop: t.pop }, geometry: { type: 'Point', coordinates: [t.lon, t.lat] } }))) });
            map.addLayer({ id: 'u-towns', type: 'circle', source: 'u-towns', layout: { visibility: 'none' }, paint: { 'circle-radius': ['+', 3, ['get', 'pop']], 'circle-color': '#1C7ED6', 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 } });
        }
        showSpace();
        sinkGround();
        relief(true);
        drawTown();
        drawPins();
    };

    const drawTown = () => {
        if (!map) return;
        ['u-town-ring', 'u-town-label'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        if (map.getSource('u-town')) map.removeSource('u-town');
        const ctx = context();
        if (!ctx || (!town && !ctxPlace) || (mapFirst() && !ctxPlace)) return;
        map.addSource('u-town', { type: 'geojson', data: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: ctx.name }, geometry: { type: 'Point', coordinates: ctx.center } }] } });
        map.addLayer({ id: 'u-town-ring', type: 'circle', source: 'u-town', paint: { 'circle-radius': 13, 'circle-color': 'rgba(28,126,214,0.08)', 'circle-stroke-color': '#1C7ED6', 'circle-stroke-width': 3 } });
        map.addLayer({ id: 'u-town-label', type: 'symbol', source: 'u-town', layout: { 'text-field': ['get', 'name'], 'text-size': 13, 'text-offset': [0, 1.4], 'text-anchor': 'top', 'text-font': ['Noto Sans Bold'] }, paint: { 'text-color': '#1C7ED6', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 } });
    };

    const drawPins = () => {
        pins.forEach(p => p.remove()); pins = [];
        if (!record || !map) return;
        if (record.wire && Array.isArray(record.centroid)) {
            const e = document.createElement('div');
            e.className = 'u-storm';
            e.innerHTML = '<i></i><span>' + esc(/fire|flood|quake|drought/i.test(record.name) ? record.name : record.typeLabel + ' ' + record.name) + ' · exact area still loading</span>';
            pins.push(new maplibregl.Marker({ element: e, anchor: 'left', offset: [-14, 0] }).setLngLat(record.centroid).addTo(map));
            return;
        }
        if (record.type === 'TC' && record.latestObs) {
            const o = record.latestObs;
            const near = window.Gazetteer && window.Gazetteer.nearest(o.lat, o.lon, 60);
            const e = document.createElement('div');
            e.className = 'u-storm';
            e.innerHTML = '<i>' + (record.name === 'ARNAB-26' ? '' : '') + '</i><span>' + esc(record.typeLabel + ' ' + record.name) + ' · ' + (near ? 'near ' + esc(near.name) : 'at sea, no town within 60 km') + ' · ' + esc(fmtT(o.time)) + (o.windKmh ? ' · ' + o.windKmh + ' km/h' : '') + ' · observed</span>';
            pins.push(new maplibregl.Marker({ element: e, anchor: 'left', offset: [-14, 0] }).setLngLat([o.lon, o.lat]).addTo(map));
            const t = town;
            if (t && t.trackAt) {
                const pt = record.timeline.find(p => p.time === t.trackAt);
                if (pt) {
                    const m = document.createElement('div');
                    m.className = 'u-approach';
                    m.innerHTML = '<i></i><span>Closest approach to ' + esc(t.name) + ' · ' + esc(fmtT(t.trackAt)) + ' · forecast</span>';
                    pins.push(new maplibregl.Marker({ element: m, anchor: 'top', offset: [0, 8] }).setLngLat([pt.lon, pt.lat]).addTo(map));
                }
            }
        }
        const spots = [];
        if (record.type === 'TC') {
            const z = record.geometry.zones;
            const big = ((z['120'] && z['120'].towns) || (z['90'] && z['90'].towns) || [])[0];
            if (big) spots.push({ key: 'towns', n: 1, at: [big.lon, big.lat], tip: 'Which towns are inside the forecast wind area?' });
            const ctx = context();
            if (ctx) spots.push({ key: 'rain', n: 2, at: [ctx.center[0] + 0.12, ctx.center[1] - 0.08], tip: 'What will the rain and the sea do here?' });
            const next = record.forecast[0] || record.latestObs;
            if (next) spots.push({ key: 'change', n: 3, at: [next.lon, next.lat], tip: 'How has this place changed over the years?' });
        } else if (record.centroid) {
            spots.push({ key: 'change', n: 1, at: record.centroid, tip: 'How has this place changed over the years?' });
        }
        if (mapFirst()) return;
        for (const s of spots) {
            const e = document.createElement('button');
            e.type = 'button'; e.className = 'u-pin'; e.title = s.tip; e.setAttribute('aria-label', s.tip);
            e.innerHTML = '<b>' + s.n + '</b>';
            e.addEventListener('click', (ev) => { ev.stopPropagation(); openQuestion = s.key; render(); lightQuestion(s.key); const d = document.querySelector('details.u-q[data-q="' + s.key + '"]'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'center' }); } });
            pins.push(new maplibregl.Marker({ element: e, anchor: 'bottom' }).setLngLat(s.at).addTo(map));
        }
    };

    /** A question lights what it is about and dims the rest; the panel matches. */
    const lightQuestion = (key) => {
        openQuestion = key;
        if (!map) return;
        const vis = (id, on) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
        const op = (id, prop, v) => { if (map.getLayer(id)) map.setPaintProperty(id, prop, v); };
        const dimTrack = key === 'towns';
        vis('u-towns', key === 'towns'); vis('u-towns-label', key === 'towns');
        op('u-track-obs', 'line-opacity', dimTrack ? 0.25 : 1); op('u-track-fc', 'line-opacity', dimTrack ? 0.25 : 1); op('u-steps', 'circle-opacity', dimTrack ? 0.25 : ['case', ['get', 'observed'], 1, 0.8]); op('u-steps-label', 'text-opacity', dimTrack ? 0.2 : 1);
        op('u-zone-line', 'line-opacity', key === 'rain' ? 0.35 : 1); op('u-zone120-line', 'line-opacity', key === 'rain' ? 0.3 : 0.9);
        if (key === 'rain' && window.TerrainLens && window.TerrainLens.quickGrid) window.TerrainLens.quickGrid(context());
        if (key !== 'rain' && window.TerrainLens && window.TerrainLens.clearQuickGrid) window.TerrainLens.clearQuickGrid();
        pins.forEach((p, i) => p.getElement().classList.toggle('on', !!key && p.getElement().title === ({ towns: 'Which towns are inside the forecast wind area?', rain: 'What will the rain and the sea do here?', change: 'How has this place changed over the years?' })[key]));
    };

    const fitEvent = () => {
        if (!map || !record) return;
        let b = null;
        const extend = (geom) => { if (!geom) return; const bb = window.EventRecord.bboxOf(geom); if (!isFinite(bb[0])) return; b = b ? [Math.min(b[0], bb[0]), Math.min(b[1], bb[1]), Math.max(b[2], bb[2]), Math.max(b[3], bb[3])] : bb; };
        // The land first: the towns inside the zones, the selected place and the
        // storm's latest observed position. A whole swath is mostly open sea.
        const towns = window.EventRecord.towns(record);
        if (towns.length) {
            const lons = towns.map(t => t.lon), lats = towns.map(t => t.lat);
            b = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
            if (record.latestObs) b = [Math.min(b[0], record.latestObs.lon), Math.min(b[1], record.latestObs.lat), Math.max(b[2], record.latestObs.lon), Math.max(b[3], record.latestObs.lat)];
        } else if (record.type === 'TC') { const z = record.geometry.zones; extend(z['90'] && z['90'].geometry); extend(z['120'] && z['120'].geometry); }
        else extend(record.geometry.area);
        if (!b && record.centroid) b = [record.centroid[0] - 1, record.centroid[1] - 1, record.centroid[0] + 1, record.centroid[1] + 1];
        if (!b) return;
        const panelW = window.innerWidth > 1100 && !mapFirst() ? 440 : 0;
        map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: mapFirst() ? (window.innerWidth < 760 ? { top: 80, bottom: Math.min(440, window.innerHeight * 0.58), left: 24, right: 24 } : { top: 80, bottom: 50, left: 420, right: 90 }) : { top: 120, bottom: 140, left: 110, right: panelW + 40 }, pitch: 0, bearing: 0, duration: 1400, maxZoom: 9 });
    };

    // ============================================================
    //  Permalink state and entry points
    // ============================================================

    const stateString = () => {
        const parts = [];
        if (record) parts.push('e=' + record.type + ':' + record.id + ':' + record.episode);
        const ctx = context();
        if ((town || ctxPlace) && ctx) parts.push('p=' + ctx.center[0].toFixed(3) + ',' + ctx.center[1].toFixed(3) + ',' + encodeURIComponent(ctx.name));
        parts.push('m=' + (mode === 'investigate' ? 'i' : 'u'));
        parts.push('st=' + step);
        return parts.join('&');
    };
    const writeState = () => {
        if (!wired) return;
        try {
            const hash = location.hash.replace(/^#/, '').split('&').filter(p => !/^(e|p|m|st)=/.test(p));
            history.replaceState(null, '', '#' + hash.concat(stateString().split('&')).join('&'));
        } catch (e) { /* sandboxed */ }
    };
    const readState = () => {
        const hash = location.hash.replace(/^#/, '');
        const get = (k) => { const m = hash.split('&').find(p => p.startsWith(k + '=')); return m ? m.slice(k.length + 1) : null; };
        const e = get('e'), p = get('p'), m = get('m');
        if (m === 'i') setMode('investigate');
        if (e) {
            const [type, id, episode] = e.split(':');
            const pl = p ? p.split(',') : null;
            open({ type, id, episode, townName: pl ? decodeURIComponent(pl[2] || '') : null });
        } else if (p) {
            const pl = p.split(',');
            openPlace({ lon: Number(pl[0]), lat: Number(pl[1]), name: decodeURIComponent(pl[2] || 'this place') });
        }
    };

    /** Add an "Understand" button to every GDACS card in the Events list. */
    const decorateAlerts = () => {
        const list = window.EcoLensRenderedAlerts || [];
        document.querySelectorAll('#alerts-body .ev-card').forEach((card, i) => {
            const a = list[i];
            if (!a || !a.gdacs || !a.gdacs.id || card.querySelector('.ev-understand')) return;
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'alert-card-action ev-go ev-understand'; b.textContent = 'Understand';
            b.addEventListener('click', (ev) => { ev.stopPropagation(); open({ type: a.gdacs.type, id: a.gdacs.id, episode: a.gdacs.episode }); });
            const host = card.querySelector('.ev-actions');
            if (host) host.prepend(b);
        });
    };

    const init = (m) => {
        map = m;
        buildShell();
        setMode('understand');
        wired = true;
        ['EOLayers', 'EOSwipe', 'EOChange', 'ThenView', 'TerrainLens', 'OSMInfra', 'WildlifeLens', 'CountryLens', 'HazardLegend'].forEach(n => { try { if (window[n] && window[n].init) window[n].init(map); } catch (e) { console.warn('[Understand] ' + n + '.init failed:', e); } });
        // a region layer on or off: the key says what it shows
        // (on a phone the key stays as the reader left it: open, it covers the small map)
        if (window.RegionWatch) window.RegionWatch.init(map, (k) => { if (k && window.innerWidth >= 760) keyChoice = true; renderStatus(); });
        // the key follows the map: any layer added or removed refreshes it (at most every 400 ms)
        let keyT = null, keySig = '';
        map.on('styledata', () => {
            if (keyT || !document.body.classList.contains('understand-open')) return;
            keyT = setTimeout(() => {
                keyT = null;
                const sig = ((map.getStyle() && map.getStyle().layers) || []).map(l => l.id).filter(id => /^(wild-|osm-infra|eo-event-|u-relief|u-rel|rw-|tl-)/.test(id)).join(',');
                if (sig !== keySig) { keySig = sig; renderStatus(); }
            }, 400);
        });
        document.addEventListener('ecolens:alerts', decorateAlerts);
        // the world-hazard layers and an opened event's extra layer arrive later: say what they show
        document.addEventListener('ecolens:world-hazards', (e) => { if (!record && !ctxPlace) return; renderStatus(); if (record && e.detail && e.detail.event && step !== 3) render(); });
        decorateAlerts();
        // If the gazetteer arrived after the event opened, the towns are missing: rebuild the record once.
        document.addEventListener('ecolens:gazetteer', () => {
            if (record && !record.wire && !window.EventRecord.towns(record).length) open({ type: record.type, id: record.id, episode: record.episode });
        });
        // a click on a GDACS circle opens the record instead of a popup
        map.on('click', 'intel-gdacs-circles', (e) => {
            const p = e.features && e.features[0] && e.features[0].properties;
            if (!p || !p.event_id) return;
            setTimeout(() => document.querySelectorAll('.maplibregl-popup').forEach(x => x.remove()), 30);
            open({ type: p.event_type, id: p.event_id, episode: p.episode_id || undefined });
        });
        // Any town or neighbourhood name on the map, anywhere in the world, opens that place.
        const CITY = { city: 11, town: 12, village: 13, suburb: 13, borough: 13, quarter: 13.5, neighbourhood: 13.5 };
        const cityAt = (pt) => {
            const free = map.getCanvas().style.cursor, b = document.body.classList;
            if ((free && free !== 'pointer' && free !== 'grab') || b.contains('in-scene') || b.contains('then-open')) return null;
            const st = map.getStyle(); if (!st) return null;
            const hit = map.queryRenderedFeatures([[pt.x - 5, pt.y - 5], [pt.x + 5, pt.y + 5]]);
            // an event, a pin or a drawn shape under the pointer keeps the click
            if (hit.some(f => f.layer.type !== 'raster' && (st.sources[f.source] || {}).type === 'geojson')) return null;
            return hit.find(f => f.sourceLayer === 'place' && f.properties.class in CITY && f.geometry.type === 'Point') || null;
        };
        map.on('click', (e) => {
            const f = cityAt(e.point); if (!f) return;
            const q = f.properties, at = f.geometry.coordinates, n = window.Gazetteer && window.Gazetteer.nearest ? window.Gazetteer.nearest(at[1], at[0], 80) : null;
            if (window.Explain && window.Explain.on()) window.Explain.stop();
            openPlace({ lon: at[0], lat: at[1], name: q['name:en'] || q['name:latin'] || q.name, region: n ? n.region : '' });
            map.flyTo({ center: at, zoom: Math.max(map.getZoom(), CITY[q.class]), pitch: 0, bearing: 0, duration: 1800, essential: true });
        });
        let over = 0;
        map.on('mousemove', (e) => { if (over || map.isMoving()) return; over = setTimeout(() => { over = 0; const c = map.getCanvas(), f = cityAt(e.point); if (f && !c.style.cursor) { c.style.cursor = 'pointer'; c.dataset.city = '1'; } else if (!f && c.dataset.city) { if (c.style.cursor === 'pointer') c.style.cursor = ''; delete c.dataset.city; } }, 90); });
        map.on('style.load', () => setTimeout(() => { if (record) { drawEvent(); } }, 700));
        // a searched place becomes the context without an event
        const search = el('mh-search-input');
        if (search) {
            const origFly = window.MapCore && window.MapCore.flyToResult;
            document.addEventListener('ecolens:place-searched', (e) => {
                const p = e.detail; if (!p) return;
                window.__ecolensChose = Date.now();   // the start-up place must not replace this one
                const wasThen = window.ThenView && window.ThenView.isOpen();
                const wasTerrain = window.TerrainLens && window.TerrainLens.isOpen();
                if (wasThen) window.ThenView.close();
                if (wasTerrain) window.TerrainLens.close();
                if (window.Scenes && window.Scenes.closePanel) { try { window.Scenes.close(); window.Scenes.closePanel(); } catch (err) { /* no panel */ } }
                // only a place the reader searched for is where the next visit starts
                try { localStorage.setItem('ecolens-home', JSON.stringify({ lon: p.lon, lat: p.lat, name: p.name, region: p.region || '' })); } catch (err) { /* private mode */ }
                // whatever fails while a place opens, the map still goes where the reader asked
                try { openPlace(p); } catch (err) { console.error('[Understand] place failed to open:', err); tell(); }
                if (wasThen) { goStep(2); return; }
                if (wasTerrain) { goStep(3); window.TerrainLens.open(context()); return; }
                const big = p.bbox ? Math.abs(p.bbox[2] - p.bbox[0]) + Math.abs(p.bbox[3] - p.bbox[1]) : 0;
                map.flyTo({ center: [p.lon, p.lat], zoom: big > 8 ? 6 : big > 2 ? 8 : big > 0.5 ? 10 : 11.5, pitch: 0, bearing: 0, duration: 1800, essential: true });
            });
            void origFly;
        }
        // Whatever is selected in the Events drawer or on the map becomes the
        // context of the step bar: a GDACS event opens as a record, anything
        // else (a volcano, a fire cluster, a quake) as the place it sits on.
        document.addEventListener('ecolens:selected', (e) => {
            const d = e.detail; if (!d || !isFinite(d.lon) || !isFinite(d.lat)) return;
            const pr = d.props || {};
            const near = window.Gazetteer && window.Gazetteer.nearest ? window.Gazetteer.nearest(d.lat, d.lon, 80) : null;
            const isQuake = d.hazardType === 'earthquakes';
            const label = String((isQuake || /\b(alert|warning|watch|advisory|detection)\b/i.test(pr.event || pr.name || d.title || '')) && near ? near.name : pr.name || pr.event || d.title || (near ? near.name : 'this place')).replace(/\s*·.*$/, '');
            const p = { lon: d.lon, lat: d.lat, name: label, region: near ? near.region : '', selectedKind: d.hazardType, quake: isQuake ? pr : null };
            if (mode === 'understand') {
                if (pr.event_id && pr.event_type) open({ type: pr.event_type, id: pr.event_id, episode: pr.episode_id || undefined });
                else openPlace(p);
                return;
            }
            // Investigate keeps its drawer and brief; the context follows quietly.
            record = null; town = null; ctxPlace = p; clearLenses(); clearEvent(); quietOtherHazards(false);
            setStep(1); renderStatus();
            const c = el('sb-ctx'); if (c) c.textContent = label;
            writeState();
        });
        // The permalink module rewrites the whole hash on every camera move;
        // ride on its serializer so the event, place, mode and step survive.
        const hookPermalink = () => {
            const P = window.Permalink;
            if (!P || P.__understandWrapped) { if (!P) setTimeout(hookPermalink, 800); return; }
            const orig = P.serialize;
            P.serialize = function () { const base = orig.apply(this, arguments); return base ? base + '&' + stateString() : base; };
            P.__understandWrapped = true;
        };
        hookPermalink();
        readState();
        // The map-first view opens on the world and lets the reader choose.
        if (!/[#&](e|p)=/.test(location.hash) && !document.body.classList.contains('voice')) {
            // Local first, without a wait: the browser's location when it is
            // already allowed, else the last place the reader searched. When
            // neither is known the biggest alert opens at once, and the
            // reader's own place follows when the browser answers: in its
            // stead if they have not touched anything yet, else as a strip
            // at the top of the panel.
            let home = null;
            try { home = JSON.parse(localStorage.getItem('ecolens-home') || 'null'); } catch (e) { /* none */ }
            let touched = false;
            ['pointerdown', 'wheel', 'keydown', 'touchstart'].forEach(t => window.addEventListener(t, () => { touched = true; }, { once: true, capture: true }));
            const locate = (ms) => new Promise((resolve) => {
                if (!navigator.geolocation) return resolve(null);
                let done = false;
                const once = (v) => { if (!done) { done = true; resolve(v); } };
                navigator.geolocation.getCurrentPosition((pos) => once({ lon: pos.coords.longitude, lat: pos.coords.latitude }), () => once(null), { timeout: ms, maximumAge: 600000 });
                setTimeout(() => once(null), ms + 500);
            });
            const nearest = async (c) => {
                if (!c) return null;
                if (window.Gazetteer && window.Gazetteer.ready) { try { await window.Gazetteer.ready; } catch (e) { /* fall through */ } }
                const n = window.Gazetteer && window.Gazetteer.nearest ? window.Gazetteer.nearest(c.lat, c.lon, 80) : null;
                return n ? { lon: n.lon, lat: n.lat, name: n.name, region: n.region || '' } : null;
            };
            // the reader already went somewhere (search, a shared place, the start screen): start-up stands down
            const chose = () => !!(window.__ecolensShellFlew || window.__ecolensChose);
            const openBiggest = (attempt) => {
                if (record || ctxPlace || chose()) return;
                const best = biggestEvent();
                if (best) { open({ type: best.event_type, id: best.event_id, episode: best.episode_id || undefined }); return; }
                if (attempt < 40) setTimeout(() => openBiggest(attempt + 1), 1500);
            };
            (async () => {
                let allowed = null;
                try { allowed = navigator.permissions ? (await navigator.permissions.query({ name: 'geolocation' })).state : null; } catch (e) { /* not supported */ }
                if (allowed === 'granted') {
                    const here = await nearest(await locate(4000));
                    if (record || ctxPlace || chose()) return;
                    if (here) { arrive(here, 'the browser location'); return; }
                }
                if (home && isFinite(home.lon) && isFinite(home.lat)) { if (!record && !ctxPlace && !chose()) arrive(home, 'the last searched place'); return; }
                openBiggest(0);
                if (allowed === 'denied' || allowed === 'granted' || !navigator.geolocation) return;
                const here = await nearest(await locate(30000));
                if (!here || ctxPlace || chose()) return;
                if (!touched) { arrive(here, 'the browser location'); return; }
                localOffer = here;
                if (record && step === 1) render();
            })();
        }
        // The live block follows the hazard layers as they land.
        let nowTimer = null;
        map.on('sourcedata', (e) => {
            if (!nowNode || !e.isSourceLoaded || !/^(fires-source|earthquakes-source|intel-gdacs-source)$/.test(e.sourceId || '')) return;
            clearTimeout(nowTimer); nowTimer = setTimeout(refreshNow, 1500);
        });
        ready = true;
        console.log('[Understand] ready');
    };

    // Start once the map exists and has its style.
    const boot = () => {
        const m = window.ecoMap;
        if (m && m.isStyleLoaded && m.isStyleLoaded() && window.EventRecord && window.EOCatalog) { init(m); return; }
        setTimeout(boot, 400);
    };
    if (typeof window !== 'undefined') boot();

    /** A map the card's buttons draw for the open place; the same button takes it off. */
    const layer = (key) => { if (!pulse || record || !window.RegionWatch) return; pulse.__auto = true; window.RegionWatch.show(pulse, key); tell(); };

    /** Explain draws its own maps: the week's layer steps aside. */
    const quiet = () => { if (pulse) pulse.__auto = true; if (window.RegionWatch) window.RegionWatch.hide(); };
    const region = () => { const R = pulse && pulse.region; return R && !R.error ? { cc: R.cc, country: R.country, name: R.name } : null; };

    /** The full report: the pieces the map-first view held back. The satellite
        picture stays out: it covered the warned areas the text was about. */
    const deepen = () => { if (record) drawEvent(); else drawTown(); if (record && window.WorldHazards && !record.wire) window.WorldHazards.forRecord(record); render(); renderStatus(); fitEvent(); };

    return { week, layer, quiet, region, deepen, distKm, open, openPlace, close, selectTown, context, goStep, setMode, render, state: stateString, isReady: () => ready && (!window.ThenView || window.ThenView.isReady()), record: () => record, town: () => town, lightQuestion };
})();

window.Understand = Understand;
