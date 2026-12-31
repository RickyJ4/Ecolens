/* ============================================================
   EcoEyes basemap picker — choose what is under everything.

     Satellite, this season  the house map, with the recent Sentinel-2
                             picture of the place at city zoom (default)
     Sharp satellite         Esri World Imagery everywhere: sharper,
                             stitched from pictures of several years
     Map                     the house map alone: streets, places, water
     Relief                  the house map with the shape of the ground

   No setStyle: a style swap wipes every layer the other modules added.
   The picker adds or removes one layer right above the basemap's own
   fills and lines, under its labels and under everything else.
   ============================================================ */

const Basemap = (() => {
    'use strict';

    const KEY = 'ecolens-basemap';
    const MODES = [
        { k: 'season', name: 'Satellite, this season', sub: 'Clear days of the last weeks (Sentinel-2), from city zoom in', thumb: 'linear-gradient(135deg,#4F6B43 0%,#8A8F6A 45%,#2C4A5C 100%)' },
        { k: 'photo', name: 'Sharp satellite', sub: 'Sharper, stitched from pictures of several years (Esri)', thumb: 'linear-gradient(135deg,#2F4A2A 0%,#6E7F55 40%,#B9B39A 70%,#1D3446 100%)' },
        { k: 'map', name: 'Map', sub: 'Streets, places and water, nothing over them', thumb: 'linear-gradient(135deg,#F4FAF0 0%,#E4ECF2 55%,#BCDDE4 100%)' },
        { k: 'relief', name: 'Relief', sub: 'The shape of the ground: hills, valleys, slopes', thumb: 'linear-gradient(135deg,#F2F1EC 0%,#C9C6BC 40%,#7E8790 70%,#EDEBE4 100%)' },
    ];
    const PHOTO = { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 19,
        attribution: 'Imagery: Esri, Maxar, Earthstar Geographics and the GIS User Community' };
    const DEM = { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 14,
        attribution: 'Elevation: Mapzen terrain tiles (SRTM, NED, ETOPO1 and others)' };

    let map = null, baseSources = null, pop = null, btn = null;
    let mode = (() => { try { const v = localStorage.getItem(KEY); return MODES.some(m => m.k === v) ? v : 'season'; } catch (e) { return 'season'; } })();

    // just above the basemap's last fill or line: under its labels and under every overlay
    const slot = () => {
        const layers = map.getStyle().layers || [];
        let last = -1;
        layers.forEach((l, i) => { if (baseSources.has(l.source) && l.type !== 'symbol' && l.type !== 'fill-extrusion') last = i; });
        const next = layers.slice(last + 1).find(l => !/^bm-/.test(l.id));
        return next ? next.id : undefined;
    };
    const drop = () => {
        ['bm-photo', 'bm-relief'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
        ['bm-photo', 'bm-relief-dem'].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
        if (map.getLayer('hillshade-layer')) map.setLayoutProperty('hillshade-layer', 'visibility', 'visible');
    };
    const apply = () => {
        if (!map || !baseSources) return;
        try {
            drop();
            if (mode === 'photo') {
                map.addSource('bm-photo', PHOTO);
                map.addLayer({ id: 'bm-photo', type: 'raster', source: 'bm-photo', paint: { 'raster-fade-duration': 150 } }, slot());
                // the basemap's own hill shading would double the photo's shadows
                if (map.getLayer('hillshade-layer')) map.setLayoutProperty('hillshade-layer', 'visibility', 'none');
            } else if (mode === 'relief') {
                map.addSource('bm-relief-dem', DEM);
                map.addLayer({ id: 'bm-relief', type: 'hillshade', source: 'bm-relief-dem',
                    paint: { 'hillshade-exaggeration': 0.75, 'hillshade-shadow-color': '#27313B', 'hillshade-highlight-color': '#FFFFFF', 'hillshade-accent-color': '#4A5562', 'hillshade-illumination-direction': 315 } }, slot());
            }
        } catch (e) { console.warn('[Basemap] apply failed:', e.message); }
        if (window.RegionWatch && window.RegionWatch.lift) window.RegionWatch.lift();
        document.dispatchEvent(new CustomEvent('ecolens:basemap', { detail: { mode } }));
        renderPop();
    };

    const set = (m) => {
        if (!MODES.some(x => x.k === m)) return;
        mode = m;
        try { localStorage.setItem(KEY, m); } catch (e) { /* private mode */ }
        apply();
    };

    // ---------- the control ----------

    const renderPop = () => {
        if (!pop) return;
        pop.innerHTML = '<div class="bmp-title">What is under the map</div>' + MODES.map(m =>
            '<button type="button" class="bmp-opt' + (m.k === mode ? ' on' : '') + '" data-bm="' + m.k + '" aria-pressed="' + (m.k === mode) + '">' +
            '<i class="bmp-thumb" style="background:' + m.thumb + '"></i><span><b>' + m.name + '</b><small>' + m.sub + '</small></span></button>').join('');
        pop.querySelectorAll('[data-bm]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); set(b.dataset.bm); setTimeout(() => toggle(false), 180); }));
    };
    const toggle = (on) => {
        if (!pop) return;
        const open = on == null ? pop.hidden : on;
        pop.hidden = !open;
        if (btn) btn.setAttribute('aria-expanded', String(open));
        if (open) {
            const r = btn.getBoundingClientRect();
            pop.style.top = Math.round(r.top) + 'px';
            pop.style.right = Math.round(window.innerWidth - r.left + 8) + 'px';
        }
    };
    class Control {
        onAdd() {
            const c = document.createElement('div');
            c.className = 'maplibregl-ctrl maplibregl-ctrl-group bmp-ctrl';
            btn = document.createElement('button');
            btn.type = 'button';
            btn.title = 'Choose the basemap';
            btn.setAttribute('aria-label', 'Choose the basemap');
            btn.setAttribute('aria-expanded', 'false');
            btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><polygon points="12 3 2 8 12 13 22 8 12 3"/><polyline points="2 13 12 18 22 13"/></svg>';
            btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
            c.appendChild(btn);
            pop = document.createElement('div');
            pop.id = 'bmp-pop';
            pop.hidden = true;
            document.body.appendChild(pop);
            document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target)) toggle(false); });
            document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
            renderPop();
            return c;
        }
        onRemove() { if (pop) pop.remove(); }
    }

    // ---------- public ----------

    /** Call at map load, before other modules add sources, so the basemap's own sources are known. */
    const init = (m) => {
        map = m;
        const st = map.getStyle();
        baseSources = new Set(Object.entries(st.sources || {}).filter(([, s]) => s.type === 'vector' || s.type === 'raster').map(([id]) => id));
        map.addControl(new Control(), 'top-right');
        if (mode !== 'season') apply();
        // a style reload wipes the picker's layer: put it back
        map.on('style.load', () => { const s = map.getStyle(); baseSources = new Set(Object.entries(s.sources || {}).filter(([, x]) => x.type === 'vector' || x.type === 'raster').map(([id]) => id)); apply(); });
    };

    /** The row that names what is under everything, for the map key. */
    const keyRow = () => mode === 'photo' ? { swatch: 'background:linear-gradient(135deg,#2F4A2A,#6E7F55,#B9B39A)', text: 'Under everything: a satellite photo mosaic (Esri World Imagery), stitched from pictures of several years, so not today' }
        : mode === 'relief' ? { swatch: 'background:linear-gradient(90deg,#27313B,#FFFFFF)', text: 'Under everything: the shape of the ground (elevation tiles), lit from the north-west, on the street map' }
        : mode === 'map' ? { swatch: 'background:linear-gradient(135deg,#F4FAF0,#BCDDE4)', text: 'Under everything: the street map (OpenStreetMap data)' }
        : null;

    /** Is this layer part of the basemap (its own fills, lines, labels, or the picker's layer)? */
    const isBase = (l) => !!l && (/^bm-/.test(l.id) || (baseSources && baseSources.has(l.source)) || l.type === 'background' || l.id === 'hillshade-layer' || l.id === 'sky');
    return { init, set, mode: () => mode, wantsGround: () => mode === 'season', keyRow, isBase, MODES };
})();

window.Basemap = Basemap;
