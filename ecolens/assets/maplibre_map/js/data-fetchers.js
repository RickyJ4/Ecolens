/* ============================================================
   EcoLens - Real-time Environmental Data Fetchers
   Fetches live data from NASA FIRMS, NOAA, USDM, GLIMS, etc.
   Each fetcher returns a GeoJSON FeatureCollection.
   ============================================================ */

const DataFetchers = (() => {
    'use strict';

    // ---------- Cache Layer ----------
    const cache = new Map();

    /**
     * Get cached data if still valid.
     * @param {string} key
     * @param {number} ttlMs - Time-to-live in milliseconds
     * @returns {object|null}
     */
    const getCached = (key, ttlMs) => {
        const entry = cache.get(key);
        if (entry && (Date.now() - entry.timestamp) < ttlMs) {
            console.log(`[DataFetchers] Cache hit: ${key}`);
            return entry.data;
        }
        return null;
    };

    /**
     * Store data in cache.
     * @param {string} key
     * @param {object} data
     */
    const setCache = (key, data) => {
        cache.set(key, { data, timestamp: Date.now() });
    };

    /**
     * Build an empty GeoJSON FeatureCollection.
     * @returns {object}
     */
    const emptyFC = () => ({ type: 'FeatureCollection', features: [] });

    /**
     * Parse CSV text to an array of objects using the header row.
     * @param {string} csvText
     * @returns {Array<object>}
     */
    const parseCSV = (csvText) => {
        const lines = csvText.trim().split('\n');
        if (lines.length < 2) return [];
        const headers = lines[0].split(',').map(h => h.trim());
        const rows = [];
        for (let i = 1; i < lines.length; i++) {
            const values = lines[i].split(',');
            if (values.length < headers.length) continue;
            const obj = {};
            headers.forEach((h, idx) => {
                obj[h] = values[idx] ? values[idx].trim() : '';
            });
            rows.push(obj);
        }
        return rows;
    };

    /**
     * Compute centroid of a GeoJSON Polygon / MultiPolygon (area-weighted).
     * Returns [lng, lat] or null if geometry is degenerate.
     * ArcGIS flat-coord polygons arrive as [[[lng,lat],[lng,lat],...]].
     */
    const polygonCentroid = (geom) => {
        if (!geom) return null;
        // Collect all rings from Polygon or MultiPolygon
        let rings = [];
        if (geom.type === 'Polygon') rings = geom.coordinates || [];
        else if (geom.type === 'MultiPolygon') {
            geom.coordinates?.forEach(poly => poly?.forEach(r => rings.push(r)));
        } else if (geom.type === 'Point') {
            return geom.coordinates;
        } else {
            return null;
        }
        // Use the outer ring of the first polygon; area-weighted centroid
        const ring = rings[0];
        if (!ring || ring.length < 3) return null;
        let x = 0, y = 0, area2 = 0;
        for (let i = 0; i < ring.length - 1; i++) {
            const [x0, y0] = ring[i];
            const [x1, y1] = ring[i + 1];
            const cross = x0 * y1 - x1 * y0;
            area2 += cross;
            x += (x0 + x1) * cross;
            y += (y0 + y1) * cross;
        }
        if (area2 === 0) {
            // Degenerate ring — fall back to simple mean of vertices
            let sx = 0, sy = 0, n = 0;
            ring.forEach(([px, py]) => { sx += px; sy += py; n++; });
            return n > 0 ? [sx / n, sy / n] : null;
        }
        const a = area2 * 3; // 6 * (area2 / 2) for centroid formula
        return [x / a, y / a];
    };

    /**
     * Safe fetch wrapper with timeout.
     * @param {string} url
     * @param {object} options
     * @param {number} timeoutMs
     * @returns {Promise<Response>}
     */
    const safeFetch = async (url, options = {}, timeoutMs = 30000) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { ...options, signal: controller.signal });
            // The timer keeps running while the body downloads, so a transfer
            // that stalls half-way is cut off too. Aborting a finished one
            // does nothing.
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }
            return response;
        } catch (err) {
            clearTimeout(timer);
            throw err;
        }
    };

    // ==========================================================
    //  FIRE HOTSPOTS
    // ==========================================================

    /** TTL for fire data cache: 5 minutes */
    const FIRE_CACHE_TTL = 5 * 60 * 1000;

    /**
     * Fetch active fire hotspots from NASA FIRMS (VIIRS), through the EcoLens
     * proxy. There is no stand-in source: when FIRMS does not answer the
     * result says so (metadata.failed) and no other data set is dressed up
     * as satellite detections.
     *
     * @param {Array<number>} bbox - Optional [west, south, east, north]
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchActiveFires = async (bbox, days = 2) => {
        console.log('[DataFetchers] fetchActiveFires: START');
        const requestedDays = Math.max(1, Math.min(10, Math.ceil(Number(days) || 2)));
        const cacheKey = `fires_${bbox ? bbox.join(',') : 'world'}_${requestedDays}d`;
        const cached = getCached(cacheKey, FIRE_CACHE_TTL);
        if (cached) {
            console.log('[DataFetchers] fetchActiveFires: cache hit');
            return cached;
        }

        // --- Try EcoLens FIRMS proxy (Cloud Function calls FIRMS server-side) ---
        // The proxy holds the API key in Secret Manager and returns CORS-friendly
        // GeoJSON shaped exactly like the FIRMS branch used to produce. It tries
        // VIIRS-NOAA20 → SNPP → MODIS internally and returns the first non-empty.
        //
        // IMPORTANT: global FIRMS queries are clamped to 2 days. Verified
        // behavior of the FIRMS area API: a 2-day world query returns ~37k
        // hotspots; longer ranges (e.g. 7 days) silently return 0 rows.
        // The UI's day/week window still filters what's *displayed* — this
        // only bounds the fetch, and metadata.coverage_days is honest about it.
        const proxyDays = Math.min(requestedDays, 2);
        const proxyUrl = window.ECOLENS_FIRMS_PROXY_URL
            || 'https://us-central1-ecolens-ad854.cloudfunctions.net/firms_proxy';
        try {
            const url = `${proxyUrl}?days=${proxyDays}&sat=auto&area=world`;
            console.log('[DataFetchers] FIRMS proxy: requesting', url);
            const response = await safeFetch(url, {}, 60000);
            const fc = await response.json();
            const features = (fc && fc.features) || [];
            if (features.length > 0) {
                // how old each detection is (acq_time is HHMM in UTC)
                features.forEach(f => {
                    const pr = f.properties || {}, t = String(pr.acq_time || '0').padStart(4, '0');
                    const ms = Date.parse((pr.acq_date || '') + 'T' + t.slice(0, 2) + ':' + t.slice(2) + ':00Z');
                    pr.age_h = isFinite(ms) ? Math.max(0, (Date.now() - ms) / 3600000) : null;
                });
                fc.metadata = { ...(fc.metadata || {}), coverage_days: proxyDays };
                setCache(cacheKey, fc);
                const meta = fc.metadata || {};
                console.log(`[DataFetchers] FIRMS proxy: ${features.length} hotspots (sat=${meta.satellite || '?'})`);
                return fc;
            }
            console.warn('[DataFetchers] FIRMS proxy returned 0 features:', fc.metadata);
        } catch (err) {
            console.warn('[DataFetchers] FIRMS proxy fetch failed:', err.message);
        }

        return failedFC();
    };

    /** What a fetcher returns when its source did not answer. Never cached. */
    const failedFC = () => ({ type: 'FeatureCollection', features: [], metadata: { failed: true } });

    // ==========================================================
    //  FLOOD ALERTS
    // ==========================================================

    /** TTL for flood data cache: 15 minutes */
    const FLOOD_CACHE_TTL = 15 * 60 * 1000;

    /**
     * Fetch active NWS flood alert areas (warnings, advisories, watches).
     *
     * These are the polygons the forecast offices issued. A warning area is
     * where flooding is happening or imminent; a watch area is a whole region
     * where conditions are favourable. Neither is a surveyed flood extent, and
     * the layer says so on every feature.
     *
     * @param {Array<number>} bbox - Optional [west, south, east, north]
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchFloodAlerts = async (bbox) => {
        const bboxStr = bbox ? bbox.join(',') : '-125,24,-66,50';
        const cacheKey = `floods_${bboxStr}`;
        const cached = getCached(cacheKey, FLOOD_CACHE_TTL);
        if (cached) return cached;

        // NOAA NWPS gauge API changed its bbox signature (HTTP 400). Use the
        // modern NOAA NWS Alerts feed which returns real flood/surge warnings
        // with full polygon geometries + severity + a text description.
        try {
            const nwsUrl = 'https://api.weather.gov/alerts/active?event=Flood%20Warning,Flash%20Flood%20Warning,Coastal%20Flood%20Warning,Flood%20Advisory,Flash%20Flood%20Watch';
            const response = await safeFetch(nwsUrl, {
                headers: { 'Accept': 'application/geo+json' },
            }, 25000);
            const data = await response.json();
            const alerts = data.features || [];
            const features = alerts
                .filter(a => a.geometry)  // Some alerts lack geometry
                .map(a => {
                    const p = a.properties || {};
                    const event = (p.event || '').toLowerCase();
                    const sev = (p.severity || '').toLowerCase();
                    // A watch says conditions are favourable and is issued
                    // over a whole region; a warning says it is happening, here.
                    // They must never share a colour. Until 2026-09-24 any event
                    // whose name contained "flash" — watches included — was
                    // painted as major flooding across the entire watch area.
                    const isWatch = event.includes('watch');
                    const isAdvisory = event.includes('advisory');
                    const alertClass = isWatch ? 'watch'
                                     : isAdvisory ? 'advisory'
                                     : 'warning';
                    const status = (isWatch || isAdvisory) ? 'action'
                                 : event.includes('flash') ? 'major'
                                 : sev === 'extreme' ? 'major'
                                 : sev === 'severe' ? 'moderate'
                                 : sev === 'moderate' ? 'minor'
                                 : 'action';
                    const coords = a.geometry.type === 'Polygon'
                        ? a.geometry.coordinates[0][0]
                        : a.geometry.type === 'MultiPolygon'
                        ? a.geometry.coordinates[0][0][0]
                        : [0, 0];
                    return {
                        type: 'Feature',
                        geometry: a.geometry,
                        properties: {
                            gauge_id: p.id || '',
                            name: p.event || 'Flood alert',
                            status,
                            alert_class: alertClass,
                            // What the polygon actually delineates, so nothing
                            // downstream can call a watch area "flooded".
                            area_basis: alertClass === 'warning'
                                ? 'Area under an NWS warning, as issued. Not a surveyed flood extent.'
                                : 'Area under an NWS ' + alertClass + ' — conditions are favourable somewhere inside it. Nothing here is reported as flooded.',
                            severity: p.severity || 'Unknown',
                            certainty: p.certainty || '',
                            urgency: p.urgency || '',
                            headline: p.headline || '',
                            area: p.areaDesc || '',
                            effective: p.effective || '',
                            expires: p.expires || '',
                            sender: p.senderName || 'NWS',
                            risk_level: floodStatusToRisk(status),
                            hazard_type: 'flood',
                            point_lng: coords[0],
                            point_lat: coords[1],
                        },
                    };
                });

            if (features.length > 0) {
                const fc = { type: 'FeatureCollection', features };
                setCache(cacheKey, fc);
                console.log(`[DataFetchers] NOAA NWS: ${features.length} active flood warnings loaded (USA)`);
                return fc;
            }
        } catch (err) {
            console.warn('[DataFetchers] NOAA NWS flood alerts fetch failed:', err.message);
            return failedFC();
        }

        // No reachable source means no flood layer. It does not mean
        // eleven invented gauges with invented stages, which is what this
        // returned until 2026-09-24 — cached and drawn exactly like real
        // NWS geometry.
        return emptyFC();
    };

    /** Map flood status string to a normalized value */
    const normalizeFloodStatus = (status) => {
        const s = String(status).toLowerCase();
        if (s.includes('major')) return 'major';
        if (s.includes('moderate')) return 'moderate';
        if (s.includes('minor') || s.includes('flood')) return 'minor';
        if (s.includes('action')) return 'action';
        return 'normal';
    };

    /** Map flood status to numeric risk level 0-3 */
    const floodStatusToRisk = (status) => {
        const s = normalizeFloodStatus(status);
        return { major: 3, moderate: 2, minor: 1, action: 0.5, normal: 0 }[s] || 0;
    };

    // ==========================================================
    //  DROUGHT DATA
    // ==========================================================

    /** TTL for drought data cache: 1 hour */
    const DROUGHT_CACHE_TTL = 60 * 60 * 1000;

    /**
     * Fetch drought data from the US Drought Monitor API.
     *
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    /**
     * Official US Drought Monitor classes, as the published polygons.
     *
     * The USDM releases one shapefile a week (Thursday mornings) holding five
     * nested MultiPolygons: D0 abnormally dry through D4 exceptional. That is
     * the authoritative geometry and EcoLens draws it and nothing else.
     *
     * Until 2026-09-24 this drew a 22 km circle around a *hash* of each county
     * FIPS code. The USDM percentages were real; the locations were arithmetic.
     * King County, Washington was rendered 4,176 km from King County,
     * Washington; Maricopa County, Arizona landed in Florida. If this fetch
     * fails the layer stays empty — an empty map is a true one.
     *
     * Served through FEMA Region 9's live mirror of the same USDM shapefile,
     * simplified server-side so the whole country is roughly half a megabyte.
     * `source` on every feature is the USDM shapefile the polygons came from.
     */
    const USDM_CURRENT = 'https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/' +
        'services/US_Drought_Intensity_v1/FeatureServer/3';
    const DM_CLASS = ['D0', 'D1', 'D2', 'D3', 'D4'];
    const DM_LABEL = ['Abnormally dry', 'Moderate drought', 'Severe drought',
        'Extreme drought', 'Exceptional drought'];

    const fetchDroughtData = async () => {
        const cacheKey = 'drought_usdm_current';
        const cached = getCached(cacheKey, DROUGHT_CACHE_TTL);
        if (cached) return cached;

        const url = USDM_CURRENT + '/query?where=1%3D1' +
            '&outFields=dm,ddate,period,source' +
            '&outSR=4326&maxAllowableOffset=0.02&geometryPrecision=4&f=geojson';
        try {
            const response = await safeFetch(url, {
                headers: { 'Accept': 'application/geo+json' },
            }, 30000);
            const geojson = await response.json();
            const features = (geojson.features || []).filter(f => f && f.geometry);
            if (!features.length) throw new Error('USDM returned no polygons');

            features.forEach(f => {
                const p = f.properties || {};
                const dm = Number(p.dm);
                const valid = p.ddate
                    ? new Date(p.ddate).toISOString().slice(0, 10)
                    : '';
                f.properties = {
                    dm,
                    max_severity: DM_CLASS[dm] || '',
                    // 1..5 == D0..D4, the scale bivariate.js and
                    // event-intelligence.js have always read.
                    severity_index: dm + 1,
                    severity_label: DM_LABEL[dm] || '',
                    valid_date: valid,
                    source_url: p.source || 'https://droughtmonitor.unl.edu/',
                    data_source: 'U.S. Drought Monitor (NDMC, USDA, NOAA)',
                    area_basis: 'Published USDM polygon for this class, as released. ' +
                        'Classes are nested: D4 lies inside D3, inside D2, and so on.',
                    hazard_type: 'drought',
                };
            });
            // D0 is the widest class and contains the rest, so draw it first
            // and let D4 stay readable on top.
            features.sort((a, b) => a.properties.dm - b.properties.dm);

            const fc = { type: 'FeatureCollection', features };
            setCache(cacheKey, fc);
            console.log('[DataFetchers] USDM: ' + features.length +
                ' drought classes, valid ' + (features[0].properties.valid_date || 'unknown'));
            return fc;
        } catch (err) {
            console.warn('[DataFetchers] USDM drought fetch failed:', err.message);
            // Deliberately not cached: a transient failure must not blank the
            // layer for the whole cache window.
            return emptyFC();
        }
    };

    // ==========================================================
    //  GLACIER DATA
    // ==========================================================

    /** TTL for glacier data cache: 1 hour */
    const GLACIER_CACHE_TTL = 60 * 60 * 1000;

    /**
     * Fetch glacier outlines from GLIMS (Global Land Ice Measurements from Space).
     *
     * @param {Array<number>} bbox - Optional [west, south, east, north]
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchGlacierData = async () => {
        const cacheKey = 'glaciers_global_ne';
        const cached = getCached(cacheKey, GLACIER_CACHE_TTL);
        if (cached) return cached;

        // GLIMS WFS endpoint (glims.org) is 404 dead. Use Natural Earth
        // 1:10m Glaciated Areas — 1,886 real glacier polygons worldwide.
        // CC0 public domain, curated by NACIS.
        const url = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_glaciated_areas.geojson';
        try {
            console.log('[DataFetchers] Glaciers: fetching Natural Earth global...');
            const response = await safeFetch(url, {}, 30000);
            const geojson = await response.json();

            if (geojson.features && geojson.features.length > 0) {
                geojson.features.forEach(f => {
                    const p = f.properties || {};
                    f.properties = {
                        glacier_name: p.name || 'Glaciated area',
                        featurecla: p.featurecla || 'Glacier',
                        scalerank: p.scalerank,
                        source_date: 'Natural Earth 1:10m',
                        hazard_type: 'glacier',
                        data_source: 'Natural Earth 1:10m',
                    };
                });
                setCache(cacheKey, geojson);
                console.log(`[DataFetchers] Natural Earth: ${geojson.features.length} glacier polygons loaded (global)`);
                return geojson;
            }
        } catch (err) {
            console.warn('[DataFetchers] Natural Earth glacier fetch failed:', err.message);
        }

        // The old fallback invented retreat rates and elevations with
        // Math.random() under real glacier names. Empty instead.
        return emptyFC();
    };

    // ==========================================================
    //  NDVI / VEGETATION
    // ==========================================================

    /** TTL for NDVI cache: 6 hours */
    const NDVI_CACHE_TTL = 6 * 60 * 60 * 1000;

    /**
     * Return NDVI raster tile configuration.
     * In a production setup, this would provide COG URLs from Copernicus/Sentinel Hub.
     *
     * @returns {Promise<object>} Configuration object with tile URLs
     */
    const fetchNDVIData = async () => {
        const cacheKey = 'ndvi_config';
        const cached = getCached(cacheKey, NDVI_CACHE_TTL);
        if (cached) return cached;

        // NDVI raster tiles configuration
        // Using sample Sentinel-2 NDVI COG or tile endpoint
        const config = {
            type: 'raster',
            tiles: [
                // Placeholder: In production, replace with actual Copernicus Data Space Ecosystem endpoint
                // or a pre-processed NDVI tile server
                'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg'
            ],
            tileSize: 256,
            attribution: 'Sentinel-2 Cloudless by EOX',
            maxzoom: 14,
            // Color ramp for NDVI interpretation
            colorRamp: {
                '-0.2': '#8B0000',  // Bare / water
                '0.0': '#FF4500',   // Bare soil
                '0.15': '#FF8C00',  // Sparse vegetation
                '0.3': '#FFD700',   // Light vegetation
                '0.5': '#ADFF2F',   // Moderate vegetation
                '0.7': '#32CD32',   // Dense vegetation
                '0.9': '#006400'    // Very dense vegetation
            }
        };

        setCache(cacheKey, config);
        console.log('[DataFetchers] NDVI config prepared');
        return config;
    };

    // ==========================================================
    //  WATERSHED DATA
    // ==========================================================

    /** TTL for watershed cache: 1 hour */
    const WATERSHED_CACHE_TTL = 60 * 60 * 1000;

    /**
     * Fetch watershed boundaries and stream networks from USGS WBD and HydroSHEDS.
     *
     * @param {Array<number>} bbox - Optional [west, south, east, north]
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchWatershedData = async (bbox) => {
        const cacheKey = 'watershed_global_ne';
        const cached = getCached(cacheKey, WATERSHED_CACHE_TTL);
        if (cached) return cached;

        // Primary source: Natural Earth 1:50m global rivers + lake centerlines.
        // Natural Earth is CC0 public domain, curated by cartographers at the
        // North American Cartographic Information Society (NACIS). It is the
        // standard verified base hydrography dataset used by governments and
        // publications worldwide. Mirror hosted on GitHub raw CDN.
        const url = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_rivers_lake_centerlines.geojson';
        try {
            console.log('[DataFetchers] Watersheds: fetching Natural Earth global rivers...');
            const response = await safeFetch(url, {}, 25000);
            const geojson = await response.json();

            if (geojson.features && geojson.features.length > 0) {
                // Normalize properties to match the layer style expectations.
                // Natural Earth gives: name, name_alt, scalerank, featurecla
                geojson.features.forEach(f => {
                    const p = f.properties || {};
                    f.properties = {
                        name: p.name || p.name_alt || 'Unnamed river',
                        feature_type: 'stream',  // Rendered as line by watershed-streams layer
                        scalerank: p.scalerank,
                        featurecla: p.featurecla,
                        hazard_type: 'watershed',
                        data_source: 'Natural Earth 1:50m',
                    };
                });
                setCache(cacheKey, geojson);
                console.log(`[DataFetchers] Natural Earth: ${geojson.features.length} global river/lake features loaded`);
                return geojson;
            }
        } catch (err) {
            console.warn('[DataFetchers] Natural Earth fetch failed:', err.message);
        }

        // If Natural Earth is unreachable, return empty — no fabrication.
        const empty = { type: 'FeatureCollection', features: [] };
        setCache(cacheKey, empty);
        return empty;
    };

    // ==========================================================
    //  WILDFIRE PERIMETERS (NIFC / WFIGS)
    // ==========================================================

    /** TTL for fire perimeters: 30 minutes */
    const PERIMETER_CACHE_TTL = 30 * 60 * 1000;

    /**
     * Currently mapped wildfire perimeters from the interagency WFIGS feed.
     *
     * A FIRMS detection says one satellite pixel was hot. A perimeter is the
     * fire's mapped edge, walked or flown by incident GIS staff. Where both
     * exist the perimeter is the honest footprint, and it is usually far
     * smaller than any circle drawn around the detections.
     *
     * United States and territories only. There is no global equivalent, and
     * GDACS's wildfire outlines are not one: over 75 days it published 25
     * wildfire events, all Green, essentially all in Mozambique.
     *
     * Prescribed burns (RX) are excluded — a planned burn is not a wildfire.
     * Complexes (CX) are kept, being groups of wildfires managed together.
     */
    const fetchFirePerimeters = async () => {
        const cacheKey = 'fire_perimeters_wfigs';
        const cached = getCached(cacheKey, PERIMETER_CACHE_TTL);
        if (cached) return cached;

        const base = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/' +
            'WFIGS_Interagency_Perimeters_Current/FeatureServer/0';
        const url = base + '/query?where=' +
            encodeURIComponent("attr_IncidentTypeCategory IN ('WF','CX')") +
            '&outFields=poly_IncidentName,poly_GISAcres,attr_FireDiscoveryDateTime,' +
            'poly_DateCurrent,attr_IncidentTypeCategory' +
            '&outSR=4326&maxAllowableOffset=0.001&geometryPrecision=5&f=geojson';
        try {
            const response = await safeFetch(url, {
                headers: { 'Accept': 'application/geo+json' },
            }, 30000);
            const geojson = await response.json();
            const features = (geojson.features || []).filter(f => f && f.geometry);
            if (!features.length) throw new Error('WFIGS returned no perimeters');

            const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
            features.forEach(f => {
                const p = f.properties || {};
                const acres = Number(p.poly_GISAcres) || 0;
                f.properties = {
                    incident_name: (p.poly_IncidentName || 'Unnamed incident').trim(),
                    acres: Math.round(acres),
                    area_km2: Math.round(acres * 0.00404686 * 10) / 10,
                    discovered: day(p.attr_FireDiscoveryDateTime),
                    perimeter_date: day(p.poly_DateCurrent),
                    incident_type: p.attr_IncidentTypeCategory === 'CX'
                        ? 'Complex' : 'Wildfire',
                    data_source: 'NIFC / WFIGS Interagency Perimeters (current)',
                    source_url: 'https://data-nifc.opendata.arcgis.com/',
                    area_basis: 'Mapped fire perimeter as last surveyed. Not a ' +
                        'buffer, not a detection cluster — the fire edge on the ' +
                        'date shown.',
                    hazard_type: 'fire_perimeter',
                };
            });
            // Largest first so a small fire inside a complex stays clickable.
            features.sort((a, b) => b.properties.acres - a.properties.acres);

            const fc = { type: 'FeatureCollection', features };
            setCache(cacheKey, fc);
            console.log('[DataFetchers] WFIGS: ' + features.length +
                ' mapped wildfire perimeters (US)');
            return fc;
        } catch (err) {
            console.warn('[DataFetchers] WFIGS perimeter fetch failed:', err.message);
            return emptyFC();
        }
    };

    // ==========================================================
    //  MULTI-HAZARD RISK INDEX (Composite)
    // ==========================================================

    /**
     * Generate a combined multi-hazard risk surface from loaded data.
     * Produces a point grid with composite risk scores.
     *
     * @param {object} allData - { fires, floods, drought } GeoJSON collections
     * @returns {object} GeoJSON FeatureCollection of risk points
     */
    const generateRiskSurface = (allData = {}) => {
        const riskPoints = [];

        // Add risk from fire hotspots
        if (allData.fires && allData.fires.features) {
            allData.fires.features.forEach(f => {
                const coords = f.geometry.type === 'Point'
                    ? f.geometry.coordinates
                    : null;
                if (!coords) return;
                riskPoints.push({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: coords },
                    properties: {
                        risk_score: Math.min(1, (f.properties.brightness_temp - 300) / 80),
                        risk_type: 'fire',
                        hazard_type: 'risk'
                    }
                });
            });
        }

        // Add risk from flood zones
        if (allData.floods && allData.floods.features) {
            allData.floods.features.forEach(f => {
                const lng = f.properties.point_lng || 0;
                const lat = f.properties.point_lat || 0;
                if (!lng || !lat) return;
                riskPoints.push({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [lng, lat] },
                    properties: {
                        risk_score: f.properties.risk_level / 3,
                        risk_type: 'flood',
                        hazard_type: 'risk'
                    }
                });
            });
        }

        // Drought contributes no risk point.
        //
        // It used to: one point per county "centroid", when those centroids
        // were a hash of the FIPS code. The layer now holds five nested
        // national class polygons, and the centroid of every D2 area in the
        // United States is a spot in Kansas that is not in drought. There is
        // no honest way to reduce that to a point, so drought is absent from
        // the composite until a per-unit drought measure exists. The map's
        // own drought layer still shows the real extent.
        if (false && allData.drought && allData.drought.features) {
            allData.drought.features.forEach(f => {
                const geom = f.geometry;
                let lng = 0, lat = 0;
                if (geom.type === 'Polygon' && geom.coordinates[0]) {
                    const ring = geom.coordinates[0];
                    ring.forEach(c => { lng += c[0]; lat += c[1]; });
                    lng /= ring.length;
                    lat /= ring.length;
                }
                if (!lng || !lat) return;
                riskPoints.push({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [lng, lat] },
                    properties: {
                        risk_score: (f.properties.severity_index || 0) / 5,
                        risk_type: 'drought',
                        hazard_type: 'risk'
                    }
                });
            });
        }

        return { type: 'FeatureCollection', features: riskPoints };
    };

    // ==========================================================
    //  AUTO-REFRESH MANAGER
    // ==========================================================

    const refreshIntervals = new Map();

    /**
     * Start auto-refreshing data for a hazard type.
     * @param {string} type - 'fires', 'floods', etc.
     * @param {Function} fetcher - The fetch function to call
     * @param {number} intervalMs - Refresh interval in milliseconds
     * @param {Function} onData - Callback with new data
     */
    const startAutoRefresh = (type, fetcher, intervalMs, onData) => {
        stopAutoRefresh(type);
        console.log(`[DataFetchers] Auto-refresh started for ${type} every ${intervalMs / 1000}s`);

        const run = async () => {
            try {
                // Clear cache to force refresh
                const keysToDelete = [];
                cache.forEach((_, key) => {
                    if (key.startsWith(type)) keysToDelete.push(key);
                });
                keysToDelete.forEach(k => cache.delete(k));

                const data = await fetcher();
                if (onData) onData(data);
            } catch (err) {
                console.warn(`[DataFetchers] Auto-refresh error for ${type}:`, err.message);
            }
        };

        const intervalId = setInterval(run, intervalMs);
        refreshIntervals.set(type, intervalId);
    };

    /**
     * Stop auto-refreshing for a hazard type.
     * @param {string} type
     */
    const stopAutoRefresh = (type) => {
        if (refreshIntervals.has(type)) {
            clearInterval(refreshIntervals.get(type));
            refreshIntervals.delete(type);
            console.log(`[DataFetchers] Auto-refresh stopped for ${type}`);
        }
    };

    /** Stop all auto-refreshes */
    const stopAllRefresh = () => {
        refreshIntervals.forEach((id, type) => {
            clearInterval(id);
            console.log(`[DataFetchers] Auto-refresh stopped for ${type}`);
        });
        refreshIntervals.clear();
    };

    // ==========================================================
    //  Public API
    // ==========================================================

    // ==========================================================
    //  EARTHQUAKE DATA (USGS)
    // ==========================================================

    /** TTL for earthquake cache: 5 minutes */
    const EARTHQUAKE_CACHE_TTL = 5 * 60 * 1000;

    /**
     * Fetch earthquakes for a requested time window via USGS.
     * Day/week/month use summary feeds. Longer windows use the query API with
     * M4.5+ to keep the response usable for a web map.
     *
     * @param {number} hoursBack - Requested window size in hours
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchEarthquakes = async (hoursBack = 24) => {
        const hours = Math.max(24, Number(hoursBack) || 24);
        const days = Math.ceil(hours / 24);
        const cacheKey = `earthquakes_${days}d`;
        const cached = getCached(cacheKey, EARTHQUAKE_CACHE_TTL);
        if (cached) return cached;

        try {
            const start = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
                .toISOString()
                .split('T')[0];
            const url = days <= 1
                ? 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson'
                : days <= 7
                    ? 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson'
                    : days <= 30
                        ? 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_month.geojson'
                        : `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${start}&minmagnitude=4.5&orderby=time&limit=2000`;
            const resp = await safeFetch(
                url,
                {},
                days > 30 ? 25000 : 15000
            );
            const geojson = await resp.json();

            // Add hazard_type property to each feature
            geojson.features.forEach(f => {
                f.properties.hazard_type = 'earthquake';
                f.properties.magnitude = f.properties.mag;
                f.properties.depth_km = f.geometry.coordinates[2];
                f.properties.place = f.properties.place || 'Unknown';
                f.properties.time_str = new Date(f.properties.time).toISOString();
                f.properties.age_h = Math.max(0, (Date.now() - Number(f.properties.time)) / 3600000);
                f.properties.has_shakemap = /,shakemap,/.test(f.properties.types || '') ? 1 : 0;
            });
            geojson.metadata = { ...(geojson.metadata || {}), coverage_days: days };

            setCache(cacheKey, geojson);
            console.log(`[DataFetchers] USGS: ${geojson.features.length} earthquakes loaded (${days}d window)`);
            return geojson;
        } catch (err) {
            console.warn('[DataFetchers] USGS earthquake fetch failed:', err.message);
            return failedFC();
        }
    };

    // ==========================================================
    //  AIR QUALITY DATA (Open-Meteo)
    // ==========================================================

    /** TTL for air quality cache: 30 minutes */
    const AQ_CACHE_TTL = 30 * 60 * 1000;

    /**
     * Fetch global air quality data from Open-Meteo Air Quality API.
     * Zero auth, no API key required. Creates a grid of sample points.
     *
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchAirQuality = async () => {
        const cacheKey = 'airquality';
        const cached = getCached(cacheKey, AQ_CACHE_TTL);
        if (cached) return cached;

        try {
            // Build a grid of points covering the globe
            const gridPoints = [];
            for (let lat = -60; lat <= 70; lat += 15) {
                for (let lon = -170; lon <= 170; lon += 15) {
                    gridPoints.push({ lat, lon });
                }
            }

            // Open-Meteo supports comma-separated coordinates
            const lats = gridPoints.map(p => p.lat).join(',');
            const lons = gridPoints.map(p => p.lon).join(',');

            const resp = await safeFetch(
                `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}&current=pm2_5,pm10,us_aqi,uv_index&timezone=auto`,
                {},
                20000
            );
            const data = await resp.json();

            // Convert to GeoJSON
            const features = [];
            if (Array.isArray(data)) {
                data.forEach((station, i) => {
                    if (station.current && station.current.pm2_5 != null) {
                        features.push({
                            type: 'Feature',
                            geometry: { type: 'Point', coordinates: [gridPoints[i].lon, gridPoints[i].lat] },
                            properties: {
                                hazard_type: 'airquality',
                                pm25: station.current.pm2_5,
                                pm10: station.current.pm10,
                                aqi: station.current.us_aqi,
                                uv_index: station.current.uv_index,
                            }
                        });
                    }
                });
            }

            const geojson = { type: 'FeatureCollection', features };
            setCache(cacheKey, geojson);
            console.log(`[DataFetchers] Open-Meteo AQ: ${features.length} points loaded`);
            return geojson;
        } catch (err) {
            console.warn('[DataFetchers] Air quality fetch failed:', err.message);
            return emptyFC();
        }
    };

    // ==========================================================
    //  VOLCANO DATA (USGS)
    // ==========================================================

    /** TTL for volcano cache: 1 hour */
    const VOLCANO_CACHE_TTL = 60 * 60 * 1000;

    /**
     * Fetch volcano data from the USGS Volcano Hazards Program.
     * Zero auth, JSON response.
     *
     * @returns {Promise<object>} GeoJSON FeatureCollection
     */
    const fetchVolcanoes = async () => {
        const cacheKey = 'volcanoes';
        const cached = getCached(cacheKey, VOLCANO_CACHE_TTL);
        if (cached) return cached;

        // Primary: same-origin snapshot of the Smithsonian GVP Holocene catalog
        // (1,196 volcanoes, retrieved 2026-07-21). The GVP GeoServer sends no
        // CORS headers, so browsers cannot fetch it directly — that failure
        // showed up as "0 active" in production. The catalog changes rarely;
        // the snapshot carries its retrieval date in metadata.
        // Fallback: the live GVP WFS (works in non-browser contexts).
        try {
            let data = null;
            try {
                const snapResp = await safeFetch('data/gvp_volcanoes.json', {}, 15000);
                data = await snapResp.json();
                console.log(`[DataFetchers] GVP snapshot: ${(data.features || []).length} volcanoes (retrieved ${data.metadata?.retrieved || '?'})`);
            } catch (snapErr) {
                console.warn('[DataFetchers] GVP snapshot unavailable, trying live WFS:', snapErr.message);
                const gvpUrl = 'https://webservices.volcano.si.edu/geoserver/GVP-VOTW/ows?service=WFS&version=2.0.0&request=GetFeature&typeName=GVP-VOTW:Smithsonian_VOTW_Holocene_Volcanoes&outputFormat=application/json&count=2000';
                const resp = await safeFetch(gvpUrl, {}, 30000);
                data = await resp.json();
            }

            const features = (data.features || [])
                .filter(f => f.geometry?.coordinates?.length === 2)
                .map(f => {
                    const p = f.properties || {};
                    const lastYear = parseInt(p.Last_Eruption_Year, 10);
                    // No alert level is derived from the last eruption year: a level is
                    // only shown when an observatory publishes one (see below).
                    return {
                        type: 'Feature',
                        geometry: f.geometry,
                        properties: {
                            hazard_type: 'volcano',
                            name: p.Volcano_Name || 'Unknown',
                            country: p.Country || '',
                            region: p.Region || '',
                            volcano_type: p.Primary_Volcano_Type || '',
                            last_eruption: lastYear || null,
                            alert_level: 'No official level published',
                            erupting: 0,
                            official: '',
                            elevation_m: p.Elevation || 0,
                            data_source: 'Smithsonian GVP',
                        },
                    };
                });

            // What is real today: eruptions in the Smithsonian/USGS weekly report (NASA
            // EONET, open events) and official US observatory levels (USGS HANS, elevated).
            const [eon, hans] = await Promise.all([
                safeFetch('https://eonet.gsfc.nasa.gov/api/v3/events?category=volcanoes&status=open&limit=200', {}, 12000).then(r => r.json()).catch(() => null),
                safeFetch('https://volcanoes.usgs.gov/hans-public/api/volcano/getElevatedVolcanoes', {}, 12000).then(r => r.json()).catch(() => null),
            ]);
            const kmTo = (a, b) => { const R = 6371, t = Math.PI / 180, dLa = (b[1] - a[1]) * t, dLo = (b[0] - a[0]) * t; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
            ((eon && eon.events) || []).forEach(ev => {
                const g = (ev.geometry || []).slice(-1)[0];
                if (!g || g.type !== 'Point') return;
                let best = null, bd = 25;
                features.forEach(f => { const d = kmTo(f.geometry.coordinates, g.coordinates); if (d < bd) { bd = d; best = f; } });
                const first = (ev.geometry || [])[0];
                const props = { erupting: 1, eruption_since: first && first.date ? first.date.slice(0, 10) : null, eruption_source: 'Smithsonian/USGS weekly volcanic activity report (NASA EONET)', alert_level: 'Erupting: in this week\'s volcanic activity report' };
                if (best) Object.assign(best.properties, props);
                else features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: g.coordinates }, properties: Object.assign({ hazard_type: 'volcano', name: String(ev.title || 'Volcano').replace(/ Volcano.*$/, ''), data_source: 'NASA EONET' }, props) });
            });
            const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
            (Array.isArray(hans) ? hans : []).forEach(v => {
                const f = features.find(x => norm(x.properties.name) === norm(v.volcano_name));
                if (!f) return;
                f.properties.official = String(v.alert_level || '').toUpperCase();
                f.properties.aviation_color = v.color_code || '';
                f.properties.alert_level = 'Official: ' + (v.alert_level || '') + ' / aviation ' + (v.color_code || '') + ' (' + (v.obs_fullname || 'USGS') + ')';
                f.properties.notice_url = v.notice_url || '';
            });

            const geojson = { type: 'FeatureCollection', features };
            setCache(cacheKey, geojson);
            console.log(`[DataFetchers] Smithsonian GVP: ${features.length} volcanoes loaded (global), ${features.filter(f => f.properties.erupting).length} erupting, ${features.filter(f => f.properties.official).length} with an official level`);
            return geojson;
        } catch (err) {
            console.warn('[DataFetchers] GVP volcano fetch failed:', err.message);
        }

        // Fallback: USGS HANS (USA only — Alaska, Hawaii, Lower 48)
        try {
            const resp = await safeFetch(
                'https://volcanoes.usgs.gov/hans-public/api/volcano/getVolcanoes', {}, 15000
            );
            const data = await resp.json();
            const features = (Array.isArray(data) ? data : [])
                .filter(v => v.latitude && v.longitude)
                .map(v => ({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [parseFloat(v.longitude), parseFloat(v.latitude)] },
                    properties: {
                        hazard_type: 'volcano',
                        name: v.volcanoName || 'Unknown',
                        alert_level: v.alertLevel || 'Normal',
                        aviation_color: v.aviationColorCode || 'UNASSIGNED',
                        observatory: v.observatory || '',
                        data_source: 'USGS HANS',
                    },
                }));
            const geojson = { type: 'FeatureCollection', features };
            setCache(cacheKey, geojson);
            console.log(`[DataFetchers] USGS HANS (USA fallback): ${features.length} volcanoes loaded`);
            return geojson;
        } catch (err) {
            console.warn('[DataFetchers] USGS volcano fallback failed:', err.message);
        }

        return emptyFC();
    };

    return {
        fetchActiveFires,
        fetchFirePerimeters,
        fetchFloodAlerts,
        fetchDroughtData,
        fetchGlacierData,
        fetchNDVIData,
        fetchWatershedData,
        fetchEarthquakes,
        fetchAirQuality,
        fetchVolcanoes,
        generateRiskSurface,
        startAutoRefresh,
        stopAutoRefresh,
        stopAllRefresh
    };
})();

// Global access
window.DataFetchers = DataFetchers;
