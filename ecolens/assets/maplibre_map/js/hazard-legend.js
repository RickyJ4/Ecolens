/* ============================================================
   EcoLens hazard legend — what each disaster mark on the screen is.

   Chips at the foot of the map, one per hazard drawn in the current
   view, with the same mark the map uses, plain words and how many are
   in view. A tap hides or shows that hazard. The words come from the
   Map key's own rows (MapExtras), so the two never disagree.
   ============================================================ */

const HazardLegend = (() => {
    'use strict';

    let map = null;
    let host = null;
    let timer = null;
    const hidden = new Set();

    // The key rows that are disasters, with the short name a chip carries.
    const SHORT = {
        'fires-points': 'Fire seen from space',
        'hotspots-fill': 'Unusual fire cluster',
        'fireperimeters-fill': 'Fire edge',
        'bc-pastfires-fill': 'Past BC wildfire',
        'earthquakes-circle': 'Earthquake',
        'floods-fill': 'Flood warning',
        'drought-fill': 'Drought',
        'volcanoes-circle': 'Volcano',
        'intel-gdacs-circles': 'UN disaster alert',
        'wh-drought-fill': 'Drought area',
        'wh-tc-fill': 'Cyclone winds',
        'wh-ash-fill': 'Ash cloud',
    };
    const POINTS = new Set(['fires-points', 'earthquakes-circle', 'volcanoes-circle', 'intel-gdacs-circles']);

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const keyOf = (it) => it.layers.find(id => SHORT[id]);
    const prefixOf = (k) => k === 'intel-gdacs-circles' ? 'intel-gdacs-' : k.replace(/-(points|fill|circle)$/, '') + '-';
    const group = (k) => ((map.getStyle() && map.getStyle().layers) || []).map(l => l.id).filter(id => id.startsWith(prefixOf(k)));
    const items = () => (window.MapExtras && window.MapExtras.items ? window.MapExtras.items() : []).filter(keyOf);
    const shown = (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none';

    const count = (it) => {
        const ls = it.layers.filter(shown);
        if (!ls.length) return 0;
        try {
            const fs = map.queryRenderedFeatures(undefined, { layers: ls });
            if (POINTS.has(keyOf(it))) return fs.length;
            const ids = new Set(fs.map(f => f.id != null ? f.id : JSON.stringify(f.properties).slice(0, 80)));
            return ids.size;
        } catch (e) { return 0; }
    };

    const setHidden = (k, off) => {
        if (off) hidden.add(k); else hidden.delete(k);
        group(k).forEach(id => { try { map.setLayoutProperty(id, 'visibility', off ? 'none' : 'visible'); } catch (e) { /* layer gone */ } });
        render();
    };

    // Other code re-adds or re-shows layers on refresh; keep the reader's choice.
    const reapply = () => hidden.forEach(k => group(k).forEach(id => { if (shown(id)) map.setLayoutProperty(id, 'visibility', 'none'); }));

    let lastHtml = null;
    const render = () => {
        if (!map || !host) return;
        reapply();
        const chips = items().map(it => {
            const k = keyOf(it);
            const off = hidden.has(k);
            const n = off ? 0 : count(it);
            if (!off && !n) return '';
            const mark = (it.html.match(/^<i[^>]*><\/i>/) || [''])[0];
            const words = it.html.replace(/<[^>]+>/g, '');
            return '<button type="button" class="hz-chip' + (off ? ' off' : '') + '" data-hz="' + esc(k) + '" title="' + esc(words + (off ? '. Hidden: tap to show again.' : '. Tap to hide.')) + '" aria-pressed="' + (!off) + '">' +
                mark + '<span>' + esc(SHORT[k]) + '</span>' + (POINTS.has(k) && n ? '<b>' + (n > 999 ? '999+' : n) + '</b>' : '') + '</button>';
        }).join('');
        // Redrawing the same buttons mid-press swallowed the click
        const html = chips ? '<span class="hz-h">On the map</span>' + chips : '';
        if (html === lastHtml) return;
        lastHtml = html;
        host.innerHTML = html;
        host.hidden = !chips;
        host.querySelectorAll('[data-hz]').forEach(b => b.addEventListener('click', () => setHidden(b.dataset.hz, !hidden.has(b.dataset.hz))));
    };
    // At most every 400 ms: animated layers fire data events many times a
    // second, so a debounce that restarts on each one would never draw.
    const soon = () => { if (timer) return; timer = setTimeout(() => { timer = null; render(); }, 400); };

    const init = (m) => {
        map = m;
        host = document.createElement('div');
        host.id = 'hz-legend';
        host.setAttribute('role', 'group');
        host.setAttribute('aria-label', 'Disasters on the map');
        host.hidden = true;
        document.body.appendChild(host);
        map.on('moveend', soon);
        map.on('sourcedata', (e) => { if (e.isSourceLoaded) soon(); });
        map.on('styledata', soon);
        soon();
        console.log('[HazardLegend] ready');
    };

    return { init, render };
})();

window.HazardLegend = HazardLegend;
