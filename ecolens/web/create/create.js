/* The story map builder. Everything typed is saved in this browser straight
   away. Publishing needs a sign-in that has been approved. */
(async () => {
    'use strict';
    const S = Stories, app = document.querySelector('#app'), who = document.querySelector('#who');
    const $ = (s, el = document) => el.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    localStorage.setItem('ecolens-maker', '1');      // Community now shows the "Make a story map" button here

    // ── Sign in (live site only) ────────────────────────────────
    let auth = null, user = null, editor = false, lib;
    const token = () => user.getIdToken();
    async function startAuth() {
        const r = await fetch('/__/firebase/init.json');       // Firebase Hosting serves the site's own settings
        if (!r.ok) throw Error('no settings');
        const v = 'https://www.gstatic.com/firebasejs/12.9.0/firebase-';
        const [a, b] = await Promise.all([import(v + 'app.js'), import(v + 'auth.js')]);
        lib = b;
        auth = b.getAuth(a.initializeApp(await r.json()));
        await auth.authStateReady();
        user = auth.currentUser;
        editor = !!user && await S.isEditor(user.uid, await token());
    }
    function gate(problem) {
        const off = problem === 'off';
        app.innerHTML = `<div class="home"><h1>Make a story map</h1>${user
            ? `<p class="tell bad">You are signed in as ${esc(user.email)}, but this account is not approved to publish yet. Its ID is <code>${esc(user.uid)}</code></p><div class="acts"><button class="b" data-do="out">Use another account</button></div>`
            : `<p>Sign in to write and publish story maps.</p>${problem ? `<p class="tell bad">${off ? 'Google sign-in is not switched on for this site yet.' : 'Sign-in did not work. Check your connection and allow pop-ups, then try again.'}</p>` : ''}<div class="acts"><button class="b go" data-do="in">Sign in with Google</button></div>`}</div>`;
    }
    async function signIn() {
        try {
            const r = await lib.signInWithPopup(auth, new lib.GoogleAuthProvider());
            user = r.user; editor = await S.isEditor(user.uid, await token());
            begin();
        } catch (e) {
            if (/popup-closed|cancelled-popup/.test(e.code || '')) return;
            console.warn('[create]', e); gate(/configuration-not-found|operation-not-allowed/.test(e.code || '') ? 'off' : 'fail');
        }
    }

    // ── The list of stories ─────────────────────────────────────
    let live = [];
    async function home() {
        if (map && map.a) map.destroy();
        story = null; map = null;
        history.replaceState(null, '', '/create/');
        const mine = (await S.drafts()).sort((a, b) => b.updated.localeCompare(a.updated));
        let lost = false;
        try { live = await S.published(); } catch { lost = !S.local; }
        const pub = new Map(live.map(s => [s.id, s]));
        const row = (s, here) => {
            const up = pub.has(s.id);
            return `<li class="${s.kind}"><div class="n"><b>${esc(s.title || 'No title yet')}</b><span><i>${S.KIND[s.kind]}</i>. ${up ? (here && s.dirty ? 'Published, with changes not published yet' : 'Published') : 'Draft'}. Changed ${new Date(s.updated).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span></div>
                <button class="b" data-do="edit" data-id="${s.id}">Edit</button>${up ? `<a class="lnk" style="display:inline-flex;align-items:center" href="/storymap/?id=${s.id}">View</a>` : ''}${up && editor ? `<button class="lnk" data-do="down" data-id="${s.id}">Take down</button>` : ''}${here && !up ? `<button class="lnk bad" data-do="kill" data-id="${s.id}">Delete</button>` : ''}</li>`;
        };
        const here = new Set(mine.map(s => s.id)), rows = mine.map(s => row(s, true)).concat(live.filter(s => !here.has(s.id)).map(s => row(s, false)));
        app.innerHTML = `<div class="home"><h1>Your story maps</h1>
            <div class="acts"><button class="b go" data-do="new">Start a new story map</button><label class="lnk" style="display:inline-flex;align-items:center;cursor:pointer">Open a saved copy<input type="file" accept=".json,application/json" data-open hidden></label></div>
            ${lost ? '<p class="tell bad">Your published stories could not be loaded. Check your connection. Drafts below are safe.</p>' : ''}
            ${rows.length ? `<ul class="mine">${rows.join('')}</ul>` : '<p class="tell">Nothing here yet. A story map is a few stops. Each stop has some words and a map that moves to the place you are talking about.</p>'}
            <p class="tell">Drafts are kept in this browser on this device. Clearing your browser data deletes them, so use “Save a copy” while editing if a draft matters.</p></div>`;
    }

    // ── Editing one ─────────────────────────────────────────────
    let story, map, at = -1, timer, saving = Promise.resolve();
    const stop = () => ({ title: '', text: '', cam: null, view: { t: 'map' }, pin: null, pic: null, credit: '', alt: '', source: '' });
    function changed() {
        story.updated = new Date().toISOString(); story.dirty = true;
        note('Saving…'); clearTimeout(timer); timer = setTimeout(flush, 350);
    }
    function flush() {
        clearTimeout(timer); timer = 0;
        if (!story) return saving;
        const s = structuredClone(story);
        return saving = saving.then(() => S.save(s)).then(() => note('Saved on this device'), e => { console.warn('[create]', e); note('Could not save. Your browser may be full or private.'); });
    }
    const note = t => { const n = $('.foot p'); if (n) n.textContent = t; };
    document.addEventListener('visibilitychange', () => { if (document.hidden && timer) flush(); });
    addEventListener('pagehide', () => { if (timer) flush(); });

    async function edit(id) {
        story = await S.draft(id);
        if (!story) { const s = live.find(x => x.id === id) || await S.one(id).catch(() => null); if (!s) return home(); await S.bring({ ...s, dirty: false }); story = { ...s, dirty: false }; }
        history.replaceState(null, '', '/create/?id=' + story.id);
        at = -1;
        app.innerHTML = `<div class="make"><form class="form" onsubmit="return false"></form><div class="look"><div id="map"></div>
            <div class="find"><input type="search" placeholder="Find a place" aria-label="Find a place"><ul hidden></ul></div><p class="hint"></p></div></div>
            <div class="foot"><p role="status">Saved on this device</p><button class="b" data-do="see">Preview</button><button class="b go" data-do="ask">Publish</button></div><dialog></dialog>`;
        const first = story.steps.find(x => x.cam);
        map = new StoryMap($('#map'), { edit: true, cam: first && first.cam });
        if (map.a) {
            map.onmove = () => { if (at < 0 || quiet) return; story.steps[at].cam = map.cam(); changed(); };
            map.onpin = e => {
                if (at < 0 || !story.steps[at].wantPin) return;
                const p = story.steps[at];
                p.pin = { lng: +e.lngLat.lng.toFixed(5), lat: +e.lngLat.lat.toFixed(5), name: p.pin ? p.pin.name : '' };
                delete p.wantPin; changed(); map.pin(p.pin, story.kind); form(); hint();
            };
            const m = map; m.a.on('moveend', () => m.onmove && m.onmove()); m.a.on('click', e => m.onpin && m.onpin(e));
        }
        story.steps.forEach(x => delete x.wantPin);
        form(); hint(); pick(story.steps.length ? 0 : -1);
        scrollTo(0, 0);
    }
    let quiet = false;                                  // our own map moves are not the author's
    function pick(i, fly = true) {
        at = i;
        const x = story.steps[i];
        if (x && map.a) {
            quiet = true;
            if (!x.cam) x.cam = map.cam();
            map.show(x, story.kind, { fly });
            const done = () => { quiet = false; };
            if (map.a.isMoving()) map.a.once('moveend', () => setTimeout(done)); else done();
        }
        form(); hint();
    }
    const hint = () => { const h = $('.hint'), x = story.steps[at]; h.textContent = !x ? 'Add a stop, then move the map to the place.' : x.wantPin ? 'Click the map where the pin should go.' : `Move and zoom the map. Stop ${at + 1} will look like this.`; };

    const field = (k, name, small, o = {}) => `<label class="f">${name}${small ? `<small>${small}</small>` : ''}${o.long ? `<textarea data-k="${k}" class="${o.long}" maxlength="${o.max || 4000}">${esc(o.v)}</textarea>` : `<input data-k="${k}" value="${esc(o.v)}" maxlength="${o.max || 160}" ${o.at || ''}>`}</label>`;
    const picture = (k, has, name, small) => `<div class="pic"><div class="f">${name}<small>${small}</small></div>${has ? `<img data-pic="${has}" alt="">` : ''}<div style="display:flex;gap:20px;align-items:center"><span class="b up">${has ? 'Change picture' : 'Add a picture'}<input type="file" accept="image/*" data-file="${k}" aria-label="${has ? 'Change' : 'Add'} picture"></span>${has ? `<button type="button" class="lnk bad" data-do="nopic" data-k="${k}">Remove</button>` : ''}</div></div>`;
    const hasNumber = t => /\d/.test((t || '').replace(/\b(19|20)\d\d\b/g, ''));
    function form() {
        const c = story.cover, V = StoryMap.VIEWS;
        const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null;
        $('.form').innerHTML = `<h2>About the story</h2>
            ${field('title', 'Title', '', { v: story.title, max: 120 })}
            ${field('summary', 'What is it about?', 'One or two sentences. This shows on the front.', { v: story.summary, long: 's', max: 320 })}
            <fieldset class="chips"><legend>Which carousel does it go in?</legend>${Object.entries(S.KIND).map(([k, n]) => `<button type="button" class="${k}" data-do="kind" data-id="${k}" aria-pressed="${k === story.kind}">${n}</button>`).join('')}</fieldset>
            ${story.kind === 'WL' ? '<p class="warn">Do not pin the exact spot where rare animals live. Poachers can read maps too. Show the wider area instead.</p>' : ''}
            <div class="two">${field('place', 'Place', '', { v: story.place, max: 80 })}${field('by', 'Written by', '', { v: story.by, max: 80 })}</div>
            ${picture('cover', c && c.pic, 'Front picture', 'Only use a picture you took or are allowed to share. Without one, a map is shown.')}
            ${c ? field('cover.credit', 'Who took this picture?', '', { v: c.credit }) + field('cover.alt', 'What does it show?', 'For people who cannot see it.', { v: c.alt, max: 250 }) : ''}
            <h2>Stops</h2><ol class="steps">${story.steps.map((x, i) => `<li class="${i === at ? 'on' : ''}"><button type="button" class="h" data-do="pick" data-i="${i}" aria-expanded="${i === at}"><i>${i + 1}</i><span>${esc(x.title || 'New stop')}</span></button>${i !== at ? '' : `<div class="in">
                ${field('s.title', 'Heading', '', { v: x.title, max: 120 })}
                ${field('s.text', 'Words', 'Say what happened here and why.', { v: x.text, long: 'l' })}
                <p class="warn" data-warn ${hasNumber(x.text) && !x.source.trim() ? '' : 'hidden'}>There is a number in your words. Say below where it comes from.</p>
                ${field('s.source', 'Source', 'A link or a name. It shows under the words.', { v: x.source, max: 600 })}
                <label class="f">What should the map show?<select data-k="s.view">${Object.entries(V).map(([k, v]) => `<option value="${k}" ${k === x.view.t ? 'selected' : ''}>${v.name}</option>`).join('')}</select><small>${V[x.view.t].say}</small></label>
                ${when(x.view)}
                <div>${x.pin ? field('s.pin', 'Words on the pin', '', { v: x.pin.name, max: 60 }) + '<div style="display:flex;gap:22px"><button type="button" class="lnk" data-do="pin">Move the pin</button><button type="button" class="lnk bad" data-do="nopin">Remove the pin</button></div>' : `<button type="button" class="b" data-do="pin">${x.wantPin ? 'Now click the map' : 'Put a pin on the map'}</button>`}</div>
                ${picture('step', x.pic, 'Picture', 'You can leave this out.')}
                ${x.pic ? field('s.credit', 'Who took this picture?', '', { v: x.credit }) + field('s.alt', 'What does it show?', 'For people who cannot see it.', { v: x.alt, max: 250 }) : ''}
                <div class="move"><button type="button" class="lnk" data-do="up" ${i ? '' : 'disabled'}>Move up</button><button type="button" class="lnk" data-do="dn" ${i < story.steps.length - 1 ? '' : 'disabled'}>Move down</button><button type="button" class="lnk bad" data-do="rm">Delete stop</button></div></div>`}</li>`).join('')}</ol>
            <button type="button" class="b" data-do="add">Add a stop</button>
            <div style="display:flex;gap:22px;flex-wrap:wrap"><button type="button" class="lnk" data-do="home">All your stories</button><button type="button" class="lnk" data-do="copy">Save a copy to this computer</button></div>`;
        document.querySelectorAll('img[data-pic]').forEach(async i => { const d = await S.getPic(i.dataset.pic); if (S.okPic(d)) i.src = d; });
        if (keep) $(`[data-k="${keep}"]`)?.focus();
    }
    function when(v) {
        const today = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
        const d = (k, n) => `<label class="f">${n}<input type="date" data-k="s.view.${k}" min="2000-02-24" max="${today}" value="${esc(v[k])}"></label>`;
        const y = (k, n) => `<label class="f">${n}<select data-k="s.view.${k}">${Array.from({ length: 10 }, (_, i) => 2016 + i).map(x => `<option ${+v[k] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>`;
        return v.t === 'day' ? d('a', 'Which day?') : v.t === 'days' ? `<div class="two">${d('a', 'Before')}${d('b', 'After')}</div>` : v.t === 'years' ? `<div class="two">${y('a', 'Before')}${y('b', 'After')}</div>` : '';
    }
    app.addEventListener('input', e => {
        const k = e.target.dataset.k, v = e.target.value;
        if (e.target.matches('.find input')) return find(v);
        if (!k || !story) return;
        const x = story.steps[at];
        if (k.startsWith('s.view')) return;             // handled on change
        if (k === 's.pin') { x.pin.name = v; map.a && map.pin(x.pin, story.kind); }
        else if (k.startsWith('s.')) x[k.slice(2)] = v;
        else if (k.startsWith('cover.')) story.cover[k.slice(6)] = v;
        else story[k] = v;
        if (k === 's.title') $('.steps .on .h span').textContent = v || 'New stop';
        if (k === 's.text' || k === 's.source') $('[data-warn]').hidden = !(hasNumber(x.text) && !x.source.trim());
        changed();
    });
    app.addEventListener('change', async e => {
        const t = e.target, k = t.dataset.k;
        if (t.dataset.file) { if (t.files[0]) await addPicture(t.dataset.file, t.files[0]); return; }
        if ('open' in t.dataset) { if (t.files[0]) await openCopy(t.files[0]); return; }
        if (!k || !k.startsWith('s.view')) return;
        const x = story.steps[at];
        if (k === 's.view') {
            const now = new Date(Date.now() - 2 * 864e5);
            const day = (n) => new Date(+now - n * 864e5).toISOString().slice(0, 10);
            x.view = { t: t.value, ...({ day: { a: day(0) }, days: { a: day(365), b: day(0) }, years: { a: '2016', b: '2025' } }[t.value] || {}) };
        } else x.view[k.slice(7)] = t.value;
        changed(); map.a && map.show(x, story.kind, { fly: null }); form();
    });

    /** Shrink it, and drop hidden details such as where the photo was taken. */
    async function addPicture(where, file) {
        let bmp;
        try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return tell('That file is not a picture this browser can open', 'Try a JPG or PNG.'); }
        let data, size = 1600;
        const c = document.createElement('canvas');
        for (let q = .84; ; q -= .08) {
            const f = Math.min(1, size / Math.max(bmp.width, bmp.height));
            c.width = Math.round(bmp.width * f); c.height = Math.round(bmp.height * f);
            const g = c.getContext('2d'); g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
            data = c.toDataURL('image/jpeg', q);
            if (data.length < 850000) break;            // one database record holds 1 MB
            size *= .85; if (q < .6) q = .76;
        }
        const id = S.id();
        await S.putPic(id, data);
        if (where === 'cover') story.cover = { pic: id, credit: '', alt: '' }; else Object.assign(story.steps[at], { pic: id, credit: '', alt: '' });
        changed(); form();
    }

    // ── Finding a place ─────────────────────────────────────────
    let wait, turn = 0;
    function find(v) {
        const ul = $('.find ul'); clearTimeout(wait);
        const mine = ++turn;
        if (v.trim().length < 3) { ul.hidden = true; return; }
        wait = setTimeout(async () => {
            let l = null;
            try { l = await (await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=en&q=' + encodeURIComponent(v.trim()), { signal: AbortSignal.timeout(9000) })).json(); } catch { /* said below */ }
            if (mine !== turn) return;
            ul.hidden = false;
            ul.innerHTML = l && l.length ? l.map(p => `<li><button type="button" data-do="to" data-b="${esc((p.boundingbox || []).join())}">${esc(p.display_name)}</button></li>`).join('') : `<li><p>${l ? 'No place found with that name.' : 'The search did not answer. Try again.'}</p></li>`;
        }, 1000);                                        // the free search allows one question a second
    }

    // ── Publishing ──────────────────────────────────────────────
    const box = html => { const d = $('dialog'); d.innerHTML = html; if (!d.open) d.showModal(); };
    const tell = (h, p) => box(`<h2>${h}</h2><p>${p}</p><div class="acts"><button class="b go" data-do="shut">OK</button></div>`);
    function missing() {
        const m = [];
        if (!story.title.trim()) m.push('Give it a title.');
        if (!story.summary.trim()) m.push('Say what it is about.');
        if (!story.kind) m.push('Pick a carousel.');
        if (!story.steps.length) m.push('Add at least one stop.');
        if (story.cover && !story.cover.credit.trim()) m.push('Say who took the front picture.');
        story.steps.forEach((x, i) => {
            const n = `Stop ${i + 1}: `;
            if (!x.title.trim() || !x.text.trim()) m.push(n + 'add a heading and some words.');
            if (!x.cam) m.push(n + 'open it and move the map to the place.');
            if (x.pic && !x.credit.trim()) m.push(n + 'say who took the picture.');
            if (hasNumber(x.text) && !x.source.trim()) m.push(n + 'say where the number comes from.');
            if (/^day/.test(x.view.t) && ![x.view.a, ...(x.view.t === 'days' ? [x.view.b] : [])].every(StoryMap.isDay)) m.push(n + 'pick the day for the satellite picture.');
        });
        return m;
    }
    function ask() {
        const m = missing();
        if (m.length) return box(`<h2>Almost there</h2><ul>${m.map(x => `<li>${esc(x)}</li>`).join('')}</ul><div class="acts"><button class="b go" data-do="shut">Keep editing</button></div>`);
        if (!editor) return tell('Your story is ready', 'You can only publish from the live site, after signing in. Until then it stays saved here. “Save a copy” gives you a file you can open there.');
        box(`<h2>Publish “${esc(story.title)}”?</h2><p>Anyone will be able to read it. It goes to the front of ${esc(S.KIND[story.kind])}. You can change it or take it down later.</p><div class="acts"><button class="b go" data-do="publish">Publish</button><button class="b" data-do="shut">Not yet</button></div>`);
    }
    async function publish(b) {
        b.disabled = true; b.textContent = 'Publishing…';
        try {
            await flush();
            const out = await S.publish(structuredClone(story), await token());
            story = { ...out, dirty: false }; await S.save(story); note('Published');
            box(`<h2>It’s live</h2><p>Your story is now on the Community page.</p><div class="acts"><a class="b go" href="/storymap/?id=${story.id}">See it</a><button class="b" data-do="shut">Keep editing</button></div>`);
        } catch (e) { console.warn('[create]', e); tell('It did not publish', e.status === 403 ? 'This account is not allowed to publish.' : 'Your story is safe on this device. Check your connection and try again.'); }
    }

    // ── A file you can keep ─────────────────────────────────────
    async function copy() {
        const pics = {};
        for (const p of S.picsOf(story)) pics[p] = await S.getPic(p);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify({ storymap: 1, story, pics })], { type: 'application/json' }));
        a.download = (story.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'story-map') + '.json';
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    async function openCopy(file) {
        try {
            const j = JSON.parse(await file.text()), s = j.story;
            if (j.storymap !== 1 || !S.okId(s.id) || !S.KIND[s.kind] || !Array.isArray(s.steps)) throw Error('not a story');
            const old = await S.draft(s.id);
            if (old) s.id = S.id();                      // never write over what is already here
            for (const [k, v] of Object.entries(j.pics)) if (S.okId(k) && S.okPic(v)) { if (await S.getPic(k)) continue; await S.putPic(k, v); }
            s.dirty = true;
            await S.save(s); await edit(s.id);
        } catch (e) { console.warn('[create]', e); alert('That file is not a saved story map.'); }
    }

    // ── Buttons ─────────────────────────────────────────────────
    let gone;                                            // the stop just deleted, for Undo
    document.addEventListener('click', async e => {
        const b = e.target.closest('[data-do]'); if (!b) return;
        const d = b.dataset, x = story && story.steps[at];
        switch (d.do) {
            case 'in': return signIn();
            case 'out': await lib.signOut(auth); user = null; editor = false; begin(); return;
            case 'new': {
                const s = { id: S.id(), title: '', summary: '', kind: 'FL', place: '', by: localStorage.getItem('ecolens-by') || '', cover: null, steps: [], created: new Date().toISOString(), updated: new Date().toISOString(), published: null, dirty: true };
                await S.save(s); return edit(s.id);
            }
            case 'edit': return edit(d.id).catch(err => { console.warn('[create]', err); alert('That story could not be opened. Check your connection and try again.'); });
            case 'kill': if (confirm('Delete this draft? This cannot be undone.')) { await S.forget(await S.draft(d.id)); home(); } return;
            case 'down': {
                const s = live.find(y => y.id === d.id);
                if (!confirm(`Take down “${s.title}”? People will no longer see it. You keep it here as a draft.`)) return;
                try { if (!await S.draft(s.id)) await S.bring(s); await S.unpublish(s, await token()); await S.save({ ...await S.draft(s.id), published: null, dirty: true }); } catch (err) { console.warn('[create]', err); alert('It could not be taken down. Check your connection and try again.'); }
                return home();
            }
            case 'home': await flush(); return home();
            case 'kind': story.kind = d.id; changed(); if (map.a && x) map.pin(x.pin, story.kind); return form();
            case 'pick': return +d.i === at ? pick(-1) : (pick(+d.i), $('.steps .on').scrollIntoView({ block: 'nearest' }));
            case 'add': { const n = stop(); if (map.a) n.cam = map.cam(); story.steps.push(n); changed(); pick(story.steps.length - 1); $('[data-k="s.title"]').focus(); return; }
            case 'up': case 'dn': { const to = at + (d.do === 'up' ? -1 : 1); story.steps.splice(to, 0, story.steps.splice(at, 1)[0]); at = to; changed(); form(); hint(); return; }
            case 'rm': gone = [at, story.steps.splice(at, 1)[0]]; changed(); pick(-1); $('.steps').insertAdjacentHTML('afterend', '<p class="warn">Stop deleted. <button type="button" class="lnk" data-do="undo">Bring it back</button></p>'); return;
            case 'undo': story.steps.splice(gone[0], 0, gone[1]); changed(); return pick(gone[0]);
            case 'pin': x.wantPin = true; form(); return hint();
            case 'nopin': x.pin = null; changed(); map.pin(null); return form();
            case 'nopic': if (d.k === 'cover') story.cover = null; else Object.assign(x, { pic: null, credit: '', alt: '' }); changed(); return form();
            case 'to': { const [s, n, w, ea] = d.b.split(',').map(Number); $('.find ul').hidden = true; map.a.fitBounds([[w, s], [ea, n]], { padding: 30, maxZoom: 14, duration: 1200 }); return; }
            case 'see': if (story.by) localStorage.setItem('ecolens-by', story.by); await flush(); location.href = '/storymap/?draft=' + story.id; return;
            case 'ask': return ask();
            case 'publish': return publish(b);
            case 'copy': return copy();
            case 'shut': return $('dialog').close();
        }
    });

    // ── Start ───────────────────────────────────────────────────
    function begin() {
        who.innerHTML = editor ? `${esc(user.email)}<button class="lnk" data-do="out">Sign out</button>` : S.local ? 'Trying it out on this computer' : '';
        if (!S.local && !editor) return gate();
        const id = new URLSearchParams(location.search).get('id');
        return S.okId(id) ? edit(id) : home();
    }
    if (!S.local) try { await startAuth(); } catch (e) { console.warn('[create]', e); return gate('fail'); }
    begin();
})();
