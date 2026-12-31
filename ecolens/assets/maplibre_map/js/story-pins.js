/* ============================================================
   EcoLens — Story Pins (the Places spine)
   Renders every geography EcoLens has reported on as a
   first-class editorial pin on the map. Clicking a pin opens a
   story card that deep-links into the storymap and
   (later) Community — making the map the front page of the
   publication rather than a bare data viewer.

   Also provides the "Near you" locator: geolocate the visitor
   and surface the closest documented place.

   Self-contained: injects its own CSS, loads places.json,
   exposes window.StoryPins.init(map).
   ============================================================ */

const StoryPins = (() => {
    'use strict';

    let map = null;
    let places = [];
    let openPopup = null;
    let userMarker = null;

    const STATUS_META = {
        published:      { color: '#1F5B34', label: 'PUBLISHED' },
        coming_soon:    { color: '#5E9E3F', label: 'COMING SOON' },
        in_development: { color: '#B35C00', label: 'IN DEVELOPMENT' }
    };

    const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));

    /* ── Navigation: the map runs inside an iframe on web, so links
       must drive the parent frame (same origin). ── */
    function navigateTop(url) {
        try { window.top.location.href = url; }
        catch (e) { window.location.href = url; }
    }

    /* ── CSS (injected so the module stays drop-in) ── */
    function injectStyles() {
        if (document.getElementById('story-pins-css')) return;
        const css = `
        .sp-popup .maplibregl-popup-content {
            background: #fff; border: 1px solid #D2E2CB; border-radius: 14px;
            padding: 0; width: 320px; max-width: 86vw;
            box-shadow: 0 2px 6px rgba(31, 91, 52,.08), 0 14px 40px rgba(31, 91, 52,.16);
            font-family: "Plus Jakarta Sans", system-ui, sans-serif; overflow: hidden;
        }
        .sp-popup .maplibregl-popup-close-button { color: #6C8072; font-size: 20px; right: 8px; top: 6px; z-index: 2; }
        .sp-popup .maplibregl-popup-tip { border-top-color: #fff; border-bottom-color: #fff; }
        .sp-card { padding: 18px 18px 16px; }
        .sp-kicker { font-size: 11px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; margin-bottom: 8px; }
        .sp-title { color: #1A2B1F; font-size: 18px; font-weight: 800; letter-spacing: -0.2px; line-height: 1.22; margin-bottom: 8px; }
        .sp-dek { color: #4F6454; font-size: 13.5px; line-height: 1.55; margin-bottom: 12px; }
        .sp-near { color: #5E9E3F; font-size: 12.5px; font-weight: 700; margin-bottom: 10px; }
        .sp-facts { margin: 0 0 14px; padding: 0; list-style: none; }
        .sp-facts li { color: #384C3E; font-size: 12.5px; line-height: 1.5; padding-left: 14px; position: relative; margin-bottom: 5px; }
        .sp-facts li::before { content: ""; position: absolute; left: 0; top: 7px; width: 6px; height: 6px; border-radius: 50%; background: #5E9E3F; }
        .sp-actions { display: grid; gap: 8px; }
        .sp-btn { display: block; width: 100%; text-align: center; padding: 10px 12px; border-radius: 10px; cursor: pointer;
            font: 700 13px "Plus Jakarta Sans", system-ui, sans-serif; border: 1px solid transparent; }
        .sp-btn.primary { background: #1F5B34; color: #fff; }
        .sp-btn.primary:hover { background: #2C7445; }
        .sp-btn.secondary { background: #fff; color: #1F5B34; border-color: #D2E2CB; }
        .sp-btn.secondary:hover { border-color: #1F5B34; }
        .sp-btn.muted { background: #EAF5E3; color: #5C7062; cursor: default; }
        .sp-nearyou-ctrl { background: #fff !important; border: 1px solid #D2E2CB; border-radius: 999px !important; overflow: hidden;
            box-shadow: 0 1px 2px rgba(31, 91, 52,.06), 0 6px 24px rgba(31, 91, 52,.08) !important; }
        .sp-nearyou-btn { display: flex; align-items: center; gap: 8px; background: none; border: none; cursor: pointer; padding: 9px 14px;
            color: #1A2B1F; font: 700 12.5px "Plus Jakarta Sans", system-ui, sans-serif; white-space: nowrap; }
        .sp-nearyou-btn:hover { background: #EAF5E3; }
        .sp-nearyou-btn .dot { width: 9px; height: 9px; border-radius: 50%; background: #1F5B34; box-shadow: 0 0 0 3px rgba(31, 91, 52,.15); }
        .sp-nearyou-btn.busy { opacity: 0.6; pointer-events: none; }
        .sp-toast { position: absolute; left: 50%; bottom: 96px; z-index: 30; transform: translateX(-50%);
            background: #1A2B1F; color: #fff; padding: 10px 16px; border-radius: 10px;
            font: 600 13px "Plus Jakarta Sans", system-ui, sans-serif; pointer-events: none; opacity: 0; transition: opacity 240ms ease; }
        .sp-toast.show { opacity: 1; }
        .sp-user-marker { width: 14px; height: 14px; border-radius: 50%; background: #1C7ED6; border: 2.5px solid #fff;
            box-shadow: 0 0 0 5px rgba(28,126,214,.25), 0 2px 8px rgba(31, 91, 52,.35); }`;
        const el = document.createElement('style');
        el.id = 'story-pins-css';
        el.textContent = css;
        document.head.appendChild(el);
    }

    /* ── Toast ── */
    let toastEl = null, toastTimer = null;
    function toast(msg, ms = 3200) {
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.className = 'sp-toast';
            (map.getContainer() || document.body).appendChild(toastEl);
        }
        toastEl.textContent = msg;
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
    }

    /* ── Layers ── */
    function addLayers() {
        const features = places.map((p) => ({
            type: 'Feature',
            properties: {
                id: p.id, status: p.status, name: p.name,
                tag: p.status === 'published' ? 'EcoLens story'
                    : p.status === 'coming_soon' ? 'Story coming soon' : 'Story in the works',
            },
            geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
        }));
        map.addSource('story-pins', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features }
        });

        map.addLayer({
            id: 'story-pins-halo', type: 'circle', source: 'story-pins',
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 14, 8, 20],
                'circle-color': ['match', ['get', 'status'],
                    'published', '#1F5B34',
                    'coming_soon', '#5E9E3F',
                    'in_development', '#B35C00', '#888'],
                'circle-opacity': 0.16,
                'circle-blur': 0.4
            }
        });
        map.addLayer({
            id: 'story-pins-core', type: 'circle', source: 'story-pins',
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 6, 8, 9],
                'circle-color': ['match', ['get', 'status'],
                    'published', '#1F5B34',
                    'coming_soon', '#5E9E3F',
                    'in_development', '#B35C00', '#888'],
                'circle-stroke-color': '#FFFFFF',
                'circle-stroke-width': 2.5,
                'circle-opacity': ['match', ['get', 'status'], 'published', 1, 0.85]
            }
        });

        // Name every pin: an unlabelled coloured dot was a mystery.
        map.addLayer({
            id: 'story-pins-label', type: 'symbol', source: 'story-pins', minzoom: 3.5,
            layout: {
                'text-field': ['format',
                    ['get', 'name'], { 'font-scale': 1.0 },
                    '\n', {},
                    ['get', 'tag'], { 'font-scale': 0.82, 'text-font': ['literal', ['Noto Sans Regular']] }],
                'text-font': ['Noto Sans Bold'],
                'text-size': 12.5,
                'text-anchor': 'left',
                'text-offset': [1.1, 0],
                'text-justify': 'left',
                'text-max-width': 14,
                'text-optional': true,
            },
            paint: {
                'text-color': ['match', ['get', 'status'], 'published', '#1F5B34', 'coming_soon', '#0B5E6E', '#8A4700'],
                'text-halo-color': 'rgba(255,255,255,0.96)',
                'text-halo-width': 1.8,
            }
        });

        map.on('click', 'story-pins-core', (e) => {
            const f = e.features && e.features[0];
            if (!f) return;
            const place = places.find((p) => p.id === f.properties.id);
            if (place) openCard(place);
        });
        map.on('mouseenter', 'story-pins-core', () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', 'story-pins-core', () => { map.getCanvas().style.cursor = ''; });
    }

    /* ── Editorial card ── */
    function openCard(place, nearLine) {
        if (openPopup) { openPopup.remove(); openPopup = null; }
        const meta = STATUS_META[place.status] || STATUS_META.in_development;

        const facts = (place.facts || [])
            .map((f) => `<li>${escapeHtml(f)}</li>`).join('');

        const actions = [];
        if (place.status === 'published' && place.storyUrl) {
            actions.push(`<button class="sp-btn primary" data-nav="${escapeHtml(place.storyUrl)}">${escapeHtml(place.storyLabel || 'Read the investigation')}</button>`);
        }
        if (place.status !== 'published') {
            actions.push(`<div class="sp-btn muted">${meta.label === 'COMING SOON' ? 'Story coming soon' : 'In development — launching soon'}</div>`);
        }

        const html = `
        <div class="sp-card">
            <div class="sp-kicker" style="color:${meta.color};">${escapeHtml(place.kicker || meta.label)}</div>
            <div class="sp-title">${escapeHtml(place.name)}</div>
            ${nearLine ? `<div class="sp-near">📍 ${escapeHtml(nearLine)}</div>` : ''}
            <div class="sp-dek">${escapeHtml(place.dek || '')}</div>
            ${facts ? `<ul class="sp-facts">${facts}</ul>` : ''}
            <div class="sp-actions">${actions.join('')}</div>
        </div>`;

        openPopup = new maplibregl.Popup({
            className: 'sp-popup',
            closeButton: true,
            maxWidth: 'none',
            offset: 14
        }).setLngLat([place.lon, place.lat]).setHTML(html).addTo(map);

        // Wire buttons (popup content is plain HTML — no inline handlers)
        const node = openPopup.getElement();
        node.querySelectorAll('[data-nav]').forEach((btn) => {
            btn.addEventListener('click', () => navigateTop(btn.getAttribute('data-nav')));
        });
    }

    /* ── Near you ── */
    function haversineKm(a, b) {
        const R = 6371;
        const dLat = (b.lat - a.lat) * Math.PI / 180;
        const dLon = (b.lon - a.lon) * Math.PI / 180;
        const la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    }

    function locateNearest(btn) {
        if (!navigator.geolocation) { toast('Location is not available in this browser.'); return; }
        btn.classList.add('busy');
        navigator.geolocation.getCurrentPosition((pos) => {
            btn.classList.remove('busy');
            const user = { lon: pos.coords.longitude, lat: pos.coords.latitude };

            if (userMarker) userMarker.remove();
            const el = document.createElement('div');
            el.className = 'sp-user-marker';
            userMarker = new maplibregl.Marker({ element: el })
                .setLngLat([user.lon, user.lat]).addTo(map);

            let best = null;
            for (const p of places) {
                const d = haversineKm(user, p);
                if (!best || d < best.d) best = { p, d };
            }
            if (!best) { toast('No documented places loaded.'); return; }

            const distLabel = best.d < 1
                ? `${Math.round(best.d * 1000)} m`
                : `${best.d < 20 ? best.d.toFixed(1) : Math.round(best.d)} km`;

            // Frame both the user and the place
            const bounds = new maplibregl.LngLatBounds();
            bounds.extend([user.lon, user.lat]);
            bounds.extend([best.p.lon, best.p.lat]);
            map.fitBounds(bounds, { padding: 120, maxZoom: 11, duration: 1600 });

            setTimeout(() => {
                openCard(best.p, `You're ${distLabel} from this story`);
            }, 1700);
        }, (err) => {
            btn.classList.remove('busy');
            toast(err.code === 1
                ? 'Location permission declined — that\'s fine, explore the pins instead.'
                : 'Could not get your location.');
        }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
    }

    /* ── Map control ── */
    class NearYouControl {
        onAdd(m) {
            this._container = document.createElement('div');
            this._container.className = 'maplibregl-ctrl sp-nearyou-ctrl';
            const btn = document.createElement('button');
            btn.className = 'sp-nearyou-btn';
            btn.type = 'button';
            btn.title = 'Find the documented place nearest to you';
            btn.innerHTML = '<span class="dot"></span>Stories near you';
            btn.title = 'Find the EcoLens story closest to you';
            btn.addEventListener('click', () => locateNearest(btn));
            this._container.appendChild(btn);
            return this._container;
        }
        onRemove() { this._container.remove(); }
    }

    /* ── Init ── */
    const ON_MAP = false;
    async function init(mapInstance) {
        map = mapInstance;
        injectStyles();
        try {
            const res = await fetch('places.json');
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            places = Array.isArray(data.places) ? data.places : [];
        } catch (e) {
            console.warn('[story-pins] places.json unavailable:', e);
            return;
        }
        if (!places.length) return;
        // Stories live in the Community section for now: the map keeps the
        // list (for links) but draws no pins and no "Stories near you" button.
        if (!ON_MAP) return;
        addLayers();
        map.addControl(new NearYouControl(), 'top-right');
        console.log(`[story-pins] ${places.length} places loaded`);
    }

    return { init, openCard, onMap: ON_MAP, get places() { return places; } };
})();

window.StoryPins = StoryPins;
