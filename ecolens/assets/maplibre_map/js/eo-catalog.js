/* ============================================================
   EcoLens Earth observation catalogue
   Landsat (1982 to today), Sentinel-2 optical, Sentinel-1 radar,
   USGS 3DEP lidar, ESA WorldCover, Copernicus DEM GLO-30 and the
   JRC Global Surface Water record, for any place on Earth.

   Everything here is browser-direct. Verified 26 Oct 2026: the
   Planetary Computer STAC search, its tile server and its token
   endpoint, the Element84 STAC, the Sentinel-2 and Copernicus DEM
   buckets and the JRC tiles all answer with "Access-Control-Allow-
   Origin: *", so no Cloud Function sits between the reader and the
   satellite record.

   Rules this module enforces:
     - every scene carries its product id, acquisition time, sensor,
       cloud cover, ground resolution, processing level and a link to
       the record it came from, so nothing is drawn unlabelled;
     - a scene is tagged Observed (it is a measurement), a derived
       index is still Observed (arithmetic on the measurement), a
       DEM is Observed at its own acquisition dates, never "now";
     - unavailable is a state: an empty search is reported as such,
       not as "nothing happened".
   ============================================================ */

const EOCatalog = (() => {
    'use strict';

    const PC = 'https://planetarycomputer.microsoft.com/api';
    const PC_STAC = PC + '/stac/v1';
    const PC_TILE = PC + '/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.png';
    const PC_SAS = PC + '/sas/v1/token/';
    const E84_STAC = 'https://earth-search.aws.element84.com/v1';
    const PC_NAME = 'Microsoft Planetary Computer';

    // ---------- sensors and products ----------
    //
    // A product is a way of rendering one scene. `q` is the tiler query
    // (titiler on the Planetary Computer). Expressions use asset names
    // as bands; the "+" must be percent-encoded or titiler reads a
    // space and answers 500 (verified), which URLSearchParams does.

    const s2Offset = (scene) => {
        const b = parseFloat(scene && scene.baseline);
        return isFinite(b) ? b >= 4 : !!(scene && scene.datetime && scene.datetime >= '2022-01-25');
    };
    const s2Index = (a, b, scene) => s2Offset(scene) ? '((' + a + '-1000)-(' + b + '-1000))/((' + a + '-1000)+(' + b + '-1000))' : '(' + a + '-' + b + ')/(' + a + '+' + b + ')';

    const SENSORS = {
        landsat: {
            key: 'landsat', label: 'Landsat', collection: 'landsat-c2-l2', host: 'pc',
            kind: 'optical', gsd: 30, since: 1982,
            revisit: '16 days per satellite, 8 days with Landsat 8 and 9 together',
            processing: 'Collection 2, Level-2 surface reflectance and surface temperature (USGS)',
            cloudProp: 'eo:cloud_cover',
            products: {
                truecolor: { label: 'True colour', unit: 'surface reflectance',
                    q: [['assets', 'red'], ['assets', 'green'], ['assets', 'blue'],
                        ['color_formula', 'gamma RGB 2.7, saturation 1.5, sigmoidal RGB 15 0.55']] },
                falsecolor: { label: 'Vegetation shown red (near infrared)', unit: 'surface reflectance',
                    q: [['assets', 'nir08'], ['assets', 'red'], ['assets', 'green'],
                        ['color_formula', 'gamma RGB 2.2, saturation 1.2, sigmoidal RGB 12 0.5']] },
                // Collection 2 reflectance is DN × 0.0000275 − 0.2; the offset does
                // not cancel in a ratio, so it is folded into the denominator
                // (2 × 0.2 / 0.0000275 = 14545.45). Without it the index reads low.
                ndvi: { label: 'Vegetation index (NDVI)', unit: 'index, 0 to 0.8 shown', range: [0, 0.8], ramp: 'ylgn',
                    q: [['expression', '(nir08-red)/(nir08+red-14545.45)'], ['asset_as_band', 'true'],
                        ['rescale', '0,0.8'], ['colormap_name', 'ylgn'], ['nodata', '0']] },
                mndwi: { label: 'Open water index (MNDWI)', unit: 'index, -1 to 1', range: [-0.5, 0.5], ramp: 'blues',
                    q: [['expression', '(green-swir16)/(green+swir16-14545.45)'], ['asset_as_band', 'true'],
                        ['rescale', '-0.5,0.5'], ['colormap_name', 'blues'], ['nodata', '0']] },
                nbr: { label: 'Burn index (NBR)', unit: 'index, -1 to 1', range: [-0.5, 0.8], ramp: 'rdylgn',
                    q: [['expression', '(nir08-swir22)/(nir08+swir22-14545.45)'], ['asset_as_band', 'true'],
                        ['rescale', '-0.5,0.8'], ['colormap_name', 'rdylgn'], ['nodata', '0']] },
                thermal: { label: 'Surface temperature (thermal band)', unit: 'kelvin, scaled', ramp: 'inferno',
                    // lwir11 on Landsat 8/9; the older satellites carry one thermal band, "lwir"
                    qFor: (scene) => [['assets', /landsat-[89]/.test(scene.platform) ? 'lwir11' : 'lwir'],
                        ['rescale', '40000,50000'], ['colormap_name', 'inferno']] },
            },
        },
        sentinel2: {
            key: 'sentinel2', label: 'Sentinel-2', collection: 'sentinel-2-l2a', host: 'pc',
            kind: 'optical', gsd: 10, since: 2015,
            revisit: '5 days with both satellites',
            processing: 'Level-2A bottom-of-atmosphere reflectance (ESA, Sen2Cor)',
            cloudProp: 'eo:cloud_cover',
            products: {
                truecolor: { label: 'True colour', unit: 'surface reflectance',
                    q: [['assets', 'visual'], ['nodata', '0']] },
                burnscar: { label: 'Burnt ground (shortwave infrared)', unit: 'surface reflectance',
                    q: [['assets', 'B12'], ['assets', 'B8A'], ['assets', 'B04'], ['nodata', '0'],
                        ['color_formula', 'gamma RGB 1.4, saturation 1.3, sigmoidal RGB 6 0.4'], ['rescale', '1000,6000']] },
                falsecolor: { label: 'Vegetation shown red (near infrared)', unit: 'surface reflectance',
                    q: [['assets', 'B08'], ['assets', 'B04'], ['assets', 'B03'], ['nodata', '0'],
                        ['color_formula', 'gamma RGB 1.6, saturation 1.1, sigmoidal RGB 10 0.3'], ['rescale', '0,4000']] },
                // Processing baseline 04.00 (25 Jan 2022) added 1000 DN to every
                // band; in a ratio that offset has to come off both bands.
                ndvi: { label: 'Vegetation index (NDVI)', unit: 'index, 0 to 0.8 shown', range: [0, 0.8], ramp: 'ylgn',
                    qFor: (scene) => [['expression', s2Index('B08', 'B04', scene)], ['asset_as_band', 'true'],
                        ['rescale', '0,0.8'], ['colormap_name', 'ylgn'], ['nodata', '0']] },
                mndwi: { label: 'Open water index (MNDWI)', unit: 'index, -1 to 1', range: [-0.5, 0.5], ramp: 'blues',
                    qFor: (scene) => [['expression', s2Index('B03', 'B11', scene)], ['asset_as_band', 'true'],
                        ['rescale', '-0.5,0.5'], ['colormap_name', 'blues'], ['nodata', '0']] },
                nbr: { label: 'Burn index (NBR)', unit: 'index, -1 to 1', range: [-0.5, 0.8], ramp: 'rdylgn',
                    qFor: (scene) => [['expression', s2Index('B08', 'B12', scene)], ['asset_as_band', 'true'],
                        ['rescale', '-0.5,0.8'], ['colormap_name', 'rdylgn'], ['nodata', '0']] },
            },
        },
        sentinel1: {
            key: 'sentinel1', label: 'Sentinel-1 radar', collection: 'sentinel-1-rtc', host: 'pc',
            kind: 'radar', gsd: 10, since: 2014,
            revisit: '6 to 12 days, day or night, through cloud',
            processing: 'Ground range detected, radiometrically terrain corrected (gamma0, Planetary Computer)',
            cloudProp: null,
            products: {
                vv: { label: 'Radar brightness (VV)', unit: 'gamma0, linear',
                    q: [['assets', 'vv'], ['rescale', '0,0.35']] },
                db: { label: 'Radar brightness in decibels', unit: 'dB',
                    q: [['expression', '10*log10(vv)'], ['asset_as_band', 'true'], ['rescale', '-25,0']] },
                water: { label: 'Water-like surface (low radar return)', unit: 'screen, not a flood map', ramp: 'blues',
                    q: [['expression', 'vv<0.015'], ['asset_as_band', 'true'], ['rescale', '0,1'], ['colormap_name', 'blues']],
                    caveat: 'Smooth surfaces such as calm water, wet flat fields, roads and some sand all return little radar energy. A dark area is a candidate, not a flood.' },
                vh: { label: 'Radar brightness (VH, cross-polarised)', unit: 'gamma0, linear',
                    q: [['assets', 'vh'], ['rescale', '0,0.08']] },
            },
        },
        lidar: {
            key: 'lidar', label: 'Lidar (USGS 3DEP)', collection: '3dep-lidar-dsm', host: 'pc',
            kind: 'lidar', gsd: 2, since: 2000,
            revisit: 'one-off surveys, dated per project',
            processing: 'USGS 3DEP point clouds gridded to a 2 m digital surface model (Planetary Computer)',
            cloudProp: null,
            products: {
                dsm: { label: 'Lidar surface height', unit: 'metres above NAVD88', ramp: 'terrain',
                    qFor: (scene) => {
                        const st = scene.stats || {};
                        const lo = Number(st.minimum), hi = Number(st.maximum);
                        const span = (isFinite(lo) && isFinite(hi) && hi > lo) ? lo + ',' + hi : '0,100';
                        return [['assets', 'data'], ['rescale', span], ['colormap_name', 'terrain']];
                    } },
            },
        },
        worldcover: {
            key: 'worldcover', label: 'Land cover (ESA WorldCover)', collection: 'esa-worldcover', host: 'pc',
            kind: 'landcover', gsd: 10, since: 2020,
            revisit: 'annual maps for 2020 and 2021',
            processing: 'ESA WorldCover v200, Sentinel-1 and Sentinel-2 classification',
            cloudProp: null,
            products: { map: { label: 'Land cover, 10 m', unit: '11 classes', q: [['assets', 'map'], ['colormap_name', 'esa-worldcover']] } },
        },
    };

    // ---------- elevation and water history (direct tiles) ----------

    const DEM_PROVENANCE = {
        product: 'Copernicus DEM GLO-30',
        productId: (name) => name,
        resolution: '30 m (1 arc-second)',
        vertical: 'heights above the EGM2008 geoid',
        acquisition: 'TanDEM-X radar, 2010 to 2015',
        release: '2021 release (Planetary Computer copy of the COGs; the AWS Open Data mirror is identical but blocks browser reads)',
        source: 'https://planetarycomputer.microsoft.com/dataset/cop-dem-glo-30',
        caveat: 'A surface model: tree canopy and roofs are in the heights. Not a flood prediction.',
        status: 'Observed',
    };

    const DEM_CONTAINER = 'elevationeuwest/copernicus-dem';

    /** The 1-degree Copernicus GLO-30 COGs that cover a bbox (west, south, east, north). */
    const demTiles = (bbox) => {
        const out = [];
        const pad = (n, w) => String(Math.abs(n)).padStart(w, '0');
        const [w, s, e, n] = bbox;
        for (let lat = Math.floor(s); lat <= Math.floor(n - 1e-9); lat++) {
            for (let lon = Math.floor(w); lon <= Math.floor(e - 1e-9); lon++) {
                const name = 'Copernicus_DSM_COG_10_' + (lat < 0 ? 'S' : 'N') + pad(lat, 2) + '_00_' +
                    (lon < 0 ? 'W' : 'E') + pad(lon, 3) + '_00_DEM';
                out.push({
                    name, lat, lon,
                    bbox: [lon, lat, lon + 1, lat + 1],
                    // read with sasToken(DEM_CONTAINER) appended; the AWS mirror
                    // (copernicus-dem-30m.s3.amazonaws.com) answers curl but not a browser
                    url: 'https://elevationeuwest.blob.core.windows.net/copernicus-dem/COP30_hh/' + name + '.tif',
                    container: DEM_CONTAINER,
                });
            }
        }
        return out;
    };

    const GSW = {
        label: 'Where water has stood, 1984 to 2021 (JRC Global Surface Water)',
        status: 'Observed',
        source: 'https://global-surface-water.appspot.com/',
        processing: 'Landsat 5, 7 and 8, every scene 1984 to 2021, classified by the Joint Research Centre',
        kinds: {
            occurrence: { label: 'Water occurrence: how often each 30 m cell was water', unit: '% of valid observations' },
            change: { label: 'Change in occurrence between 1984 to 1999 and 2000 to 2021', unit: '%' },
            seasonality: { label: 'Months with water in 2021', unit: 'months' },
        },
        tiles: (kind) => ['https://storage.googleapis.com/global-surface-water/tiles2021/' + (kind || 'occurrence') + '/{z}/{x}/{y}.png'],
        maxzoom: 13,
    };

    // ---------- lidar availability by country ----------
    // Where a country publishes lidar ground, how EcoLens reaches it.
    // Live tile services verified from the browser on 27 Oct 2026 (CORS):
    // France (géoplateforme WMTS, CORS *), Netherlands (PDOK WMS, CORS *),
    // United Kingdom (Environment Agency WMS, CORS *), Canada (NRCan HRDEM
    // mosaic WMS, allows the EcoLens origin), Spain (IDEE MDT WMS, CORS *).
    // Denmark needs a token, New Zealand an API key: download only.
    const WMS = (base, layer) => base + '?service=WMS&request=GetMap&version=1.3.0&layers=' + encodeURIComponent(layer) + '&styles=&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true';
    const LIDAR_SOURCES = {
        US: { country: 'United States', name: 'USGS 3DEP lidar', how: 'live tiles from the Planetary Computer (2 m surface model, per survey)', live: true, bbox: [[-125, 24.4, -66.9, 49.01], [-170, 54.5, -130, 72], [-161, 18.8, -154.7, 22.3]],
            detail: '1 to 2 m · survey dates per tile', vertical: 'NAVD88', url: 'https://www.usgs.gov/3d-elevation-program' },
        CA: { country: 'Canada', name: 'NRCan HRDEM lidar mosaic', how: 'live WMS hillshade (datacube.services.geo.ca)', live: true, bbox: [[-141, 41.7, -52.6, 83.1]],
            tiles: [WMS('https://datacube.services.geo.ca/wrapper/ogc/elevation-hrdem-mosaic', 'dsm-hillshade')], detail: '1 to 2 m · surveys 2008 onward', vertical: 'CGVD2013', url: 'https://open.canada.ca/data/en/dataset/957782bf-847c-4644-a757-e383c0057995', attribution: 'Elevation: NRCan HRDEM' },
        GB: { country: 'United Kingdom', name: 'Environment Agency LIDAR composite DTM (1 m)', how: 'live WMS (environment.data.gov.uk)', live: true, bbox: [[-6.5, 49.8, 1.9, 55.9]],
            tiles: [WMS('https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wms', 'Lidar_Composite_DTM_1m')], detail: '1 m · composite of surveys 2000 to 2022', vertical: 'ODN', url: 'https://environment.data.gov.uk/survey', attribution: 'Elevation: Environment Agency LIDAR, OGL' },
        NL: { country: 'Netherlands', name: 'AHN surface model (0.5 m)', how: 'live WMS (PDOK)', live: true, bbox: [[3.2, 50.7, 7.3, 53.7]],
            tiles: [WMS('https://service.pdok.nl/rws/ahn/wms/v1_0', 'dsm_05m')], detail: '0.5 m · AHN4 2020 to 2022', vertical: 'NAP', url: 'https://www.ahn.nl/', attribution: 'Elevation: AHN (PDOK)' },
        FR: { country: 'France', name: 'IGN LiDAR HD terrain shading', how: 'live WMTS (géoplateforme)', live: true, bbox: [[-5.6, 41.3, 9.7, 51.2]],
            tiles: ['https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/png'],
            detail: '0.5 m · surveys 2021 onward, coverage still growing', vertical: 'IGN69', url: 'https://geoservices.ign.fr/lidarhd', attribution: 'Elevation: IGN LiDAR HD' },
        ES: { country: 'Spain', name: 'IGN PNOA terrain model (lidar-derived, 2 to 5 m)', how: 'live WMS (IDEE)', live: true, bbox: [[-9.4, 35.9, 4.4, 43.9], [-18.3, 27.5, -13.3, 29.5]],
            tiles: [WMS('https://servicios.idee.es/wms-inspire/mdt', 'EL.ElevationGridCoverage')], detail: '2 to 5 m · from PNOA-LiDAR', vertical: 'REDNAP', url: 'https://pnoa.ign.es/pnoa-lidar', attribution: 'Elevation: IGN España, PNOA' },
        DK: { country: 'Denmark', name: 'Danmarks Højdemodel (0.4 m)', how: 'public download (token needed for tiles)', live: false, url: 'https://dataforsyningen.dk/' },
        AU: { country: 'Australia', name: 'ELVIS national elevation', how: 'public download per area', live: false, url: 'https://elevation.fsdf.org.au/' },
        NZ: { country: 'New Zealand', name: 'LINZ lidar (1 m)', how: 'public download', live: false, url: 'https://data.linz.govt.nz/' },
        FI: { country: 'Finland', name: 'NLS laser scanning (2 m)', how: 'public download', live: false, url: 'https://www.maanmittauslaitos.fi/' },
    };
    const lidarFor = (iso2) => LIDAR_SOURCES[String(iso2 || '').toUpperCase()] || null;
    /** The lidar source whose extent contains a point, or null. */
    const lidarAt = (lon, lat) => {
        for (const [iso, src] of Object.entries(LIDAR_SOURCES)) {
            if (!src.bbox) continue;
            if (src.bbox.some(b => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3])) return Object.assign({ iso }, src);
        }
        return null;
    };

    // ---------- HTTP ----------

    const memo = new Map();
    const postJSON = async (url, body, ttlMs = 10 * 60 * 1000) => {
        const key = url + '|' + JSON.stringify(body);
        const hit = memo.get(key);
        if (hit && Date.now() - hit.ts < ttlMs) return hit.data;
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 30000);
        try {
            const r = await fetch(url, {
                method: 'POST', signal: controller.signal,
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/geo+json, application/json' },
                body: JSON.stringify(body),
            });
            if (!r.ok) throw new Error('STAC ' + r.status);
            const data = await r.json();
            memo.set(key, { data, ts: Date.now() });
            return data;
        } finally { clearTimeout(t); }
    };
    const getJSON = async (url, ttlMs = 10 * 60 * 1000) => {
        const hit = memo.get(url);
        if (hit && Date.now() - hit.ts < ttlMs) return hit.data;
        const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const data = await r.json();
        memo.set(url, { data, ts: Date.now() });
        return data;
    };

    // ---------- scene records ----------

    const FIELDS = {
        include: ['id', 'bbox', 'properties.datetime', 'properties.start_datetime', 'properties.end_datetime',
            'properties.eo:cloud_cover', 'properties.platform', 'properties.proj:epsg',
            'properties.sat:orbit_state', 'properties.sat:relative_orbit', 'properties.s2:mgrs_tile',
            'properties.landsat:wrs_path', 'properties.landsat:wrs_row', 'properties.landsat:cloud_cover_land',
            'properties.raster:bands', 'properties.3dep:usgs_id', 'properties.s2:processing_baseline'],
        exclude: ['assets', 'links', 'geometry'],
    };

    const toScene = (item, sensor) => {
        const p = item.properties || {};
        const dt = p.datetime || p.end_datetime || p.start_datetime || '';
        const stats = p['raster:bands'] && p['raster:bands'].statistics;
        return {
            id: item.id,
            sensor: sensor.key,
            sensorLabel: sensor.label,
            collection: sensor.collection,
            platform: p.platform || sensor.label,
            datetime: dt,
            date: dt.slice(0, 10),
            year: Number(dt.slice(0, 4)) || null,
            cloud: sensor.cloudProp && p[sensor.cloudProp] != null ? Math.round(Number(p[sensor.cloudProp])) : null,
            cloudLand: p['landsat:cloud_cover_land'] != null ? Math.round(Number(p['landsat:cloud_cover_land'])) : null,
            gsd: sensor.gsd,
            kind: sensor.kind,
            epsg: p['proj:epsg'] || null,
            orbit: p['sat:orbit_state'] || null,
            relOrbit: p['sat:relative_orbit'] || null,
            tile: p['s2:mgrs_tile'] || (p['landsat:wrs_path'] ? 'path ' + p['landsat:wrs_path'] + ' row ' + p['landsat:wrs_row'] : null),
            bbox: item.bbox || null,
            stats: stats || null,
            surveyed: p.start_datetime && p.end_datetime ? [p.start_datetime.slice(0, 10), p.end_datetime.slice(0, 10)] : null,
            processing: sensor.processing,
            baseline: p['s2:processing_baseline'] || null,
            source: PC_NAME,
            sourceUrl: PC_STAC + '/collections/' + sensor.collection + '/items/' + item.id,
            status: 'Observed',
            assets: item.assets || null,
        };
    };

    const inside = (bbox, lon, lat) => !!bbox && lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
    // a small square around a point (degrees), closed ring
    const ring = ([lon, lat], d) => [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]];

    /**
     * Scenes of one sensor over a bbox in a date window.
     *   { sensor, bbox:[w,s,e,n], start:'YYYY-MM-DD', end, maxCloud, limit, coversPoint:[lon,lat], pages }
     * Newest first. Empty array = none found (the caller must say so).
     */
    const search = async (opts) => {
        const sensor = SENSORS[opts.sensor];
        if (!sensor) throw new Error('unknown sensor ' + opts.sensor);
        const body = {
            collections: [sensor.collection],
            limit: Math.min(opts.limit || 50, 1000),
            fields: opts.withAssets ? undefined : FIELDS,
            sortby: [{ field: 'properties.datetime', direction: opts.ascending ? 'asc' : 'desc' }],
        };
        // A point is tested against the item's true footprint on the server;
        // a bbox test would pass the envelope corners a rotated frame never imaged.
        if (opts.coversPoint) body.intersects = { type: 'Polygon', coordinates: [ring(opts.coversPoint, 0.02)] };
        else body.bbox = opts.bbox;
        if (opts.start || opts.end) {
            body.datetime = (opts.start ? opts.start + 'T00:00:00Z' : '..') + '/' + (opts.end ? opts.end + 'T23:59:59Z' : '..');
        }
        if (sensor.cloudProp && opts.maxCloud != null && opts.maxCloud < 100) {
            body.query = { [sensor.cloudProp]: { lt: opts.maxCloud } };
        }
        if (opts.extraQuery) body.query = Object.assign(body.query || {}, opts.extraQuery);

        let items = [];
        let next = body;
        for (let page = 0; page < (opts.pages || 1) && next; page++) {
            const data = await postJSON(PC_STAC + '/search', next);
            items = items.concat(data.features || []);
            const link = (data.links || []).find(l => l.rel === 'next' && l.body);
            next = link ? link.body : null;
        }
        let scenes = items.map(it => toScene(it, sensor));
        if (opts.coversPoint) {
            const [lon, lat] = opts.coversPoint;
            scenes = scenes.filter(s => inside(s.bbox, lon, lat));
        }
        return scenes;
    };

    /** One full STAC item (with assets) by id. */
    const item = async (sensorKey, id) => {
        const sensor = SENSORS[sensorKey];
        const it = await getJSON(PC_STAC + '/collections/' + sensor.collection + '/items/' + encodeURIComponent(id));
        return toScene(it, sensor);
    };

    /** Sentinel-2 on Element84: public COGs with no token, used for computation. */
    const searchS2Cogs = async ({ bbox, start, end, maxCloud = 40, limit = 20, coversPoint }) => {
        const body = {
            collections: ['sentinel-2-l2a'], limit,
            datetime: (start ? start + 'T00:00:00Z' : '..') + '/' + (end ? end + 'T23:59:59Z' : '..'),
            query: { 'eo:cloud_cover': { lt: maxCloud } },
            sortby: [{ field: 'properties.datetime', direction: 'desc' }],
        };
        if (coversPoint) body.intersects = { type: 'Polygon', coordinates: [ring(coversPoint, 0.02)] }; else body.bbox = bbox;
        const data = await postJSON(E84_STAC + '/search', body);
        let items = data.features || [];
        if (coversPoint) items = items.filter(f => inside(f.bbox, coversPoint[0], coversPoint[1]));
        return items.map(f => {
            const p = f.properties || {};
            const band = (k) => f.assets && f.assets[k];
            return {
                id: f.id, sensor: 'sentinel2', sensorLabel: 'Sentinel-2', platform: p.platform,
                datetime: p.datetime, date: (p.datetime || '').slice(0, 10), cloud: Math.round(p['eo:cloud_cover'] || 0),
                gsd: 10, epsg: p['proj:epsg'] || (band('red') && band('red')['proj:epsg']) || null,
                baseline: p['s2:processing_baseline'] || null,
                bbox: f.bbox,
                hrefs: { red: band('red') && band('red').href, green: band('green') && band('green').href,
                    blue: band('blue') && band('blue').href, nir: band('nir') && band('nir').href,
                    swir16: band('swir16') && band('swir16').href, swir22: band('swir22') && band('swir22').href, scl: band('scl') && band('scl').href },
                // Element84 already took the 1000 DN offset off these files, but the band
                // metadata still lists it: applying it again skews every index
                // (checked 28 Dec 2026: 2175 here, 3175 in ESA's own file).
                scale: Object.assign({ scale: 0.0001 }, band('red') && band('red')['raster:bands'] && band('red')['raster:bands'][0], p['earthsearch:boa_offset_applied'] ? { offset: 0 } : null),
                processing: SENSORS.sentinel2.processing,
                source: 'Element84 earth-search (AWS Open Data Sentinel-2 COGs)',
                sourceUrl: E84_STAC + '/collections/sentinel-2-l2a/items/' + f.id,
                status: 'Observed',
            };
        });
    };

    // ---------- tiles ----------

    const queryFor = (scene, productKey) => {
        const sensor = SENSORS[scene.sensor];
        const product = sensor && sensor.products[productKey];
        if (!product) return null;
        const pairs = product.qFor ? product.qFor(scene) : product.q;
        const qs = new URLSearchParams();
        qs.set('collection', sensor.collection);
        qs.set('item', scene.id);
        for (const [k, v] of pairs) qs.append(k, v);
        return qs.toString();
    };

    /** Tile URL template for one scene rendered as one product. */
    const tileUrl = (scene, productKey) => {
        const q = queryFor(scene, productKey);
        return q ? PC_TILE + '?' + q : null;
    };

    // ---------- one pass as one picture ----------
    //
    // A scene is one tile of a pass: Sentinel-2 cuts the ground into 110 km
    // squares, Landsat into 185 km frames. At a tile edge one scene leaves the
    // basemap showing, so a comparison draws every tile the same satellite took
    // on the same pass (within 20 minutes), as EO Browser does. Same platform
    // and, for Sentinel-2, the same processing baseline, so one tiler query
    // renders them all. Resolves to null where it does not apply.
    const passes = new Map();
    const dayMosaic = (scene, productKey) => {
        const sensor = scene && SENSORS[scene.sensor];
        const q = sensor && queryFor(scene, productKey);
        if (!q || scene.source !== PC_NAME || !scene.datetime || !scene.bbox || !/^(landsat|sentinel2|sentinel1)$/.test(scene.sensor)) return Promise.resolve(null);
        const t = Date.parse(scene.datetime);
        if (!isFinite(t)) return Promise.resolve(null);
        const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
        const b = scene.bbox;
        const area = [b[0] - 1.5, b[1] - 1, b[2] + 1.5, b[3] + 1];
        const args = [
            { op: '=', args: [{ property: 'collection' }, sensor.collection] },
            { op: 's_intersects', args: [{ property: 'geometry' }, { type: 'Polygon', coordinates: [[[area[0], area[1]], [area[2], area[1]], [area[2], area[3]], [area[0], area[3]], [area[0], area[1]]]] }] },
            { op: 'anyinteracts', args: [{ property: 'datetime' }, { interval: [iso(t - 20 * 60000), iso(t + 20 * 60000)] }] },
        ];
        if (scene.platform && scene.platform !== sensor.label) args.push({ op: '=', args: [{ property: 'platform' }, scene.platform] });
        if (scene.sensor === 'sentinel2' && scene.baseline) args.push({ op: '=', args: [{ property: 's2:processing_baseline' }, scene.baseline] });
        const register = (k, fargs) => {
            if (!passes.has(k)) {
                passes.set(k, fetch(PC + '/data/v1/mosaic/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ 'filter-lang': 'cql2-json', filter: { op: 'and', args: fargs }, sortby: [{ field: sensor.cloudProp || 'datetime', direction: 'asc' }] }),
                    signal: AbortSignal.timeout(10000) })
                    .then(r => { if (!r.ok) throw new Error('register ' + r.status); return r.json(); })
                    .then(j => { if (!j.searchid) throw new Error('no search id'); return j.searchid; })
                    .catch(e => { passes.delete(k); throw e; }));
            }
            return passes.get(k);
        };
        const key = JSON.stringify(args.slice(2)) + area.map(v => v.toFixed(1)).join(',');
        // A pass is a strip about 185 km (Landsat) or 290 km (Sentinel-2) wide;
        // where it does not reach, the same satellites' passes within 16 days,
        // clearest first, sit underneath, so the view is not cut by a strip edge.
        const family = scene.sensor === 'sentinel2' ? ['Sentinel-2A', 'Sentinel-2B', 'Sentinel-2C']
            : /landsat-[89]/.test(scene.platform) ? ['landsat-8', 'landsat-9'] : /landsat-[45]/.test(scene.platform) ? ['landsat-4', 'landsat-5'] : null;
        const near = [args[0], args[1], { op: 'anyinteracts', args: [{ property: 'datetime' }, { interval: [iso(t - 16 * 86400000), iso(t + 16 * 86400000)] }] }];
        if (family) near.push({ op: 'in', args: [{ property: 'platform' }, family] });
        else if (scene.platform && scene.platform !== sensor.label) near.push({ op: '=', args: [{ property: 'platform' }, scene.platform] });
        if (sensor.cloudProp) near.push({ op: '<', args: [{ property: sensor.cloudProp }, 30] });
        if (scene.sensor === 'sentinel2' && scene.baseline) near.push({ op: '=', args: [{ property: 's2:processing_baseline' }, scene.baseline] });
        const params = new URLSearchParams(q);
        params.delete('item');
        const url = (id) => PC + '/data/v1/mosaic/' + id + '/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.png?' + params.toString();
        const fill = register('near:' + JSON.stringify(near.slice(2)) + area.map(v => v.toFixed(1)).join(','), near).then(url).catch(() => null);
        return Promise.all([register(key, args), fill]).then(([id, f]) => ({ tiles: url(id), bounds: area, fill: f, fillDays: 16 }));
    };

    const productLabel = (scene, productKey) => {
        const sensor = SENSORS[scene.sensor];
        const p = sensor && sensor.products[productKey];
        return p ? p.label : productKey;
    };

    // ---------- tokens for direct COG reads (Landsat, Sentinel-1 on Azure) ----------

    const tokens = new Map();
    const sasToken = async (collection) => {
        const hit = tokens.get(collection);
        if (hit && Date.now() < hit.expires - 60000) return hit.token;
        const r = await fetch(PC_SAS + collection, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error('token ' + r.status);
        const j = await r.json();
        const token = j.token;
        tokens.set(collection, { token, expires: Date.parse(j['msft:expiry']) || (Date.now() + 30 * 60000) });
        return token;
    };
    const signHref = async (href, collection) => href + (href.includes('?') ? '&' : '?') + await sasToken(collection);

    // ---------- the long record for one place ----------

    /**
     * Every usable scene over a point since a year, for the history view:
     *   { center:[lon,lat], fromYear, maxCloud }
     * Returns { landsat:[...asc], sentinel2:[...asc], sentinel1:[...asc], note }.
     * Landsat is searched in two halves so the paged limit is never hit.
     */
    const longRecord = async ({ center, fromYear = 1984, maxCloud = 30, span = 0.08 }) => {
        const [lon, lat] = center;
        const bbox = [lon - span, lat - span, lon + span, lat + span];
        const now = new Date();
        const thisYear = now.getUTCFullYear();
        const mid = Math.floor((fromYear + thisYear) / 2);
        const out = { landsat: [], sentinel2: [], sentinel1: [], notes: [] };
        const run = async (label, fn) => {
            try { return await fn(); } catch (e) { out.notes.push(label + ' unavailable: ' + e.message); return []; }
        };
        const [l1, l2, s2, s1] = await Promise.all([
            run('Landsat ' + fromYear + ' to ' + mid, () => search({ sensor: 'landsat', bbox, start: fromYear + '-01-01', end: mid + '-12-31', maxCloud, limit: 500, pages: 3, ascending: true, coversPoint: center })),
            run('Landsat ' + (mid + 1) + ' onward', () => search({ sensor: 'landsat', bbox, start: (mid + 1) + '-01-01', maxCloud, limit: 500, pages: 3, ascending: true, coversPoint: center })),
            run('Sentinel-2', () => search({ sensor: 'sentinel2', bbox, start: '2015-06-01', maxCloud, limit: 500, pages: 3, ascending: true, coversPoint: center })),
            run('Sentinel-1', () => search({ sensor: 'sentinel1', bbox, start: '2014-10-01', limit: 500, pages: 2, ascending: true, coversPoint: center })),
        ]);
        // Landsat 7 after May 2003 has the scan-line gaps; keep the scenes but mark them.
        out.landsat = l1.concat(l2).map(s => Object.assign(s, {
            caveat: (s.platform === 'landsat-7' && s.datetime > '2003-05-31') ? 'Landsat 7 after May 2003: striped by the scan-line failure' : null,
        }));
        out.sentinel2 = s2;
        out.sentinel1 = s1;
        return out;
    };

    /** The scene nearest a target date, preferring the same season, with cloud under the cap. */
    const nearestScene = (scenes, targetISO, { sameSeasonDays = 45, maxCloud = 30 } = {}) => {
        if (!scenes || !scenes.length) return null;
        const t = new Date(targetISO);
        const doy = (d) => { const x = new Date(d); return (x - new Date(Date.UTC(x.getUTCFullYear(), 0, 1))) / 86400000; };
        const tDoy = doy(t);
        let best = null, bestScore = Infinity;
        for (const s of scenes) {
            if (s.cloud != null && s.cloud > maxCloud) continue;
            const d = new Date(s.datetime);
            const days = Math.abs(d - t) / 86400000;
            let season = Math.abs(doy(d) - tDoy);
            season = Math.min(season, 365 - season);
            const score = days + (season > sameSeasonDays ? 400 : 0) + (s.cloud || 0) * 2;
            if (score < bestScore) { bestScore = score; best = s; }
        }
        return best;
    };

    /** Latest clear scene per sensor over a point, for the event view. */
    const latest = async ({ center, days = 60, maxCloud = 40 }) => {
        const [lon, lat] = center;
        const bbox = [lon - 0.05, lat - 0.05, lon + 0.05, lat + 0.05];
        const start = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
        const one = async (sensor) => {
            try {
                const r = await search({ sensor, bbox, start, maxCloud, limit: 12, coversPoint: center });
                return r;
            } catch (e) { return { error: e.message }; }
        };
        const [s2, s1, ls] = await Promise.all([one('sentinel2'), one('sentinel1'), one('landsat')]);
        return { sentinel2: s2, sentinel1: s1, landsat: ls, since: start };
    };

    /**
     * A least-cloud Sentinel-2 picture around a point: every pixel from the
     * clearest pass in the window, so the picture fills the view instead of
     * stopping at one tile's edge. Registered with the Planetary Computer
     * mosaic service; the passes it can draw from are listed with it.
     *   { center:[lon,lat] } → { tiles, passes, first, last, maxCloud, days } or null
     */
    const s2Mosaic = async ({ center, half = [0.4, 0.25] }) => {
        const [lon, lat] = center;
        const bbox = [lon - half[0], lat - half[1], lon + half[0], lat + half[1]];
        const box = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[2], bbox[3]], [bbox[0], bbox[3]], [bbox[0], bbox[1]]];
        for (const [days, maxCloud] of [[120, 10], [365, 20]]) {
            const end = new Date(), start = new Date(Date.now() - days * 86400000);
            const passes = await search({ sensor: 'sentinel2', bbox, start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10), maxCloud, limit: 200 });
            if (!passes.length) continue;
            const filter = { op: 'and', args: [
                { op: 's_intersects', args: [{ property: 'geometry' }, { type: 'Polygon', coordinates: [box] }] },
                { op: 'anyinteracts', args: [{ property: 'datetime' }, { interval: [start.toISOString().slice(0, 10) + 'T00:00:00Z', end.toISOString().slice(0, 10) + 'T23:59:59Z'] }] },
                { op: '<', args: [{ property: 'eo:cloud_cover' }, maxCloud] }] };
            const reg = await postJSON(PC + '/data/v1/mosaic/register', { collections: ['sentinel-2-l2a'], 'filter-lang': 'cql2-json', filter, sortby: [{ field: 'eo:cloud_cover', direction: 'asc' }] }, 50 * 60 * 1000);
            if (!reg || !reg.searchid) throw new Error('mosaic not registered');
            const dates = passes.map(s => s.datetime).sort();
            return {
                tiles: [PC + '/data/v1/mosaic/' + reg.searchid + '/tiles/WebMercatorQuad/{z}/{x}/{y}@1x?assets=visual&collection=sentinel-2-l2a&nodata=0&format=webp'],
                passes, first: dates[0], last: dates[dates.length - 1], maxCloud, days, bbox, searchId: reg.searchid,
                source: PC_NAME + ', Sentinel-2 Level-2A mosaic (least cloud first)',
            };
        }
        return null;
    };

    /** 3DEP lidar tiles over a bbox (United States only). */
    const lidarScenes = async (bbox) => {
        try {
            return await search({ sensor: 'lidar', bbox, limit: 8 });
        } catch (e) { return []; }
    };

    const describe = (scene, productKey) => {
        const parts = [scene.sensorLabel || scene.sensor];
        if (scene.platform && !/^Sentinel|^Landsat/.test(scene.platform)) parts[0] = prettyPlatform(scene.platform);
        if (scene.datetime) parts.push(fmtDateTime(scene.datetime));
        if (scene.cloud != null) parts.push(scene.cloud + '% cloud');
        if (scene.gsd) parts.push(scene.gsd + ' m');
        if (productKey) parts.push(productLabel(scene, productKey));
        return parts.join(' · ');
    };

    const prettyPlatform = (p) => {
        const m = String(p).match(/^(landsat|sentinel)-?(\d[a-z]?)$/i);
        if (!m) return p;
        return m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2].toUpperCase();
    };
    const fmtDateTime = (iso) => {
        const d = new Date(iso);
        if (isNaN(d)) return iso;
        return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) +
            ' ' + d.toISOString().slice(11, 16) + ' UTC';
    };
    const fmtDate = (iso) => {
        const d = new Date(iso);
        if (isNaN(d)) return iso;
        return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    };

    return {
        SENSORS, DEM_PROVENANCE, GSW, LIDAR_SOURCES,
        search, item, searchS2Cogs, longRecord, nearestScene, latest, lidarScenes, s2Mosaic,
        tileUrl, dayMosaic, productLabel, describe, prettyPlatform, fmtDate, fmtDateTime,
        demTiles, lidarFor, lidarAt, sasToken, signHref, DEM_CONTAINER,
    };
})();

window.EOCatalog = EOCatalog;
