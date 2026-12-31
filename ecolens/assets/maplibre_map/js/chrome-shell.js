// ============================================================
// EcoLens ChromeShell — the structural chrome of the map screen
//
//   - one masthead (menu · wordmark · place search · live status ·
//     actions) replacing both the floating map-header card and (on the
//     Map tab) the Flutter AppBar, which Dart hides
//   - a labelled tool rail; the old 360px sidebar becomes a summoned
//     flyout (closed by default — the map owns the pixels)
//   - the Event panel as a docked drawer on desktop, summoned on phones
//
// All existing DOM/services stay: this module adds a shell around
// them and mirrors live values (status text, event count) via
// MutationObserver, so the legacy update paths keep working.
//
// 2026-10-13: business look (same system as the pitch deck), SVG icons
// with labels instead of glyphs (σ ◈ ⏱), a place search that flies the
// camera in 3D, and the archive-day counter moved off the rail (it read
// like a streak).
// ============================================================

const ChromeShell = (function () {
    'use strict';

    let flyoutOpen = false;
    let drawerOpen = false;

    const el = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));

    const svg = (paths, extra = '') =>
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" ' +
        'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' + extra + '>' +
        paths + '</svg>';

    const ICON = {
        menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
        search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
        layers: svg('<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>'),
        events: svg('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
        places: svg('<path d="M3 20l6-11 4 6 2-3 6 8z"/><circle cx="17" cy="6" r="2"/>'),
        replay: svg('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/>'),
        compare: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>'),
        analyst: svg('<circle cx="11" cy="11" r="7"/><path d="M8 11h6M11 8v6"/><path d="M20 20l-3.5-3.5"/>'),
    };

    function sendToFlutter(event, data) {
        try {
            if (window.EcoLensBridge && window.EcoLensBridge.sendToFlutter) {
                window.EcoLensBridge.sendToFlutter(event, data || {});
            } else if (window.parent && window.parent !== window) {
                window.parent.postMessage(
                    { source: 'ecolens-map', event, data: data || {} }, '*');
            }
        } catch (e) { /* no shell to talk to */ }
    }

    // ---------- Masthead ----------

    function buildMasthead() {
        if (el('masthead')) return;
        const bar = document.createElement('header');
        bar.id = 'masthead';
        bar.innerHTML =
            '<button id="mh-menu" title="Menu" aria-label="Open menu">' + ICON.menu + '</button>' +
            '<div class="mh-brand">' +
                '<span class="mh-name">Eco<b>Eyes</b></span>' +
                '<span class="mh-ed">Environmental intelligence</span>' +
            '</div>' +
            '<div id="masthead-center">' +
                '<form id="mh-search" role="search" autocomplete="off">' +
                    ICON.search +
                    '<input id="mh-search-input" type="search" ' +
                        'placeholder="Search a place: a town, a river, an address" aria-label="Search a place">' +
                '</form>' +
                '<div id="mh-search-results" class="mh-search-results" hidden></div>' +
            '</div>' +
            '<div class="mh-right">' +
                '<span class="mh-live" id="mh-live"><i></i><span id="mh-status">Live</span></span>' +
                '<button id="mh-events" class="mh-primary" title="Biggest events right now">Events <b id="mh-events-count">0</b></button>' +
                '<button id="mh-card" title="Download this view as a shareable picture">Share</button>' +
                '<button id="mh-generate" title="Make a print-quality map of an area">Make a map</button>' +
            '</div>';
        document.body.appendChild(bar);

        el('mh-menu').addEventListener('click', () => sendToFlutter('openDrawer'));
        el('mh-generate').addEventListener('click', () => sendToFlutter('openGenerateMap'));
        el('mh-card').addEventListener('click', () => {
            if (window.MapCard) window.MapCard.download();
        });
        el('mh-events').addEventListener('click', eventsButton);

        // Mirror the legacy live-status line and event count wherever the
        // existing code writes them.
        mirrorText('map-header-meta', 'mh-status', v => v || 'Live');
        mirrorText('alerts-count', 'mh-events-count', v => v || '0');
        wireSearch();
    }

    function mirrorText(sourceId, targetId, transform) {
        const source = el(sourceId), target = el(targetId);
        if (!source || !target) return;
        const sync = () => { target.textContent = transform(source.textContent.trim()); };
        sync();
        new MutationObserver(sync).observe(source, {
            childList: true, characterData: true, subtree: true,
        });
    }

    // ---------- Place search (fly there, in 3D) ----------

    function wireSearch() {
        const form = el('mh-search');
        const input = el('mh-search-input');
        const box = el('mh-search-results');
        if (!form || !input || !box) return;
        let results = [];
        let searchSeq = 0;

        const hide = () => { box.hidden = true; };
        const go = (r) => {
            // the reader chose a place: the start-up screen must not replace it with its own
            window.__ecolensChose = Date.now();
            // the change numbers are counted in a square as wide as this place
            if (window.PlaceChange && window.PlaceChange.setExtent && r.bbox) window.PlaceChange.setExtent([r.lng, r.lat], r.bbox);
            hide();
            input.value = r.name.split(',')[0];
            input.blur();
            // In Understand mode the searched place becomes the context of the
            // step bar (Understand / Explore / Explain), not a separate brief.
            if (window.Understand && document.body.classList.contains('mode-understand')) {
                const parts = r.name.split(',').map(x => x.trim());
                document.dispatchEvent(new CustomEvent('ecolens:place-searched', { detail: {
                    lon: r.lng, lat: r.lat, name: parts[0], region: parts.slice(1, 3).join(', '), bbox: r.bbox || null,
                } }));
                return;
            }
            if (window.Scenes && window.Scenes.flyToPlace) window.Scenes.flyToPlace(r);
            else if (window.MapCore) window.MapCore.flyToResult(r);
        };

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const q = input.value.trim();
            if (q.length < 2 || !window.MapCore) return;
            box.hidden = false;
            box.innerHTML = '<div class="mh-sr-note">Searching…</div>';
            const mine = ++searchSeq;
            const found = await window.MapCore.geocode(q);
            if (mine !== searchSeq) return; // a newer search is on its way
            results = found;
            if (results.failed) {
                box.innerHTML = '<div class="mh-sr-note">Search is not answering right now. Please try again in a moment.</div>';
                return;
            }
            if (!results.length) {
                box.innerHTML = '<div class="mh-sr-note">No place found for “' + esc(q) + '”. Try a town or region name.</div>';
                return;
            }
            box.innerHTML = results.map((r, i) => {
                const parts = r.name.split(',');
                return '<button type="button" class="mh-sr" data-i="' + i + '">' +
                    '<b>' + esc(parts[0]) + '</b><span>' + esc(parts.slice(1, 4).join(',').trim()) + '</span></button>';
            }).join('') + '<div class="mh-sr-note">Search by OpenStreetMap Nominatim</div>';
            box.querySelectorAll('.mh-sr').forEach(b =>
                b.addEventListener('click', () => go(results[+b.dataset.i])));
        });
        document.addEventListener('click', (e) => {
            if (!e.target.closest || !e.target.closest('#masthead-center')) hide();
        });
        input.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
    }

    // ---------- Tool rail ----------

    const RAIL_BUTTONS = [
        { id: 'rail-layers', label: 'Layers', tip: 'Choose what the map shows', icon: ICON.layers, action: toggleFlyout },
        { id: 'rail-events', label: 'Events', tip: 'The biggest events right now', icon: ICON.events, action: eventsButton },
        { id: 'rail-places', label: 'Places', tip: 'Places in 3D: then, now and next', icon: ICON.places, action: togglePlaces },
        { id: 'rail-history', label: 'Replay', tip: 'Replay past days from the archive', icon: ICON.replay, action: toggleHistory },
        { id: 'rail-compare', label: 'Compare', tip: 'Compare fires with last week', icon: ICON.compare, action: toggleCompare },
        { id: 'rail-atlas', label: 'Analyst', tip: 'Deep analysis (Atlas engine)', icon: ICON.analyst, action: openAtlas },
    ];

    function buildRail() {
        if (el('icon-rail')) return;
        const rail = document.createElement('nav');
        rail.id = 'icon-rail';
        rail.setAttribute('aria-label', 'Map tools');
        rail.innerHTML = RAIL_BUTTONS.map(b =>
            '<button id="' + b.id + '" title="' + esc(b.tip) + '" aria-label="' + esc(b.label + ': ' + b.tip) + '">' +
            b.icon + '<span>' + esc(b.label) + '</span></button>'
        ).join('');
        document.body.appendChild(rail);
        for (const b of RAIL_BUTTONS) {
            el(b.id).addEventListener('click', () => b.action());
        }
        // The archive's day count belongs to Replay's tooltip, not a
        // vertical counter at the foot of the rail.
        const badge = el('archive-badge');
        if (badge) {
            const sync = () => {
                const m = badge.textContent.match(/(\d+)\s*day/);
                const btn = el('rail-history');
                if (btn) btn.title = m
                    ? `Replay past days from the archive (${m[1]} days saved)`
                    : 'Replay past days from the archive';
            };
            sync();
            new MutationObserver(sync).observe(badge, {
                childList: true, characterData: true, subtree: true,
            });
        }
    }

    // ---------- Panel state ----------

    function toggleFlyout(force) {
        flyoutOpen = typeof force === 'boolean' ? force : !flyoutOpen;
        document.body.classList.toggle('flyout-open', flyoutOpen);
        const btn = el('rail-layers');
        if (btn) btn.classList.toggle('on', flyoutOpen);
        if (flyoutOpen && window.Scenes && window.Scenes.closePanel) window.Scenes.closePanel();
    }

    /** Leave the open event or place and show the list of events. */
    function showEvents() {
        toggleDrawer(true);
        if (window.EcoLensDrawer && window.EcoLensDrawer.switchTab) window.EcoLensDrawer.switchTab('events');
    }

    // The list is hidden while an event or place is open, which is how the
    // page starts, so a plain toggle looked like a dead button.
    function eventsButton() {
        if (document.body.classList.contains('understand-open') && window.Understand) {
            window.Understand.close();
            showEvents();
        } else if (!drawerOpen) showEvents();
        else toggleDrawer(false);
    }

    function toggleDrawer(force) {
        drawerOpen = typeof force === 'boolean' ? force : !drawerOpen;
        document.body.classList.toggle('drawer-open', drawerOpen);
        const btn = el('rail-events');
        if (btn) btn.classList.toggle('on', drawerOpen);
    }

    function togglePlaces() {
        if (!window.Scenes) return;
        toggleFlyout(false);
        window.Scenes.togglePanel();
    }

    function openAtlas() {
        const section = el('atlas-section');
        if (!section || section.style.display === 'none') return;
        toggleFlyout(true);
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        const input = el('atlas-prompt');
        if (input) input.focus();
    }

    function toggleHistory() {
        if (!window.TimePlayback) return;
        if (window.TimePlayback.isActive()) window.TimePlayback.exit();
        else window.TimePlayback.enter();
        el('rail-history').classList.toggle('on', window.TimePlayback.isActive());
    }

    function toggleCompare() {
        if (!window.SwipeCompare) return;
        if (window.SwipeCompare.isActive()) {
            window.SwipeCompare.stop();
        } else {
            window.SwipeCompare.compareFiresWithLastWeek();
        }
        el('rail-compare').classList.toggle('on', window.SwipeCompare.isActive());
    }

    // Selection summons the drawer: wrap the legacy drawer API so a feature
    // click opens the Event panel on its "Selected" tab automatically.
    function hookSelectionSummon() {
        const drawer = window.EcoLensDrawer;
        if (!drawer || drawer.__shellWrapped) return;
        drawer.__shellWrapped = true;
        const originalRender = drawer.renderSelected;
        if (typeof originalRender === 'function') {
            drawer.renderSelected = function () {
                // map-first view: the card on the map answers a tap, not a panel
                if (!document.body.classList.contains('voice')) toggleDrawer(true);
                return originalRender.apply(this, arguments);
            };
        }
    }

    // ---------- Init ----------

    function init() {
        document.body.classList.add('rail-mode');
        buildMasthead();
        buildRail();
        hookSelectionSummon();
        // On desktop the Event panel is a docked fixture, not a summoned
        // overlay — the map and rail cede its width. Users can still
        // dismiss it with the Events button; phones start closed.
        if (window.innerWidth > 1100 && !document.body.classList.contains('voice')) toggleDrawer(true);
        // The legacy floating pieces the masthead replaces
        const legacyHeader = el('map-header');
        if (legacyHeader) legacyHeader.style.display = 'none';
        const legacyToggle = el('sidebar-toggle');
        if (legacyToggle) legacyToggle.style.display = 'none';
        // The analyst button only exists while the Atlas engine answers;
        // an always-greyed button was a dead end.
        const syncAtlas = () => {
            const section = el('atlas-section');
            const btn = el('rail-atlas');
            if (btn) btn.hidden = !section || section.style.display === 'none';
        };
        syncAtlas();
        setInterval(syncAtlas, 10000);
        console.log('[ChromeShell] Masthead + rail active');
    }

    return { init, toggleFlyout, toggleDrawer, togglePlaces, toggleHistory, toggleCompare, sendToFlutter, showEvents, isDrawerOpen: () => drawerOpen };
})();

window.ChromeShell = ChromeShell;
