/* Community and News share this page.
   <body data-mode="stories">  Community: only story maps made for this site.
   <body data-mode="news">     News: the hourly feed, or the copy that ships with
   the site when that is missing. Articles open on their publisher's own page. */
(() => {
    'use strict';
    const MINE = document.body.dataset.mode === 'stories';
    // Opened by itself (an old link, a shared address): show it inside the app.
    if (parent === window) { location.replace('/#/' + (MINE ? 'community' : 'news')); return; }
    const LIVE = 'https://storage.googleapis.com/ecolens-archive-ecolens-ad854/archive/v1/news/';
    const KIND = { FL: 'Floods', WF: 'Fires', TC: 'Storms', DR: 'Drought', EQ: 'Earthquakes', VO: 'Volcanoes', WL: 'Wildlife', OT: 'Other stories' };
    const PER_ROW = 12;
    // The two stories built by hand. `d` is when each was last checked.
    const STORIES = [
        { t: 'The streams buried under Vancouver', d: 'July 2026', m: '2026-07', k: 'FL', u: '/stories/daylighting-vancouver-2026/', pic: 'pictures/vancouver.jpg', cr: 'Map: UBC Library, OpenStreetMap', at: [49.262, -123.09, 11], p: 'Vancouver', s: 'A hundred years ago more than fifty salmon streams ran through the city. Most were buried. A handful are now coming back.' },
        { t: 'Pakistan: the flood that reached 33 million people', d: 'June 2026', m: '2026-06', k: 'FL', u: '/stories/pakistan-2022/', pic: 'pictures/pakistan.jpg', cr: 'Picture: NASA', at: [27.2, 68.2, 6], p: 'Pakistan', s: 'What the 2022 monsoon did, who it reached, and who came to help.' },
    ];
    const $ = (s, el = document) => el.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const page = $('#page'), nav = $('#nav');
    let items = [], base = '', view = { k: '', q: '', old: false };

    const day = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(new Date(d).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
    function ago(d) {
        const h = (Date.now() - new Date(d)) / 36e5;
        if (h >= 0 && h < 1) return 'Less than an hour ago';
        if (h >= 0 && h < 24) { const n = Math.floor(h); return n + (n === 1 ? ' hour ago' : ' hours ago'); }
        return day(d);
    }
    const web = u => /^https:\/\//.test(u) ? u : '#';
    const zoomFor = span => Math.max(4, Math.min(9.5, Math.log2(360 / span) + 1.2));
    const pin = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 14.5S3 9.8 3 6.4a5 5 0 0 1 10 0c0 3.4-5 8.1-5 8.1Z"/><circle cx="8" cy="6.4" r="1.7"/></svg>';
    const arrow = d => `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d < 0 ? 'M12.5 4 6.5 10l6 6' : 'M7.5 4l6 6-6 6'}"/></svg>`;

    /** Every story map in the shape the page draws: built by hand, published from
        the builder, and (only in the author's browser) drafts. */
    async function stories() {
        const [pub, dr] = await Promise.allSettled([Stories.published(), Stories.drafts()]);
        if (pub.status === 'rejected') console.warn('[stories]', pub.reason);
        const up = pub.value || [], live = new Set(up.map(s => s.id));
        const mine = localStorage.getItem('ecolens-maker') ? (dr.value || []).filter(s => !live.has(s.id) && s.title) : [];
        const shape = (s, draft) => {
            const c = (s.steps.find(x => x.cam) || {}).cam;
            return { k: s.kind, t: s.title, s: s.summary, d: draft ? s.updated : s.published, own: true, draft, u: draft ? '/create/?id=' + s.id : '/storymap/?id=' + s.id,
                src: draft ? 'Only you can see this' : s.by ? 'By ' + s.by : 'Story map', art: s.cover ? s.id + '/' + s.cover.pic : '', cr: s.cover ? 'Picture: ' + s.cover.credit : '',
                p: c ? { name: s.place || 'See the place', lat: c.lat, lon: c.lng, span: 360 / 2 ** c.zoom, z: c.zoom } : null };
        };
        return STORIES.map(s => ({ ...s, own: true, s: s.s, when: s.d, d: s.m + '-01T00:00:00Z', src: 'Story map', p: { name: s.p, lat: s.at[0], lon: s.at[1], z: s.at[2], span: 5 } }))
            .concat(up.map(s => shape(s)), mine.map(s => shape(s, true)));
    }

    // ── Pieces ──────────────────────────────────────────────────
    function pic(a) {
        if (a.art) return `<img class="pic" data-art="${esc(a.art)}" alt="">`;
        if (a.pic) return `<img class="pic" src="${esc(a.own ? a.pic : base + a.pic)}" alt="" loading="lazy">`;
        if (a.p) return `<img class="pic" data-map="${a.p.lat},${a.p.lon},${a.p.span}" data-k="${a.k}" data-n="${esc(a.p.name)}" alt="">`;
        return '';
    }
    const credit = a => a.cr || (a.p ? 'Map: OpenFreeMap, OpenStreetMap' : '');
    const onMap = (a, cls = 'pin') => a.p ? `<button class="${cls}" data-go="${a.p.lat},${a.p.lon},${(a.p.z || zoomFor(a.p.span)).toFixed(1)}" data-n="${esc(a.p.name)}" aria-label="See ${esc(a.p.name)} on the map">${pin}<span>${cls === 'pin' ? esc(a.p.name) : 'See it on the map'}</span></button>` : '';
    const stamp = a => a.draft ? 'Draft' : a.when || ago(a.d);
    const to = a => a.own ? `href="${esc(a.u)}" target="_top"` : `href="${esc(web(a.u))}" target="_blank" rel="noopener"`;
    function card(a) {
        const words = !a.pic && !a.art && !a.p;
        return `<li class="card${words ? ' words' : ''}">${pic(a)}${onMap(a)}<div class="say"><div class="when">${stamp(a)}</div><h3><a ${to(a)}>${esc(a.t)}</a></h3>
            ${words && a.s ? `<p>${esc(a.s)}</p>` : ''}<div class="cred">${esc(a.src)}${credit(a) ? '. ' + esc(credit(a)) : ''}</div></div></li>`;
    }
    const seg = (id, name, cards, all) => `<section class="seg ${id}" id="s-${id}" aria-label="${name}"><header><h2>${name}</h2><div class="tools">
        ${all ? `<button class="all" data-arc="${id}">All ${name.toLowerCase()}</button>` : ''}<button class="arr" data-by="-1" aria-label="Newer ${name.toLowerCase()}" disabled>${arrow(-1)}</button><button class="arr" data-by="1" aria-label="Older ${name.toLowerCase()}">${arrow(1)}</button></div></header><ul class="row${!MINE && cards.split('<li ').length < 5 ? ' few' : ''}">${cards}</ul></section>`;

    // ── Front page ──────────────────────────────────────────────
    const newest = k => items.filter(a => a.k === k);
    const maker = () => localStorage.getItem('ecolens-maker') || Stories.local;
    const order = () => Object.keys(KIND).filter(k => newest(k).length).sort((a, b) => newest(b)[0].d.localeCompare(newest(a)[0].d));
    function front(jump) {
        const out = items.filter(a => !a.draft);
        const top = out.slice(0, 12).find(a => a.pic || a.art) || out[0];
        const kinds = order();
        // Community keeps the top story in its row too, so one story still makes a full page.
        const rows = kinds.map(k => { const l = newest(k).filter(a => MINE || a !== top); return l.length ? seg(k, KIND[k], l.slice(0, PER_ROW).map(card).join(''), !MINE || l.length > PER_ROW) : ''; });
        page.innerHTML = `<article class="hero">${pic(top)}<div class="say"><div class="when">Newest. ${stamp(top)}. ${MINE ? KIND[top.k] : esc(top.src)}</div>
            <h1><a ${to(top)}>${esc(top.t)}</a></h1>${top.s ? `<p class="sum">${esc(top.s)}</p>` : ''}
            <div class="acts"><a class="btn" ${to(top)}>${top.own ? 'Open the story map' : 'Read the article'}</a>${onMap(top, 'btn line')}</div>
            <div class="cred">${esc(credit(top))}</div></div></article>${rows.join('')}`;
        page.querySelectorAll('.row').forEach(r => { r.addEventListener('scroll', () => arrows(r), { passive: true }); arrows(r); });
        watchMaps();
        if (jump) $('#s-' + jump)?.scrollIntoView(); else scrollTo(0, 0);
    }
    function arrows(r) {
        const [b, f] = r.closest('.seg').querySelectorAll('.arr');
        b.hidden = f.hidden = r.scrollWidth <= r.clientWidth + 8;
        b.disabled = r.scrollLeft < 8;
        f.disabled = r.scrollLeft > r.scrollWidth - r.clientWidth - 8;
    }

    // ── Archive ─────────────────────────────────────────────────
    function archive() {
        page.innerHTML = `<div class="arc"><div class="top"><div><h1>Every story, by month</h1><p id="n" class="cred"></p></div><label>Search a place or a word<input type="search" id="q" value="${esc(view.q)}" placeholder="Try Nepal or cyclone"></label></div>
            <div class="chips">${[['', 'All'], ...Object.entries(KIND).filter(([k]) => newest(k).length)].map(([k, n]) => `<button class="${k}" data-k="${k}" aria-pressed="${k === view.k}">${n}</button>`).join('')}<button class="flip"></button></div><div id="list" style="display:grid;gap:26px"></div></div>`;
        $('#q').addEventListener('input', e => { view.q = e.target.value; list(); });
        list(); scrollTo(0, 0);
    }
    function list() {
        const w = view.q.trim().toLowerCase();
        const all = items
            .filter(a => !a.draft)
            .filter(a => (!view.k || a.k === view.k) && (!w || [a.t, a.s, a.src, KIND[a.k], a.p && a.p.name].join(' ').toLowerCase().includes(w)))
            .sort((a, b) => (view.old ? 1 : -1) * a.d.localeCompare(b.d));
        const months = new Map();
        all.forEach(a => { const m = new Date(a.d).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }); months.set(m, (months.get(m) || []).concat(a)); });
        $('#n').textContent = `${all.length} ${all.length === 1 ? 'story' : 'stories'}, ${view.old ? 'oldest' : 'newest'} first`;
        $('.flip').textContent = view.old ? 'Show newest first' : 'Show oldest first';
        $('#list').innerHTML = [...months].map(([m, l]) => `<section class="month"><h2>${m}</h2><ul>${l.map(a => `<li class="${a.k}"><span>${a.when ? '' : new Date(a.d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span><b>${KIND[a.k]}</b><div><a ${to(a)}>${esc(a.t)}</a><p>${esc(a.src)}${a.p ? '. ' + esc(a.p.name) : ''}</p></div></li>`).join('')}</ul></section>`).join('')
            || '<p class="wait">Nothing matches that. Try a country name, or press All.</p>';
    }

    // ── Getting around ──────────────────────────────────────────
    function drawNav(arc) {
        nav.innerHTML = `<button data-top ${arc ? '' : 'aria-current="page"'}>Latest</button>${order().map(k => `<button class="${k}" data-seg="${k}">${KIND[k]}</button>`).join('')}${MINE && maker() ? '<a class="make" href="/create/" target="_top" title="Only you see this">Make a story map</a>' : ''}<button class="end" data-arc="" ${arc ? 'aria-current="page"' : ''}>Archive</button>`;
    }
    let arcOpen = false;
    // The menu shows which disaster is on screen.
    let tick = 0;
    addEventListener('scroll', () => { if (!tick) tick = requestAnimationFrame(() => { tick = 0; mark(); }); }, { passive: true });
    addEventListener('resize', () => page.querySelectorAll('.row').forEach(arrows));
    function mark() {
        const h = $('.hero');
        document.body.classList.toggle('over', !!h && h.getBoundingClientRect().bottom > 90);
        if (arcOpen) return;
        let k = '';
        const end = innerHeight + scrollY > document.documentElement.scrollHeight - 4;
        page.querySelectorAll('.seg').forEach(s => { if (s.getBoundingClientRect().top < (end ? innerHeight : 160)) k = s.id.slice(2); });
        nav.querySelectorAll('button').forEach(b => {
            const on = k ? b.dataset.seg === k : 'top' in b.dataset;
            if (on === b.hasAttribute('aria-current')) return;
            if (on) { b.setAttribute('aria-current', 'true'); nav.scrollTo({ left: b.offsetLeft - 40 }); } else b.removeAttribute('aria-current');
        });
    }
    function route() {
        const m = location.hash.match(/^#archive(?:-(\w\w))?/);
        arcOpen = !!m;
        drawNav(arcOpen);
        if (m) { view = { k: KIND[m[1]] ? m[1] : '', q: '', old: false }; archive(); } else front(location.hash.slice(1));
        mark();
    }
    const go = h => { if (location.hash === '#' + h) route(); else location.hash = h; };
    document.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        const d = b.dataset;
        if ('arc' in d) go('archive' + (d.arc ? '-' + d.arc : ''));
        else if ('top' in d) { if (arcOpen) go('latest'); else scrollTo({ top: 0 }); }
        else if (d.seg) { if (arcOpen) go(d.seg); else $('#s-' + d.seg)?.scrollIntoView(); }
        else if (d.by) { const r = b.closest('.seg').querySelector('.row'); r.scrollBy({ left: d.by * r.clientWidth * .8, behavior: calm() ? 'auto' : 'smooth' }); }
        else if (b.classList.contains('flip')) { view.old = !view.old; list(); }
        else if ('k' in d) { view.k = d.k; b.parentNode.querySelectorAll('[data-k]').forEach(x => x.setAttribute('aria-pressed', x === b)); list(); }
        else if (d.go) {
            const [lat, lng, zoom] = d.go.split(',').map(Number);
            parent.postMessage({ source: 'ecolens-page', page: MINE ? 'community' : 'news', type: 'map', lat, lng, zoom, label: d.n }, location.origin);
        }
    });

    // ── A small map where no satellite picture shows the ground ─
    // One hidden map draws them in turn, only for cards about to be seen.
    const MAPS = '/assets/assets/maplibre_map/vendor/maplibre-gl-5.1.0';
    const INK = '#1B6B3A';
    let map, queue = Promise.resolve();
    const done = new Map();
    const once = (m, ev, ms) => new Promise(r => { const t = setTimeout(r, ms); m.once(ev, () => { clearTimeout(t); r(); }); });
    async function getMap() {
        if (map) return map;
        await new Promise((ok, no) => { const s = document.createElement('script'); s.src = MAPS + '.js'; s.onload = ok; s.onerror = no; document.head.append(s); });
        const en = ['coalesce', ['get', 'name:en'], ['get', 'name']];
        map = new maplibregl.Map({
            container: 'mapbox', interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: 1.5, canvasContextAttributes: { preserveDrawingBuffer: true }, center: [0, 0], zoom: 3,
            style: {
                version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
                sources: { o: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' }, p: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
                layers: [
                    { id: 'bg', type: 'background', paint: { 'background-color': '#DDEBDC' } },
                    { id: 'w', type: 'fill', source: 'o', 'source-layer': 'water', paint: { 'fill-color': '#A9CBC6' } },
                    { id: 'r', type: 'line', source: 'o', 'source-layer': 'waterway', filter: ['==', 'class', 'river'], paint: { 'line-color': '#93BDB6', 'line-width': 1.2 } },
                    { id: 'b', type: 'line', source: 'o', 'source-layer': 'boundary', filter: ['==', 'admin_level', 2], paint: { 'line-color': '#7C7A70', 'line-width': 1.4, 'line-dasharray': [3, 2] } },
                    { id: 'h', type: 'circle', source: 'p', filter: ['==', ['get', 'exact'], true], paint: { 'circle-radius': 26, 'circle-color': ['get', 'c'], 'circle-opacity': .22, 'circle-stroke-width': 2, 'circle-stroke-color': ['get', 'c'] } },
                    { id: 'd', type: 'circle', source: 'p', filter: ['==', ['get', 'exact'], true], paint: { 'circle-radius': 7, 'circle-color': ['get', 'c'], 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' } },
                    { id: 'l', type: 'symbol', source: 'o', 'source-layer': 'place', filter: ['==', 'class', 'country'], layout: { 'text-field': en, 'text-font': ['Noto Sans Bold'], 'text-size': 15 }, paint: { 'text-color': '#5F5D54', 'text-halo-color': '#F6F5F0', 'text-halo-width': 1.6 } }
                ]
            }
        });
        await once(map, 'load', 12000);
        return map;
    }
    async function drawMap(img) {
        const key = img.dataset.map + img.dataset.k;
        if (!done.has(key)) {
            const m = await getMap();
            const [lat, lon, span] = img.dataset.map.split(',').map(Number);
            m.getSource('p').setData({ type: 'Feature', properties: { c: INK, exact: span <= 3.5 }, geometry: { type: 'Point', coordinates: [lon, lat] } });
            // The words sit on the lower part of the card, so the place goes above it.
            m.jumpTo({ padding: { bottom: 130 }, center: [lon, lat], zoom: Math.max(2.4, Math.log2(360 / Math.max(span, 6)) - .6) });
            await once(m, 'idle', 9000);
            done.set(key, m.getCanvas().toDataURL('image/jpeg', .85));
        }
        img.src = done.get(key);
    }
    function watchMaps() {
        const eye = new IntersectionObserver(es => es.forEach(e => {
            if (!e.isIntersecting) return;
            eye.unobserve(e.target);
            queue = queue.then(() => e.target.isConnected && drawMap(e.target)).catch(err => console.warn('[feed] map', err));
        }), { rootMargin: '300px' });
        page.querySelectorAll('img[data-art]').forEach(i => Stories.cloudPic(...i.dataset.art.split('/')).then(async d => { d = d || await Stories.getPic(i.dataset.art.split('/')[1]).catch(() => ''); if (Stories.okPic(d)) i.src = d; }));
        page.querySelectorAll('img[data-map]').forEach(i => eye.observe(i));
    }

    // ── Start ───────────────────────────────────────────────────
    async function read(at) {
        const r = await fetch(at + 'feed.json', { cache: 'no-cache', signal: AbortSignal.timeout(6000) });
        if (!r.ok) throw Error(r.status);
        const j = await r.json();
        if (!j.items || !j.items.length) throw Error('empty');
        return [j, at];
    }
    (async () => {
        try {
            if (MINE) items = await stories();
            else {
            const got = (await Promise.allSettled([read(LIVE), read('')])).filter(x => x.status === 'fulfilled').map(x => x.value);
            if (!got.length) throw Error('no feed');
            const [feed, at] = got.sort((a, b) => b[0].updated.localeCompare(a[0].updated))[0];
            base = at;
            items = feed.items.filter(a => KIND[a.k]);
            }
            items.sort((a, b) => b.d.localeCompare(a.d));
            route();
            addEventListener('hashchange', route);
        } catch (e) {
            console.warn('[feed]', e);
            page.innerHTML = '<p class="wait">This could not load. Check your connection, then try again. <button class="btn" onclick="location.reload()">Try again</button></p>';
        }
    })();
})();
