/* ============================================================
   EcoLens EO swipe — a true spatial before/after.

   The existing SwipeCompare crossfades opacities. Imagery needs a
   real clip: the left of the handle is one date, the right is the
   other, same ground. MapLibre draws one canvas, so a second map,
   locked to the first, carries the "before" scene and is clipped
   with CSS. Both maps run the same basemap so labels and coastlines
   match on both sides. While a swipe is open the view is flat (pitch
   0, no terrain) so the two canvases align to the pixel; the camera
   is restored on exit.

   Three ways to compare, after the map-comparison studies (Lobo et
   al., CHI 2015: a see-through overlay beat the swipe overall; readers
   also like flicking between the two): Swipe, the divider; Fade, the
   earlier picture over the later one with a slider for how see-through
   it is; Hold, press to see only the earlier picture.

   A single scene is one tile of a pass, and at a tile edge it leaves
   the basemap showing; a scene side is drawn as the whole pass instead
   (EOCatalog.dayMosaic) whenever the catalogue can register it.
   ============================================================ */

const EOSwipe = (() => {
    'use strict';

    let main = null;
    let side = null;          // the second map
    let wrap = null;
    let handle = null;
    let tagL = null, tagR = null;
    let cmp = null;           // the compare controls: Swipe | Fade, the fade slider, Hold
    let pos = 50;
    let activeSpec = null;
    let saved = null;         // camera + terrain to restore
    let syncing = false;
    let dragging = false;
    let touched = false;      // the reader moved the handle: no demonstration sweep
    let ask = 0;              // the latest start/update; a slower picture lookup is dropped
    let view = 'swipe';       // 'swipe': the handle splits the map; 'fade': the earlier picture over the later
    let fade = 50;            // 0 shows only the earlier picture, 100 only the later
    let holding = false;      // Hold is pressed: the earlier picture alone
    // The side map's style has loaded. Not isStyleLoaded(): that is false while
    // any tiles are loading, and a new picture then waited for a style.load that
    // never came again, so the left side kept the previous picture.
    let sideReady = false;
    const overlays = new Map(); // drawings shown on both sides: id → { src, lay }

    const el = (id) => document.getElementById(id);

    const buildDom = () => {
        if (wrap) return;
        wrap = document.createElement('div');
        wrap.id = 'eo-swipe';
        wrap.hidden = true;
        wrap.innerHTML =
            '<div id="eo-swipe-map" aria-hidden="true"></div>' +
            '<div id="eo-swipe-handle" role="slider" aria-label="Move the divider between the two dates" tabindex="0" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"><i></i><b>⟷</b><em>Drag</em></div>' +
            '<span class="eo-swipe-tag left" id="eo-swipe-tag-l"></span>' +
            '<span class="eo-swipe-tag right" id="eo-swipe-tag-r"></span>' +
            '<div id="eo-compare" role="group" aria-label="How to compare the two pictures">' +
                '<div class="eo-cmp-fade" hidden><button type="button" class="eo-cmp-end" data-blit="0" title="Show only this picture"></button>' +
                    '<input type="range" min="0" max="100" step="1" value="50" aria-label="Fade from the earlier picture to the later one">' +
                    '<button type="button" class="eo-cmp-end" data-blit="100" title="Show only this picture"></button></div>' +
                '<div class="eo-cmp-row">' +
                    '<div class="eo-cmp-mode"><button type="button" data-view="swipe" class="on" title="A divider: one picture on each side of it">Swipe</button>' +
                        '<button type="button" data-view="fade" title="One picture over the other: slide to see through it">Fade</button></div>' +
                    '<button type="button" class="eo-cmp-hold" aria-pressed="false" title="Press and hold to see only the earlier picture; let go to come back">Hold to see <span>before</span></button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(wrap);
        // The earlier picture lives inside the main map's container, under its
        // controls: the main map is its own stacking layer, so nothing in it can
        // rise above a picture drawn over it from outside.
        const sideEl = el('eo-swipe-map');
        sideEl.hidden = true;
        main.getContainer().appendChild(sideEl);
        handle = el('eo-swipe-handle');
        tagL = el('eo-swipe-tag-l');
        tagR = el('eo-swipe-tag-r');
        cmp = el('eo-compare');

        const pct = (clientX) => { const r = main.getContainer().getBoundingClientRect(); return Math.max(3, Math.min(97, (clientX - r.left) / r.width * 100)); };
        handle.addEventListener('pointerdown', (e) => { dragging = true; touched = true; handle.setPointerCapture(e.pointerId); e.preventDefault(); });
        handle.addEventListener('pointermove', (e) => { if (dragging) setPosition(pct(e.clientX)); });
        handle.addEventListener('pointerup', () => { dragging = false; });
        handle.addEventListener('pointercancel', () => { dragging = false; });
        handle.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowLeft') { touched = true; setPosition(pos - 2); }
            if (e.key === 'ArrowRight') { touched = true; setPosition(pos + 2); }
        });

        cmp.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
        const range = cmp.querySelector('input[type="range"]');
        range.addEventListener('input', () => { fade = Number(range.value); applyView(); });
        cmp.querySelectorAll('[data-blit]').forEach(b => b.addEventListener('click', () => { fade = Number(b.dataset.blit); range.value = String(fade); applyView(); }));
        const hb = cmp.querySelector('.eo-cmp-hold');
        const hold = (on) => { if (holding === on) return; holding = on; touched = true; applyView(); };
        hb.addEventListener('pointerdown', (e) => { e.preventDefault(); try { hb.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ } hold(true); });
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(t => hb.addEventListener(t, () => hold(false)));
        hb.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); hold(true); } });
        hb.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); hold(false); } });
        hb.addEventListener('blur', () => hold(false));
        hb.addEventListener('contextmenu', (e) => e.preventDefault());
    };

    // The map is not always the whole window (the panel sits beside it, or under
    // it on a phone): the handle and its labels cover the map and nothing else.
    const frame = () => {
        if (!wrap || !main) return;
        const r = main.getContainer().getBoundingClientRect();
        wrap.style.left = r.left + 'px'; wrap.style.top = r.top + 'px'; wrap.style.right = 'auto'; wrap.style.bottom = 'auto';
        wrap.style.width = r.width + 'px'; wrap.style.height = r.height + 'px';
    };

    // The side map shows the earlier picture: clipped left of the handle (Swipe),
    // whole and see-through (Fade), or whole and opaque (Hold).
    const applyView = () => {
        const sideEl = el('eo-swipe-map');
        if (!sideEl || !wrap) return;
        const whole = holding || view === 'fade';
        sideEl.style.clipPath = whole ? 'none' : 'inset(0 ' + (100 - pos) + '% 0 0)';
        sideEl.style.opacity = !holding && view === 'fade' ? String(1 - fade / 100) : '1';
        wrap.classList.toggle('fade', view === 'fade');
        wrap.classList.toggle('holding', holding);
        tagL.style.opacity = !holding && view === 'fade' ? String(0.45 + 0.55 * (1 - fade / 100)) : '';
        tagR.style.opacity = holding ? '0.35' : view === 'fade' ? String(0.45 + 0.55 * fade / 100) : '';
        if (cmp) {
            cmp.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === view));
            cmp.querySelector('.eo-cmp-fade').hidden = view !== 'fade';
            const hb = cmp.querySelector('.eo-cmp-hold');
            hb.classList.toggle('on', holding);
            hb.setAttribute('aria-pressed', holding ? 'true' : 'false');
        }
    };

    const setView = (v) => {
        view = v === 'fade' ? 'fade' : 'swipe';
        touched = true;
        applyView();
    };

    const setPosition = (p) => {
        pos = Math.max(3, Math.min(97, p));
        if (handle) { handle.style.left = pos + '%'; handle.setAttribute('aria-valuenow', String(Math.round(pos))); }
        applyView();
    };

    const cameraOf = (m) => ({ center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() });
    const follow = () => {
        if (syncing || !side) return;
        syncing = true;
        try { side.jumpTo(cameraOf(main)); } finally { syncing = false; }
    };

    const sideStyle = () => {
        // Same basemap as the main map, minus every data layer EcoLens adds
        // (anything whose source we created) and minus 3D pieces.
        const st = main.getStyle();
        const keepSources = {};
        for (const [name, src] of Object.entries(st.sources || {})) {
            if (src.type === 'vector' || (src.type === 'raster' && !/^eo-|-source$|^scene-|^space-/.test(name))) keepSources[name] = src;
        }
        const layers = (st.layers || []).filter(l => !l.source || keepSources[l.source])
            .filter(l => !/^3d-buildings|^hillshade|^graticule|^scene-|^eo-|^space-/.test(l.id) && l.type !== 'fill-extrusion');
        return { version: 8, glyphs: st.glyphs, sprite: st.sprite, sources: keepSources, layers };
    };

    // A side can carry `fast` tiles too: a quick picture drawn underneath while
    // the full one (tiles) loads over it, tile by tile.
    const addSideLayer = (spec) => {
        if (!side || !spec) return;
        ['eo-swipe-left', 'eo-swipe-left-fast'].forEach(id => { if (side.getLayer(id)) side.removeLayer(id); if (side.getSource(id + '-src')) side.removeSource(id + '-src'); });
        // under the shared drawings and the labels
        const over = Array.from(overlays.keys()).find(id => side.getLayer(id)) || labelOf(side);
        const put = (id, tiles) => {
            // a view this satellite cannot make (no address) leaves the basemap showing
            tiles = (tiles || []).filter(Boolean);
            if (!tiles.length) return;
            const src = { type: 'raster', tiles, tileSize: 256, maxzoom: spec.maxzoom || 16, attribution: spec.attribution || '' };
            if (spec.bounds) src.bounds = spec.bounds;
            side.addSource(id + '-src', src);
            side.addLayer({ id, type: 'raster', source: id + '-src',
                paint: { 'raster-opacity': spec.opacity != null ? spec.opacity : 1, 'raster-fade-duration': 100 } }, over);
        };
        if (spec.fast) put('eo-swipe-left-fast', spec.fast);
        put('eo-swipe-left', spec.tiles);
    };
    const showRight = (spec) => {
        const ok = (t) => !!(t && t.filter(Boolean).length);
        if (!ok(spec.tiles)) { window.EOLayers.hide('swipe-right'); window.EOLayers.hide('swipe-right-fast'); return; }
        if (!ok(spec.fast)) spec = Object.assign({}, spec, { fast: undefined });
        if (spec.fast) window.EOLayers.show('swipe-right-fast', Object.assign({ where: 'labels' }, spec, { tiles: spec.fast, label: spec.label }));
        else window.EOLayers.hide('swipe-right-fast');
        window.EOLayers.show('swipe-right', Object.assign({ where: 'labels' }, spec));
        // Above every picture showing (the city's satellite picture sits above the
        // basemap's first labels, and covered the comparison), then the drawings
        // above the comparison.
        const top = aboveImagery(main);
        ['eo-swipe-right-fast', 'eo-swipe-right'].concat(Array.from(overlays.keys())).forEach(id => { if (main.getLayer(id)) { try { main.moveLayer(id, top); } catch (e) { /* layer gone */ } } });
    };
    const aboveImagery = (m) => {
        const ls = m.getStyle().layers || [];
        let last = -1;
        ls.forEach((l, i) => { if (l.type === 'raster' && i > 1 && !/^eo-swipe-/.test(l.id) && (!l.layout || l.layout.visibility !== 'none')) last = i; });
        for (let i = last + 1; i < ls.length; i++) if (ls[i].type === 'symbol') return ls[i].id;
        return undefined;
    };

    const labelOf = (m) => {
        const ls = m.getStyle().layers || [];
        const sym = ls.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']) || ls.find(l => l.type === 'symbol');
        return sym && sym.id;
    };
    const putOverlay = (id) => {
        const o = overlays.get(id);
        if (!side || !o || !sideReady) return;
        if (side.getLayer(id)) side.removeLayer(id);
        if (side.getSource(id)) side.removeSource(id);
        side.addSource(id, o.src);
        side.addLayer(Object.assign({ source: id }, o.lay, { id }), labelOf(side));
    };

    /** A drawing that belongs on both sides of the handle (the main map draws its own copy). */
    const overlay = (id, src, lay) => {
        overlays.set(id, { src, lay });
        if (side && sideReady) putOverlay(id);
    };
    const clearOverlay = (id) => {
        overlays.delete(id);
        if (side && sideReady) {
            if (side.getLayer(id)) side.removeLayer(id);
            if (side.getSource(id)) side.removeSource(id);
        }
    };

    // Once per browser: the handle sweeps left and right, so the reader sees
    // what it does before touching it.
    const demo = () => {
        if (view !== 'swipe') return;
        try { if (localStorage.getItem('ecolens-swipe-shown')) return; localStorage.setItem('ecolens-swipe-shown', '1'); } catch (e) { return; }
        setTimeout(() => {
            if (touched || !activeSpec || view !== 'swipe') return;
            const t0 = performance.now(), D = 2200, from = pos;
            const step = (t) => {
                if (touched || !activeSpec) return;
                const k = Math.min(1, (t - t0) / D);
                setPosition(from + Math.sin(k * Math.PI * 2) * 18 * (1 - k * 0.3));
                if (k < 1) requestAnimationFrame(step); else setPosition(from);
            };
            requestAnimationFrame(step);
        }, 1400);
    };

    const tileSpec = (s) => {
        if (s.tiles) return Object.assign({ short: (s.label || '').split(' · ')[0] }, s);
        const out = Object.assign({}, s);
        out.tiles = [window.EOCatalog.tileUrl(s.scene, s.product)];
        out.bounds = s.scene.bbox || undefined;
        out.maxzoom = s.scene.gsd <= 10 ? 16 : 14;
        out.label = s.label || window.EOCatalog.describe(s.scene, s.product);
        out.short = s.short || window.EOCatalog.fmtDate(s.scene.datetime);
        out.attribution = s.scene.sensorLabel + ' ' + s.scene.date + ' · ' + s.scene.source;
        return out;
    };
    // A scene side as the whole pass it belongs to; the one scene if that fails.
    const needsPass = (s) => !s.tiles && s.scene && window.EOCatalog.dayMosaic;
    const resolve = (s) => {
        const one = tileSpec(s);
        if (!needsPass(s)) return Promise.resolve(one);
        return window.EOCatalog.dayMosaic(s.scene, s.product)
            .then(d => d ? Object.assign(one, { tiles: [d.tiles], bounds: d.bounds, fast: d.fill ? [d.fill] : undefined,
                attribution: one.attribution + ' · every tile of the pass' + (d.fill ? '; gaps from the same satellites within ' + d.fillDays + ' days' : '') }) : one)
            .catch(() => one);
    };
    // Both sides as tile specs, at once when they already are, else when the passes are registered.
    const resolveBoth = (l, r, then) => {
        const my = ask;
        if (!needsPass(l) && !needsPass(r)) { then(tileSpec(l), tileSpec(r)); return; }
        Promise.all([resolve(l), resolve(r)]).then(([a, b]) => { if (my === ask && activeSpec) then(a, b); });
    };

    const label = (spec, which) => {
        const t = which === 'left' ? tagL : tagR;
        t.textContent = spec.label || (which === 'left' ? 'Before' : 'After');
        if (which === 'left' && cmp) {
            const short = spec.short || 'before';
            cmp.querySelector('.eo-cmp-hold span').textContent = short;
            cmp.querySelector('[data-blit="0"]').textContent = short;
        }
        if (which === 'right' && cmp) cmp.querySelector('[data-blit="100"]').textContent = spec.short || 'after';
    };

    /**
     * start({ left:{scene,product}|{tiles,label,short}, right:{...}, onExit })
     * Left of the handle shows `left`, right shows `right`.
     */
    const start = (spec) => {
        if (!main || !window.EOLayers) return false;
        buildDom();
        ask++;
        holding = false;
        activeSpec = { left: null, right: null, onExit: spec.onExit };

        if (!saved) {
            saved = { camera: cameraOf(main), terrain: main.getTerrain ? main.getTerrain() : null };
            try { main.setTerrain(null); } catch (e) { /* no terrain */ }
            if (main.getPitch() || main.getBearing()) main.easeTo({ pitch: 0, bearing: 0, duration: 400 });
        }

        frame();
        wrap.hidden = false;
        el('eo-swipe-map').hidden = false;
        // Two maps share MapLibre's image-request cap (16); with slow composite
        // tiles the right side's queue held the left side's back by ten seconds.
        try { if (maplibregl.setMaxParallelImageRequests) maplibregl.setMaxParallelImageRequests(48); } catch (e) { /* older MapLibre */ }
        if (!side) {
            side = new maplibregl.Map({
                container: 'eo-swipe-map', style: sideStyle(), interactive: false, attributionControl: false,
                center: main.getCenter(), zoom: main.getZoom(), bearing: 0, pitch: 0, antialias: false,
                maxTileCacheSize: (navigator.maxTouchPoints > 1 ? 24 : 120),
                pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
            });
            if (window.MapGuard) window.MapGuard.watch(side);
            // style.load, not load: 'load' waits for the basemap tiles, which held
            // the picture back by six seconds or more
            side.once('style.load', () => { sideReady = true; overlays.forEach((o, id) => putOverlay(id)); if (activeSpec && activeSpec.left) addSideLayer(activeSpec.left); });
            main.on('move', follow);
        } else {
            follow();
        }
        label(tileSpec(spec.left), 'left');
        label(tileSpec(spec.right), 'right');
        resolveBoth(spec.left, spec.right, (left, right) => {
            activeSpec.left = left; activeSpec.right = right;
            showRight(right);
            // The side map keeps its basemap between swipes: setStyle() with
            // an unchanged style diffs silently and never fires style.load.
            // before the side map is ready, its style.load adds activeSpec.left
            if (sideReady) addSideLayer(left);
            label(left, 'left'); label(right, 'right');
        });
        setPosition(pos);
        document.body.classList.add('eo-swipe-open');
        demo();
        watchLoading();
        return true;
    };

    // "loading the picture…" on a side until its tiles are in
    let loadTimer = null;
    const watchLoading = () => {
        clearInterval(loadTimer);
        const t0 = Date.now();
        const tick = () => {
            if (!activeSpec) { clearInterval(loadTimer); return; }
            let l = false, r = false;
            const done = (m, ids) => ids.some(id => m && m.getSource(id) && m.isSourceLoaded(id));
            try { l = !!activeSpec.left && done(side, ['eo-swipe-left-fast-src', 'eo-swipe-left-src']); } catch (e) { l = false; }
            try { r = !!activeSpec.right && done(main, ['eo-swipe-right-fast-src', 'eo-swipe-right-src']); } catch (e) { r = false; }
            tagL.classList.toggle('loading', !l);
            tagR.classList.toggle('loading', !r);
            if ((l && r) || Date.now() - t0 > 90000) { clearInterval(loadTimer); tagL.classList.remove('loading'); tagR.classList.remove('loading'); }
        };
        loadTimer = setInterval(tick, 600);
        tick();
    };

    /** Swap only one side while the swipe stays open. */
    const update = (which, s) => {
        if (!activeSpec) return;
        const my = ++ask;
        label(tileSpec(s), which);
        resolve(s).then(spec => {
            if (my !== ask || !activeSpec) return;
            if (which === 'left') { activeSpec.left = spec; addSideLayer(spec); }
            else { activeSpec.right = spec; showRight(spec); }
            label(spec, which);
            watchLoading();
        });
    };

    const stop = () => {
        if (!activeSpec) return;
        const cb = activeSpec.onExit;
        activeSpec = null;
        ask++;
        holding = false;
        if (wrap) wrap.hidden = true;
        if (el('eo-swipe-map')) el('eo-swipe-map').hidden = true;
        if (window.EOLayers) { window.EOLayers.hide('swipe-right'); window.EOLayers.hide('swipe-right-fast'); }
        if (side) {
            try { ['eo-swipe-left', 'eo-swipe-left-fast'].forEach(id => { if (side.getLayer(id)) side.removeLayer(id); }); } catch (e) { /* gone */ }
        }
        Array.from(overlays.keys()).forEach(clearOverlay);
        try { if (maplibregl.setMaxParallelImageRequests) maplibregl.setMaxParallelImageRequests(16); } catch (e) { /* older MapLibre */ }
        document.body.classList.remove('eo-swipe-open');
        applyView();
        if (saved) {
            try { if (saved.terrain && main.getSource(saved.terrain.source)) main.setTerrain(saved.terrain); } catch (e) { /* style changed */ }
            if (saved.camera.pitch || saved.camera.bearing) main.easeTo({ pitch: saved.camera.pitch, bearing: saved.camera.bearing, duration: 400 });
            saved = null;
        }
        if (typeof cb === 'function') cb();
    };

    const isActive = () => !!activeSpec;
    /** Both pictures are in. */
    const settled = () => !!activeSpec && !!activeSpec.left && !tagL.classList.contains('loading') && !tagR.classList.contains('loading');

    const init = (m) => {
        main = m;
        // a basemap switch on the main map: rebuild the side map's basemap to match
        main.on('style.load', () => { if (activeSpec) setTimeout(() => { if (side) { sideReady = false; side.once('style.load', () => { sideReady = true; overlays.forEach((o, id) => putOverlay(id)); if (activeSpec && activeSpec.left) addSideLayer(activeSpec.left); }); side.setStyle(sideStyle(), { diff: false }); } }, 600); });
        const fitSide = () => { frame(); if (side) { side.resize(); follow(); } };
        window.addEventListener('resize', fitSide);
        main.on('resize', fitSide);
        console.log('[EOSwipe] ready');
    };

    return { init, start, update, stop, isActive, settled, setPosition, setView, view: () => view, overlay, clearOverlay, position: () => pos, sideMap: () => side };
})();

window.EOSwipe = EOSwipe;
