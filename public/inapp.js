// Flag from the running app. Loaded into the app's own page by the IDE's bookmarklet:
// hover outlines the widget under the pointer, a click picks it (the app does not see the click),
// and a small form sends the note to the IDE as a flag on that widget. Esc cancels.
(() => {
  if (window.__mxideFlag) return window.__mxideFlag.start();
  const SRC = new URL(document.currentScript?.src || 'http://localhost:4317/inapp.js');
  const IDE = SRC.origin;
  // the IDE's feedback token, when the project has one: the bookmarklet carries it
  const TOKEN = SRC.searchParams.get('t') || '';
  const css = `
    .mxide-hl { outline: 2px solid #d92d20 !important; outline-offset: 1px !important; cursor: crosshair !important; }
    .mxide-bar, .mxide-box { position: fixed; z-index: 2147483647; font: 13px/1.4 system-ui, sans-serif; color: #1d2939; }
    .mxide-bar { top: 8px; left: 50%; transform: translateX(-50%); background: #1d2939; color: #fff; padding: 6px 12px; border-radius: 6px; box-shadow: 0 4px 14px rgba(0,0,0,.3); }
    .mxide-box { right: 16px; bottom: 16px; width: 340px; background: #fff; border: 1px solid #d0d5dd; border-radius: 8px; padding: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.25); }
    .mxide-box b { display: block; margin-bottom: 2px; }
    .mxide-box .m { color: #667085; font-size: 12px; margin-bottom: 8px; word-break: break-word; }
    .mxide-box textarea { width: 100%; box-sizing: border-box; height: 90px; font: inherit; border: 1px solid #d0d5dd; border-radius: 4px; padding: 6px; }
    .mxide-box .r { display: flex; gap: 6px; margin-top: 8px; align-items: center; }
    .mxide-box button, .mxide-box select { font: inherit; padding: 4px 10px; border-radius: 4px; border: 1px solid #d0d5dd; background: #fff; cursor: pointer; }
    .mxide-box button.p { background: #1570ef; border-color: #1570ef; color: #fff; margin-left: auto; }`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  let bar = null, box = null, hl = null, on = false;
  const named = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) if ([...e.classList].some((c) => c.startsWith('mx-name-'))) return e; return null; };
  const chainOf = (el) => {
    const out = [];
    for (let e = el; e && e !== document.body; e = e.parentElement) for (const c of e.classList) if (c.startsWith('mx-name-')) out.push(c.slice(8));
    return out;
  };
  const setHl = (el) => { hl?.classList.remove('mxide-hl'); hl = el; hl?.classList.add('mxide-hl'); };
  const post = (p, body) => fetch(IDE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(TOKEN ? { 'x-ide-token': TOKEN } : {}) }, body: JSON.stringify(body) }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; });

  function stop() {
    on = false;
    setHl(null);
    bar?.remove(); bar = null;
    document.removeEventListener('mouseover', over, true);
    document.removeEventListener('click', click, true);
  }
  function close() { stop(); box?.remove(); box = null; }
  function over(e) { setHl(named(e.target)); }
  function click(e) {
    const el = named(e.target);
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    const names = chainOf(el);
    const text = (el.innerText || '').trim().split('\n')[0].slice(0, 120);
    stop();
    el.classList.add('mxide-hl');
    form(el, names, text);
  }
  async function form(el, names, text) {
    box?.remove();
    box = document.createElement('div');
    box.className = 'mxide-box';
    box.innerHTML = `<b>Flag <code>${names[0]}</code></b><div class="m">Finding it in the model…</div>
      <textarea placeholder="What should change, or what is wrong?"></textarea>
      <div class="r"><select><option value="change">Change</option><option value="bug">Bug</option><option value="question">Question</option></select>
      <button data-a="x">Cancel</button><button class="p" data-a="s">Send to the IDE</button></div>`;
    document.body.appendChild(box);
    const ta = box.querySelector('textarea');
    ta.focus();
    const m = box.querySelector('.m');
    try {
      const r = await post('/api/inapp/resolve', { names, path: location.pathname });
      m.textContent = r.doc ? `${r.element ? `${r.element.label} '${r.element.name}' on ` : ''}${r.doc.type} ${r.doc.qn}${r.page ? `, shown in ${r.page}` : ''}${r.ambiguous ? ` (also in ${r.ambiguous.slice(1).join(', ')})` : ''}` : 'No page in the model has this widget; the flag cannot be placed.';
    } catch (err) { m.textContent = `The IDE did not answer (${err.message}). Is it running at ${IDE}?`; }
    box.querySelector('[data-a=x]').onclick = () => { el.classList.remove('mxide-hl'); close(); };
    box.querySelector('[data-a=s]').onclick = async () => {
      if (!ta.value.trim()) return ta.focus();
      try {
        const f = await post('/api/inapp/flag', { names, path: location.pathname, href: location.href, text, note: ta.value, kind: box.querySelector('select').value });
        el.classList.remove('mxide-hl');
        box.innerHTML = `<b>Flagged</b><div class="m">${f.id} is in the IDE's Flags tab.</div>`;
        setTimeout(close, 2500);
      } catch (err) { m.textContent = `Not sent: ${err.message}`; }
    };
  }
  function start() {
    if (on) return close();
    close();
    on = true;
    bar = document.createElement('div');
    bar.className = 'mxide-bar';
    bar.textContent = 'Click the part of the page to flag. Esc cancels.';
    document.body.appendChild(bar);
    document.addEventListener('mouseover', over, true);
    document.addEventListener('click', click, true);
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (on || box)) { document.querySelector('.mxide-hl')?.classList.remove('mxide-hl'); close(); } }, true);
  window.__mxideFlag = { start };
  start();
})();
