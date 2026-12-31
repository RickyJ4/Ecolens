/* Story maps: where they are kept.
   Drafts live in this browser (IndexedDB). Published ones live in Firestore,
   where anyone can read them and only approved accounts can write
   (see story_maps and editors in firestore.rules). */
window.Stories = (() => {
    'use strict';
    const KIND = { FL: 'Floods', WF: 'Fires', TC: 'Storms', DR: 'Drought', EQ: 'Earthquakes', VO: 'Volcanoes', WL: 'Wildlife', OT: 'Other stories' };
    const CLOUD = 'https://firestore.googleapis.com/v1/projects/ecolens-ad854/databases/(default)/documents/';
    const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
    const id = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
    const okId = s => /^[a-z0-9]{6,20}$/.test(s || '');
    const okPic = s => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s || '');

    // ── This browser ────────────────────────────────────────────
    let open;
    const db = () => open ||= new Promise((ok, no) => {
        const r = indexedDB.open('ecolens-stories', 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('stories', { keyPath: 'id' }); r.result.createObjectStore('pics'); };
        r.onsuccess = () => ok(r.result);
        r.onerror = () => { open = null; no(r.error); };
    });
    const run = async (store, mode, f) => {
        const t = (await db()).transaction(store, mode);
        const q = f(t.objectStore(store));
        return new Promise((ok, no) => { t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error || q.error); });
    };
    const drafts = () => run('stories', 'readonly', s => s.getAll());
    const draft = i => run('stories', 'readonly', s => s.get(i));
    const save = s => run('stories', 'readwrite', o => o.put(s));
    const getPic = i => run('pics', 'readonly', s => s.get(i));
    const putPic = (i, d) => run('pics', 'readwrite', s => s.put(d, i));
    const picsOf = s => [...new Set([s.cover && s.cover.pic, ...s.steps.map(x => x.pic)].filter(Boolean))];
    async function forget(s) {
        for (const p of picsOf(s)) await run('pics', 'readwrite', o => o.delete(p));
        await run('stories', 'readwrite', o => o.delete(s.id));
    }

    // ── The cloud ───────────────────────────────────────────────
    async function call(path, o = {}, token) {
        const r = await fetch(CLOUD + path, { ...o, signal: AbortSignal.timeout(25000), headers: { ...(o.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) } });
        if (r.status === 404) return null;
        if (!r.ok) throw Object.assign(Error('cloud ' + r.status), { status: r.status });
        return r.json();
    }
    function read(d) {
        try {
            const s = JSON.parse(d.fields.json.stringValue);
            s.id = d.name.split('/').pop();
            return okId(s.id) && KIND[s.kind] && Array.isArray(s.steps) ? s : null;
        } catch { return null; }
    }
    async function published() {
        const out = [];
        let page = '';
        do {
            const j = await call('story_maps?pageSize=100' + (page ? '&pageToken=' + encodeURIComponent(page) : ''));
            out.push(...((j && j.documents) || []).map(read).filter(Boolean));
            page = (j && j.nextPageToken) || '';
        } while (page);
        return out;
    }
    async function one(i) { const d = okId(i) && await call('story_maps/' + i); return d ? read(d) : null; }
    const seen = new Map();
    async function cloudPic(story, pic) {
        if (!okId(story) || !okId(pic)) return '';
        const k = story + '/' + pic;
        if (!seen.has(k)) seen.set(k, call(`story_maps/${story}/pics/${pic}`).then(d => { const s = d && d.fields.data.stringValue; return okPic(s) ? s : ''; }).catch(() => { seen.delete(k); return ''; }));
        return seen.get(k);
    }
    const put = (path, fields, token) => call(path, { method: 'PATCH', body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { stringValue: v }])) }) }, token);
    /** Pictures go first, so a story is never public with a hole in it. */
    async function publish(s, token) {
        const before = await one(s.id);
        const now = new Date().toISOString();
        const out = { ...s, published: (before && before.published) || now, updated: now };
        delete out.dirty;
        const had = new Set(before ? picsOf(before) : []);
        for (const p of picsOf(s)) {
            if (had.has(p)) continue;
            const data = await getPic(p);
            if (!data) throw Error('missing picture');
            await put(`story_maps/${s.id}/pics/${p}`, { data }, token);
        }
        await put('story_maps/' + s.id, { published: out.published, json: JSON.stringify(out) }, token);
        for (const p of had) if (!picsOf(s).includes(p)) await call(`story_maps/${s.id}/pics/${p}`, { method: 'DELETE' }, token).catch(() => {});
        return out;
    }
    async function unpublish(s, token) {
        const was = await one(s.id);
        await call('story_maps/' + s.id, { method: 'DELETE' }, token);
        for (const p of was ? picsOf(was) : []) await call(`story_maps/${s.id}/pics/${p}`, { method: 'DELETE' }, token).catch(() => {});
    }
    /** Copy a published story into this browser so it can be changed here. */
    async function bring(s) {
        for (const p of picsOf(s)) if (!await getPic(p)) { const d = await cloudPic(s.id, p); if (!d) throw Error('missing picture'); await putPic(p, d); }
        await save(s);
    }
    const isEditor = async (uid, token) => { try { return !!await call('editors/' + encodeURIComponent(uid), {}, token); } catch (e) { if (e.status === 403) return false; throw e; } };

    return { KIND, local, id, okId, okPic, drafts, draft, save, getPic, putPic, picsOf, forget, published, one, cloudPic, publish, unpublish, bring, isEditor };
})();
