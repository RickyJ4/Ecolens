/* ============================================================
   EcoLens EO layers — satellite scenes on the live map.

   Puts a catalogue scene (or a direct tile set such as the JRC water
   record) on the map as a raster layer, under the labels and under
   the hazard dots, with its provenance kept beside it so the status
   bar and the key can always say what is being looked at and when
   it was taken. Survives a basemap switch (rehydrate).
   ============================================================ */

const EOLayers = (() => {
    'use strict';

    let map = null;
    const active = new Map();   // key -> spec

    const SRC = (k) => 'eo-' + k + '-src';
    const LYR = (k) => 'eo-' + k;

    const firstSymbolId = () => {
        const layers = (map.getStyle() && map.getStyle().layers) || [];
        const s = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']) || layers.find(l => l.type === 'symbol');
        return s && s.id;
    };
    const beforeIdFor = (where) => {
        if (where === 'top') return undefined;
        const candidates = where === 'labels'
            ? [firstSymbolId()]
            : ['space-truecolor', 'intel-affected-fill', 'fires-heatmap', 'floods-fill', firstSymbolId()];
        return candidates.find(id => id && map.getLayer(id));
    };

    const add = (key, spec) => {
        const sid = SRC(key), lid = LYR(key);
        if (map.getLayer(lid)) map.removeLayer(lid);
        if (map.getSource(sid)) map.removeSource(sid);
        const source = {
            type: 'raster',
            tiles: spec.tiles,
            tileSize: spec.tileSize || 256,
            minzoom: spec.minzoom || 0,
            maxzoom: spec.maxzoom || 18,
            attribution: spec.attribution || '',
        };
        if (spec.bounds) source.bounds = spec.bounds;
        map.addSource(sid, source);
        map.addLayer({
            id: lid, type: 'raster', source: sid,
            paint: {
                'raster-opacity': spec.opacity != null ? spec.opacity : 1,
                'raster-fade-duration': 150,
                'raster-resampling': spec.resampling || 'linear',
            },
        }, beforeIdFor(spec.where || 'hazards'));
    };

    /**
     * Show a scene product or a tile set under a key.
     *   show('after', { scene, product:'truecolor', opacity, where })
     *   show('water', { tiles:[...], label, attribution, maxzoom })
     */
    const show = (key, spec) => {
        if (!map) return null;
        const s = Object.assign({}, spec);
        // tiles given with a scene (a whole pass drawn for that scene) win
        if (s.scene && s.product && !s.tiles) {
            s.tiles = [window.EOCatalog.tileUrl(s.scene, s.product)];
            s.bounds = s.scene.bbox || undefined;
            s.label = s.label || window.EOCatalog.describe(s.scene, s.product);
            s.attribution = s.attribution || (s.scene.sensorLabel + ' ' + s.scene.date + ' · ' + s.scene.source);
            s.maxzoom = s.maxzoom || (s.scene.gsd <= 2 ? 19 : s.scene.gsd <= 10 ? 16 : 14);
        }
        if (!s.tiles) return null;
        s.key = key;
        s.shownAt = new Date().toISOString();
        add(key, s);
        active.set(key, s);
        document.dispatchEvent(new CustomEvent('ecolens:eo-layers', { detail: list() }));
        return s;
    };

    const hide = (key) => {
        if (!map) return;
        const lid = LYR(key), sid = SRC(key);
        if (map.getLayer(lid)) map.removeLayer(lid);
        if (map.getSource(sid)) map.removeSource(sid);
        active.delete(key);
        document.dispatchEvent(new CustomEvent('ecolens:eo-layers', { detail: list() }));
    };

    const hideAll = (prefix) => {
        for (const k of Array.from(active.keys())) {
            if (!prefix || k.startsWith(prefix)) hide(k);
        }
    };

    const setOpacity = (key, v) => {
        const s = active.get(key);
        if (!s || !map.getLayer(LYR(key))) return;
        s.opacity = v;
        map.setPaintProperty(LYR(key), 'raster-opacity', v);
    };

    const setVisible = (key, on) => {
        if (map.getLayer(LYR(key))) map.setLayoutProperty(LYR(key), 'visibility', on ? 'visible' : 'none');
    };

    const list = () => Array.from(active.values()).map(s => ({
        key: s.key, label: s.label, scene: s.scene, product: s.product, opacity: s.opacity, status: s.status || 'Observed',
    }));

    const get = (key) => active.get(key) || null;

    /** After a basemap switch every source is gone; put ours back. */
    const rehydrate = () => {
        if (!map) return;
        for (const [key, spec] of active) {
            try { add(key, spec); } catch (e) { console.warn('[EOLayers] rehydrate failed', key, e.message); }
        }
    };

    const init = (m) => {
        map = m;
        map.on('style.load', () => setTimeout(rehydrate, 500));
        console.log('[EOLayers] ready');
    };

    return { init, show, hide, hideAll, setOpacity, setVisible, list, get, rehydrate, layerId: LYR };
})();

window.EOLayers = EOLayers;
