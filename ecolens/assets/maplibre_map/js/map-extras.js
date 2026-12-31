/* ============================================================
   EcoLens map extras — two reading aids for a lay reader.

   1. "Yesterday from space": NASA's daily true-colour picture of the
      whole planet (Terra / MODIS Corrected Reflectance via GIBS),
      draped under the hazard layers. Smoke plumes, storms and burn
      scars show up as they actually looked, dated, so the live dots
      have a real picture under them.

   2. Map key: a small legend that lists only what is switched on, in
      plain words, so every colour on the screen explains itself.
   ============================================================ */

const MapExtras = (() => {
    'use strict';

    let map = null;
    let spaceOn = false;

    const yesterdayUTC = () => {
        const d = new Date(Date.now() - 86400000);
        return d.toISOString().slice(0, 10);
    };
    const niceDay = (iso) => new Date(iso + 'T12:00:00Z')
        .toLocaleDateString('en-CA', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

    // ---------- Yesterday from space ----------

    const SPACE_SRC = 'space-truecolor';
    const SPACE_LAYER = 'space-truecolor';

    function firstHazardLayerId() {
        // Under the hazard data and labels, over the land fill.
        const layers = (map.getStyle() && map.getStyle().layers) || [];
        const hill = layers.findIndex(l => l.id === 'hillshade-layer');
        if (hill >= 0 && layers[hill + 1]) return layers[hill + 1].id;
        const sym = layers.find(l => l.type === 'symbol');
        return sym && sym.id;
    }

    function addSpace() {
        const day = yesterdayUTC();
        if (!map.getSource(SPACE_SRC)) {
            map.addSource(SPACE_SRC, {
                type: 'raster',
                tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/' +
                    day + '/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg'],
                tileSize: 256,
                maxzoom: 9,
                attribution: 'Satellite picture: NASA GIBS / Terra MODIS, ' + day,
            });
        }
        if (!map.getLayer(SPACE_LAYER)) {
            map.addLayer({
                id: SPACE_LAYER, type: 'raster', source: SPACE_SRC,
                paint: {
                    'raster-opacity': ['interpolate', ['linear'], ['zoom'], 2, 0.95, 8, 0.9, 10, 0.55],
                    'raster-fade-duration': 250,
                },
            }, firstHazardLayerId());
        }
        const note = document.getElementById('space-note');
        if (note) note.textContent = 'Picture taken ' + niceDay(day) + ' by NASA\'s Terra satellite. Clouds and smoke are real; gaps are where its path did not reach.';
    }

    function removeSpace() {
        if (map.getLayer(SPACE_LAYER)) map.removeLayer(SPACE_LAYER);
        if (map.getSource(SPACE_SRC)) map.removeSource(SPACE_SRC);
    }

    function setSpace(on) {
        spaceOn = !!on;
        if (spaceOn) addSpace(); else removeSpace();
        const cb = document.getElementById('toggle-space');
        if (cb) cb.checked = spaceOn;
        renderKey();
    }

    function injectSpaceToggle() {
        const pop = document.getElementById('basemap-popover');
        if (!pop || document.getElementById('toggle-space')) return;
        const row = document.createElement('label');
        row.className = 'space-row';
        row.innerHTML =
            '<input type="checkbox" id="toggle-space">' +
            '<span><b>Yesterday from space</b><em id="space-note">NASA\'s daily satellite picture under the live layers</em></span>';
        pop.appendChild(row);
        row.querySelector('input').addEventListener('change', (e) => setSpace(e.target.checked));
    }

    // ---------- Map key ----------

    const KEY_ITEMS = [
        { layers: ['fires-points', 'fires-heatmap'], html: '<i class="k-dot" style="background:linear-gradient(90deg,#E03131 0 33%,#F76707 33% 66%,#9C5B2E 66%)"></i>Fire hot spot seen by satellite (NASA FIRMS): red in the last 6 hours, orange today, brown 1 to 2 days ago' },
        { layers: ['hotspots-fill'], html: '<i class="k-hex" style="background:#B2182B"></i>Fire cluster far above normal for the area (statistical test)' },
        { layers: ['fireperimeters-fill'], html: '<i class="k-area" style="background:rgba(142,27,18,.35);border-color:#8E1B12"></i>Mapped fire edge, United States (NIFC)' },
        { layers: ['bc-pastfires-fill'], html: '<i class="k-area" style="background:rgba(247,103,7,.3);border-color:#C2410C"></i>Past fire in BC, 2015 onward (BC Wildfire Service)' },
        { layers: ['earthquakes-circle'], html: '<i class="k-dot k-big" style="background:#5F3DC4"></i>Earthquake: bigger circle, bigger quake; darker, shallower (USGS)' },
        { layers: ['floods-fill', 'floods-polygons', 'floods-circle'], html: '<i class="k-area" style="background:rgba(28,126,214,.25);border-color:#1C7ED6"></i>Flood warning area, United States (NWS)' },
        { layers: ['drought-fill'], html: '<i class="k-area" style="background:rgba(245,159,0,.3);border-color:#B35C00"></i>Drought area, United States (US Drought Monitor)' },
        { layers: ['airquality-circle', 'airquality-points'], html: '<i class="k-dot" style="background:#40C057"></i>Air-quality reading (Open-Meteo)' },
        { layers: ['volcanoes-circle', 'volcanoes-points'], html: '<i class="k-tri"></i>Volcano (Smithsonian GVP)' },
        { layers: ['wh-drought-fill'], html: '<i class="k-area" style="background:rgba(194,94,0,.3);border:1.5px dashed #A04E00"></i>Drought area now: crops under stress, darker for an orange alert (GDACS, Copernicus drought model). Tap one to open it' },
        { layers: ['wh-tc-fill', 'wh-tc-track', 'wh-tc-trackfc'], html: '<i class="k-area" style="background:rgba(232,89,12,.35);border-color:#9A2A06"></i>Tropical cyclone: winds of 60, 90 and 120 km/h forecast in the shaded areas; track solid where observed, dashed forecast (GDACS)' },
        { layers: ['wh-ash-fill'], html: '<i class="k-area" style="background:rgba(95,75,139,.3);border-color:#3F2E6B"></i>Volcanic ash cloud from an aviation warning: solid where seen, dashed where forecast' },
        { layers: ['wh-faults'], html: '<i class="k-line" style="background:linear-gradient(90deg,#B3261E 0 25%,#7A1F5C 25% 50%,#1D6FA3 50% 75%,#2B8A3E 75%)"></i>Active fault (GEM): red pushes together, plum subduction, blue pulls apart, green slides sideways' },
        { layers: ['intel-gdacs-circles'], html: '<i class="k-dot k-big" style="background:#f97316"></i>UN disaster alert: green, orange or red by alert level (GDACS)' },
        { layers: ['story-pins-core'], html: '<i class="k-dot" style="background:#1F5B34;box-shadow:0 0 0 2px #fff,0 0 0 3px #1F5B34"></i>EcoLens story about this place' },
        { layers: ['scene-sealevel'], html: '<i class="k-area" style="background:rgba(28,126,214,.55);border-color:#1864AB"></i>Land below the chosen sea level, open to the sea' },
        { layers: ['scene-oldstreams'], html: '<i class="k-line"></i>Stream as it ran 1880–1920' },
        { layers: ['climate-warming'], html: '<i class="k-area" style="background:linear-gradient(90deg,#FFE08A,#F4874B,#B8283A,#7A1035);border-color:#B8283A"></i>Warming by 2040–2059 on the middle path: pale 1 °C, dark red 3 °C or more (World Bank CCKP)' },
        { layers: [SPACE_LAYER], html: '<i class="k-area" style="background:linear-gradient(135deg,#6B8F5E,#C9D6E3);border-color:#93AD8C"></i>Satellite picture of yesterday (NASA)' },
    ];

    const visible = (id) => {
        if (!map.getLayer(id)) return false;
        return map.getLayoutProperty(id, 'visibility') !== 'none';
    };

    let keyEl = null;
    let keyOpen = true;
    function buildKey() {
        if (keyEl) return;
        keyEl = document.createElement('div');
        keyEl.id = 'map-key';
        keyEl.innerHTML = '<button class="mk-head" type="button" aria-expanded="true"><b>Map key</b><span class="mk-caret">▾</span></button><div class="mk-body"></div>';
        document.body.appendChild(keyEl);
        try { keyOpen = localStorage.getItem('ecolens-key-open') !== '0'; } catch (e) { /* private mode */ }
        if (window.innerWidth < 760) keyOpen = false;
        keyEl.classList.toggle('closed', !keyOpen);
        keyEl.querySelector('.mk-head').addEventListener('click', () => {
            keyOpen = !keyOpen;
            keyEl.classList.toggle('closed', !keyOpen);
            keyEl.querySelector('.mk-head').setAttribute('aria-expanded', String(keyOpen));
            try { localStorage.setItem('ecolens-key-open', keyOpen ? '1' : '0'); } catch (e) { /* private mode */ }
        });
    }

    let keyTimer = null;
    function renderKey() {
        if (!keyEl || !map) return;
        clearTimeout(keyTimer);
        keyTimer = setTimeout(() => {
            const rows = KEY_ITEMS.filter(it => it.layers.some(visible)).map(it => '<div class="mk-row">' + it.html + '</div>');
            keyEl.querySelector('.mk-body').innerHTML = rows.length
                ? rows.join('')
                : '<div class="mk-row mk-empty">Nothing switched on. Open Layers to choose what the map shows.</div>';
            keyEl.hidden = false;
        }, 120);
    }

    // ---------- init ----------

    function init(m) {
        map = m;
        injectSpaceToggle();
        buildKey();
        renderKey();
        map.on('styledata', renderKey);
        map.on('idle', renderKey);
        // A basemap switch wipes every source; put the picture back.
        map.on('style.load', () => { if (spaceOn) setTimeout(addSpace, 400); });
        console.log('[MapExtras] ready');
    }

    return { init, setSpace, renderKey, items: () => KEY_ITEMS };
})();

window.MapExtras = MapExtras;
