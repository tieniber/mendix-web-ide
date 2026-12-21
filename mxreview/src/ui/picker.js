// MxReview's version picker: choose the app, then two versions of it (a branch, tag or commit, or
// the uncommitted changes on disk), see what the comparison holds, and open the review.
// Served by src/server.mjs, which it asks under pick/… relative to its own address.
import { esc, plural } from '../../../shared/util.js';
const WORKTREE = 'worktree';
const $app = document.getElementById('app');
const shortSha = (sha) => String(sha || '').slice(0, 7);
// Studio Pro showing the picker: a review opens in a tab of its own, and the picker stays
const SERVER = JSON.parse(document.getElementById('mxr-server')?.textContent || '{}');
const theme = new URLSearchParams(location.search).get('theme') || undefined;

async function call(what, { method = 'GET', body, params } = {}) {
  const url = 'pick/' + what + (params ? '?' + new URLSearchParams(params) : '');
  let r;
  try { r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); } catch { throw new Error('MxReview is no longer running: start it again.'); }
  const v = await r.json().catch(() => ({ error: `the server answered ${r.status}` }));
  if (!r.ok || v?.error) throw new Error(v?.error || `the server answered ${r.status}`);
  return v;
}
setInterval(() => fetch('ping', { method: 'POST' }).catch(() => {}), 10000);
fetch('ping', { method: 'POST' }).catch(() => {});

function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (!(s >= 0)) return '';
  for (const [n, u] of [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'min']]) if (s >= n) return `${Math.floor(s / n)} ${u} ago`;
  return 'just now';
}

// ---------------------------------------------------------------- state

const S = {
  st: null, refs: [], error: null, busy: null,
  side: { base: { pick: null, filter: '', browse: null, commits: [], more: true }, head: { pick: null, filter: '', browse: null, commits: [], more: true } },
  preview: null, previewError: null, previewSeq: 0, changeApp: false,
};
const memoKey = () => `mxreview.pick:${S.st?.repo}`;

async function start() {
  try { S.st = await call('state'); } catch (e) { S.error = e.message; }
  if (S.st?.repo) await loadRepo();
  render();
}

async function loadRepo() {
  S.refs = await call('refs').catch((e) => { S.error = e.message; return []; });
  const st = S.st;
  const memo = (() => { try { return JSON.parse(sessionStorage.getItem(memoKey())); } catch { return null; } })();
  const current = st.branch;
  const base = memo?.base || st.defaultBase || (S.refs.find((r) => r.type === 'branch')?.name ?? 'HEAD');
  let head = memo?.head;
  if (!head) {
    // the work in progress: uncommitted changes, else the current branch, else (on the base branch
    // itself) the branch updated most recently that is not the same commit
    const baseSha = S.refs.find((r) => r.name === base)?.sha;
    const other = S.refs.find((r) => r.type !== 'tag' && r.name !== base && r.sha !== baseSha);
    head = st.uncommitted ? WORKTREE : current && current !== base && current !== base.replace(/^[^/]+\//, '') ? current : other?.name || 'HEAD';
  }
  S.side.base.pick = base; S.side.head.pick = head;
  S.side.base.browse = refOf(base); S.side.head.browse = head === WORKTREE ? current || 'HEAD' : refOf(head);
  await Promise.all(['base', 'head'].map((k) => loadCommits(k, true)));
  updatePreview();
}
const refOf = (name) => (S.refs.some((r) => r.name === name) ? name : 'HEAD');

async function loadCommits(k, reset) {
  const s = S.side[k];
  if (reset) { s.commits = []; s.more = true; }
  const got = await call('commits', { params: { ref: s.browse || 'HEAD', skip: s.commits.length, max: 30 } }).catch(() => []);
  s.commits.push(...got);
  s.more = got.length === 30;
}

async function updatePreview() {
  const seq = ++S.previewSeq;
  S.preview = null; S.previewError = null;
  renderFooter();
  const { base, head } = { base: S.side.base.pick, head: S.side.head.pick };
  try { sessionStorage.setItem(memoKey(), JSON.stringify({ base, head })); } catch { /* private mode */ }
  try {
    const p = await call('preview', { params: { base, head } });
    if (seq === S.previewSeq) S.preview = p;
  } catch (e) { if (seq === S.previewSeq) S.previewError = e.message; }
  if (seq === S.previewSeq) renderFooter();
}

// ---------------------------------------------------------------- rendering

function render() {
  const st = S.st;
  if (S.error && !st) { $app.innerHTML = `<div class="empty">${esc(S.error)}</div>`; return; }
  let h = `<header class="top"><span class="logo">MX</span><div class="t"><b>MxReview</b><small>Pick two versions of the app to compare</small></div>`;
  if (st?.repo) h += `<div class="app"><b>${esc(st.name)}</b><small>${esc(st.repo)}${st.mpr ? ` · ${esc(st.mpr)}` : ''}${st.version ? ` · Mendix ${esc(st.version)}` : ''}</small></div>${SERVER.host ? '' : '<button class="btn ghost" data-act="change-app">Change app</button>'}`;
  h += '</header>';
  if (!st?.repo || S.changeApp) { $app.innerHTML = h + appChooser(); return; }
  if (st.error) h += `<div class="warn wide">${esc(st.error)}</div>`;
  h += `<main class="cols">${pane('base')}<button class="swap" data-act="swap" title="Swap" aria-label="Swap the two versions" ${S.side.head.pick === WORKTREE ? 'disabled' : ''}>⇄</button>${pane('head')}</main><footer id="foot"></footer>`;
  $app.innerHTML = h;
  renderFooter();
}

function appChooser() {
  const { recent = [], suggested = [] } = S.st?.apps || {};
  const list = [...new Set([...recent, ...suggested])];
  return `<section class="chooser"><h2>Which app?</h2>
    <p class="muted">The folder of a Mendix app that uses git (the folder with the <code>.mpr</code> file).</p>
    ${list.length ? `<div class="list">${list.map((p) => `<button class="row" data-act="open-app" data-path="${esc(p)}"><b>${esc(p.split(/[\\/]/).pop())}</b><small>${esc(p)}${recent.includes(p) ? '' : ' · found in your Mendix folder'}</small></button>`).join('')}</div>` : ''}
    <form class="pathform" data-act="open-path"><input name="p" placeholder="C:\\Users\\you\\Documents\\Mendix\\MyApp-main" autocomplete="off" spellcheck="false"><button class="btn">Open</button></form>
    ${S.error ? `<div class="warn">${esc(S.error)}</div>` : ''}
    ${S.st?.repo ? '<button class="btn ghost" data-act="cancel-app">Cancel</button>' : ''}</section>`;
}

function label(name) {
  if (name === WORKTREE) return { title: 'Uncommitted changes', sub: `the files on disk: ${S.st.branch || 'HEAD'} plus what is not committed yet` };
  const r = S.refs.find((x) => x.name === name);
  if (r) return { title: r.name, sub: `${r.type === 'remote' ? 'remote branch' : r.type} · ${shortSha(r.sha)} · ${ago(r.date)}` };
  for (const k of ['base', 'head']) { const c = S.side[k].commits.find((x) => x.sha === name); if (c) return { title: c.subject, sub: `commit ${shortSha(c.sha)} · ${c.author} · ${ago(c.date)}` }; }
  return { title: /^[0-9a-f]{40}$/.test(name) ? shortSha(name) : name, sub: 'commit' };
}

function pane(k) {
  const s = S.side[k];
  const sel = label(s.pick);
  const f = s.filter.trim().toLowerCase();
  const match = (...xs) => !f || xs.some((x) => String(x || '').toLowerCase().includes(f));
  const item = (name, title, sub, extra = '') => `<button class="row${s.pick === name ? ' on' : ''}" data-act="pick" data-side="${k}" data-name="${esc(name)}"${extra}><b>${esc(title)}</b><small>${sub}</small></button>`;
  let h = `<section class="pane" data-side="${k}"><div class="ph"><span class="muted">${k === 'base' ? 'Compare' : 'with'}</span><div class="sel"><b>${esc(sel.title)}</b><small>${esc(sel.sub)}</small></div></div>
    <input class="filter" data-side="${k}" placeholder="Filter, or paste a commit id" value="${esc(s.filter)}" spellcheck="false" autocomplete="off"><div class="list">`;
  if (k === 'head' && match('uncommitted changes', 'working tree', 'disk')) {
    h += `<div class="grp">On disk</div>` + item(WORKTREE, 'Uncommitted changes', `${S.st.uncommitted ? plural(S.st.uncommitted, 'file') + ' not committed' : 'nothing uncommitted now'} · ${esc(S.st.branch || 'HEAD')} plus your saved work`);
  }
  for (const [type, title] of [['branch', 'Branches'], ['remote', 'Remote branches'], ['tag', 'Tags']]) {
    const rs = S.refs.filter((r) => r.type === type && match(r.name, r.subject, r.author));
    if (!rs.length) continue;
    h += `<div class="grp">${title}</div>` + rs.slice(0, f ? 50 : type === 'tag' ? 8 : 15).map((r) => item(r.name, r.name, `${esc(ago(r.date))} · ${esc(r.author)} · ${esc(r.subject)}`, ` data-browse="1"`)).join('');
  }
  const cs = s.commits.filter((c) => match(c.sha, c.subject, c.author));
  h += `<div class="grp">Commits on ${esc(s.browse || 'HEAD')}</div>` + (cs.map((c) => item(c.sha, c.subject, `${shortSha(c.sha)} · ${esc(c.author)} · ${esc(ago(c.date))}${c.refs ? ` · <i>${esc(c.refs)}</i>` : ''}`)).join('') || '<div class="none muted">No commits match.</div>');
  if (s.more && !f) h += `<button class="more" data-act="more" data-side="${k}">Show older commits</button>`;
  if (f && /^[\w./~^@{}-]{4,}$/.test(s.filter.trim())) h += `<button class="row" data-act="pick" data-side="${k}" data-name="${esc(s.filter.trim())}"><b>Use “${esc(s.filter.trim())}”</b><small>any branch, tag or commit id git knows</small></button>`;
  return h + '</div></section>';
}

function renderFooter() {
  const el = document.getElementById('foot');
  if (!el) return;
  const p = S.preview;
  let info;
  if (S.busy) info = `<div class="status"><span class="spin"></span>${esc(S.busy)}</div>`;
  else if (S.previewError) info = `<div class="warn">${esc(S.previewError)}</div>`;
  else if (!p) info = '<div class="status muted"><span class="spin"></span>Looking at what changed…</div>';
  else {
    const what = p.units || p.others ? `<b>${plural(p.units, 'model file')}</b> and ${plural(p.others, 'other file')} changed` : 'No changes';
    const from = p.mergeBase ? (p.behind ? `Compares from where they split, ${shortSha(p.mergeBase)} (as a pull request would)` : `Compares from ${shortSha(p.mergeBase)}`) : 'Compared directly';
    info = `<div class="status">${what}${p.ahead ? ` · ${plural(p.ahead, 'commit')}` : ''}${p.head === WORKTREE ? ' · plus uncommitted work' : ''}<small class="muted">${from}${p.mendix.head ? ` · Mendix ${esc(p.mendix.base && p.mendix.base !== p.mendix.head ? p.mendix.base + ' → ' : '')}${esc(p.mendix.head)}` : ''}</small></div>`
      + p.warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('');
  }
  const can = !S.busy && p && (p.units || p.others);
  el.innerHTML = `<div class="info">${info}</div><div class="acts"><button class="btn ghost" data-act="fetch" ${S.busy ? 'disabled' : ''} title="git fetch: bring the remote branches up to date (your files and branches are not touched)">Fetch remote</button><button class="btn primary" data-act="compare" ${can ? '' : 'disabled'}>Compare</button></div>`;
}

// ---------------------------------------------------------------- events

// typing in a filter redraws that pane's list, keeping the cursor where it was
$app.addEventListener('input', (e) => {
  const i = e.target.closest('input.filter');
  if (!i) return;
  const k = i.dataset.side;
  S.side[k].filter = i.value;
  const pos = i.selectionStart;
  i.closest('.pane').outerHTML = pane(k);
  const n = $app.querySelector(`input.filter[data-side="${k}"]`);
  n.focus();
  n.setSelectionRange(pos, pos);
});

$app.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-act="open-path"]');
  if (!form) return;
  e.preventDefault();
  await openApp(form.p.value.trim());
});

$app.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'FORM') return;
  const act = el.dataset.act;
  if (act === 'pick') {
    const k = el.dataset.side, name = el.dataset.name;
    S.side[k].pick = name;
    if (el.dataset.browse) { S.side[k].browse = name; S.side[k].filter = ''; await loadCommits(k, true); }
    if (k === 'base' && name === WORKTREE) return;
    render();
    updatePreview();
  } else if (act === 'more') {
    el.disabled = true;
    await loadCommits(el.dataset.side, false);
    render();
  } else if (act === 'swap') {
    const { base, head } = S.side;
    [base.pick, head.pick] = [head.pick, base.pick];
    [base.browse, head.browse] = [head.browse, base.browse];
    [base.commits, head.commits] = [head.commits, base.commits];
    render();
    updatePreview();
  } else if (act === 'fetch') {
    S.busy = 'Fetching from the remote…';
    renderFooter();
    try { await call('fetch', { method: 'POST' }); S.refs = await call('refs'); S.busy = null; render(); updatePreview(); } catch (err) { S.busy = null; S.previewError = `Fetch failed: ${err.message}`; renderFooter(); }
  } else if (act === 'compare') {
    S.busy = 'Reading both versions of the model… (a few seconds; longer for a large app)';
    renderFooter();
    try {
      const { url } = await call('compare', { method: 'POST', body: { base: S.side.base.pick, head: S.side.head.pick } });
      if (!SERVER.host) { location.href = url; return; }
      const label = (x) => (x === WORKTREE ? 'uncommitted' : /^[0-9a-f]{40}$/.test(x) ? shortSha(x) : x);
      const r = await fetch(SERVER.host, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ open: 'review', review: /r\/([0-9a-f]+)\//.exec(url)[1], title: `${label(S.side.base.pick)} ← ${label(S.side.head.pick)}`, theme }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `the server answered ${r.status}`);
      S.busy = null; renderFooter();
    } catch (err) { S.busy = null; S.previewError = err.message; renderFooter(); }
  } else if (act === 'change-app') { S.changeApp = true; S.error = null; render(); }
  else if (act === 'cancel-app') { S.changeApp = false; render(); }
  else if (act === 'open-app') await openApp(el.dataset.path);
});

async function openApp(p) {
  if (!p) return;
  try {
    const st = await call('repo', { method: 'POST', body: { path: p } });
    S.st = { ...st, apps: S.st?.apps };
    S.changeApp = false; S.error = null;
    $app.innerHTML = '<div class="loading">Loading…</div>';
    await loadRepo();
  } catch (e) { S.error = e.message; }
  render();
}

start();
