/* ============================================================
   MapGuard: keeps one bad frame from freezing the map for good.

   1. Terrain switched on during a camera flight. MapLibre 5.1 reads an
      elevation centre that a flight only sets when terrain was already on, so
      the next frame throws "reading 'wrap'". Turning terrain on now waits for
      the flight to end (latest request wins; turning it off is immediate).
   2. Any error inside MapLibre's frame queue left the queue marked as running,
      so every later frame threw "Attempting to run(), but is already running"
      and the map stopped drawing. The queue is now reset and drawing goes on.
   3. A lost WebGL context (phones short of memory) reloads the map once, or
      shows a short notice with a reload button instead of a blank map.

   Errors are kept in memory only (MapGuard.errors(), newest last); nothing is
   sent anywhere.
   Load right after maplibre-gl.js and before the map is created.
   ============================================================ */
(function () {
    'use strict';
    const ml = window.maplibregl;
    if (!ml || !ml.Map || ml.Map.prototype.__ecoGuarded) return;
    const P = ml.Map.prototype;
    P.__ecoGuarded = true;

    const log = [];
    const note = (where, e) => {
        log.push({ at: new Date().toISOString(), where, message: String((e && e.message) || e).slice(0, 300), stack: String((e && e.stack) || '').split('\n').slice(1, 6).join('\n') });
        if (log.length > 50) log.shift();
        console.warn('[MapGuard] ' + where + ': ' + ((e && e.message) || e));
    };

    // 1. terrain waits for the camera to stop
    const setTerrain = P.setTerrain;
    if (setTerrain) {
        P.setTerrain = function (spec) {
            this.__ecoTerrainWanted = spec || null;
            if (spec && typeof this.isEasing === 'function' && this.isEasing()) {
                if (!this.__ecoTerrainWaiting) {
                    this.__ecoTerrainWaiting = true;
                    const apply = () => {
                        if (this._removed) return;
                        if (this.isEasing()) { this.once('moveend', apply); return; }
                        this.__ecoTerrainWaiting = false;
                        const want = this.__ecoTerrainWanted;
                        if (!want) return;
                        try { if (this.getSource(want.source)) setTerrain.call(this, want); } catch (e) { note('terrain after flight', e); }
                    };
                    this.once('moveend', apply);
                }
                return this;
            }
            return setTerrain.call(this, spec);
        };
        // the terrain that will be on once the flight ends
        const getTerrain = P.getTerrain;
        P.getTerrain = function () {
            return this.__ecoTerrainWaiting ? this.__ecoTerrainWanted : getTerrain.call(this);
        };
    }

    // 2. a throwing frame no longer jams the frame queue
    const render = P._render;
    if (render) {
        P._render = function (t) {
            try {
                return render.call(this, t);
            } catch (e) {
                const q = this._renderTaskQueue;
                if (q) { q._currentlyRunning = false; q._cleared = false; }
                note('frame', e);
                // draw again, unless the same failure is repeating every frame
                const now = Date.now();
                this.__ecoFails = (this.__ecoFails || []).filter(x => now - x < 2000);
                this.__ecoFails.push(now);
                if (this.__ecoFails.length < 6 && !this._removed) this.triggerRepaint();
                return this;
            }
        };
    }

    // 3. lost drawing context
    const watchContext = (map) => {
        let timer = null;
        map.on('webglcontextlost', () => {
            note('webgl', 'drawing context lost');
            clearTimeout(timer);
            timer = setTimeout(() => {
                if (document.getElementById('map-guard-lost')) return;
                const box = document.createElement('div');
                box.id = 'map-guard-lost';
                box.setAttribute('role', 'alert');
                box.innerHTML = '<p>The map stopped drawing, usually because the device ran short of memory.</p><button type="button">Reload the map</button>';
                box.querySelector('button').onclick = () => location.reload();
                (map.getContainer().parentNode || document.body).appendChild(box);
            }, 2500);
        });
        // MapLibre 5.1 stays blank after the browser hands the context back, so
        // start the map again; the address keeps the place and the event. If
        // it was lost less than a minute ago the device cannot hold the map,
        // and the notice stays instead of a loop of reloads.
        map.on('webglcontextrestored', () => {
            let last = 0;
            try { last = Number(sessionStorage.getItem('ecolens-gl-reload')) || 0; } catch (e) { /* private mode */ }
            if (Date.now() - last < 60000) return;
            try { sessionStorage.setItem('ecolens-gl-reload', String(Date.now())); } catch (e) { return; }
            clearTimeout(timer);
            location.reload();
        });
    };

    // 4. After a flight over raised terrain MapLibre 5.1 keeps the ground height
    //    of the place it left. From deep ocean to a village that put the camera
    //    kilometres underground and the map went blank.
    const freeGround = (map) => map.on('moveend', () => {
        if (!map._elevationFreeze || map.isEasing()) return;
        map._elevationFreeze = false;
        map.triggerRepaint();
    });

    window.MapGuard = {
        errors: () => log.slice(),
        watch: (map) => { try { watchContext(map); freeGround(map); } catch (e) { /* older map */ } return map; },
    };
})();
