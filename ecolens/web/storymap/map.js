/* The map in a story: one place, five ways to look at it. The builder and the
   reader use the same one, so what you set is what people see. */
window.StoryMap = (() => {
    'use strict';
    const VIEWS = {
        map: { name: 'Street map', say: 'Roads, towns and rivers.' },
        sat: { name: 'Satellite', say: 'The sharpest picture. Not from one exact day.' },
        day: { name: 'One day', say: 'What NASA saw on a day you pick, since 2000. Best zoomed out.' },
        days: { name: 'Before and after, by day', say: 'Two days with a line to drag. Best zoomed out.' },
        years: { name: 'Before and after, by year', say: 'Two years with a line to drag, 2016 to 2025. Good for close-ups.' },
    };
    const COLOR = { FL: '#1D5FD1', WF: '#C2410C', TC: '#0B7285', DR: '#B86A00', EQ: '#6741D9', VO: '#C92A2A', WL: '#2B7A3D', OT: '#495057' };
    const isDay = d => /^\d{4}-\d\d-\d\d$/.test(d || '') && d >= '2000-02-24';
    const isYear = y => +y >= 2016 && +y <= 2025;
    const say = v => /^\d{4}$/.test(v) ? v : new Date(v + 'T00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

    function source(t, v) {
        if (t === 'sat') return { tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], maxzoom: 18, attribution: 'Satellite: Esri, Maxar, Earthstar Geographics' };
        if (t.startsWith('day') && isDay(v)) return { tiles: [`https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${v < '2018-01-06' ? 'MODIS_Terra' : 'VIIRS_NOAA20'}_CorrectedReflectance_TrueColor/default/${v}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`], maxzoom: 9, attribution: 'Satellite: NASA' };
        if (t === 'years' && isYear(v)) return { tiles: [`https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless${+v === 2016 ? '' : '-' + v}_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg`], maxzoom: 14, attribution: `<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless</a> by EOX (contains modified Copernicus Sentinel data)` };
        return null;
    }
    const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

    return class StoryMap {
        static VIEWS = VIEWS; static COLOR = COLOR; static isDay = isDay; static isYear = isYear; static say = say;
        constructor(el, { edit = false, cam } = {}) {
            this.el = el;
            el.classList.add('sm');
            el.innerHTML = '<div class="sm-a"></div><div class="sm-b" hidden></div><span class="sm-l" hidden></span><span class="sm-r" hidden></span><button class="sm-bar" hidden role="slider" aria-label="Drag to compare before and after" aria-valuemin="0" aria-valuemax="100"><i></i></button><p class="sm-off" hidden>The map could not load. The words still work.</p>';
            this.$ = c => el.querySelector('.sm-' + c);
            this.edit = edit;
            this.cut = 50;
            try { this.a = this.make(this.$('a'), cam, true); } catch { this.$('off').hidden = false; return; }
            this.bar();
            this.eye = new ResizeObserver(() => { this.a.resize(); this.match(); });
            this.eye.observe(el);
        }
        make(div, cam, main) {
            const m = new maplibregl.Map({ container: div, style: 'https://tiles.openfreemap.org/styles/liberty', center: cam ? [cam.lng, cam.lat] : [10, 20], zoom: cam ? cam.zoom : 1.4, attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: 18, scrollZoom: this.edit || !main });
            m.touchZoomRotate.disableRotation();
            if (main) m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
            if (main) {                                  // both halves come from the same source, so one credit line
                m.addControl(new maplibregl.AttributionControl(), 'bottom-right');
                m.once('idle', () => { if (div.clientWidth < 640) div.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); });
            }
            m.sheet = new Promise(ok => m.once('style.load', () => {
                // English names, and no 3D blocks.
                m.getStyle().layers.forEach(l => {
                    if (l.type === 'fill-extrusion') m.removeLayer(l.id);
                    if (l.type === 'symbol' && JSON.stringify(l.layout?.['text-field'] || '').includes('name')) m.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']]);
                });
                ok();
            }));
            return m;
        }
        /** Put the "before" map exactly over the main one, without it answering back. */
        match() {
            if (!this.b) return;
            this.busy = true;
            this.b.resize(); this.b.jumpTo({ center: this.a.getCenter(), zoom: this.a.getZoom() });
            this.busy = false;
        }
        destroy() { this.eye && this.eye.disconnect(); this.onmove = this.onpin = null; [this.a, this.b].forEach(m => m && m.remove()); }
        /** Lay a satellite picture under the place names. */
        async skin(m, t, v) {
            const want = source(t, v), key = want ? want.tiles[0] : '';
            m.want = key;
            await m.sheet;
            if (m.want !== key || m.skinned === key) return;
            if (m.getLayer('pic')) { m.removeLayer('pic'); m.removeSource('pic'); }
            m.skinned = key;
            if (!want) return;
            m.addSource('pic', { type: 'raster', tileSize: 256, ...want });
            m.addLayer({ id: 'pic', type: 'raster', source: 'pic', paint: { 'raster-fade-duration': 150 } }, m.getStyle().layers.find(l => l.type === 'symbol')?.id);
        }
        /** step: { cam, view: { t, a, b }, pin: { lng, lat, name } }. */
        show(step, kind, { fly = true } = {}) {
            if (!this.a) return;
            const { t, a, b } = step.view, two = (t === 'days' && isDay(a) && isDay(b)) || (t === 'years' && isYear(a) && isYear(b));
            this.skin(this.a, t, two ? b : a || b);
            if (two && !this.b) {
                this.b = this.make(this.$('b'), this.cam(), false);
                const tie = (x, y) => x.on('move', () => { if (this.busy) return; this.busy = true; y.jumpTo({ center: x.getCenter(), zoom: x.getZoom() }); this.busy = false; });
                tie(this.a, this.b); tie(this.b, this.a);
                if (this.onmove) this.b.on('moveend', () => this.onmove && this.onmove());
                if (this.onpin) this.b.on('click', e => this.onpin && this.onpin(e));
            }
            ['b', 'bar', 'l', 'r'].forEach(c => { this.$(c).hidden = !two; });
            if (two) {
                this.match();
                this.skin(this.b, t, a);
                this.$('l').textContent = say(a); this.$('r').textContent = say(b);
                this.slide(this.cut);
            } else if (t === 'day' && isDay(a)) { this.$('r').hidden = false; this.$('r').textContent = say(a); }
            this.pin(step.pin, kind);
            if (step.cam && fly !== null) {
                const to = { center: [step.cam.lng, step.cam.lat], zoom: step.cam.zoom };
                if (fly && !calm()) this.a.flyTo({ ...to, duration: 2200, essential: true }); else this.a.jumpTo(to);
            }
        }
        pin(p, kind) {
            (this.pins || []).forEach(x => x.remove());
            this.pins = [];
            if (!p) return;
            for (const m of [this.a, this.b].filter(Boolean)) {
                const d = document.createElement('div');
                d.className = 'sm-pin'; d.style.setProperty('--c', COLOR[kind] || '#14171A');
                if (p.name) d.append(Object.assign(document.createElement('b'), { textContent: p.name }));
                this.pins.push(new maplibregl.Marker({ element: d, anchor: 'center' }).setLngLat([p.lng, p.lat]).addTo(m));
            }
        }
        slide(pc) {
            this.cut = Math.max(0, Math.min(100, pc));
            this.$('b').style.clipPath = `inset(0 ${100 - this.cut}% 0 0)`;
            const bar = this.$('bar');
            bar.style.left = this.cut + '%';
            bar.setAttribute('aria-valuenow', Math.round(this.cut));
        }
        bar() {
            const bar = this.$('bar');
            const at = e => { const r = this.el.getBoundingClientRect(); this.slide((e.clientX - r.left) / r.width * 100); };
            bar.addEventListener('pointerdown', e => { bar.setPointerCapture(e.pointerId); bar.onpointermove = at; });
            ['pointerup', 'pointercancel'].forEach(n => bar.addEventListener(n, () => { bar.onpointermove = null; }));
            bar.addEventListener('keydown', e => { const d = { ArrowLeft: -5, ArrowRight: 5 }[e.key]; if (d) { e.preventDefault(); this.slide(this.cut + d); } });
        }
        cam() { const c = this.a.getCenter(); return { lng: +c.lng.toFixed(5), lat: +c.lat.toFixed(5), zoom: +this.a.getZoom().toFixed(2) }; }
    };
})();
