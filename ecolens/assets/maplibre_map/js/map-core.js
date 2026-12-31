/* ============================================================
   EcoLens - Map Core Initialization
   Sets up MapLibre GL JS with 3D terrain, sky, hillshade,
   navigation controls, and view state management.
   ============================================================ */

const MapCore = (() => {
    'use strict';

    /** The MapLibre map instance */
    let map = null;

    /** Terrain enabled state */
    let terrainEnabled = true;

    /** Terrain exaggeration factor — 1.8 makes terrain clearly visible */
    const TERRAIN_EXAGGERATION = 1.8;

    /** View state storage key */
    const VIEW_STATE_KEY = 'ecolens_view_state';

    /** Live feeds that are not answering right now, and what to call them */
    const FEED_NAMES = { fires: 'NASA fire data', earthquakes: 'Earthquake data', floods: 'US flood alerts' };
    const downFeeds = new Set();
    document.addEventListener('ecolens:feed', (e) => {
        if (!FEED_NAMES[e.detail.type]) return;
        if (e.detail.ok) downFeeds.delete(e.detail.type); else downFeeds.add(e.detail.type);
        let note = document.getElementById('feed-note');
        if (!downFeeds.size) { if (note) note.remove(); return; }
        if (!note) {
            note = document.createElement('div');
            note.id = 'feed-note';
            note.setAttribute('role', 'status');
            document.body.appendChild(note);
        }
        const names = [...downFeeds].map(t => FEED_NAMES[t]);
        note.textContent = names.join(' and ') + (names.length > 1 ? ' are' : ' is') +
            ' not answering right now, so the map may be missing some. Trying again.';
    });

    /** Debounce timer for view change events */
    let viewChangeTimer = null;

    // ==========================================================
    //  MAP INITIALIZATION
    // ==========================================================

    /**
     * Initialize the MapLibre map with 3D terrain, sky, and all controls.
     * This is the main entry point called from index.html.
     */
    /** Satellite pictures (Esri World Imagery) as a complete basemap. */
    const satelliteStyle = () => ({
        version: 8,
        name: 'satellite',
        sources: {
            'satellite-tiles': {
                type: 'raster',
                tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
                tileSize: 256,
                maxzoom: 18,
                attribution: 'Imagery: Esri World Imagery',
            },
        },
        layers: [{ id: 'satellite-layer', type: 'raster', source: 'satellite-tiles', paint: { 'raster-opacity': 1 } }],
        glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    });

    const init = async () => {
        console.log('[MapCore] Initializing MapLibre GL JS map...');

        // Clear stale view states from older versions
        try { localStorage.removeItem(VIEW_STATE_KEY); } catch (_) {}

        // The default basemap is the bespoke EcoLens Paper style — Liberty
        // re-toned through the design system at runtime. Stock Liberty is
        // the graceful fallback if the style fetch fails.
        let style = 'https://tiles.openfreemap.org/styles/liberty';
        if (window.PaperBasemap) {
            try {
                style = await PaperBasemap.build();
            } catch (e) {
                // The street map comes from one service. Without it the live
                // data still belongs on a map: satellite pictures come from
                // another service, so open on those.
                console.warn('[MapCore] Paper style build failed, using satellite pictures:', e.message);
                style = satelliteStyle();
            }
        }

        // Open on the reader's own country (IP-derived, no permission
        // prompt, cached for a day). A shared permalink's camera always
        // wins; the Africa/Europe globe is only the last resort.
        let home = null;
        if (!/[#&]c=/.test(location.hash)) {
            try {
                home = JSON.parse(localStorage.getItem('ecolens-home-view') || 'null');
                if (!home || (Date.now() - home.at) > 86400000) {
                    const resp = await fetch('https://ipwho.is/',
                        { signal: AbortSignal.timeout(2500) });
                    const ip = await resp.json();
                    if (ip && ip.success !== false && isFinite(ip.latitude)) {
                        home = { center: [ip.longitude, ip.latitude], at: Date.now() };
                        localStorage.setItem('ecolens-home-view', JSON.stringify(home));
                    }
                }
            } catch (e) { home = null; }
        }

        // Create the map — the reader's country, or the global view
        map = new maplibregl.Map({
            container: 'map',
            style,
            // the reader's own part of the world first (see MapVoice.openHome);
            // the whole world only when nothing says where they are
            center: home ? home.center : [10, 22],
            zoom: home ? 6 : Math.max(Math.log2(window.innerWidth / 512), Math.log2(window.innerHeight / 512)) + 0.12,
            pitch: 0,
            bearing: 0,
            maxPitch: 85,
            // Phones: high-density screens drawn at 3x with antialiasing use
            // several times the graphics memory, and the browser drops the
            // map when it runs short. 2x and no antialiasing look the same there.
            antialias: (window.devicePixelRatio || 1) < 2,
            pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
            attributionControl: false,
            hash: false,
            // ?pdb=1 = compatibility capture mode for GPUs where MapCard's
            // render-frame screenshot reads back blank
            preserveDrawingBuffer: /[?&]pdb=1/.test(location.search)
        });

        // Expose globally for bridge and other modules
        window.ecoMap = map;
        if (window.MapGuard) window.MapGuard.watch(map);

        // Set up map event handlers
        map.on('load', startOnce);
        // 'load' waits for every tile, font and icon of the first view, so one
        // request that never answers used to leave "Loading the live map" up
        // for good. Once the style itself is in, that is enough to start.
        map.once('style.load', () => setTimeout(startOnce, 8000));
        setTimeout(() => { if (!started) showSlowNotice(); }, 15000);
        map.on('error', onMapError);

        // View change tracking (debounced)
        map.on('moveend', () => debounceViewChange());
        map.on('zoomend', () => debounceViewChange());
        map.on('pitchend', () => debounceViewChange());
        map.on('moveend', syncTerrain);
        map.on('rotateend', () => debounceViewChange());
    };

    /**
     * Called when the map style has fully loaded.
     * Adds terrain, sky, controls, and initializes hazard layers.
     */
    /**
     * The paper globe: at world zoom the map renders as an actual globe
     * (MapLibre v5 vertical-perspective → globe), which with the warm
     * paper palette and hillshade reads like an engraved library globe.
     * Zooming in transitions seamlessly to the flat map. Guarded — on
     * engines without globe support the map simply stays mercator.
     */
    // Flat mercator by Laurence's call (2026-07-28) — the globe tried and
    // reverted. Kept as an explicit reset so a style that carries a
    // projection can never sneak the sphere back in.
    const applyGlobe = () => {
        try {
            if (map.setProjection) map.setProjection({ type: 'mercator' });
        } catch (e) { /* mercator is the default anyway */ }
    };

    /**
     * Graticule — the fine survey grid of a printed plate. 10° lines in
     * rule-ink, fading out as real geography takes over from zoom 6.
     */
    const addGraticule = () => {
        if (map.getSource('graticule-source')) return;
        const lines = [];
        for (let lon = -180; lon <= 180; lon += 10) {
            const coords = [];
            for (let lat = -85; lat <= 85; lat += 5) coords.push([lon, lat]);
            lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords } });
        }
        for (let lat = -80; lat <= 80; lat += 10) {
            const coords = [];
            for (let lon = -180; lon <= 180; lon += 5) coords.push([lon, lat]);
            lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords } });
        }
        map.addSource('graticule-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: lines },
        });
        map.addLayer({
            id: 'graticule-layer',
            type: 'line',
            source: 'graticule-source',
            maxzoom: 7,
            paint: {
                'line-color': '#93AD8C',
                'line-width': 0.6,
                'line-opacity': [
                    'interpolate', ['linear'], ['zoom'],
                    0, 0.28,
                    5, 0.18,
                    7, 0,
                ],
            },
        }, getFirstSymbolLayerId());
    };

    let started = false;
    const startOnce = () => {
        if (started) return;
        started = true;
        onMapLoaded().catch(e => { console.error('[MapCore] start failed:', e); liftOverlay(); });
    };
    const liftOverlay = () => {
        const o = document.getElementById('loading-overlay');
        if (o) o.classList.add('hidden');
    };
    const showSlowNotice = () => {
        const sub = document.querySelector('#loading-overlay .loading-subtext');
        if (!sub || document.getElementById('loading-retry')) return;
        sub.textContent = 'The map is taking longer than usual. Your connection or a map service may be slow.';
        const b = document.createElement('button');
        b.id = 'loading-retry'; b.type = 'button'; b.textContent = 'Try again';
        b.addEventListener('click', () => location.reload());
        sub.after(b);
    };

    const onMapLoaded = async () => {
        console.log('[MapCore] Map style loaded');

        // --- The paper globe + survey graticule ---
        applyGlobe();
        addGraticule();

        // --- Add 3D Terrain Source (await: hillshade needs the source) ---
        await addTerrainSource();

        // --- Add Sky / Atmosphere Layer ---
        addSkyLayer();

        // --- Add 3D Buildings ---
        add3DBuildings();

        // --- Add Hillshade Layer ---
        addHillshadeLayer();

        // --- Add Navigation Controls ---
        addControls();

        // --- The basemap picker: before any overlay, so it knows the basemap's own sources ---
        if (window.Basemap) window.Basemap.init(map);
        if (window.SpeciesView) window.SpeciesView.init(map);
        if (window.QuakeDetail) window.QuakeDetail.init(map);
        if (window.WorldHazards) window.WorldHazards.init(map);

        // --- Initialize Hazard Layers ---
        HazardLayers.init(map);

        // --- Initialize Intelligence Layers (weather / response / correlations) ---
        if (window.IntelligenceLayers) {
            window.IntelligenceLayers.init(map);
        }

        // --- Initialize Story Pins (the Places spine: investigations on the map) ---
        if (window.StoryPins) {
            window.StoryPins.init(map);
        }

        // --- Places in 3D: then / now / next scenes + place briefs ---
        if (window.Scenes) {
            try { window.Scenes.init(map); } catch (e) { console.warn('[MapCore] Scenes.init failed:', e); }
        }
        if (window.MapExtras) {
            try { window.MapExtras.init(map); } catch (e) { console.warn('[MapCore] MapExtras.init failed:', e); }
        }
        if (window.ClimateOutlook) {
            try { window.ClimateOutlook.initMap(map); } catch (e) { console.warn('[MapCore] ClimateOutlook.initMap failed:', e); }
        }
        if (window.TodayTour) {
            try { window.TodayTour.init(map); } catch (e) { console.warn('[MapCore] TodayTour.init failed:', e); }
        }

        // --- Initialize Event Simulations ---
        EventSimulations.init(map);

        // --- Initialize In-Map Simulation ---
        InMapSimulation.init(map);

        // --- Initialize Focus Area Analysis ---
        FocusArea.init(map);

        // --- Right-click context menu ---
        map.on('contextmenu', (e) => {
            e.preventDefault();
            showContextMenu(e.lngLat, e.point);
        });

        // --- Simulation click handler ---
        map.on('click', (e) => {
            if (simulationMode && simulationClickMode) {
                if (simulationClickMode === 'fire') {
                    InMapSimulation.startFireSimulation(e.lngLat);
                } else if (simulationClickMode === 'flood') {
                    InMapSimulation.startFloodSimulation(e.lngLat);
                }
                simulationMode = false;
                simulationClickMode = null;
                map.getCanvas().style.cursor = '';
            }
        });

        // --- Show the map now; data streams in behind it ---
        // The overlay used to wait for every feed (up to the 35 s fire
        // timeout) before the reader saw anything. The chrome and the
        // basemap are ready here, so lift it and let layers arrive.
        try { if (window.ChromeShell) window.ChromeShell.init(); } catch (e) { console.warn('[MapCore] ChromeShell.init failed:', e); }
        const earlyOverlay = document.getElementById('loading-overlay');
        if (earlyOverlay) earlyOverlay.classList.add('hidden');

        // --- Load Initial Data ---
        await loadAllHazardData();

        // --- Start Auto-Refresh for Real-Time Data ---
        setupAutoRefresh();

        // --- Remember / Reason / Report modules ---
        // Each init is defensive: a missing/offline dependency degrades to a
        // hidden feature, never a broken map.
        const lateInit = (name) => {
            try {
                if (window[name] && typeof window[name].init === 'function') {
                    window[name].init();
                }
            } catch (e) {
                console.warn('[MapCore] ' + name + '.init failed:', e);
            }
        };
        ['HistoryArchive', 'Permalink', 'MapCard', 'AskTheMap',
         'TimePlayback', 'SwipeCompare', 'AnomalyDesk', 'Bivariate', 'AtlasBridge',
         'MapAnnotations'].forEach(lateInit);
        const cmpBtn = document.getElementById('fires-compare-btn');
        if (cmpBtn && window.SwipeCompare) {
            cmpBtn.addEventListener('click', () => window.SwipeCompare.compareFiresWithLastWeek());
        }

        // --- Hide Loading Overlay ---
        const overlay = document.getElementById('loading-overlay');
        if (overlay) {
            overlay.classList.add('hidden');
        }

        // --- Notify Flutter ---
        if (window.EcoLensBridge) {
            window.EcoLensBridge.sendToFlutter('mapReady', {
                center: map.getCenter().toArray(),
                zoom: map.getZoom(),
                pitch: map.getPitch(),
                bearing: map.getBearing()
            });
        }

        console.log('[MapCore] Map fully initialized and ready');
    };

    /**
     * Handle map errors gracefully.
     */
    const onMapError = (e) => {
        console.error('[MapCore] Map error:', e.error || e);
        if (window.EcoLensBridge) {
            window.EcoLensBridge.sendToFlutter('error', {
                message: e.error?.message || 'Map error',
                type: 'map_error'
            });
        }
    };

    // ==========================================================
    //  3D TERRAIN
    // ==========================================================

    /**
     * Add the terrain raster-DEM source and enable 3D terrain.
     */
    // Real global elevation: AWS Open Data Terrain Tiles (Terrarium
    // encoding, keyless, z0-15 worldwide). The MapLibre demo tiles used
    // before are world-scale only — they render essentially flat, which
    // is why hillshade never showed. AWS is CORS-probed once because
    // some WebView contexts have blocked it; the demo tileset stays as
    // the fallback so terrain never hard-fails.
    const TERRAIN_TILESETS = {
        terrarium: {
            type: 'raster-dem',
            tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 15,
            attribution: 'Terrain: Mapzen/AWS Open Data',
        },
        demo: {
            type: 'raster-dem',
            url: 'https://demotiles.maplibre.org/terrain-tiles/tiles.json',
            tileSize: 256,
        },
    };
    const terrariumProbe = fetch(
        'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/2/1/1.png',
        { mode: 'cors', signal: AbortSignal.timeout(4000) }
    ).then(r => r.ok).catch(() => false);

    const addTerrainSource = async () => {
        if (!map.getSource('terrain-source')) {
            const useTerrarium = await terrariumProbe;
            if (map.getSource('terrain-source')) return; // raced by a second call
            map.addSource('terrain-source',
                TERRAIN_TILESETS[useTerrarium ? 'terrarium' : 'demo']);
            console.log('[MapCore] Terrain DEM: ' + (useTerrarium ? 'AWS Terrarium (global z15)' : 'demo tiles (fallback)'));
        }

        syncTerrain();
    };

    /**
     * Raised terrain is drawn only when it can be seen: the reader wants it,
     * the map is tilted, and it is close enough for relief to show. While it
     * is on, every pointer move makes the browser read the picture back from
     * the graphics card, which froze the page for seconds at a time on a flat
     * map that looked the same without it. Hillshade stays on either way.
     */
    const syncTerrain = () => {
        if (!map || !map.getSource('terrain-source')) return;
        // a scene or simulation that set its own terrain keeps it
        if (document.body.classList.contains('in-scene')) return;
        const now = map.getTerrain();
        if (now && now.source !== 'terrain-source') return;
        const pitch = map.getPitch(), zoom = map.getZoom();
        const want = terrainEnabled && pitch >= 15 && zoom >= 6;
        if (want && !now) map.setTerrain({ source: 'terrain-source', exaggeration: TERRAIN_EXAGGERATION });
        else if (!want && now) map.setTerrain(null);
    };

    /**
     * Toggle 3D terrain on/off.
     * @returns {boolean} New terrain state
     */
    const toggleTerrain = () => {
        terrainEnabled = !terrainEnabled;
        // Asking for 3D on a flat map tilts it, so there is something to see
        if (terrainEnabled && (map.getPitch() < 15 || map.getZoom() < 6)) {
            map.easeTo({ pitch: 55, zoom: Math.max(map.getZoom(), 8), duration: 900 });
        } else {
            syncTerrain();
        }
        console.log(`[MapCore] Terrain ${terrainEnabled ? 'enabled' : 'disabled'}`);
        return terrainEnabled;
    };

    // ==========================================================
    //  SKY & ATMOSPHERE
    // ==========================================================

    /**
     * Sky and horizon haze for tilted 3D views. MapLibre 5 sets the sky
     * on the style (map.setSky), not as a layer: the old Mapbox-style
     * `type: 'sky'` layer failed validation on every load and never drew.
     */
    const addSkyLayer = () => {
        if (!map.setSky) return;
        try {
            map.setSky({
                'sky-color': '#9CC3E6',
                'horizon-color': '#E4EEF7',
                'fog-color': '#F1F5F9',
                'sky-horizon-blend': 0.6,
                'horizon-fog-blend': 0.7,
                'fog-ground-blend': 0.25,
                'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 12, 0],
            });
        } catch (e) {
            console.warn('[MapCore] setSky failed:', e.message);
        }
    };

    // ==========================================================
    //  3D BUILDINGS
    // ==========================================================

    /**
     * Add realistic 3D building extrusion layers — isometric city style.
     * Uses fine-grained height steps to cycle colors, creating visual variety.
     */
    function add3DBuildings() {
        const style = map.getStyle();
        if (!style) return;

        // Find the basemap's vector tile source (OpenMapTiles)
        const sources = style.sources || {};
        let vectorSource = null;
        for (const [name, src] of Object.entries(sources)) {
            if (src.type === 'vector') { vectorSource = name; break; }
        }

        if (!vectorSource) {
            console.warn('[MapCore] No vector source found for 3D buildings');
            return;
        }

        const labelLayerId = getFirstSymbolLayerIdFrom(style);
        if (map.getLayer('3d-buildings')) return;

        // ── 3D buildings: quiet architectural-model massing ──
        // Neutral cool greys that step slightly darker with height, so a
        // skyline reads as form without competing with hazard colour.
        // (The old 30-stop sandstone/brick cycle fought the data, and its
        // fill-extrusion-base used ['zoom'] inside a 'case', which MapLibre
        // rejects — the layer failed validation and never drew.)
        map.addLayer({
            id: '3d-buildings',
            source: vectorSource,
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 13,
            filter: ['!=', ['get', 'hide_3d'], true],
            paint: {
                'fill-extrusion-color': [
                    'interpolate', ['linear'],
                    ['coalesce', ['get', 'render_height'], 5],
                    0, '#F4F6F9',
                    20, '#E3E8EF',
                    60, '#CDD5E0',
                    150, '#B4BFCE',
                ],
                'fill-extrusion-height': [
                    'interpolate', ['linear'], ['zoom'],
                    13, 0,
                    14, ['coalesce', ['get', 'render_height'], 5]
                ],
                'fill-extrusion-base': [
                    'interpolate', ['linear'], ['zoom'],
                    13, 0,
                    14, ['coalesce', ['get', 'render_min_height'], 0]
                ],
                'fill-extrusion-opacity': [
                    'interpolate', ['linear'], ['zoom'],
                    13, 0.0,
                    14, 0.9,
                ],
                'fill-extrusion-vertical-gradient': true
            }
        }, labelLayerId);
    }

    /** Helper: find first symbol layer from a style object */
    function getFirstSymbolLayerIdFrom(style) {
        const layers = style.layers || [];
        for (let i = 0; i < layers.length; i++) {
            if (layers[i].type === 'symbol' && layers[i].layout && layers[i].layout['text-field']) {
                return layers[i].id;
            }
        }
        return undefined;
    }

    // ==========================================================
    //  HILLSHADE
    // ==========================================================

    /**
     * Add a hillshade layer for terrain visualization.
     */
    const addHillshadeLayer = () => {
        if (map.getLayer('hillshade-layer')) return;

        // Use the terrain DEM source for hillshade too. Cool slate shadows
        // and white light: relief that reads clearly under hazard colour.
        map.addLayer({
            id: 'hillshade-layer',
            type: 'hillshade',
            source: 'terrain-source',
            paint: {
                'hillshade-illumination-direction': 315,
                'hillshade-exaggeration': [
                    'interpolate', ['linear'], ['zoom'],
                    3, 0.35,
                    8, 0.5,
                    13, 0.3,
                ],
                'hillshade-shadow-color': 'rgba(38, 56, 82, 0.42)',
                'hillshade-highlight-color': 'rgba(255, 255, 255, 0.55)',
                'hillshade-accent-color': 'rgba(26, 43, 31, 0.10)'
            }
        }, getFirstSymbolLayerId()); // Insert below labels
    };

    /**
     * Find the first symbol layer ID in the style to insert layers below labels.
     * @returns {string|undefined}
     */
    const getFirstSymbolLayerId = () => {
        const layers = map.getStyle().layers || [];
        for (const layer of layers) {
            if (layer.type === 'symbol') {
                return layer.id;
            }
        }
        return undefined;
    };

    // ==========================================================
    //  CONTROLS
    // ==========================================================

    /**
     * Add all map controls: navigation, scale, terrain toggle.
     */
    const addControls = () => {
        // Navigation control (zoom, pitch, compass)
        map.addControl(
            new maplibregl.NavigationControl({
                visualizePitch: true,
                showCompass: true,
                showZoom: true
            }),
            'top-right'
        );

        // Scale bar
        map.addControl(
            new maplibregl.ScaleControl({
                maxWidth: 150,
                unit: 'metric'
            }),
            'bottom-left'
        );

        // Terrain toggle (custom control)
        map.addControl(new TerrainToggleControl(), 'top-right');

        // Fullscreen control
        map.addControl(new maplibregl.FullscreenControl(), 'top-right');

        // Geolocate control
        map.addControl(
            new maplibregl.GeolocateControl({
                positionOptions: { enableHighAccuracy: true },
                trackUserLocation: false,
                showUserHeading: true
            }),
            'top-right'
        );

        console.log('[MapCore] Controls added');
    };

    /**
     * Custom Terrain Toggle Control for MapLibre.
     */
    class TerrainToggleControl {
        onAdd(mapInstance) {
            this._map = mapInstance;
            this._container = document.createElement('div');
            this._container.className = 'maplibregl-ctrl terrain-toggle-ctrl';

            const btn = document.createElement('button');
            btn.className = 'terrain-toggle-btn active';
            btn.title = 'Toggle 3D Terrain';
            btn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M2 20L8 10L14 16L18 12L22 20Z"/>
                <path d="M7 4L9 6L7 8" opacity="0.5"/>
            </svg>`;

            btn.addEventListener('click', () => {
                const enabled = toggleTerrain();
                btn.classList.toggle('active', enabled);
                if (window.EcoLensBridge) {
                    window.EcoLensBridge.showToast(
                        `3D Terrain ${enabled ? 'enabled' : 'disabled'}`,
                        'info',
                        2000
                    );
                }
            });

            this._container.appendChild(btn);
            return this._container;
        }

        onRemove() {
            this._container.parentNode.removeChild(this._container);
            this._map = undefined;
        }
    }

    // ==========================================================
    //  GEOCODER / SEARCH
    // ==========================================================

    /**
     * Geocode a location query using Nominatim (OpenStreetMap).
     * @param {string} query - Search text
     * @returns {Promise<Array>} Array of result objects
     */
    const geocode = async (query) => {
        if (!query || query.trim().length < 2) return [];

        try {
            const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1`;
            const response = await fetch(url, {
                headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(10000)
            });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const results = await response.json();

            return results.map(r => ({
                name: r.display_name,
                lat: parseFloat(r.lat),
                lng: parseFloat(r.lon),
                bbox: r.boundingbox
                    ? [parseFloat(r.boundingbox[2]), parseFloat(r.boundingbox[0]),
                       parseFloat(r.boundingbox[3]), parseFloat(r.boundingbox[1])]
                    : null,
                type: r.type || r.class,
                cls: r.class,
                // Nominatim's own relevance signal — callers can rank with it
                importance: typeof r.importance === 'number' ? r.importance : 0
            }));
        } catch (err) {
            console.warn('[MapCore] Geocode error:', err.message);
            // an empty list that can be told apart from "no such place"
            return Object.assign([], { failed: true });
        }
    };

    /**
     * Fly to a geocode result.
     * @param {object} result - { name, lat, lng, bbox }
     */
    const flyToResult = (result) => {
        if (!map || !result) return;
        // only ever called for a place the reader picked: the start-up screen must not fly away from it
        window.__ecolensChose = Date.now();

        if (result.bbox) {
            map.fitBounds(
                [[result.bbox[0], result.bbox[1]], [result.bbox[2], result.bbox[3]]],
                { padding: 60, maxZoom: 14, duration: 2500 }
            );
        } else {
            map.flyTo({
                center: [result.lng, result.lat],
                zoom: 15.5,
                pitch: 60,
                bearing: -20,
                duration: 2500
            });
        }
    };

    // ==========================================================
    //  BASEMAP SWITCHING
    // ==========================================================

    /**
     * Switch the map basemap style.
     * Preserves all hazard layers and data across the style change.
     *
     * @param {string} styleName - 'liberty', 'bright', 'positron', 'satellite'
     */
    const switchBasemap = async (styleName) => {
        if (!map) return;

        const styleUrls = {
            liberty: 'https://tiles.openfreemap.org/styles/liberty',
            bright: 'https://tiles.openfreemap.org/styles/bright',
            positron: 'https://tiles.openfreemap.org/styles/positron',
            satellite: null // Handled separately
        };

        // Always replace the whole style. When MapLibre can patch the old style
        // into the new one it never fires 'style.load', so the rebuild below
        // never ran and every data layer was gone until a reload.
        const FULL_RELOAD = { diff: false };

        // The comparison curtain belongs to the style it was drawn on
        if (window.SwipeCompare && window.SwipeCompare.isActive()) window.SwipeCompare.stop();

        // Save current data from all hazard sources
        const savedData = {};
        Object.entries(HazardLayers.LAYER_DEFS).forEach(([type, def]) => {
            const source = map.getSource(def.sourceId);
            if (source && source._data) {
                savedData[type] = source._data;
            }
        });

        // Save camera state
        const camera = {
            center: map.getCenter(),
            zoom: map.getZoom(),
            pitch: map.getPitch(),
            bearing: map.getBearing()
        };

        if (styleName === 'liberty' && window.PaperBasemap) {
            // "liberty" is the EcoLens Paper style (Liberty re-toned);
            // fall back to stock Liberty only if the build fails.
            try {
                map.setStyle(await PaperBasemap.build(), FULL_RELOAD);
            } catch (e) {
                map.setStyle(styleUrls.liberty, FULL_RELOAD);
            }
        } else if (styleName === 'satellite') {
            const satStyle = satelliteStyle();
            map.setStyle(satStyle, FULL_RELOAD);
        } else {
            const url = styleUrls[styleName];
            if (url) {
                map.setStyle(url, FULL_RELOAD);
            }
        }

        // After style loads, re-add terrain, sky, hillshade, and hazard layers
        map.once('style.load', async () => {
            // Restore camera
            map.jumpTo(camera);

            // Stock OpenFreeMap styles stack the local script under the
            // Latin name; keep one language, as the EcoLens Light style does.
            (map.getStyle().layers || []).forEach(l => {
                const tf = l.type === 'symbol' && l.layout && l.layout['text-field'];
                if (tf && JSON.stringify(tf).includes('name:nonlatin')) {
                    try {
                        map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:en'],
                            ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']]);
                    } catch (e) { /* layer gone */ }
                }
            });

            // Re-assert globe + graticule (style swaps reset both)
            applyGlobe();
            addGraticule();

            // Re-add terrain (await: hillshade needs the source)
            await addTerrainSource();
            addSkyLayer();
            add3DBuildings();
            addHillshadeLayer();

            // Re-initialize hazard layers
            HazardLayers.init(map);

            // Restore saved data
            Object.entries(savedData).forEach(([type, data]) => {
                if (data) {
                    HazardLayers.updateSource(type, data);
                }
            });

            // Rebuild the intelligence overlays too. setStyle() wipes
            // every source and layer, and only the impacts layer is ever
            // fetched once — without this rehydrate a basemap switch
            // silently emptied 'Who is affected' and 'Areas affected'
            // for the rest of the session while their pills stayed on
            // and their counts kept showing the pre-switch numbers.
            if (window.IntelligenceLayers?.rehydrate) {
                try {
                    window.IntelligenceLayers.rehydrate(map);
                } catch (err) {
                    console.warn('[MapCore] IntelligenceLayers.rehydrate failed:', err.message);
                }
            }

            console.log(`[MapCore] Basemap switched to: ${styleName}`);
        });
    };

    // ==========================================================
    //  VIEW STATE MANAGEMENT
    // ==========================================================

    /**
     * Save current camera position to localStorage.
     */
    const saveViewState = () => {
        if (!map) return;
        try {
            const state = {
                center: map.getCenter().toArray(),
                zoom: map.getZoom(),
                pitch: map.getPitch(),
                bearing: map.getBearing()
            };
            localStorage.setItem(VIEW_STATE_KEY, JSON.stringify(state));
        } catch (e) {
            // localStorage might not be available in WebView
        }
    };

    /**
     * Restore saved camera position from localStorage.
     * @returns {object|null}
     */
    const restoreViewState = () => {
        try {
            const saved = localStorage.getItem(VIEW_STATE_KEY);
            if (saved) {
                return JSON.parse(saved);
            }
        } catch (e) {
            // Ignore
        }
        return null;
    };

    /**
     * Debounced handler for view change events.
     */
    const debounceViewChange = () => {
        clearTimeout(viewChangeTimer);
        viewChangeTimer = setTimeout(() => {
            saveViewState();

            if (window.EcoLensBridge) {
                window.EcoLensBridge.sendToFlutter('viewChanged', {
                    center: map.getCenter().toArray(),
                    zoom: map.getZoom(),
                    pitch: map.getPitch(),
                    bearing: map.getBearing(),
                    bounds: map.getBounds().toArray()
                });
            }
        }, 300);
    };

    // ==========================================================
    //  DATA LOADING
    // ==========================================================

    /**
     * Load all hazard data concurrently and populate map layers.
     */
    const loadAllHazardData = async () => {
        // History mode owns fires-source — live loads must not clobber
        // an archive frame mid-playback (see TimePlayback).
        if (window.EcoLensHistoryMode) {
            console.log('[MapCore] History mode active — skipping live data load');
            return;
        }
        console.log('[MapCore] Loading hazard data...');

        const loadTasks = [
            {
                name: 'fires',
                fetch: () => DataFetchers.fetchActiveFires(),
                update: (data) => HazardLayers.updateSource('fires', data)
            },
            {
                name: 'fireperimeters',
                fetch: () => DataFetchers.fetchFirePerimeters(),
                update: (data) => HazardLayers.updateSource('fireperimeters', data)
            },
            {
                name: 'floods',
                fetch: () => DataFetchers.fetchFloodAlerts(),
                update: (data) => HazardLayers.updateSource('floods', data)
            },
            {
                name: 'drought',
                fetch: () => DataFetchers.fetchDroughtData(),
                update: (data) => HazardLayers.updateSource('drought', data)
            },
            {
                name: 'watershed',
                fetch: () => DataFetchers.fetchWatershedData(),
                update: (data) => HazardLayers.updateSource('watershed', data)
            },
            {
                name: 'earthquakes',
                fetch: () => DataFetchers.fetchEarthquakes(),
                update: (data) => HazardLayers.updateSource('earthquakes', data)
            },
            {
                name: 'volcanoes',
                fetch: () => DataFetchers.fetchVolcanoes(),
                update: (data) => HazardLayers.updateSource('volcanoes', data)
            }
        ];

        // Track loaded data for risk surface generation
        const allData = {};

        // Hard per-task timeout so a single hanging fetch can't block the diagnostic.
        const withTimeout = (p, ms, label) => Promise.race([
            p,
            new Promise((_, reject) => setTimeout(
                () => reject(new Error(`${label} timeout after ${ms}ms`)), ms)),
        ]);

        // Default visibility BEFORE the data arrives: the map is shown
        // while feeds stream in, so layers must not flash on and then off.
        const applyDefaults = () => {
            const defaultVisible = ['fires', 'hotspots', 'earthquakes', 'fireperimeters'];
            ['fires', 'fireperimeters', 'hotspots', 'bivariate', 'floods', 'drought', 'glaciers', 'ndvi',
             'earthquakes', 'airquality', 'volcanoes', 'watershed', 'risk'].forEach(l => {
                const on = defaultVisible.includes(l);
                HazardLayers.setLayerVisibility(l, on);
                const cb = document.getElementById(`toggle-${l}`);
                if (cb) cb.checked = on;
            });
        };
        applyDefaults();

        const results = await Promise.allSettled(
            loadTasks.map(async (task) => {
                try {
                    const data = await withTimeout(task.fetch(), 35000, task.name);
                    task.update(data);
                    allData[task.name] = data;

                    if (window.EcoLensBridge) {
                        window.EcoLensBridge.sendToFlutter('dataLoaded', {
                            type: task.name,
                            featureCount: data.features ? data.features.length : 0
                        });
                    }

                    const featureCount = data.features ? data.features.length : 0;
                    return { name: task.name, count: featureCount };
                } catch (err) {
                    console.warn(`[MapCore] Failed to load ${task.name}:`, err.message);
                    HazardLayers.updateSource(task.name, { metadata: { failed: true } });
                    return { name: task.name, count: 0, error: err.message };
                }
            })
        );

        // Apply default layer visibility — significance ships on by default:
        // at world zoom the first thing a visitor reads is which clusters
        // MEAN something, not just where every detection is.
        // Defaults were applied before the feeds started (applyDefaults);
        // re-applying here would undo anything the reader switched while
        // the data was still arriving.
        const defaultVisible = ['fires', 'hotspots', 'earthquakes'];

        // Generate composite risk surface (data only — layer stays hidden)
        // built when the layer is first shown, not on every load
        if (HazardLayers.setLazySource) HazardLayers.setLazySource('glaciers', () => DataFetchers.fetchGlacierData()); // 6 MB of outlines
        if (HazardLayers.setLazySource) HazardLayers.setLazySource('airquality', () => DataFetchers.fetchAirQuality());
        if (HazardLayers.setLazySource) HazardLayers.setLazySource('risk', () => DataFetchers.generateRiskSurface(allData));
        else HazardLayers.updateSource('risk', DataFetchers.generateRiskSurface(allData));
        HazardLayers.setLayerVisibility('risk', false);

        // Ensure the visible hazard layers render ON TOP of the basemap.
        // Order matters: heatmap first (bottom), then points (above).
        const fireLayerIds = ['fires-heatmap', 'fires-points'];
        const quakeLayerIds = ['earthquakes-glow', 'earthquakes-circle', 'earthquakes-labels'];
        [...fireLayerIds, ...quakeLayerIds].forEach(id => {
            if (map.getLayer(id)) {
                try { map.moveLayer(id); } catch (e) { /* no-op */ }
            }
        });

        // (diagnostic overlay removed — issue identified)

        // Defensive: re-apply default visibility after 2s in case a late-loading
        // basemap style reset any layout.visibility properties.
        setTimeout(() => {
            defaultVisible.forEach(l => HazardLayers.setLayerVisibility(l, true));
            console.log('[MapCore] Re-applied default visibility (safety pass).');
        }, 2000);

        console.log('[MapCore] All hazard data loaded');
        results.forEach(r => {
            if (r.status === 'fulfilled') {
                console.log(`  ${r.value.name}: ${r.value.count} features${r.value.error ? ' (error: ' + r.value.error + ')' : ''}`);
            }
        });

        // Kick off intelligence layers AFTER hazard data is loaded so
        // correlations (fire×wind, flood×precip) have a non-empty source to
        // sample from. Runs independently — failures don't block the map.
        if (window.IntelligenceLayers?.loadAll) {
            window.IntelligenceLayers.loadAll().catch(err =>
                console.warn('[MapCore] IntelligenceLayers.loadAll failed:', err.message));
        }
    };

    /**
     * Set up auto-refresh intervals for time-sensitive data.
     */
    const setupAutoRefresh = () => {
        // Earthquakes: refresh every 5 minutes
        DataFetchers.startAutoRefresh('earthquakes', DataFetchers.fetchEarthquakes, 5 * 60 * 1000,
            (data) => HazardLayers.updateSource('earthquakes', data));

        // A feed that did not answer is asked again after 45 s, not 5 minutes
        const again = {
            fires: DataFetchers.fetchActiveFires, earthquakes: DataFetchers.fetchEarthquakes, floods: DataFetchers.fetchFloodAlerts,
        };
        const waiting = {};
        const retry = (type) => {
            if (!again[type] || waiting[type]) return;
            waiting[type] = setTimeout(async () => {
                waiting[type] = null;
                if (type === 'fires' && window.EcoLensHistoryMode) return;
                try { HazardLayers.updateSource(type, await again[type]()); } catch (e) { retry(type); }
            }, 45000);
        };
        document.addEventListener('ecolens:feed', (e) => { if (!e.detail.ok) retry(e.detail.type); });
        [...downFeeds].forEach(retry);

        // Fire data: refresh every 5 minutes
        DataFetchers.startAutoRefresh('fires', DataFetchers.fetchActiveFires, 5 * 60 * 1000, (data) => {
            if (window.EcoLensHistoryMode) return; // playback owns fires-source
            HazardLayers.updateSource('fires', data);
            // Check for new high-priority fires
            const highPriority = (data.features || []).filter(f =>
                f.properties.confidence === 'high' && f.properties.frp > 100
            );
            if (highPriority.length > 0 && window.EcoLensBridge) {
                window.EcoLensBridge.sendToFlutter('hazardAlert', {
                    type: 'fire',
                    count: highPriority.length,
                    message: `${highPriority.length} high-intensity fire(s) detected`
                });
            }
        });

        // Flood data: refresh every 15 minutes
        DataFetchers.startAutoRefresh('floods', DataFetchers.fetchFloodAlerts, 15 * 60 * 1000, (data) => {
            HazardLayers.updateSource('floods', data);
            const majorFloods = data.features.filter(f => f.properties.status === 'major');
            if (majorFloods.length > 0 && window.EcoLensBridge) {
                window.EcoLensBridge.sendToFlutter('hazardAlert', {
                    type: 'flood',
                    count: majorFloods.length,
                    message: `${majorFloods.length} major flood alert(s) active`
                });
            }
        });
    };

    // ==========================================================
    //  CONTEXT MENU (Right-Click Simulation Launcher)
    // ==========================================================

    /**
     * Show a context menu at the right-clicked map location.
     * @param {LngLat} lngLat - Coordinates of the click
     * @param {Point} point - Screen coordinates of the click
     */
    function showContextMenu(lngLat, point) {
        // Remove existing menu
        let menu = document.getElementById('ctx-menu');
        if (menu) menu.remove();

        menu = document.createElement('div');
        menu.id = 'ctx-menu';
        menu.className = 'ctx-menu';
        menu.style.left = point.x + 'px';
        menu.style.top = point.y + 'px';

        const bounds = map.getBounds();
        const boundsJson = JSON.stringify({
            south: bounds.getSouth(), north: bounds.getNorth(),
            west: bounds.getWest(), east: bounds.getEast(),
            clickLat: lngLat.lat, clickLon: lngLat.lng
        });

        menu.innerHTML = `
            <div class="ctx-menu-item" onclick="InMapSimulation.startFireSimulation({lat:${lngLat.lat},lng:${lngLat.lng}}); hideContextMenu();">\uD83D\uDD25 Simulate Wildfire Here</div>
            <div class="ctx-menu-item" onclick="InMapSimulation.startFloodSimulation({lat:${lngLat.lat},lng:${lngLat.lng}}); hideContextMenu();">\uD83C\uDF0A Simulate Flood Here</div>
            <div class="ctx-menu-item" onclick="generateRiskMap(${boundsJson.replace(/"/g, '&quot;')}); hideContextMenu();">\uD83D\uDDFA\uFE0F Generate Risk Map</div>
            <div class="ctx-menu-item" onclick="FocusArea.analyzePoint({lat:${lngLat.lat},lng:${lngLat.lng}}); hideContextMenu();">\uD83D\uDCCA Analyze Risk Here</div>
            <div class="ctx-menu-item" onclick="FocusArea.analyzePoint({lat:${lngLat.lat},lng:${lngLat.lng}}); hideContextMenu();">\uD83C\uDFD9\uFE0F Area Intelligence</div>
        `;

        function sendToFlutter(event, data) {
            if (window.EcoLensBridge) {
                window.EcoLensBridge.sendToFlutter(event, data);
            }
            console.log('[MapCore] Sent to Flutter:', event, data);
        }

        function generateRiskMap(boundsData) {
            console.log('[MapCore] Generating risk map for bounds:', boundsData);

            // Show the risk heatmap layer for the visible area
            HazardLayers.setLayerVisibility('risk', true);
            const riskToggle = document.getElementById('toggle-risk');
            if (riskToggle) riskToggle.checked = true;

            // Fly to the clicked area with tilt for 3D effect
            map.flyTo({
                center: [boundsData.clickLon, boundsData.clickLat],
                zoom: Math.max(map.getZoom(), 10),
                pitch: 50,
                duration: 2000,
            });

            // Show a notification
            const note = document.createElement('div');
            note.style.cssText = 'position:fixed;top:80px;left:50%;transform:translateX(-50%);background:rgba(76,175,80,0.9);color:#fff;padding:10px 24px;border-radius:8px;z-index:500;font-family:Inter,sans-serif;font-size:13px;backdrop-filter:blur(8px);';
            note.textContent = 'Risk heatmap generated for visible area';
            document.body.appendChild(note);
            setTimeout(() => note.remove(), 3000);
        }

        document.body.appendChild(menu);

        // Close on click elsewhere
        setTimeout(() => {
            document.addEventListener('click', hideContextMenu, { once: true });
        }, 100);
    }

    /**
     * Hide and remove the context menu.
     */
    function hideContextMenu() {
        const menu = document.getElementById('ctx-menu');
        if (menu) menu.remove();
    }

    // Expose hideContextMenu globally for inline onclick handlers
    window.hideContextMenu = hideContextMenu;

    // Expose openPhotorealistic3D globally
    window.openPhotorealistic3D = function() {
        const center = map.getCenter();
        const zoom = map.getZoom();

        // Open CesiumJS 3D viewer in a full-screen overlay
        let overlay = document.getElementById('cesium-3d-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'cesium-3d-overlay';
            overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:10000;background:#000;';
            document.body.appendChild(overlay);
        }

        const simPath = window.location.href.includes('/assets/')
            ? '../3d_simulations/index.html#lat=' + center.lat + '&lon=' + center.lng + '&zoom=' + zoom
            : '/assets/3d_simulations/index.html#lat=' + center.lat + '&lon=' + center.lng + '&zoom=' + zoom;

        overlay.innerHTML = `
            <iframe src="${simPath}" style="width:100%;height:100%;border:none;" allow="autoplay"></iframe>
            <button onclick="document.getElementById('cesium-3d-overlay').remove();" style="
                position:fixed;top:16px;right:16px;z-index:10001;background:rgba(200,30,30,0.85);
                color:#fff;border:none;padding:10px 20px;border-radius:8px;cursor:pointer;
                font-family:Inter,sans-serif;font-size:13px;font-weight:600;">✕ Exit 3D</button>
        `;

        console.log('[MapCore] Opened photorealistic 3D view at', center.lat.toFixed(4), center.lng.toFixed(4));
    };

    // ==========================================================
    //  SCREENSHOT / EXPORT
    // ==========================================================

    /**
     * Capture the current map view as a PNG data URL.
     * @returns {string|null} Data URL or null
     */
    const captureScreenshot = () => {
        if (!map) return null;
        try {
            return map.getCanvas().toDataURL('image/png');
        } catch (e) {
            console.warn('[MapCore] Screenshot failed:', e.message);
            return null;
        }
    };

    /**
     * Download the map as a PNG image.
     */
    const downloadScreenshot = () => {
        const dataUrl = captureScreenshot();
        if (!dataUrl) {
            if (window.EcoLensBridge) {
                window.EcoLensBridge.showToast('Failed to capture screenshot', 'error');
            }
            return;
        }

        const link = document.createElement('a');
        link.download = `ecolens-map-${new Date().toISOString().slice(0, 10)}.png`;
        link.href = dataUrl;
        link.click();

        if (window.EcoLensBridge) {
            window.EcoLensBridge.showToast('Screenshot saved', 'success', 2000);
        }
    };

    // ==========================================================
    //  Public API
    // ==========================================================

    return {
        init,
        toggleTerrain,
        geocode,
        flyToResult,
        switchBasemap,
        saveViewState,
        captureScreenshot,
        downloadScreenshot,
        loadAllHazardData,
        getMap: () => map
    };
})();

// Global access
window.MapCore = MapCore;

// ==========================================================
//  LAYER SWITCHING & SIMULATION MODE (Global)
// ==========================================================

// Active primary layer
let activePrimaryLayer = 'fires';
let simulationMode = false;
let simulationClickMode = null;

function switchPrimaryLayer(layerName) {
    simulationMode = false;
    activePrimaryLayer = layerName;

    // Hide all layers except the selected one, and sync the sidebar checkboxes
    const allLayers = ['fires', 'hotspots', 'bivariate', 'floods', 'drought', 'glaciers', 'ndvi', 'earthquakes', 'airquality', 'volcanoes', 'watershed', 'risk'];
    allLayers.forEach(l => {
        HazardLayers.setLayerVisibility(l, l === layerName);
        const cb = document.getElementById(`toggle-${l}`);
        if (cb) cb.checked = (l === layerName);
    });

    console.log('[MapCore] Switched primary layer to:', layerName);
}

function enterSimulationMode() {
    simulationMode = true;

    // Hide all hazard layers
    const allLayers = ['fires', 'hotspots', 'bivariate', 'floods', 'drought', 'glaciers', 'ndvi', 'earthquakes', 'airquality', 'volcanoes', 'watershed', 'risk'];
    allLayers.forEach(l => {
        HazardLayers.setLayerVisibility(l, false);
        const cb = document.getElementById(`toggle-${l}`);
        if (cb) cb.checked = false;
    });

    const map = MapCore.getMap();
    if (map) map.getCanvas().style.cursor = 'crosshair';

    showSimTypeSelector();
    console.log('[MapCore] Entered simulation mode');
}

function showSimTypeSelector() {
    let sel = document.getElementById('sim-type-selector');
    if (!sel) {
        sel = document.createElement('div');
        sel.id = 'sim-type-selector';
        sel.style.cssText = 'position:fixed;bottom:70px;left:50%;transform:translateX(-50%);background:rgba(10,10,20,0.95);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.1);border-radius:12px;padding:12px 16px;z-index:350;display:flex;gap:10px;font-family:Inter,system-ui,sans-serif;';
        sel.innerHTML = `
            <button class="sim-type-btn" style="background:rgba(255,69,0,0.2);border:1px solid rgba(255,69,0,0.4);color:#FF4500;padding:10px 20px;border-radius:8px;cursor:pointer;font-size:13px;font-family:inherit;"
                onclick="simulationClickMode='fire'; document.getElementById('sim-type-selector').remove();">
                \uD83D\uDD25 Click to start wildfire
            </button>
            <button class="sim-type-btn" style="background:rgba(0,180,216,0.2);border:1px solid rgba(0,180,216,0.4);color:#00B4D8;padding:10px 20px;border-radius:8px;cursor:pointer;font-size:13px;font-family:inherit;"
                onclick="simulationClickMode='flood'; document.getElementById('sim-type-selector').remove();">
                \uD83C\uDF0A Click to start flood
            </button>
            <button class="sim-type-btn" style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.2);color:#fff;padding:10px 20px;border-radius:8px;cursor:pointer;font-size:13px;font-family:inherit;"
                onclick="simulationMode=false; document.getElementById('sim-type-selector').remove(); var m=MapCore.getMap(); if(m) m.getCanvas().style.cursor=''; switchPrimaryLayer(activePrimaryLayer);">
                \u2715 Cancel
            </button>
        `;
        document.body.appendChild(sel);
    }
}

// ==========================================================
//  AREA INTELLIGENCE (Global)
// ==========================================================

let areaIntelMode = false;
let areaIntelClick = null;

function toggleAreaIntelMode() {
    areaIntelMode = !areaIntelMode;
    const btn = document.getElementById('area-intel-btn');
    const map = MapCore.getMap();
    if (btn) btn.style.borderColor = areaIntelMode ? '#4CAF50' : 'rgba(255,255,255,0.1)';
    if (map) map.getCanvas().style.cursor = areaIntelMode ? 'crosshair' : '';

    if (map && areaIntelClick) { map.off('click', areaIntelClick); areaIntelClick = null; }
    if (areaIntelMode && map) {
        map.once('click', areaIntelClick = (e) => {
            areaIntelClick = null;
            FocusArea.analyzePoint(e.lngLat);
            areaIntelMode = false;
            if (btn) btn.style.borderColor = 'rgba(255,255,255,0.1)';
            map.getCanvas().style.cursor = '';
        });
    }
}

// Auto-initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    MapCore.init();
});
