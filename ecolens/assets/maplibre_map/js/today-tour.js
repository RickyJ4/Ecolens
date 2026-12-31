/* ============================================================
   EcoLens Today tour — the glance layer for someone who has never
   read a map. Ported from the 3 Oct 2026 prototype ("Today on Earth")
   onto the live feeds:

     - numbered pins on the map for a varied handful of today's
       biggest events (one per kind, so it is never six earthquakes)
     - a one-minute tour that flies to each in turn with a large,
       plain caption; tap Next/Pause, or move the map to take over

   It reads the Events panel's own list (window.EcoLensCurrentAlerts,
   already in plain words with sources) — no second ranking, no new
   numbers.
   ============================================================ */

const TodayTour = (() => {
    'use strict';

    const STEP_MS = 9000;
    const MAX_STOPS = 6;
    const COLORS = {
        wildfire: '#E8590C', quake: '#6741D9', volcano: '#E03131', flood: '#1C7ED6',
        drought: '#F59F00', airquality: '#5C677D', gdacs: '#0B7285',
    };
    const TAG = {
        wildfire: 'Fire', quake: 'Earthquake', volcano: 'Volcano', flood: 'Flood',
        drought: 'Drought', airquality: 'Air', gdacs: 'Alert',
    };

    let map = null;
    let stops = [];
    let pins = [];
    let idx = -1;
    let playing = false;
    let timer = null;
    let cap = null;

    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));

    function kindKey(a) {
        if (a.type !== 'gdacs') return a.type;
        return 'gdacs:' + String(a.plainTitle || a.title || '').split(':')[0];
    }

    function pickStops(list) {
        const seen = new Set();
        const out = [];
        for (const a of list || []) {
            if (a.lat == null || a.lng == null) continue;
            const k = kindKey(a);
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(a);
            if (out.length >= MAX_STOPS) break;
        }
        return out;
    }

    function shortTag(a) {
        if (a.type === 'quake') {
            const m = String(a.plainTitle || a.title).match(/([\d.]+)/);
            return m ? 'M' + m[1] + ' quake' : 'Earthquake';
        }
        if (a.type === 'gdacs') return String(a.plainTitle || 'Alert').split(':')[0];
        return TAG[a.type] || 'Event';
    }

    // ---------- pins ----------

    function drawPins() {
        pins.forEach(p => p.marker.remove());
        // map-first view: MapVoice labels the events itself
        if (document.body.classList.contains('voice')) { pins = []; return; }
        pins = stops.map((a, i) => {
            const el = document.createElement('button');
            el.type = 'button';
            el.className = 'tt-pin';
            el.style.setProperty('--c', COLORS[a.type] || '#1F5B34');
            el.title = a.plainTitle || a.title;
            el.innerHTML = '<span class="tt-num">' + (i + 1) + '</span><span class="tt-tag">' + esc(shortTag(a)) + '</span>';
            el.addEventListener('click', (e) => { e.stopPropagation(); go(i, false); });
            const marker = new maplibregl.Marker({ element: el, anchor: 'left', offset: [-14, 0] })
                .setLngLat([a.lng, a.lat]).addTo(map);
            return { marker, el };
        });
        syncPins();
    }

    function syncPins() {
        const show = map.getZoom() < 7.5 && !document.body.classList.contains('in-scene');
        pins.forEach((p, i) => {
            p.el.style.display = show ? '' : 'none';
            p.el.classList.toggle('on', i === idx);
        });
    }

    // ---------- caption ----------

    function ensureCap() {
        if (cap) return cap;
        cap = document.createElement('div');
        cap.id = 'tt-cap';
        cap.hidden = true;
        document.body.appendChild(cap);
        cap.addEventListener('click', (e) => {
            const b = e.target.closest('[data-tt]');
            if (!b) return;
            const k = b.dataset.tt;
            if (k === 'next') go(Math.min(idx + 1, stops.length - 1), playing);
            if (k === 'prev') go(Math.max(idx - 1, 0), playing);
            if (k === 'play') play();
            if (k === 'pause') pause();
            if (k === 'close') stop();
            if (k === 'brief') openBrief();
        });
        return cap;
    }

    function renderCap() {
        const a = stops[idx];
        if (!a) { if (cap) cap.hidden = true; return; }
        ensureCap();
        cap.style.setProperty('--c', COLORS[a.type] || '#1F5B34');
        cap.innerHTML =
            '<div class="tt-row">' +
                '<span class="tt-big">' + (idx + 1) + '</span>' +
                '<div class="tt-txt">' +
                    '<div class="tt-k">' + esc(TAG[a.type] || 'Event') + ' · ' + esc(a.plainLoc || a.loc || '') + '</div>' +
                    '<div class="tt-t">' + esc(a.plainTitle || a.title) + '</div>' +
                    (a.plain ? '<div class="tt-p">' + a.plain + '</div>' : '') +
                    '<div class="tt-s">Source: ' + esc(a.source || '') + '</div>' +
                '</div>' +
                '<button class="tt-x" data-tt="close" aria-label="End the tour">×</button>' +
            '</div>' +
            '<div class="tt-bar">' +
                '<button data-tt="prev" ' + (idx === 0 ? 'disabled' : '') + ' aria-label="Previous">‹</button>' +
                '<span class="tt-dots">' + stops.map((_, i) => '<i class="' + (i === idx ? 'on' : '') + '"></i>').join('') + '</span>' +
                '<button data-tt="next" ' + (idx === stops.length - 1 ? 'disabled' : '') + ' aria-label="Next">›</button>' +
                '<button class="tt-play" data-tt="' + (playing ? 'pause' : 'play') + '">' + (playing ? 'Pause' : '▶ Play') + '</button>' +
                '<button class="tt-more" data-tt="brief">Full brief</button>' +
            '</div>' +
            (playing ? '<div class="tt-prog"><i style="animation-duration:' + STEP_MS + 'ms"></i></div>' : '');
        cap.hidden = false;
    }

    // ---------- the tour ----------

    let flying = false;
    function go(i, keepPlaying) {
        const a = stops[i];
        if (!a) return;
        idx = i;
        if (!keepPlaying) pause(true);
        flying = true;
        const zoom = Math.min(a.zoom || 6, a.type === 'quake' || a.type === 'gdacs' ? 5.5 : 7.5);
        map.flyTo({ center: [a.lng, a.lat], zoom, pitch: 40, bearing: 0, duration: 2600, essential: true });
        map.once('moveend', () => { flying = false; });
        renderCap();
        syncPins();
        // keep the matching card in view in the Events panel
        const cards = document.querySelectorAll('#alerts-body .ev-card');
        cards.forEach(c => c.classList.remove('tt-on'));
        const all = window.EcoLensRenderedAlerts || [];
        const pos = all.indexOf(a);
        if (pos >= 0 && cards[pos]) { cards[pos].classList.add('tt-on'); cards[pos].scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
        if (playing) schedule();
    }

    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (!playing) return;
            if (idx < stops.length - 1) go(idx + 1, true);
            else { pause(); }
        }, STEP_MS);
    }

    function play() {
        if (!stops.length) refresh();
        if (!stops.length) return;
        playing = true;
        go(idx < 0 || idx >= stops.length - 1 ? 0 : idx, true);
        schedule();
        renderCap();
    }

    function pause(silent) {
        playing = false;
        clearTimeout(timer);
        if (!silent) renderCap();
    }

    function stop() {
        pause(true);
        idx = -1;
        if (cap) cap.hidden = true;
        document.querySelectorAll('#alerts-body .ev-card.tt-on').forEach(c => c.classList.remove('tt-on'));
        syncPins();
    }

    function openBrief() {
        pause();
        if (window.EcoLensLocateAlert && stops[idx]) window.EcoLensLocateAlert(stops[idx]);
        if (window.ChromeShell) window.ChromeShell.toggleDrawer(true);
    }

    function refresh() {
        const list = window.EcoLensCurrentAlerts || [];
        const next = pickStops(list);
        const same = next.length === stops.length && next.every((a, i) => stops[i] && a.id === stops[i].id);
        if (same) return;
        stops = next;
        if (idx >= stops.length) idx = -1;
        drawPins();
        renderButton();
    }

    function renderButton() {
        const host = document.getElementById('alerts-summary');
        if (!host) return;
        let b = document.getElementById('tt-start');
        if (!stops.length) { if (b) b.remove(); return; }
        if (!b) {
            b = document.createElement('button');
            b.id = 'tt-start';
            b.type = 'button';
            b.addEventListener('click', () => { idx = -1; play(); });
            host.after(b);
        }
        b.innerHTML = '<span>▶</span> Tour the ' + stops.length + ' biggest, one minute';
    }

    function init(m) {
        map = m;
        map.on('zoomend', syncPins);
        // A reader dragging the map takes over from the tour.
        map.on('movestart', (e) => { if (e.originalEvent && playing && !flying) pause(); });
        document.addEventListener('ecolens:alerts', refresh);
        setInterval(() => { refresh(); renderButton(); }, 5000);
        new MutationObserver(syncPins).observe(document.body, { attributes: true, attributeFilter: ['class'] });
        console.log('[TodayTour] ready');
    }

    return { init, play, pause, stop, refresh };
})();

window.TodayTour = TodayTour;
