/* ============================================================
   ClimateOutlook — "Next" for any place on Earth.

   The published climate projections for the grid square a place sits
   in (about 25 km across): World Bank Climate Change Knowledge Portal,
   CMIP6 ensemble of 28 models, downscaled and bias-corrected by NASA
   NEX-GDDP-CMIP6. ecolens/tools/scenes/build_climate_outlook.py packs
   them into static tiles served at /climate/. Nothing is modelled
   here: each figure is the published value for the square, rounded to
   what is shown, with the spread across models next to it.

   Scenario wording follows the IPCC AR6 WG1 Summary for Policymakers.
   ============================================================ */

const ClimateOutlook = (() => {
    'use strict';

    const ROOT = /\/assets\/assets\//.test(location.pathname) ? '/' : '../../web/';
    const url = (p) => new URL(ROOT + 'climate/' + p, location.href).href;

    const SCEN = [
        { id: 'ssp126', label: 'Low emissions', code: 'SSP1-2.6',
          what: 'CO₂ emissions fall to net zero around 2075' },
        { id: 'ssp245', label: 'Middle', code: 'SSP2-4.5',
          what: 'CO₂ emissions stay near today\'s level until about 2050, then fall' },
        { id: 'ssp370', label: 'High emissions', code: 'SSP3-7.0',
          what: 'CO₂ emissions roughly double by 2100' },
    ];
    const PER = [
        { id: '2050', label: 'Around 2050', years: '2040–2059' },
        { id: '2090', label: 'Around 2090', years: '2080–2099' },
    ];
    const SOURCE = 'World Bank Climate Change Knowledge Portal: CMIP6 ensemble of 28 models (NASA NEX-GDDP-CMIP6), 25 km grid';

    let metaP = null;
    const tiles = new Map();
    const state = { scen: 'ssp245', per: '2050' };

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));

    function meta() {
        if (!metaP) metaP = fetch(url('meta.json')).then(r => {
            if (!r.ok) throw new Error('climate meta ' + r.status);
            return r.json();
        }).catch(e => { metaP = null; throw e; });
        return metaP;
    }

    // A tile is an 8-bit grey PNG, 20 px wide: high bytes of every layer,
    // then low bytes in the same order (see the build script).
    function tile(ty, tx) {
        const key = ty + '_' + tx;
        if (tiles.has(key)) return tiles.get(key);
        const p = fetch(url('t/' + key + '.png')).then(async (r) => {
            // Tiles exist only where there is land. Hosting answers a missing
            // file with the app page (200, text/html), so check the type too.
            if (r.status === 404 || (r.ok && !/^image\//.test(r.headers.get('content-type') || ''))) return null;
            if (!r.ok) throw new Error('climate tile ' + r.status);
            const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
            const c = document.createElement('canvas');
            c.width = bmp.width; c.height = bmp.height;
            const g = c.getContext('2d', { willReadFrequently: true });
            g.drawImage(bmp, 0, 0);
            const rgba = g.getImageData(0, 0, bmp.width, bmp.height).data;
            const grey = new Uint8Array(bmp.width * bmp.height);
            for (let i = 0; i < grey.length; i++) grey[i] = rgba[i * 4];
            return { w: bmp.width, grey };
        }).catch(e => { tiles.delete(key); throw e; });
        tiles.set(key, p);
        return p;
    }

    function reader(m, t, row, col) {
        const n = m.layers.length, C = m.grid.cells;
        const r = row % C, c = col % C;
        const index = new Map(m.layers.map((k, i) => [k, i]));
        return (key) => {
            const i = index.get(key);
            if (i == null) return null;
            const hi = t.grey[(i * C + r) * t.w + c];
            const lo = t.grey[((n + i) * C + r) * t.w + c];
            const raw = (hi << 8) | lo;
            if (raw === 0) return null;
            return (raw - 32768) / m.variables[key.split('.')[0]].scale;
        };
    }

    /** Published values for the grid square at lon/lat (or the nearest land square). */
    async function at(lon, lat) {
        const m = await meta();
        const step = m.grid.step, C = m.grid.cells;
        const row0 = Math.round((90 - lat) / step);
        const col0 = Math.round((lon + 180) / step);
        // The square itself first, then its neighbours: a harbour town can
        // sit in a square the grid counts as sea.
        const tries = [[0, 0]];
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (dr || dc) tries.push([dr, dc]);
        for (const [dr, dc] of tries) {
            const row = row0 + dr;
            const col = ((col0 + dc) % 1440 + 1440) % 1440;
            if (row < 0 || row >= 600) continue;   // tiles stop at 60°S
            const t = await tile(Math.floor(row / C), Math.floor(col / C));
            if (!t) continue;
            const get = reader(m, t, row, col);
            if (get('tas.base') == null) continue;
            return { get, row, col, neighbour: !!(dr || dc), center: [col * step - 180, 90 - row * step] };
        }
        return null;
    }

    // Height of the place itself (Copernicus 90 m DEM via Open-Meteo).
    const elevCache = new Map();
    function placeElevation(lon, lat) {
        const k = lon.toFixed(3) + ',' + lat.toFixed(3);
        if (!elevCache.has(k)) {
            elevCache.set(k, fetch('https://api.open-meteo.com/v1/elevation?latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4),
                { signal: AbortSignal.timeout(8000) })
                .then(r => r.json()).then(j => (j && j.elevation && Number.isFinite(j.elevation[0])) ? j.elevation[0] : null)
                .catch(() => null));
        }
        return elevCache.get(k);
    }

    const n1 = (v) => (Math.round(v * 10) / 10).toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const n0 = (v) => Math.round(v).toLocaleString('en-CA');
    const signed = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + n0(Math.abs(v));
    const days = (v) => n0(v) + (Math.round(v) === 1 ? ' day' : ' days');

    function rows(v, name, elev) {
        const k = (x, pct) => x + '.' + state.scen + '.' + state.per + '.' + (pct || 'median');
        const per = PER.find(p => p.id === state.per);
        const out = [];

        // 1. How much warmer
        const t = v.get(k('tas')), tl = v.get(k('tas', 'p10')), th = v.get(k('tas', 'p90'));
        if (t != null) {
            out.push({ icon: 'heat', title: (t >= 0 ? 'About ' + n1(t) + ' °C warmer' : 'About ' + n1(-t) + ' °C cooler'),
                body: 'on average over ' + per.years + ' than in 1995–2014.' +
                    (tl != null && th != null ? ' The models range from ' + n1(tl) + ' to ' + n1(th) + ' °C.' : '') });
        }

        // 2. Hot days: 35 °C where it already gets there, otherwise 30 °C
        const b35 = v.get('hd35.base'), f35 = v.get(k('hd35'));
        const b30 = v.get('hd30.base'), f30 = v.get(k('hd30'));
        const use35 = (b35 != null && b35 >= 3) || (f35 != null && f35 >= 5);
        const T = use35 ? 35 : 30;
        const b = use35 ? b35 : b30, f = use35 ? f35 : f30;
        const fl = v.get(k(use35 ? 'hd35' : 'hd30', 'p10')), fh = v.get(k(use35 ? 'hd35' : 'hd30', 'p90'));
        const cell = v.get('elev.cell');
        const gap = (elev != null && cell != null) ? cell - elev : 0;
        if (Math.abs(gap) >= 500) {
            // A count of hot days hangs on a threshold, so it does not carry
            // across 500 m of height (a canyon village under mountain ground).
            out.push({ icon: 'heat', quiet: true, title: 'Hot days: not shown for this spot',
                body: 'The ground in this grid square averages about ' + n0(Math.round(Math.abs(gap) / 50) * 50) + ' m ' +
                    (gap > 0 ? 'above ' : 'below ') + name + ', so its count of hot days would not fit the place.' });
        } else if (b != null && f != null) {
            if (Math.round(b) === 0 && Math.round(f) === 0 && (fh == null || Math.round(fh) === 0)) {
                out.push({ icon: 'heat', quiet: true, title: 'Days of ' + T + ' °C or more stay rare',
                    body: 'Fewer than one a year in this grid square, in 1995–2014 and ' + per.years + '.' });
            } else {
                out.push({ icon: 'heat', title: days(f) + ' a year at ' + T + ' °C or hotter',
                    body: (Math.round(f) > Math.round(b) ? 'Up from ' : Math.round(f) < Math.round(b) ? 'Down from ' : 'The same as ') +
                        days(b) + ' a year in 1995–2014.' +
                        (fl != null && fh != null ? ' The models range from ' + n0(fl) + ' to ' + n0(fh) + '.' : '') });
            }
        }

        // 3. Rain and snow over a year
        const p = v.get(k('prpercnt')), pl = v.get(k('prpercnt', 'p10')), ph = v.get(k('prpercnt', 'p90'));
        if (p != null) {
            const r = Math.round(p);
            out.push({ icon: 'rain',
                title: r > 0 ? 'About ' + r + '% more rain and snow' : r < 0 ? 'About ' + (-r) + '% less rain and snow' : 'About the same rain and snow',
                body: 'in a year, compared with 1995–2014.' +
                    (pl != null && ph != null ? ' The models range from ' + signed(pl) + '% to ' + signed(ph) + '%' +
                        (Math.round(pl) < 0 && Math.round(ph) > 0 ? ', so they disagree on whether it gets wetter or drier.' : '.') : '') });
        }

        // 4. Longest dry spell
        const cb = v.get('cdd.base'), cf = v.get(k('cdd')), cl = v.get(k('cdd', 'p10')), ch = v.get(k('cdd', 'p90'));
        if (cb != null && cf != null) {
            out.push({ icon: 'dry', title: 'Longest dry spell: ' + days(cf),
                body: (Math.round(cf) > Math.round(cb) ? 'Up from ' : Math.round(cf) < Math.round(cb) ? 'Down from ' : 'The same as ') +
                    days(cb) + ' in 1995–2014, counting days with under 1 mm of rain or snow in a row.' +
                    (cl != null && ch != null ? ' The models range from ' + n0(cl) + ' to ' + n0(ch) + '.' : '') });
        }
        return out;
    }

    function caveat(v, elev, name) {
        const notes = [];
        const cell = v.get('elev.cell');
        if (elev != null && cell != null && Math.abs(elev - cell) >= 300) {
            const d = Math.round(Math.abs(elev - cell) / 50) * 50;
            notes.push(esc(name) + ' sits about ' + n0(d) + ' m ' + (elev < cell ? 'lower' : 'higher') +
                ' than the average ground in its grid square, so it is likely ' +
                (elev < cell ? 'warmer, with more hot days,' : 'cooler, with fewer hot days,') +
                ' than these figures. The amount of warming is still a fair guide.');
        }
        if (v.neighbour) notes.push('This spot falls in a square the grid counts as sea, so these are the figures for the nearest land square.');
        return notes;
    }

    /**
     * Render the outlook into host. opts: { center:[lon,lat], name, compact }
     */
    async function render(host, opts) {
        if (!host) return;
        const [lon, lat] = opts.center;
        const name = opts.name || 'This place';
        host.innerHTML = '<div class="sc-loading">Reading the published projections…</div>';
        let v = null, elev = null;
        try {
            [v, elev] = await Promise.all([at(lon, lat), placeElevation(lon, lat)]);
        } catch (e) {
            host.innerHTML = '<p class="sc-note">The climate projections did not load. Try again in a moment.</p>';
            return;
        }
        if (!v) {
            host.innerHTML = '<p class="sc-note">No published projection for this spot: the grid EcoLens uses covers land from the Arctic to 60°S.</p>';
            return;
        }

        const draw = () => {
            const scen = SCEN.find(s => s.id === state.scen);
            const list = rows(v, name, elev);
            const notes = caveat(v, elev, name);
            host.innerHTML =
                '<div class="co-pick" role="group" aria-label="Emissions path">' + SCEN.map(s =>
                    '<button data-scen="' + s.id + '" class="' + (s.id === state.scen ? 'on' : '') + '" title="' + esc(s.code + ': ' + s.what) + '">' + esc(s.label) + '</button>').join('') + '</div>' +
                '<div class="co-pick co-per" role="group" aria-label="Years">' + PER.map(p =>
                    '<button data-per="' + p.id + '" class="' + (p.id === state.per ? 'on' : '') + '">' + esc(p.label) + '</button>').join('') + '</div>' +
                '<p class="co-what"><b>' + esc(scen.label) + ' (' + esc(scen.code) + '):</b> ' + esc(scen.what) + '.</p>' +
                list.map(r =>
                    '<div class="sc-row' + (r.quiet ? ' quiet' : '') + '"><span class="sc-ico sc-ico-' + r.icon + '"></span>' +
                    '<div><div class="sc-row-title">' + esc(r.title) + '</div><div class="sc-row-body">' + esc(r.body) + '</div></div></div>'
                ).join('') +
                (notes.length ? '<p class="sc-note">' + notes.join(' ') + '</p>' : '') +
                '<div class="sc-src">Source: ' + esc(SOURCE) + '. The figure is the middle model; the range runs from the 10th to the 90th percentile of the models. Scenario descriptions: IPCC AR6.</div>';
            host.querySelectorAll('[data-scen]').forEach(b => b.addEventListener('click', () => { state.scen = b.dataset.scen; draw(); }));
            host.querySelectorAll('[data-per]').forEach(b => b.addEventListener('click', () => { state.per = b.dataset.per; draw(); }));
        };
        draw();
    }

    // ---------- "Warming ahead" map layer ----------
    // Tiles from build_climate_map.py: SSP2-4.5, 2040-2059, median model.

    let map = null;
    let layerOn = false;
    const LAYER = 'climate-warming';

    function firstSymbolId() {
        const l = ((map.getStyle() && map.getStyle().layers) || []).find(x => x.type === 'symbol');
        return l && l.id;
    }

    function addLayer() {
        if (!map.getSource(LAYER)) {
            map.addSource(LAYER, {
                type: 'raster', tileSize: 256, minzoom: 0, maxzoom: 4,
                tiles: [url('warming/{z}/{x}/{y}.png').replace(/%7B/gi, '{').replace(/%7D/gi, '}')],
                attribution: 'Projections: World Bank CCKP (CMIP6, NASA NEX-GDDP-CMIP6)',
            });
        }
        if (!map.getLayer(LAYER)) {
            map.addLayer({ id: LAYER, type: 'raster', source: LAYER,
                paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 2, 0.72, 8, 0.5], 'raster-fade-duration': 200 } },
                firstSymbolId());
        }
    }

    function setLayer(on) {
        layerOn = !!on;
        if (!map) return;
        if (on) addLayer();
        if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, 'visibility', on ? 'visible' : 'none');
        const cb = document.getElementById('toggle-climate');
        if (cb && cb.checked !== layerOn) cb.checked = layerOn;
        const wrap = cb && cb.closest('.layer-toggle-wrap');
        if (wrap) wrap.classList.toggle('is-on', layerOn);
        if (window.MapExtras) window.MapExtras.renderKey();
    }

    function injectToggle() {
        const anchor = document.querySelector('.layer-toggle-wrap[data-layer="ndvi"]');
        if (!anchor || document.getElementById('toggle-climate')) return;
        const wrap = document.createElement('div');
        wrap.className = 'layer-toggle-wrap';
        wrap.dataset.layer = 'climate';
        wrap.style.cssText = '--pill-from:#F4874B; --pill-to:#B8283A;';
        wrap.innerHTML =
            '<div class="layer-toggle">' +
                '<input type="checkbox" id="toggle-climate">' +
                '<label for="toggle-climate" class="pill-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 14.8V4a2 2 0 10-4 0v10.8a4 4 0 104 0z"/></svg></label>' +
                '<div class="pill-title">Warming ahead</div>' +
                '<div class="pill-subtitle">By 2040–2059 · World Bank CCKP</div>' +
                '<label for="toggle-climate" class="pill-switch"></label>' +
                '<button class="layer-expand" type="button" data-expand><svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M3 4.5l3 3 3-3z"/></svg></button>' +
            '</div>' +
            '<div class="layer-legend">' +
                '<div class="layer-legend-title">°C warmer than 1995–2014, middle emissions path (SSP2-4.5), middle of 28 models</div>' +
                '<div class="layer-legend-gradient" style="background:linear-gradient(to right,#FFF3C4,#FFE08A,#FDB863,#F4874B,#E0533A,#B8283A,#7A1035);"></div>' +
                '<div class="layer-legend-labels"><span>0.5</span><span>1.5</span><span>2.5</span><span>4+</span></div>' +
                '<div class="layer-legend-title" style="margin-top:6px">Click the map for heat, rain and dry spells there, under three emissions paths.</div>' +
            '</div>';
        anchor.parentNode.insertBefore(wrap, anchor);
        wrap.querySelector('input').addEventListener('change', (e) => setLayer(e.target.checked));
        const exp = wrap.querySelector('[data-expand]');
        if (exp) exp.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); wrap.classList.toggle('expanded'); });
    }

    // With the layer on, a click on open ground gives the reading there.
    function onClick(e) {
        if (!layerOn) return;
        const hits = map.queryRenderedFeatures(e.point).filter(f => f.layer && f.layer.type !== 'raster' &&
            f.layer.type !== 'background' && f.layer.type !== 'hillshade' && f.source !== 'openmaptiles');
        if (hits.length) return;   // a hazard or story under the cursor has its own popup
        const { lng, lat } = e.lngLat;
        at(lng, lat).then(v => {
            if (!v) return;
            const t = v.get('tas.ssp245.2050.median'), tl = v.get('tas.ssp245.2050.p10'), th = v.get('tas.ssp245.2050.p90');
            if (t == null) return;
            const where = (window.Gazetteer && window.Gazetteer.label(lat, lng)) || (lat.toFixed(2) + '°, ' + lng.toFixed(2) + '°');
            const pop = new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(e.lngLat).setHTML(
                '<div class="popup-kicker" style="--k:#B8283A">Warming ahead</div>' +
                '<div class="popup-title">About ' + n1(t) + ' °C warmer by 2040–2059</div>' +
                '<div class="popup-note">' + esc(where.charAt(0).toUpperCase() + where.slice(1)) + ', on the middle emissions path, compared with 1995–2014.' +
                    (tl != null && th != null ? ' The models range from ' + n1(tl) + ' to ' + n1(th) + ' °C.' : '') + '</div>' +
                '<button class="sc-link" id="co-more" style="margin-top:6px">Heat, rain and dry spells here</button>' +
                '<div class="popup-source">Source: ' + esc(SOURCE) + '</div>').addTo(map);
            const b = pop.getElement().querySelector('#co-more');
            if (b) b.addEventListener('click', () => {
                pop.remove();
                if (window.Scenes) window.Scenes.flyToPlace({ lng, lat, name: where.replace(/^near /, '') });
            });
        }).catch(() => {});
    }

    function initMap(m) {
        map = m;
        injectToggle();
        map.on('click', onClick);
        // A basemap switch wipes every source; put the layer back.
        map.on('style.load', () => { if (layerOn) setTimeout(() => setLayer(true), 400); });
    }

    return { at, render, meta, initMap, setLayer };
})();

window.ClimateOutlook = ClimateOutlook;
