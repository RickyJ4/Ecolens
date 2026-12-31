/* Reads one story map: ?id=… published, or ?draft=… from this browser. */
(async () => {
    'use strict';
    const q = new URLSearchParams(location.search), isDraft = q.has('draft'), id = q.get('draft') || q.get('id');
    const page = document.querySelector('#page');
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const link = s => /^https?:\/\/\S+$/.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener">${esc(s.replace(/^https?:\/\/(www\.)?/, '').slice(0, 80))}</a>` : esc(s).replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
    let s;
    try { s = isDraft ? await Stories.draft(id) : await Stories.one(id); } catch (e) { console.warn(e); page.innerHTML = '<p class="wait">The story could not load. Check your connection and try again.</p>'; return; }
    if (!s) { page.innerHTML = '<p class="wait">This story is not here. It may have been taken down. <a href="/#/community">See all story maps</a></p>'; return; }
    const pic = p => isDraft ? Stories.getPic(p) : Stories.cloudPic(s.id, p);
    document.title = s.title || 'Story map';
    document.querySelector('#name').textContent = s.title || '';
    if (isDraft) { const b = document.querySelector('#back'); b.href = '/create/?id=' + encodeURIComponent(id); b.textContent = '← Back to editing'; }
    const steps = s.steps.filter(x => x.cam);
    const day = new Date(s.published || s.updated).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const sources = [...new Set(steps.map(x => (x.source || '').trim()).filter(Boolean))];
    page.className = s.kind;
    page.innerHTML = `${isDraft ? '<p class="note">Preview. Only you can see this.</p>' : ''}
        <section class="open${s.cover ? '' : ' plain'}">${s.cover ? `<img data-p="${esc(s.cover.pic)}" alt="${esc(s.cover.alt)}">` : ''}<div>
            <p class="kind">${esc(Stories.KIND[s.kind])}${s.place ? ' in ' + esc(s.place) : ''}</p><h1>${esc(s.title || 'No title yet')}</h1><p class="sum">${esc(s.summary)}</p>
            <p class="small">${s.by ? 'By ' + esc(s.by) + '. ' : ''}${isDraft ? 'Not published yet' : day}${s.cover && s.cover.credit ? '. Picture: ' + esc(s.cover.credit) : ''}</p></div></section>
        <section class="walk"><div id="map"></div><div class="stops">${steps.map(x => `<article class="stop"><h2>${esc(x.title)}</h2><p class="t">${esc(x.text)}</p>
            ${x.pic ? `<figure><img data-p="${esc(x.pic)}" alt="${esc(x.alt)}"><figcaption class="small">${x.credit ? 'Picture: ' + esc(x.credit) : ''}</figcaption></figure>` : ''}
            ${x.source ? `<p class="small">Source: ${link(x.source.trim())}</p>` : ''}</article>`).join('') || '<p class="wait">No stops yet.</p>'}</div></section>
        <footer class="end">${sources.length ? `<h2>Where this comes from</h2><ul>${sources.map(x => `<li>${link(x)}</li>`).join('')}</ul>` : ''}<a class="btn" href="/#/community">See all story maps</a></footer>`;
    page.querySelectorAll('img[data-p]').forEach(async i => { const d = await pic(i.dataset.p); if (Stories.okPic(d)) i.src = d; else i.remove(); });
    if (!steps.length) return;
    const map = new StoryMap(document.querySelector('#map'), { cam: steps[0].cam });
    const stops = [...page.querySelectorAll('.stop')];
    let now = -1;
    // The stop crossing the reading line drives the map.
    function look() {
        const line = innerWidth > 800 ? innerHeight * .55 : innerHeight * .72;
        let n = 0;
        stops.forEach((x, i) => { if (x.getBoundingClientRect().top < line) n = i; });
        if (n === now) return;
        const first = now < 0;
        now = n;
        stops.forEach((x, i) => x.classList.toggle('on', i === n));
        map.show(steps[n], s.kind, { fly: !first });
    }
    addEventListener('scroll', look, { passive: true });
    addEventListener('resize', look);
    look();
})();
