const fb = window.__mxfb || (window.__mxfb = { queue: [], waiting: null, current: null, enabled: undefined, asked: false });

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// one request: queued, handed to the next wait, answered by JS_Feedback_Result
fb.ask = fb.ask || function (payload) {
  return new Promise((resolve) => {
    const req = { payload, done: null };
    const timer = setTimeout(() => { if (fb.current === req) fb.current = null; resolve('{"error":"The app did not answer. Try again."}'); }, 45000);
    req.done = (r) => { clearTimeout(timer); resolve(r); };
    fb.queue.push(req);
    if (fb.waiting) { const w = fb.waiting; fb.waiting = null; w(); }
  });
};

fb.install = fb.install || function () {
  if (fb.root) return;
  const host = document.createElement('div');
  host.id = 'mxfb-host';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000';
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  fb.root = root;
  root.innerHTML = `<style>
    :host{all:initial}
    *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
    .fab{pointer-events:auto;position:fixed;right:14px;bottom:calc(84px + env(safe-area-inset-bottom));width:46px;height:46px;border-radius:23px;border:0;background:#1f2937;color:#fff;font-size:20px;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}
    .fab .n{position:absolute;top:-3px;right:-3px;min-width:18px;height:18px;border-radius:9px;background:#dc2626;font-size:11px;line-height:18px;padding:0 4px}
    .scrim{pointer-events:auto;position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:flex-end;justify-content:center}
    .sheet{width:100%;max-width:520px;max-height:85vh;overflow:auto;background:#fff;color:#111;border-radius:16px 16px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));font-size:15px}
    .sheet h3{margin:0 0 10px;font-size:17px}
    .row{display:flex;gap:8px;margin:10px 0}
    .btn{border:1px solid #d1d5db;background:#fff;border-radius:10px;padding:11px 14px;font-size:15px;cursor:pointer;color:#111}
    .btn.primary{background:#1f2937;color:#fff;border-color:#1f2937}
    .btn.wide{display:block;width:100%;text-align:left;margin:6px 0}
    .seg{flex:1}.seg.on{background:#1f2937;color:#fff;border-color:#1f2937}
    textarea{width:100%;min-height:96px;border:1px solid #d1d5db;border-radius:10px;padding:10px;font-size:16px;resize:vertical}
    .faint{color:#6b7280;font-size:13px}
    .where{background:#f3f4f6;border-radius:8px;padding:8px;font-size:13px;color:#374151;word-break:break-word}
    .banner{pointer-events:auto;position:fixed;left:10px;right:10px;top:calc(10px + env(safe-area-inset-top));background:#1f2937;color:#fff;border-radius:12px;padding:10px 12px;display:flex;align-items:center;gap:10px;font-size:14px;box-shadow:0 4px 14px rgba(0,0,0,.3)}
    .banner span{flex:1}.banner .btn{padding:6px 10px;font-size:13px}
    .hl{position:fixed;border:2px solid #dc2626;background:rgba(220,38,38,.08);border-radius:4px;pointer-events:none;transition:all .08s}
    .toast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(140px + env(safe-area-inset-bottom));background:#111;color:#fff;border-radius:10px;padding:10px 14px;font-size:14px;max-width:90vw}
    .item{border-top:1px solid #e5e7eb;padding:10px 0}
    .chip{display:inline-block;border-radius:9px;padding:1px 8px;font-size:12px;background:#e5e7eb;margin-right:6px}
    .chip.needs-info{background:#fde68a}.chip.done{background:#bbf7d0}.chip.in-progress{background:#bfdbfe}.chip.wontfix{background:#e5e7eb}
    .msg{font-size:13px;margin:4px 0 0 0;padding-left:8px;border-left:3px solid #d1d5db}.msg.agent{border-color:#2563eb}
  </style><button class="fab" title="Feedback">⚑</button><div class="layer"></div>`;
  const layer = root.querySelector('.layer');
  const fab = root.querySelector('.fab');
  fab.hidden = true;
  fb.fab = fab;

  const toast = (t) => { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; root.appendChild(d); setTimeout(() => d.remove(), 3500); };
  const close = () => { layer.innerHTML = ''; fab.hidden = false; };
  const sheet = (html) => {
    layer.innerHTML = `<div class="scrim"><div class="sheet">${html}</div></div>`;
    const s = layer.querySelector('.scrim');
    s.addEventListener('click', (e) => { if (e.target === s) close(); });
    return s;
  };

  // what the tester tapped: the mx-name-* chain, innermost first
  const describe = (el) => {
    const names = [];
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      for (const c of n.classList || []) if (c.startsWith('mx-name-')) names.push(c.slice(8));
    }
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    return { names, text };
  };

  const pick = () => {
    fab.hidden = true;
    layer.innerHTML = `<div class="banner"><span>Tap the thing you mean</span><button class="btn" data-a="page">Whole page</button><button class="btn" data-a="x">Cancel</button></div><div class="hl" hidden></div>`;
    const hl = layer.querySelector('.hl');
    const show = (el) => { const r = el.getBoundingClientRect(); Object.assign(hl.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); hl.hidden = false; };
    const target = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); return el && el.id !== 'mxfb-host' ? el : null; };
    const move = (e) => { const el = target(e); if (el) show(el); };
    const stop = (e) => { if (e.composedPath && e.composedPath().includes(fb.root.host)) return false; e.preventDefault(); e.stopPropagation(); return true; };
    const down = (e) => { if (stop(e)) move(e); };
    const click = (e) => {
      if (!stop(e)) return;
      const el = target(e);
      done();
      if (el) { show(el); form(describe(el), el); }
    };
    const done = () => { document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerdown', down, true); document.removeEventListener('click', click, true); };
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('click', click, true);
    layer.querySelector('[data-a=page]').onclick = () => { done(); form({ names: [], text: '' }, null); };
    layer.querySelector('[data-a=x]').onclick = () => { done(); close(); };
  };

  // html2canvas 1.4.1 (MIT) is served by the app at js/html2canvas.min.js and loaded only when a sheet opens
  fb.loadShooter = fb.loadShooter || function () {
    if (typeof window.html2canvas === 'function') return Promise.resolve(true);
    if (!fb.shooterP) fb.shooterP = new Promise((resolve) => {
      const sc = document.createElement('script');
      sc.src = new URL('js/html2canvas.min.js', document.baseURI).href;
      sc.onload = () => resolve(typeof window.html2canvas === 'function');
      sc.onerror = () => { fb.shooterP = null; resolve(false); };
      document.head.appendChild(sc);
    });
    return fb.shooterP;
  };

  // html2canvas 1.4 draws text through the canvas `font` shorthand, which rejects a family name
  // with a '$' in it (Atlas_Core$Atlas: every icon in the app), so icons came out as boxes; and
  // it cannot parse color-mix()/color()/oklch(), which it paints black. Both are fixed here:
  // the icon faces are registered again under plain names, and odd colours are resolved to rgba.
  const oddFaces = () => {
    if (fb.faces) return fb.faces;
    const faces = [];
    for (const sh of document.styleSheets) {
      let rules; try { rules = sh.cssRules; } catch (x) { continue; }
      for (const r of rules || []) {
        if (r.type !== 5) continue; // @font-face
        const raw = r.style.getPropertyValue('font-family'), fam = raw.replace(/["']/g, '').trim();
        if (!/[^\w -]/.test(fam)) continue;
        const safe = 'mxfb_' + fam.replace(/[^\w-]/g, '_'), base = sh.href || document.baseURI;
        faces.push({ fam, safe, css: r.cssText.replace(raw, `"${safe}"`).replace(/url\((["']?)([^"')]+)\1\)/g, (m, q, u) => `url("${new URL(u, base).href}")`) });
      }
    }
    // canvas text resolves fonts in the document that owns the canvas (this one), not the clone
    if (faces.length) { const st = document.createElement('style'); st.textContent = faces.map((f) => f.css).join('\n'); document.head.appendChild(st); }
    return (fb.faces = faces);
  };
  const COLORS = ['color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'outline-color', 'text-decoration-color', 'caret-color', 'column-rule-color', '-webkit-text-fill-color', '-webkit-text-stroke-color', 'fill', 'stroke'];
  // values that hold colours among other words: each colour in them is resolved on its own
  const MIXED = ['background-image', 'box-shadow', 'text-shadow'];
  const ODD = /color-mix\((?:[^()]|\([^()]*\))*\)|(?:color|oklch|oklab|lab|lch)\([^()]*\)/g;
  const shoot = async (el) => {
    if (!await fb.loadShooter()) return null;
    // measured first: html2canvas moves the page about while it renders
    const r = el && el.getBoundingClientRect(), vw = window.innerWidth;
    try {
      const faces = oddFaces();
      await Promise.all(faces.map((f) => document.fonts.load(`16px "${f.safe}"`).catch(() => null)));
      const px = document.createElement('canvas'); px.width = px.height = 1;
      const pg = px.getContext('2d', { willReadFrequently: true });
      const plain = (v) => /^(rgba?\(|#|transparent$|currentcolor$|none$)/i.test(v);
      const rgb = (v) => {
        pg.clearRect(0, 0, 1, 1); pg.fillStyle = '#000'; pg.fillStyle = v; pg.fillRect(0, 0, 1, 1);
        const d = pg.getImageData(0, 0, 1, 1).data;
        return `rgba(${d[0]},${d[1]},${d[2]},${(d[3] / 255).toFixed(3)})`;
      };
      const onclone = (doc) => {
        const win = doc.defaultView;
        if (faces.length) {
          const st = doc.createElement('style');
          st.textContent = faces.map((f, i) => `.mxfb-ff${i},.mxfb-ff${i}-before::before,.mxfb-ff${i}-after::after{font-family:"${f.safe}"!important}`).join('\n');
          doc.head.appendChild(st);
        }
        const pseudo = [];
        for (const e of [doc.documentElement, doc.body, ...doc.body.querySelectorAll('*')]) {
          const cs = win.getComputedStyle(e);
          // icon glyphs sit in ::before, which an inline style cannot reach: tag the element instead
          if (faces.length) for (const [pe, ps] of [['', cs], ['-before', win.getComputedStyle(e, '::before')], ['-after', win.getComputedStyle(e, '::after')]]) {
            const i = faces.findIndex((f) => f.fam === ps.fontFamily.split(',')[0].replace(/["']/g, '').trim());
            if (i >= 0) e.classList.add(`mxfb-ff${i}${pe}`);
          }
          for (const p of COLORS) { const v = cs.getPropertyValue(p); if (v && !plain(v)) e.style.setProperty(p, rgb(v)); }
          for (const p of MIXED) { const v = cs.getPropertyValue(p); if (v && v !== 'none' && /color-mix|color\(|okl|lab\(|lch\(/.test(v)) e.style.setProperty(p, v.replace(ODD, (m) => rgb(m))); }
          // ::before/::after are painted too, and no inline style reaches them: a rule per element does
          for (const pe of ['::before', '::after']) {
            const ps = win.getComputedStyle(e, pe);
            if (!ps.content || ps.content === 'none' || ps.content === 'normal') continue;
            const decl = [];
            for (const p of COLORS) { const v = ps.getPropertyValue(p); if (v && !plain(v)) decl.push(`${p}:${rgb(v)}!important`); }
            for (const p of MIXED) { const v = ps.getPropertyValue(p); if (v && v !== 'none' && /color-mix|color\(|okl|lab\(|lch\(/.test(v)) decl.push(`${p}:${v.replace(ODD, (m) => rgb(m))}!important`); }
            if (!decl.length) continue;
            const k = `mxfb-pc${pseudo.length}`;
            e.classList.add(k); pseudo.push(`.${k}${pe}{${decl.join(';')}}`);
          }
        }
        if (pseudo.length) { const st = doc.createElement('style'); st.textContent = pseudo.join('\n'); doc.head.appendChild(st); }
      };
      const c = await window.html2canvas(document.body, { scale: Math.min(2, window.devicePixelRatio || 1), useCORS: true, logging: false,
        x: window.scrollX, y: window.scrollY, width: window.innerWidth, height: window.innerHeight,
        ignoreElements: (n) => n.id === 'mxfb-host', onclone });
      if (r) {
        // html2canvas leaves its scale-and-scroll transform on the context: draw in plain pixels
        const k = c.width / vw, g = c.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0);
        g.strokeStyle = '#dc2626'; g.lineWidth = 3 * k; g.strokeRect(r.left * k, r.top * k, r.width * k, r.height * k);
      }
      return c.toDataURL('image/jpeg', 0.75);
    } catch (e) { return null; }
  };

  // Where the tester was, so the IDE can put a real browser on the same spot for its before and
  // after pictures: which tabs were open, how far each scroll area was scrolled, and where the
  // flagged widget sat on screen.
  const spot = (el) => {
    const path = (e) => {
      const parts = [];
      for (let n = e; n && n !== document.body && n.parentElement; n = n.parentElement) {
        const nm = [...n.classList].find((c) => c.startsWith('mx-name-'));
        if (nm) { parts.unshift('.' + CSS.escape(nm)); break; }
        parts.unshift(`${n.tagName.toLowerCase()}:nth-child(${[...n.parentElement.children].indexOf(n) + 1})`);
      }
      return (parts[0] && parts[0][0] === '.' ? '' : 'body > ') + parts.join(' > ');
    };
    const scroll = [];
    if (window.scrollY > 0) scroll.push({ sel: '', top: Math.round(window.scrollY) });
    for (const e of document.body.querySelectorAll('*')) {
      if (e.scrollTop > 0 && e.id !== 'mxfb-host' && scroll.length < 12) scroll.push({ sel: path(e), top: Math.round(e.scrollTop) });
    }
    const tabs = [...document.querySelectorAll('.mx-tabcontainer-tabs > li.active')].map((li) => [...li.classList].find((c) => c.startsWith('mx-name-'))).filter(Boolean).map((c) => c.slice(8));
    const b = el && el.getBoundingClientRect();
    return { scroll, tabs, rect: b ? { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) } : null };
  };

  const form = (what, el) => {
    let kind = 'bug';
    const where = what.names.length ? what.names.slice(0, 3).join(' ‹ ') + (what.text ? ` — “${what.text.slice(0, 60)}”` : '') : 'The whole page';
    fb.loadShooter();
    const s = sheet(`<h3>Feedback</h3>
      <div class="where">${esc(where)}</div>
      <div class="row">${['bug', 'change', 'question'].map((k) => `<button class="btn seg${k === kind ? ' on' : ''}" data-k="${k}">${k === 'bug' ? 'Bug' : k === 'change' ? 'Change' : 'Question'}</button>`).join('')}</div>
      <textarea placeholder="What's wrong, or what should it do?"></textarea>
      <label class="faint"><input type="checkbox" checked> Include a screenshot of this screen</label>
      <div class="row"><button class="btn" data-a="x">Cancel</button><button class="btn primary" data-a="send" style="flex:1">Send</button></div>`);
    s.querySelectorAll('.seg').forEach((b) => b.onclick = () => { kind = b.dataset.k; s.querySelectorAll('.seg').forEach((x) => x.classList.toggle('on', x === b)); });
    s.querySelector('[data-a=x]').onclick = close;
    const ta = s.querySelector('textarea');
    setTimeout(() => ta.focus(), 50);
    s.querySelector('[data-a=send]').onclick = async (e) => {
      const note = ta.value.trim();
      if (!note) { ta.focus(); return; }
      e.target.disabled = true; e.target.textContent = 'Sending…';
      const box = s.querySelector('input[type=checkbox]');
      let shot = null;
      const view = spot(el);
      if (box && box.checked) { layer.style.visibility = 'hidden'; shot = await shoot(el); layer.style.visibility = ''; }
      let roles = '';
      try { roles = window.mx.session.getUserRoleNames().join(', '); } catch (x) { }
      const body = { kind, note, names: what.names, text: what.text, href: location.href, title: document.title,
        roles, screen: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio || 1}`, view, screenshot: shot };
      const r = await fb.ask('submit:' + JSON.stringify(body));
      close();
      let j = {}; try { j = JSON.parse(r); } catch (x) { }
      toast(j.id ? `Sent — ${j.id}. Thanks!` : j.queued ? 'Saved. It goes to the agent when the Mac is reachable.' : (j.error || 'Could not send it.'));
    };
  };

  const label = { 'open': 'Waiting', 'in-progress': 'Being worked on', 'needs-info': 'Agent has a question', 'done': 'Done', 'wontfix': 'Not doing' };
  const mine = async () => {
    sheet('<h3>My feedback</h3><div class="faint">Loading…</div>');
    const r = await fb.ask('mine:');
    let j = {}; try { j = JSON.parse(r); } catch (x) { j = { error: r }; }
    const flags = (j.flags || []).filter((f) => !f.gone);
    const items = flags.map((f) => `<div class="item">
      <div><span class="chip ${esc(f.status)}">${esc(label[f.status] || f.status)}</span><span class="faint">${esc(f.kind)} · ${esc(f.id)}</span></div>
      <div style="margin-top:4px">${esc(f.note)}</div>
      ${f.resolution ? `<div class="msg agent">${esc(f.resolution)}</div>` : ''}
      ${(f.thread || []).map((m) => `<div class="msg ${m.by === 'agent' ? 'agent' : ''}">${esc(m.by === 'agent' ? 'Agent: ' : 'You: ')}${esc(m.text)}</div>`).join('')}
      ${f.status === 'needs-info' ? `<div class="row"><input data-id="${esc(f.id)}" placeholder="Your answer" style="flex:1;border:1px solid #d1d5db;border-radius:10px;padding:10px;font-size:16px"><button class="btn primary" data-reply="${esc(f.id)}">Send</button></div>` : ''}
    </div>`).join('');
    const s = sheet(`<h3>My feedback</h3>
      ${j.error ? `<div class="faint">${esc(j.error)}</div>` : ''}
      ${j.unsent ? `<div class="faint">${j.unsent} not sent yet — they go when the Mac is reachable.</div>` : ''}
      ${items || (j.error ? '' : '<div class="faint">Nothing yet. Tap ⚑ and “Flag something” to send some.</div>')}
      <div class="row"><button class="btn" data-a="x" style="flex:1">Close</button></div>`);
    s.querySelector('[data-a=x]').onclick = close;
    const waiting = flags.filter((f) => f.status === 'needs-info').length;
    fb.badge(waiting);
    s.querySelectorAll('[data-reply]').forEach((b) => b.onclick = async () => {
      const id = b.dataset.reply, inp = s.querySelector(`input[data-id="${id}"]`), text = inp.value.trim();
      if (!text) { inp.focus(); return; }
      b.disabled = true;
      const a = await fb.ask(`reply:${id}:` + JSON.stringify({ text }));
      let k = {}; try { k = JSON.parse(a); } catch (x) { }
      if (k.error) { toast(k.error); b.disabled = false; return; }
      toast('Sent. The agent will pick it up.');
      mine();
    });
  };

  fb.badge = (n) => { fab.innerHTML = '⚑' + (n ? `<span class="n">${n}</span>` : ''); };
  fab.onclick = () => {
    fab.hidden = true;
    const s = sheet(`<h3>Feedback</h3>
      <button class="btn wide" data-a="pick">⚑ Flag something on this page</button>
      <button class="btn wide" data-a="page">▭ Flag the whole page</button>
      <button class="btn wide" data-a="mine">☰ My feedback</button>
      <div class="row"><button class="btn" data-a="x" style="flex:1">Close</button></div>`);
    s.querySelector('[data-a=pick]').onclick = pick;
    s.querySelector('[data-a=page]').onclick = () => form({ names: [], text: '' }, null);
    s.querySelector('[data-a=mine]').onclick = mine;
    s.querySelector('[data-a=x]').onclick = close;
  };
};

if (fb.enabled === false) return Promise.resolve('');
if (fb.current || fb.waiting) return Promise.resolve('');
if (fb.enabled === undefined) {
  if (fb.asked) return Promise.resolve('');
  fb.asked = true;
  return new Promise((resolve) => {
    fb.current = { payload: 'enabled:', done: (r) => {
      fb.enabled = r === 'on';
      if (fb.enabled) { fb.install(); fb.fab.hidden = false; }
    } };
    const probe = fb.current;
    setTimeout(() => { if (fb.current === probe) { fb.current = null; fb.asked = false; } }, 30000);
    resolve('enabled:');
  });
}
if (!document.getElementById('mxfb-host')) { fb.root = null; fb.install(); fb.fab.hidden = false; }
const next = () => { const req = fb.queue.shift(); fb.current = req; return req.payload; };
if (fb.queue.length) return Promise.resolve(next());
return new Promise((resolve) => {
  const t = setTimeout(() => { if (fb.waiting === wake) fb.waiting = null; resolve(''); }, 8000);
  const wake = () => { clearTimeout(t); resolve(fb.queue.length ? next() : ''); };
  fb.waiting = wake;
});
