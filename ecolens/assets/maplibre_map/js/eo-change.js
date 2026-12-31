/* ============================================================
   EcoLens EO change — measured change, computed in the browser.

   Reads two cloud-optimised GeoTIFF scenes (Sentinel-2 from the AWS
   open bucket with no token; Landsat from the Planetary Computer
   with a short-lived read token) over a small area, masks cloud,
   computes an index per pixel on both dates, classifies, and reports
   the area that changed, with the method, the dates, the resolution
   and an uncertainty range. Nothing is reported as a number until
   this has run; until then the honest state is "not yet measured".

   Indicators
     vegetation  NDVI  > threshold (default 0.35)
     water       MNDWI > threshold (default 0.10)
     burn        dNBR  < -0.10 between the two dates (loss of the
                 near-infrared / shortwave contrast that burning causes)

   Uncertainty reported
     - share of the area hidden by cloud or shadow on each date
     - threshold sensitivity: the class area recomputed at ±0.05
     - the pixel size of the computation and the sensor change,
       if the two dates come from different satellites
   ============================================================ */

const EOChange = (() => {
    'use strict';

    let map = null;
    let overlayOn = false;

    // ---------- WGS84 <-> UTM (Snyder), accurate to well under a pixel ----------
    const A = 6378137, F = 1 / 298.257223563, K0 = 0.9996;
    const E2 = F * (2 - F), EP2 = E2 / (1 - E2);
    const toUTM = (lon, lat, zone, south) => {
        const lon0 = (zone - 1) * 6 - 180 + 3;
        const p = lat * Math.PI / 180, l = (lon - lon0) * Math.PI / 180;
        const sp = Math.sin(p), cp = Math.cos(p), tp = Math.tan(p);
        const N = A / Math.sqrt(1 - E2 * sp * sp);
        const T = tp * tp, C = EP2 * cp * cp, Aa = cp * l;
        const M = A * ((1 - E2 / 4 - 3 * E2 * E2 / 64 - 5 * E2 ** 3 / 256) * p
            - (3 * E2 / 8 + 3 * E2 * E2 / 32 + 45 * E2 ** 3 / 1024) * Math.sin(2 * p)
            + (15 * E2 * E2 / 256 + 45 * E2 ** 3 / 1024) * Math.sin(4 * p)
            - (35 * E2 ** 3 / 3072) * Math.sin(6 * p));
        const x = K0 * N * (Aa + (1 - T + C) * Aa ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * EP2) * Aa ** 5 / 120) + 500000;
        let y = K0 * (M + N * tp * (Aa * Aa / 2 + (5 - T + 9 * C + 4 * C * C) * Aa ** 4 / 24
            + (61 - 58 * T + T * T + 600 * C - 330 * EP2) * Aa ** 6 / 720));
        if (south) y += 10000000;
        return [x, y];
    };
    const fromUTM = (x, y, zone, south) => {
        const lon0 = (zone - 1) * 6 - 180 + 3;
        const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
        x -= 500000; if (south) y -= 10000000;
        const M = y / K0;
        const mu = M / (A * (1 - E2 / 4 - 3 * E2 * E2 / 64 - 5 * E2 ** 3 / 256));
        const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
            + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu);
        const sp = Math.sin(p1), cp = Math.cos(p1), tp = Math.tan(p1);
        const N1 = A / Math.sqrt(1 - E2 * sp * sp), T1 = tp * tp, C1 = EP2 * cp * cp;
        const R1 = A * (1 - E2) / Math.pow(1 - E2 * sp * sp, 1.5), D = x / (N1 * K0);
        const lat = p1 - (N1 * tp / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D ** 4 / 24
            + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D ** 6 / 720);
        const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D ** 5 / 120) / cp;
        return [lon0 + lon * 180 / Math.PI, lat * 180 / Math.PI];
    };
    const zoneOf = (epsg) => ({ zone: Number(String(epsg).slice(-2)), south: String(epsg).startsWith('327') });

    // ---------- COG window reads ----------

    const tiffCache = new Map();
    const openTiff = async (href) => {
        if (tiffCache.has(href)) return tiffCache.get(href);
        const p = window.GeoTIFF.fromUrl(href, { allowFullFile: false, cache: true });
        tiffCache.set(href, p);
        p.catch(() => tiffCache.delete(href)); // a failed read may be tried again
        return p;
    };

    /**
     * Read one band over a projected window at a target pixel size, using
     * the overview whose resolution is closest to (and not coarser than)
     * the target. Returns { data: TypedArray, width, height }.
     */
    const readWindow = async (href, win, targetRes, outW, outH) => {
        const tiff = await openTiff(href);
        const base = await tiff.getImage(0);
        const origin = base.getOrigin();
        const res = base.getResolution();
        const baseRes = Math.abs(res[0]);
        const n = await tiff.getImageCount();
        let img = base, factor = 1;
        for (let i = 1; i < n; i++) {
            const cand = await tiff.getImage(i);
            const f = base.getWidth() / cand.getWidth();
            if (baseRes * f <= targetRes + 1e-6) { img = cand; factor = f; } else break;
        }
        const px = (v) => (v - origin[0]) / (baseRes * factor);
        const py = (v) => (origin[1] - v) / (baseRes * factor);
        const x0 = Math.max(0, Math.floor(px(win[0]))), x1 = Math.min(img.getWidth(), Math.ceil(px(win[2])));
        const y0 = Math.max(0, Math.floor(py(win[3]))), y1 = Math.min(img.getHeight(), Math.ceil(py(win[1])));
        if (x1 <= x0 || y1 <= y0) throw new Error('window outside scene');
        const r = await img.readRasters({ window: [x0, y0, x1, y1], width: outW, height: outH, resampleMethod: 'nearest', fillValue: 0 });
        return { data: r[0], width: outW, height: outH, nativeRes: baseRes * factor };
    };

    // ---------- per-sensor band access ----------

    const S2_CLOUD = new Set([0, 1, 3, 8, 9, 10, 11]); // nodata, saturated, shadow, cloud medium/high, cirrus, snow

    // (searchS2Cogs hands over scale and offset as they apply to the stored numbers)
    const bandsFor = async (scene, bbox, targetRes) => {
        const { zone, south } = zoneOf(scene.epsg);
        const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[2], bbox[3]], [bbox[0], bbox[3]]].map(c => toUTM(c[0], c[1], zone, south));
        const win = [Math.min(...corners.map(c => c[0])), Math.min(...corners.map(c => c[1])),
            Math.max(...corners.map(c => c[0])), Math.max(...corners.map(c => c[1]))];
        const outW = Math.min(1200, Math.max(40, Math.round((win[2] - win[0]) / targetRes)));
        const outH = Math.min(1200, Math.max(40, Math.round((win[3] - win[1]) / targetRes)));
        let hrefs, scale, offset, maskFn;
        if (scene.sensor === 'sentinel2') {
            hrefs = scene.hrefs;
            const rb = scene.scale;
            scale = rb && rb.scale != null ? rb.scale : 0.0001;
            // Processing baseline 04.00 (Jan 2022) added a 1000 DN offset
            offset = rb && rb.offset != null ? rb.offset : (parseFloat(scene.baseline || '0') >= 4 ? -0.1 : 0);
            maskFn = (m) => S2_CLOUD.has(m);
        } else if (scene.sensor === 'landsat') {
            const a = scene.assets || {};
            const sign = (k) => a[k] ? window.EOCatalog.signHref(a[k].href, 'landsat-c2-l2') : null;
            hrefs = { green: await sign('green'), red: await sign('red'), nir: await sign('nir08'),
                swir16: await sign('swir16'), swir22: await sign('swir22'), scl: await sign('qa_pixel') };
            const rb = a.red && a.red['raster:bands'] && a.red['raster:bands'][0];
            scale = rb && rb.scale != null ? rb.scale : 0.0000275;
            offset = rb && rb.offset != null ? rb.offset : -0.2;
            // qa_pixel bits: 0 fill, 1 dilated cloud, 3 cloud, 4 shadow, 5 snow
            maskFn = (m) => (m & 1) || (m & 2) || (m & 8) || (m & 16) || (m & 32);
        } else {
            throw new Error('change can only be measured on optical scenes');
        }
        const read = (k) => hrefs[k] ? readWindow(hrefs[k], win, targetRes, outW, outH) : Promise.resolve(null);
        const [green, red, nir, swir16, swir22, qa] = await Promise.all([read('green'), read('red'), read('nir'), read('swir16'), read('swir22'), read('scl')]);
        const refl = (b) => b ? Float32Array.from(b.data, v => v * scale + offset) : null;
        const n = outW * outH;
        const mask = new Uint8Array(n);
        if (qa) for (let i = 0; i < n; i++) mask[i] = maskFn(qa.data[i]) ? 1 : 0;
        if (red) for (let i = 0; i < n; i++) if (red.data[i] === 0) mask[i] = 1; // nodata
        const ll = corners.map(() => null);
        const cornersLL = [[win[0], win[3]], [win[2], win[3]], [win[2], win[1]], [win[0], win[1]]].map(c => fromUTM(c[0], c[1], zone, south));
        return { width: outW, height: outH, green: refl(green), red: refl(red), nir: refl(nir), swir16: refl(swir16), swir22: refl(swir22),
            mask, pixelRes: targetRes, cornersLL, win, zone, epsg: scene.epsg, ll };
    };

    const index = (b, kind) => {
        const n = b.width * b.height;
        const out = new Float32Array(n);
        const num = kind === 'ndvi' ? b.nir : kind === 'mndwi' ? b.green : b.nir;
        const den = kind === 'ndvi' ? b.red : kind === 'mndwi' ? b.swir16 : b.swir22;
        if (!num || !den) return null;
        for (let i = 0; i < n; i++) {
            const s = num[i] + den[i];
            out[i] = s === 0 ? 0 : (num[i] - den[i]) / s;
        }
        return out;
    };

    const INDICATORS = {
        vegetation: { label: 'Vegetation cover', index: 'ndvi', threshold: 0.35, above: true,
            method: 'NDVI = (near infrared − red) / (near infrared + red) per pixel; a pixel counts as vegetated when NDVI exceeds the threshold.' },
        water: { label: 'Open water', index: 'mndwi', threshold: 0.10, above: true,
            method: 'MNDWI = (green − shortwave infrared) / (green + shortwave infrared) per pixel; a pixel counts as water when MNDWI exceeds the threshold.' },
        burn: { label: 'Burned area', index: 'nbr', threshold: -0.10, diff: true,
            method: 'dNBR = NBR after − NBR before, NBR = (near infrared − shortwave infrared 2.2 µm) / (sum); a pixel counts as burned when dNBR falls below the threshold.' },
    };

    /**
     * measure({ indicator, bbox:[w,s,e,n], before: scene, after: scene, res, threshold, onProgress })
     * `before`/`after` are catalogue scenes: Sentinel-2 from searchS2Cogs
     * (hrefs) or Landsat from item() (assets). Returns the evidence record.
     */
    const measure = async (opts) => {
        if (!window.GeoTIFF) throw new Error('GeoTIFF reader not loaded');
        const ind = INDICATORS[opts.indicator || 'vegetation'];
        // Phones and tablets (WebKit) kill a tab that holds too many raster
        // buffers: count at 30 m there, 20 m for a Sentinel-only pair elsewhere.
        const touch = navigator.maxTouchPoints > 1;
        const res = opts.res || (touch || opts.before.sensor === 'landsat' || opts.after.sensor === 'landsat' ? 30 : 20);
        const progress = (m) => { if (opts.onProgress) opts.onProgress(m); };
        progress('Reading the earlier scene (' + opts.before.date + ')…');
        const b0 = await bandsFor(opts.before, opts.bbox, res);
        progress('Reading the later scene (' + opts.after.date + ')…');
        const b1 = await bandsFor(opts.after, opts.bbox, res);
        if (b0.width !== b1.width || b0.height !== b1.height) throw new Error('scene windows differ');
        progress('Computing ' + ind.label.toLowerCase() + '…');

        const n = b0.width * b0.height;
        const i0 = index(b0, ind.index), i1 = index(b1, ind.index);
        if (!i0 || !i1) throw new Error('a band needed for ' + ind.label + ' is missing');
        const thr = opts.threshold != null ? opts.threshold : ind.threshold;
        const pxArea = res * res / 1e6; // km²
        const cls = new Uint8Array(n); // 0 masked, 1 unchanged-no, 2 unchanged-yes, 3 loss, 4 gain
        const count = (t) => {
            let yes0 = 0, yes1 = 0, loss = 0, gain = 0, valid = 0;
            for (let i = 0; i < n; i++) {
                if (b0.mask[i] || b1.mask[i]) continue;
                valid++;
                let a, b;
                if (ind.diff) { a = false; b = (i1[i] - i0[i]) < t; }
                else { a = i0[i] > t; b = i1[i] > t; }
                if (a) yes0++;
                if (b) yes1++;
                if (a && !b) loss++;
                if (!a && b) gain++;
            }
            return { yes0, yes1, loss, gain, valid };
        };
        const main = count(thr);
        for (let i = 0; i < n; i++) {
            if (b0.mask[i] || b1.mask[i]) { cls[i] = 0; continue; }
            let a, b;
            if (ind.diff) { a = false; b = (i1[i] - i0[i]) < thr; }
            else { a = i0[i] > thr; b = i1[i] > thr; }
            cls[i] = a && !b ? 3 : (!a && b ? 4 : (b ? 2 : 1));
        }
        const lo = count(thr - 0.05), hi = count(thr + 0.05);
        const masked0 = b0.mask.reduce((s, v) => s + v, 0) / n, masked1 = b1.mask.reduce((s, v) => s + v, 0) / n;
        const km = (px) => Math.round(px * pxArea * 100) / 100;
        const same = opts.before.sensor === opts.after.sensor;
        const result = {
            indicator: opts.indicator || 'vegetation', label: ind.label, status: 'Observed · computed',
            computedAt: new Date().toISOString(),
            aoi: { bbox: opts.bbox, areaKm2: km(n), validKm2: km(main.valid), pixelMetres: res, epsg: b0.epsg, cornersLL: b0.cornersLL },
            before: { id: opts.before.id, sensor: opts.before.sensorLabel || opts.before.sensor, platform: opts.before.platform, date: opts.before.date, datetime: opts.before.datetime,
                cloud: opts.before.cloud, maskedShare: masked0, areaKm2: ind.diff ? null : km(main.yes0), source: opts.before.source, sourceUrl: opts.before.sourceUrl },
            after: { id: opts.after.id, sensor: opts.after.sensorLabel || opts.after.sensor, platform: opts.after.platform, date: opts.after.date, datetime: opts.after.datetime,
                cloud: opts.after.cloud, maskedShare: masked1, areaKm2: km(main.yes1), source: opts.after.source, sourceUrl: opts.after.sourceUrl },
            lossKm2: km(main.loss), gainKm2: km(main.gain), netKm2: ind.diff ? km(main.yes1) : km(main.yes1 - main.yes0),
            threshold: thr,
            sensitivity: { lower: { threshold: thr - 0.05, netKm2: ind.diff ? km(lo.yes1) : km(lo.yes1 - lo.yes0) }, upper: { threshold: thr + 0.05, netKm2: ind.diff ? km(hi.yes1) : km(hi.yes1 - hi.yes0) } },
            method: ind.method + ' Cloud, cloud shadow and missing pixels on either date are excluded on both. Pixel size ' + res + ' m; areas are pixel counts times pixel area in UTM zone ' + b0.zone + '.',
            caveats: [
                masked0 + masked1 > 0.05 ? Math.round((masked0 + masked1) * 50) + '% of the area was hidden on one date or the other and is not counted.' : null,
                same ? null : 'The two dates come from different satellites (' + (opts.before.platform || opts.before.sensor) + ' and ' + (opts.after.platform || opts.after.sensor) + '); their bands differ slightly, so small index changes may be instrument, not ground.',
                'A threshold is a choice: the net figure moves between ' + km(Math.min(lo.yes1 - lo.yes0, hi.yes1 - hi.yes0)) + ' and ' + km(Math.max(lo.yes1 - lo.yes0, hi.yes1 - hi.yes0)) + ' km² when it is moved by 0.05 either way.',
                'Two dates show a difference, not a trend. Seasonal water, crops and tides can explain a change as readily as a lasting one.',
            ].filter(Boolean),
            cls, width: b0.width, height: b0.height,
        };
        progress('Done');
        return result;
    };

    // ---------- overlay of the change pixels ----------

    const overlay = (result) => {
        if (!map || !result || !result.cls) return;
        const c = document.createElement('canvas');
        c.width = result.width; c.height = result.height;
        const ctx = c.getContext('2d');
        const img = ctx.createImageData(c.width, c.height);
        const d = img.data;
        for (let i = 0; i < result.cls.length; i++) {
            const v = result.cls[i];
            let r = 0, g = 0, b = 0, a = 0;
            if (v === 3) { r = 201; g = 42; b = 42; a = 200; }        // loss
            else if (v === 4) { r = 47; g = 158; b = 68; a = 200; }  // gain
            else if (v === 2) { r = 47; g = 158; b = 68; a = 40; }   // present both dates
            else if (v === 0) { r = 120; g = 120; b = 120; a = 70; } // masked
            d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = a;
        }
        ctx.putImageData(img, 0, 0);
        const url = c.toDataURL('image/png');
        clearOverlay();
        map.addSource('eo-change-src', { type: 'image', url, coordinates: result.aoi.cornersLL });
        // On top of every raster and basemap fill, under the event drawings and labels.
        const layers = map.getStyle().layers || [];
        const label = layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
        const before = ['u-track-case', 'u-town-ring', label && label.id].find(x => x && map.getLayer(x));
        map.addLayer({ id: 'eo-change', type: 'raster', source: 'eo-change-src', paint: { 'raster-opacity': 0.85, 'raster-resampling': 'nearest' } }, before);
        overlayOn = true;
    };

    const clearOverlay = () => {
        if (!map) return;
        if (map.getLayer('eo-change')) map.removeLayer('eo-change');
        if (map.getSource('eo-change-src')) map.removeSource('eo-change-src');
        overlayOn = false;
    };

    const init = (m) => { map = m; console.log('[EOChange] ready'); };

    return { init, measure, overlay, clearOverlay, readWindow, INDICATORS, toUTM, fromUTM, isOverlayOn: () => overlayOn };
})();

window.EOChange = EOChange;
