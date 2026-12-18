// Phone web IDE: an inbox for flags, a review of what the agent changed, and the model as step
// lists. It talks to the same server as the desktop IDE; model writes stay on the desktop.
import { buildSteps, diffSteps, diffLines, domainText, KINDS, oneLine } from './steps.js';
import { flowVisual, domainVisual, pageVisual, enumVisual, OP_WORD } from './visual.js';
import { mountCompare, mountPreview } from '../preview.js';
const PV = new Set(['page', 'snippet', 'layout']);

const $app = document.getElementById('app');
const $tabs = document.getElementById('tabs');
const $sheet = document.getElementById('sheet');
const $toast = document.getElementById('toast');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (qn) => String(qn || '').split('.').pop();
const enc = encodeURIComponent;

// ---------------------------------------------------------------- plumbing

async function api(url, body) {
  const r = await fetch(url, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.pair) { state.paired = false; route(); throw new Error('not paired'); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// click handlers by key: a render registers them, delegation calls them
let acts = new Map(), seq = 0;
const on = (fn) => { const k = 'a' + (++seq); acts.set(k, fn); return `data-a="${k}"`; };
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || !acts.has(el.dataset.a)) return;
  e.preventDefault();
  acts.get(el.dataset.a)(el, e);
});

let toastTimer;
function toast(text) {
  $toast.textContent = text; $toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $toast.hidden = true; }, 3500);
}

function openSheet(html) {
  $sheet.innerHTML = `<div class="scrim" ${on(closeSheet)}></div><div class="panel" role="dialog" aria-modal="true"><div class="grip"></div>${html}</div>`;
  $sheet.hidden = false;
  $sheet.querySelector('textarea, input')?.focus({ preventScroll: true });
}
function closeSheet() { $sheet.hidden = true; $sheet.innerHTML = ''; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$sheet.hidden) closeSheet(); });

const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 172800) return 'yesterday';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const DOC_BADGE = {
  microflow: ['MF', '#0ea5e9'], nanoflow: ['NF', '#06b6d4'], page: ['PG', '#7c3aed'], snippet: ['SN', '#a855f7'], layout: ['LY', '#8b5cf6'],
  domainmodel: ['DM', '#16a34a'], entity: ['EN', '#16a34a'], association: ['AS', '#16a34a'], enumeration: ['EU', '#ca8a04'], constant: ['CO', '#64748b'],
  settings: ['ST', '#344054'], navigation: ['NV', '#344054'], navprofile: ['NV', '#475467'], projectsecurity: ['SE', '#b42318'], userrole: ['UR', '#d92d20'], demouser: ['DU', '#f04438'],
};
const docBadge = (kind) => { const [t, c] = DOC_BADGE[kind] || [String(kind || '?').slice(0, 2).toUpperCase(), '#64748b']; return `<span class="dk" style="background:${c}">${esc(t)}</span>`; };
const stepBadge = (k) => { const [t, bg, fg] = KINDS[k] || KINDS.other; return `<span class="badge" style="background:${bg};color:${fg}">${t}</span>`; };
const FLOWS = new Set(['microflow', 'nanoflow']);
const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const I = { back: 'M15 6l-6 6 6 6', chev: 'M9 6l6 6-6 6', flag: 'M5 21V4h11l-2 4 2 4H5', down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', ext: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6' };

// ---------------------------------------------------------------- state and polling

const state = { paired: null, project: '', flags: [], agent: { running: false }, tree: null, seen: null };
const STATUS_LABEL = { 'needs-info': 'Needs you', 'in-progress': 'Agent working', open: 'Open', done: 'Done', wontfix: "Won't fix" };
const toReview = (f) => f.status === 'done' && !f.reviewed;
// The fix is committed (a `Flag:` trailer) but the agent never ran `done`, so the flag still says
// it is being worked on. Ten minutes of grace: the agent commits a moment before it closes.
const STUCK_MS = 10 * 60000;
const notClosed = (f) => f.status === 'in-progress' && !!f.commit?.at && Date.now() - new Date(f.commit.at).getTime() > STUCK_MS;
const attention = () => state.flags.filter((f) => f.status === 'needs-info' || toReview(f) || notClosed(f)).length;
// "In progress" is only what the flag file says: a terminal session can claim a flag and stop.
// With no run from the IDE on it and nothing written for 20 minutes, say it may be stalled.
const STALL_MS = 20 * 60000;
const agentOn = (f) => state.agent.running && (!state.agent.ids?.length || state.agent.ids.includes(f.id));
const stalled = (f) => f.status === 'in-progress' && !notClosed(f) && !agentOn(f) && Date.now() - Date.parse(f.updated || f.created) > STALL_MS;
// unread agent messages: how many agent messages each flag had when you last opened it
const agentCount = (f) => (f.thread || []).filter((m) => m.by === 'agent').length;
const seenMsgs = (() => { try { return JSON.parse(localStorage.getItem('mxm.seenMsgs')) || {}; } catch { return {}; } })();
const unread = (f) => seenMsgs && f.id in seenMsgs ? agentCount(f) > seenMsgs[f.id] : false;
function markRead(f) {
  if (!seenMsgs || seenMsgs[f.id] === agentCount(f)) return;
  seenMsgs[f.id] = agentCount(f);
  localStorage.setItem('mxm.seenMsgs', JSON.stringify(seenMsgs));
}
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const dayOf = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
async function closeStuck(f) {
  await api(`/api/flags/${f.id}`, { status: 'done' });
  await refresh(); toast('Closed. It is now in To review.'); route(true);
}

function anchorText(a) {
  if (!a?.doc) return '';
  if (a.doc.type === 'project') return `${a.doc.qn} (the whole app)`;
  const e = a.element;
  const el = e ? (e.kind === 'attribute' ? `${e.entity}.${e.name}` : e.name || e.label || e.kind) : '';
  return `${a.doc.qn || a.doc.type}${el ? ' › ' + el : ''}`;
}
const anchorHref = (a) => (a?.doc?.qn && a.doc.type !== 'project' ? `#/doc/${enc(a.doc.type)}/${enc(a.doc.qn)}${a.element?.id ? `?el=${enc(a.element.id)}` : ''}` : '');

async function refresh() {
  if (!state.paired) return;
  try {
    const [flags, agent] = await Promise.all([api('/api/flags'), api('/api/agent')]);
    // tell the user when the agent asks or finishes while they are looking elsewhere
    if (state.seen) {
      for (const f of flags) {
        const was = state.seen.get(f.id);
        if (was && was !== f.status && (f.status === 'needs-info' || f.status === 'done') && !location.hash.includes(f.id)) toast(f.status === 'done' ? `Done: ${oneLine(f.note, 60)}` : `The agent has a question: ${oneLine(f.note, 50)}`);
      }
    }
    state.seen = new Map(flags.map((f) => [f.id, f.status]));
    // first visit on this phone: what is there now counts as read
    if (!localStorage.getItem('mxm.seenMsgs')) { for (const f of flags) seenMsgs[f.id] = agentCount(f); localStorage.setItem('mxm.seenMsgs', JSON.stringify(seenMsgs)); }
    else if (flags.some((f) => !(f.id in seenMsgs))) { for (const f of flags) if (!(f.id in seenMsgs)) seenMsgs[f.id] = 0; localStorage.setItem('mxm.seenMsgs', JSON.stringify(seenMsgs)); }
    const changed = JSON.stringify(flags) !== JSON.stringify(state.flags) || agent.running !== state.agent.running || (agent.log || []).length !== (state.agent.log || []).length;
    state.flags = flags; state.agent = agent;
    const n = attention();
    document.title = `${n ? `(${n}) ` : ''}Web IDE`;
    renderTabs();
    // re-render live views, but never under an open sheet or a half-written reply
    const busy = !$sheet.hidden || [...document.querySelectorAll('textarea, input[type=text]')].some((t) => t.value.trim() || t === document.activeElement);
    if (changed && !busy && /^(#\/?(inbox)?|#\/flag\/.*|#\/runs)?$/.test(location.hash)) route(true);
  } catch { /* offline for a moment: keep what is shown */ }
}
setInterval(() => { if (!document.hidden) refresh(); }, 5000);
// A page left open (a home-screen app keeps running for days) would keep showing old code after
// the IDE is updated: reload when the phone page's files change, unless something is half-written.
async function checkUi() {
  try {
    const me = await (await fetch('/api/m/me')).json();
    const busy = !$sheet.hidden || [...document.querySelectorAll('textarea, input[type=text]')].some((t) => t.value.trim());
    if (state.ui && me.ui && me.ui !== state.ui && !busy) location.reload();
  } catch { /* offline */ }
}
setInterval(() => { if (!document.hidden) checkUi(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUi(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

// ---------------------------------------------------------------- routing

function parseHash() {
  const [p, qs = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return { parts: p.split('/').map(decodeURIComponent), q: Object.fromEntries(new URLSearchParams(qs)) };
}

const TABS = [
  ['inbox', 'Inbox', 'M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5'],
  ['changes', 'Changes', 'M8 4v16M16 4v16M4 8h8M12 16h8'],
  ['recent', 'Recent', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2'],
  ['browse', 'Browse', 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4'],
  ['runs', 'Runs', 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3'],
];
function renderTabs() {
  const cur = parseHash().parts[0] || 'inbox';
  const tab = { flag: 'inbox', review: 'changes', doc: 'browse' }[cur] || cur;
  const n = attention();
  $tabs.innerHTML = TABS.map(([k, label, icon]) => `<a href="#/${k}" ${tab === k ? 'aria-current="page"' : ''}>${svg(icon, 22)}<span>${label}</span>${k === 'inbox' && n ? `<span class="n">${n}</span>` : ''}${k === 'runs' && state.agent.running ? '<span class="n">•</span>' : ''}</a>`).join('');
}

// arrived on a document from another document or from Recent: Back returns there (browser history), not to Browse
let prevHash = '', curHash = '';
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-hb]');
  if (a) { e.preventDefault(); history.back(); }
});
function header(title, sub, { back = null, right = '' } = {}) {
  const hb = back === '#/browse' && location.hash.startsWith('#/doc/') && (prevHash.startsWith('#/doc/') || prevHash.startsWith('#/recent')) ? ' data-hb' : '';
  const b = back ? `<a class="ib" href="${back}"${hb} aria-label="Back">${svg(I.back, 22)}</a>` : '<span class="logo" style="margin-right:4px">MX</span>';
  return `<header class="hd">${b}<div class="t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>${right}</header>`;
}

let routeSeq = 0;
async function route(soft = false) {
  const my = ++routeSeq;
  if (location.hash !== curHash) { prevHash = curHash; curHash = location.hash; }
  if (!soft) { acts = new Map(); closeSheet(); if (state.paired) setTimeout(refresh, 0); }
  if (state.paired === false) return viewPair();
  const { parts, q } = parseHash();
  const [r, a, b] = parts;
  document.body.classList.toggle('no-tabs', r === 'review' && !!q.flag);
  $tabs.hidden = r === 'review' && !!q.flag;
  renderTabs();
  const scroll = soft ? window.scrollY : 0;
  if (soft) acts = new Map();
  try {
    if (r === 'flag' && a) await viewFlag(a, my);
    else if (r === 'review' && a && q.flag) location.replace(`#/flag/${q.flag}`); // a flag's changes live on its own page
    else if (r === 'review' && a) await viewReview(a, null, my);
    else if (r === 'doc' && a && b) await viewDoc(a, b, q.el, my);
    else if (r === 'changes') await viewChanges(my);
    else if (r === 'browse') await viewBrowse(q.q || '', my);
    else if (r === 'runs') viewRuns();
    else if (r === 'recent') await viewRecent(my);
    else if (r === 'app') await viewApp(my); // no tab any more; kept so old links still open
    else viewInbox();
  } catch (e) {
    if (my === routeSeq && e.message !== 'not paired') $app.innerHTML = header('Something went wrong', '', { back: '#/inbox' }) + `<div class="empty">${esc(e.message)}</div>`;
  }
  if (soft) window.scrollTo(0, scroll); else if (!q.el) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => route());

// ---------------------------------------------------------------- pairing

function viewPair() {
  $tabs.hidden = true;
  $app.innerHTML = header('Pair this phone', state.project) + `<form class="pairing">
    <p>On the desktop, open the web IDE and press <b>Phone</b> in the header. Type the 6-digit code it shows.</p>
    <label class="l" for="code">Pairing code</label>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
    <label class="l" for="dev">Name for this device</label>
    <input id="dev" type="text" value="${esc(/iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'Phone')}">
    <button class="btn primary block" ${on(doPair)}>Pair</button>
    <p class="small muted">The code works once, for five minutes. This phone then stays signed in for 90 days; the desktop can sign all phones out.</p>
  </form>`;
  async function doPair() {
    const code = document.getElementById('code').value.trim();
    if (!/^\d{6}$/.test(code)) return toast('The code is six digits.');
    try { await api('/api/m/pair', { code, name: document.getElementById('dev').value }); state.paired = true; await refresh(); location.hash = '#/inbox'; route(); }
    catch (e) { toast(e.message); }
  }
}

// ---------------------------------------------------------------- inbox

const flagState = (f) => notClosed(f) ? ['needs-info', 'Not closed'] : toReview(f) ? ['review', 'To review'] : f.status === 'done' ? ['reviewed', 'Reviewed'] : stalled(f) ? ['stalled', 'Stalled?'] : [f.status, STATUS_LABEL[f.status]];
function flagCard(f) {
  const st = flagState(f);
  const lastAgent = [...(f.thread || [])].reverse().find((m) => m.by === 'agent');
  return `<a class="card" href="#/flag/${f.id}"><span class="b">
    <span class="meta"><span class="chip ${st[0]}">${st[1]}</span>${unread(f) ? '<span class="chip unread">New reply</span>' : ''}<span>${esc(f.kind)} · ${esc(ago(f.updated || f.created))}</span></span>
    <span class="ttl">${esc(f.note)}</span>
    <span class="where">${esc(anchorText(f.anchor))}</span>
    ${f.status === 'needs-info' && lastAgent ? `<span class="q">Agent: ${esc(oneLine(lastAgent.text, 160))}</span>` : ''}
    ${stalled(f) ? `<span class="q">Marked in progress ${esc(ago(f.updated || f.created))}, and no agent run from the IDE is on it.</span>` : ''}
    ${notClosed(f) ? `<span class="q">Fix committed ${esc(ago(f.commit.at))} (${esc(f.commit.hash)}), but the agent never closed the flag.</span>` : ''}
    ${toReview(f) && f.commit ? `<span class="q">${esc(oneLine(f.resolution?.summary || f.commit.subject, 140))}</span>` : ''}
  </span><span class="chev">${svg(I.chev, 18)}</span></a>`;
}

let showClosed = false;
function viewInbox() {
  const F = state.flags;
  const groups = [
    ['Waiting on you', F.filter((f) => f.status === 'needs-info')],
    ['To review', F.filter(toReview)],
    ['Fix committed, not closed', F.filter(notClosed)],
    ['Agent working', F.filter((f) => f.status === 'in-progress' && !notClosed(f) && !stalled(f))],
    ['Stalled: in progress, nothing running', F.filter(stalled)],
    ['Open', F.filter((f) => f.status === 'open')],
  ];
  const closed = F.filter((f) => (f.status === 'done' && f.reviewed) || f.status === 'wontfix').sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  const open = F.filter((f) => f.status === 'open');
  const asks = groups[0][1].length;
  const newBtn = `<button class="ib" aria-label="New flag" ${on(() => newFlagSheet())}>${svg('M12 5v14M5 12h14', 22)}</button>`;
  let h = header('Inbox', `${state.project} · ${plural(F.filter((f) => !['done', 'wontfix'].includes(f.status)).length, 'open flag')}`, { right: newBtn });
  if (state.agent.running) h += `<a class="banner info" href="#/runs">${svg('M12 3v4M12 17v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M3 12h4M17 12h4', 18)}<span>The agent is working on ${state.agent.ids?.length ? state.agent.ids.length + ' flag' + (state.agent.ids.length > 1 ? 's' : '') : 'the open flags'}. See the run.</span></a>`;
  const stuck = groups[2][1];
  if (stuck.length) h += `<div class="banner warn">${svg('M12 8v5M12 16v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 18)}<span>${stuck.length} flag${stuck.length > 1 ? 's have a' : ' has its'} fix committed but still say${stuck.length > 1 ? '' : 's'} in progress. Open ${stuck.length > 1 ? 'one' : 'it'} to close it.</span></div>`;
  if (asks) h += `<div class="banner warn">${svg('M12 8v5M12 16v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 18)}<span>The agent has a question on ${asks} flag${asks > 1 ? 's' : ''}.</span></div>`;
  for (const [label, list] of groups) if (list.length) h += `<div class="sec">${label}</div>` + byDay(list.slice().sort((a, b) => (b.updated || b.created).localeCompare(a.updated || a.created)));
  if (!groups.some(([, l]) => l.length)) h += `<div class="empty">Nothing waiting. Flag something from the Browse tab, from a review, or from the desktop IDE.</div>`;
  if (open.length && !state.agent.running) h += `<div class="pad"><button class="btn primary block" ${on(() => sendToAgent(open.map((f) => f.id)))}>Send ${open.length} open flag${open.length > 1 ? 's' : ''} to the agent</button></div>`;
  if (closed.length) {
    h += `<div class="sec">Closed <button ${on(() => { showClosed = !showClosed; route(true); })}>${showClosed ? 'Hide' : `Show ${closed.length}`}</button></div>`;
    if (showClosed) h += byDay(closed.slice(0, 30), true);
  }
  $app.innerHTML = h;
}

// cards with a day line between days (always for the closed list, else only when a group spans days)
function byDay(list, always = false) {
  const days = new Set(list.map((f) => dayOf(f.updated || f.created)));
  if (!always && days.size < 2) return list.map(flagCard).join('');
  let day = '', h = '';
  for (const f of list) {
    const d = dayOf(f.updated || f.created);
    if (d !== day) { h += `<div class="day">${esc(d)}</div>`; day = d; }
    h += flagCard(f);
  }
  return h;
}

// a flag with no element picked first: on a document found by name, or on the whole app
function newFlagSheet() {
  loadTree().then(() => {
    const dl = document.getElementById('nf-docs');
    if (dl && !dl.childElementCount) dl.innerHTML = flatTree().filter((n) => !n.qn.startsWith('System.')).map((n) => `<option value="${esc(n.qn)}">${esc(n.type)}</option>`).join('');
  }).catch(() => {});
  openSheet(`<h2>New flag</h2>
    <label class="l" for="nf-doc">About which document? Leave it empty for the whole app.</label>
    <input id="nf-doc" list="nf-docs" placeholder="MyModule.Overview, ACT_…, or empty" autocomplete="off" autocapitalize="off" style="height:44px;border:1px solid var(--line);border-radius:8px;padding:0 10px">
    <datalist id="nf-docs"></datalist>
    <label class="l" for="fk">Kind</label>
    <select id="fk" style="height:44px;border:1px solid var(--line);border-radius:8px;padding:0 8px;background:#fff"><option value="change">Change: make it do something different</option><option value="bug">Bug: it is wrong</option><option value="question">Question: explain or advise</option></select>
    <label class="l" for="fn">What should be different? Write it as you would to a colleague.</label>
    <textarea id="fn" rows="4"></textarea>
    <button class="btn primary block" ${on(async () => {
      const note = document.getElementById('fn').value.trim(); if (!note) return toast('Write a note first.');
      const qn = document.getElementById('nf-doc').value.trim();
      let doc;
      if (qn) {
        const n = flatTree().find((x) => x.qn === qn) || flatTree().find((x) => x.qn.toLowerCase() === qn.toLowerCase());
        if (!n) return toast(`No document called ${qn}. Pick one from the list, or leave it empty.`);
        doc = { type: n.type, qn: n.qn, module: n.qn.split('.')[0] };
      } else doc = { type: 'project', qn: state.project.replace(/\.mpr$/, '') };
      try {
        const fl = await api('/api/flags', { kind: document.getElementById('fk').value, note, anchor: { doc }, context: { from: 'phone' } });
        closeSheet(); await refresh(); toast('Flag raised.'); location.hash = `#/flag/${fl.id}`;
      } catch (e) { toast(e.message); }
    })}>Raise flag</button>`);
}

async function sendToAgent(ids) {
  try { state.agent = await api('/api/agent', { ids }); toast(`Sent ${ids.length} flag${ids.length > 1 ? 's' : ''} to the agent.`); refresh(); location.hash = '#/runs'; }
  catch (e) { toast(e.message); }
}

// ---------------------------------------------------------------- flag detail

// One page per flag, top to bottom in the order you check it: what was asked, what the agent did,
// the screen before and after, the changed documents (each opening on its Steps or Preview), and
// the verdict in a bar at the bottom. The conversation folds away below once there is a fix to look
// at. (It used to be split over this page and the commit's Review changes page, which repeated the
// flag, the agent's message and the screen, and carried the verdict on whichever page it was.)
async function viewFlag(id, my) {
  const f = state.flags.find((x) => x.id === id);
  if (!f) { $app.innerHTML = header('Flag', '', { back: '#/inbox' }) + '<div class="empty">This flag is gone.</div>'; return; }
  if (f.commit) {
    const hash = f.commit.hash;
    if (review.hash !== hash) Object.assign(review, { hash, data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map() });
    else review.diffs.clear();
    if (!review.data) {
      renderFlag(f); // everything but the change list, while the commit is read
      try { review.data = await api(`/api/m/commit?hash=${enc(hash)}`); } catch { review.data = { docs: [], files: [], failed: true }; }
      if (my !== undefined && my !== routeSeq) return;
      if (review.data.docs.length === 1) review.open.add(0);
    }
  } else if (wantsPending(f)) {
    // no commit names it: show what is changed but not committed, where an applied fix sits
    const fresh = review.hash === 'WORKTREE' && review.forFlag === f.id && Date.now() - review.readAt < 15000;
    if (!fresh) {
      const keep = review.hash === 'WORKTREE' && review.forFlag === f.id;
      if (!keep) Object.assign(review, { hash: 'WORKTREE', forFlag: f.id, data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map() });
      if (!review.data) renderFlag(f);
      try {
        const d = await api('/api/m/pending');
        for (const k of [...docCache.keys()]) if (k.endsWith('@WORKTREE')) docCache.delete(k);
        if (JSON.stringify(d.docs) !== JSON.stringify(review.data?.docs) || JSON.stringify(d.files) !== JSON.stringify(review.data?.files)) { review.diffs.clear(); review.vis.clear(); }
        review.data = d; review.readAt = Date.now();
      } catch { review.data = { docs: [], files: [], failed: true, pending: true }; review.readAt = Date.now(); }
      if (my !== undefined && my !== routeSeq) return;
    } else review.diffs.clear();
  }
  markRead(f);
  renderFlag(f);
}
// a flag the agent says it fixed (or left half done) with no commit naming it
const wantsPending = (f) => !f.commit && (f.status === 'done' || stalled(f));

function renderFlag(f) {
  const st = flagState(f);
  const href = anchorHref(f.anchor);
  const from = f.context?.from === 'app' ? `${f.context.via === 'feedback button' ? 'Feedback in the app' : 'Raised in the app'}${f.context.user ? ` by ${f.context.user}` : ''}${f.context.page ? ` on ${f.context.page}` : ''}` : f.context?.from ? `Raised from a ${f.context.from}` : '';
  const fixed = f.status === 'done' || !!f.commit; // there is something to look at
  const verdict = f.status === 'done' && !f.reviewed;
  const lastAgent = [...(f.thread || [])].reverse().find((m) => m.by === 'agent');
  const thread = (f.thread || []).map((m) => `<div class="msg ${m.by === 'agent' ? 'agent' : 'user'}"><div class="by">${m.by === 'agent' ? 'Agent' : 'You'} · ${esc(ago(m.at))}</div>${esc(m.text)}</div>`).join('');
  const working = f.status === 'in-progress' || (state.agent.running && state.agent.ids?.includes(f.id));
  const shot = f.context?.from === 'app' && (f.afterShot || f.status === 'done') ? screenCard(f)
    : f.screenshot ? `<a href="/api/flags/${f.id}/screenshot" target="_blank"><img src="/api/flags/${f.id}/screenshot" alt="What the tester saw" style="max-width:100%;max-height:60vh;border:1px solid var(--line);border-radius:10px;display:block"></a>` : '';

  let h = header('Flag', f.id, { back: '#/inbox', right: `<span class="chip ${st[0]}" style="margin-right:8px">${st[1]}</span>` });
  // 1. what was asked
  h += `<div class="fd">
    <div class="small muted">${esc(f.kind)} · flagged ${esc(ago(f.created))}${from ? ` · ${esc(from)}` : ''}</div>
    <h1>${esc(f.note)}</h1>
    ${href ? `<a class="anchor" href="${href}">${esc(anchorText(f.anchor))} ›</a>` : `<span class="anchor">${esc(anchorText(f.anchor))}</span>`}
    ${(f.also || []).map((a) => `<a class="anchor" href="${anchorHref(a)}">+ ${esc(anchorText(a))}</a>`).join('')}
    ${!fixed && shot ? shot : ''}
  </div>`;
  if (fixed) {
    // 2. what the agent did
    h += '<div class="sec">The fix</div><div class="fd" style="padding-top:12px;gap:10px">';
    if (f.reviewed) h += `<div class="banner ok" style="border-radius:10px;border:0;margin:0">You approved this ${esc(ago(f.reviewed))}.</div>`;
    if (notClosed(f)) h += `<div class="banner warn" style="border-radius:10px;flex-direction:column;align-items:stretch;gap:8px;margin:0"><span>The fix was committed ${esc(ago(f.commit.at))}, but the agent never marked this flag done, so it still says in progress. Look at the changes below, then close it.</span><button class="btn" ${on(() => closeStuck(f))}>Close it as done</button></div>`;
    // the summary used to be cut at 300 characters: show the agent's whole message when it is the same text
    const sum = f.resolution?.summary && !/^Closed from the IDE\.?$/.test(f.resolution.summary) ? f.resolution.summary : '';
    const said = sum && lastAgent?.text.startsWith(sum.slice(0, 80)) && lastAgent.text.length > sum.length ? lastAgent.text : sum || lastAgent?.text;
    h += said ? `<div class="msg agent" style="margin:0"><div class="by">Agent · ${esc(ago(lastAgent?.at || f.resolution?.at))}</div>${esc(said)}</div>` : '<div class="small muted">The agent left no summary.</div>';
    if (f.commit) h += `<div class="small muted">Commit <span class="mono">${esc(f.commit.hash)}</span> · ${esc(oneLine(f.commit.subject, 90))}</div>`;
    h += '</div>';
    // 3. the screen
    if (shot) h += `<div class="sec">On screen</div><div style="padding:0 12px">${shot}</div>`;
    // 4. the documents
    if (f.commit) {
      const c = review.data;
      h += '<div class="sec">What changed</div>';
      if (!c) h += '<div class="loading">Reading the commit…</div>';
      else if (c.failed) h += '<div class="empty">Could not read the commit.</div>';
      else {
        if (!c.docs.length) h += '<div class="empty">No model documents changed in this commit.</div>';
        c.docs.forEach((d, i) => { h += docCardHtml(d, i, f); });
        if (c.files.length) {
          const showFiles = review.open.has('files');
          h += `<div class="sec">Other files · ${c.files.length} <button ${on(() => { showFiles ? review.open.delete('files') : review.open.add('files'); renderFlag(f); })}>${showFiles ? 'Hide' : 'Show'}</button></div>`;
          if (showFiles) c.files.forEach((x, i) => { h += docCardHtml({ ...x, kind: 'file', qn: x.path, file: true }, 1000 + i, f); });
        }
      }
    } else h += pendingHtml(f);
  }
  // stalled: the file says in progress, nothing is running
  if (!fixed && stalled(f)) {
    h += `<div class="banner warn" style="flex-direction:column;align-items:stretch;gap:8px"><span>This flag was marked in progress ${esc(ago(f.updated || f.created))} and nothing has happened since. No agent run from the IDE is working on it; a terminal session may have claimed it and stopped.</span>
      <div class="row" style="display:flex;gap:8px"><button class="btn" ${on(async () => { await api(`/api/flags/${f.id}`, { status: 'open' }); await refresh(); route(true); toast('Back in the queue as open.'); })}>Put back to open</button><button class="btn primary" ${state.agent.running ? 'disabled' : ''} ${on(() => sendToAgent([f.id]))}>Send to agent</button></div></div>`;
    h += pendingHtml(f);
  }
  // 5. the conversation: open while the flag is being worked, folded once there is a fix
  const replyBox = `<div class="pad reply" style="background:#fff;border-top:1px solid var(--line)">
    <label class="l" for="reply">${f.status === 'needs-info' ? 'Answer the agent. Replying puts the flag back in the queue.' : 'Add to the thread'}</label>
    <textarea id="reply" placeholder="Write a reply…"></textarea>
    <div class="row">
      <button class="btn" ${on(async () => { const t = document.getElementById('reply').value.trim(); if (!t) return; await api(`/api/flags/${f.id}`, { reply: t }); document.getElementById('reply').value = ''; await refresh(); route(true); toast('Reply added.'); })}>Reply</button>
      ${['done', 'wontfix'].includes(f.status) ? (verdict ? '' : `<button class="btn" ${on(async () => { await api(`/api/flags/${f.id}`, { status: 'open' }); await refresh(); route(true); toast('Reopened.'); })}>Reopen</button>`)
        : `<button class="btn primary" ${working || state.agent.running ? 'disabled' : ''} ${on(async () => { const t = document.getElementById('reply').value.trim(); if (t) await api(`/api/flags/${f.id}`, { reply: t }); sendToAgent([f.id]); })}>${working ? 'Agent is on it' : state.agent.running ? 'Agent busy' : 'Send to agent'}</button>`}
    </div></div>`;
  const n = (f.thread || []).length;
  if (fixed) {
    const openT = review.open.has('thread');
    h += `<div class="sec">Conversation · ${n} <button ${on(() => { openT ? review.open.delete('thread') : review.open.add('thread'); renderFlag(f); })}>${openT ? 'Hide' : 'Show'}</button></div>`;
    if (openT) h += `<div class="fd" style="padding-top:8px">${thread || '<div class="small muted">No messages.</div>'}</div>${replyBox}`;
  } else {
    h += `<div class="sec">Conversation</div><div class="fd" style="padding-top:8px">${thread || '<div class="small muted">Nothing yet. The agent writes here when it starts, asks or finishes.</div>'}</div>${replyBox}`;
  }
  // 6. the verdict, always in reach
  if (verdict) {
    h += '<div style="height:84px"></div>';
    h += `<div class="actions"><button class="btn" ${on(() => notQuite(f))}>Not quite</button><button class="btn primary" ${on(async () => { await api(`/api/flags/${f.id}`, { reviewed: true }); await refresh(); toast('Approved.'); location.hash = '#/inbox'; })}>Looks good</button></div>`;
  }
  // the verdict bar and the tab bar both sit at the bottom: the tabs give way while a verdict is due
  $tabs.hidden = verdict; document.body.classList.toggle('no-tabs', verdict);
  $app.innerHTML = h;
  for (const m of $app.querySelectorAll('.vis-mount')) { const v = review.vis.get(Number(m.dataset.i)); if (v) m.appendChild(v); }
  const c = review.data;
  if ((f.commit || (wantsPending(f) && review.hash === 'WORKTREE')) && c && !c.failed) {
    c.docs.forEach((d, i) => { if (review.open.has(i)) loadDiff(d, i, f); });
    c.files.forEach((x, i) => { if (review.open.has(1000 + i)) loadDiff({ ...x, kind: 'file', qn: x.path, file: true }, 1000 + i, f); });
  }
}

// the uncommitted changes, on a flag no commit names
function pendingHtml(f) {
  if (!wantsPending(f)) return '';
  let h = '<div class="sec">What changed · not committed</div>';
  const c = review.hash === 'WORKTREE' && review.forFlag === f.id ? review.data : null;
  if (!c) return h + '<div class="loading">Reading the uncommitted changes…</div>';
  if (c.failed) return h + '<div class="empty">Could not read the working tree.</div>';
  if (!c.docs.length && !c.files.length) return h + `<div class="pad small muted">No commit names this flag and nothing is changed but not committed: an answer, nothing to change, or a fix that went into another commit. ${f.context?.from === 'app' ? 'Check it in the app, or with the picture above.' : 'Check it in the app or the IDE.'}</div>`;
  h += `<div class="banner warn" style="margin:0 12px 8px;border-radius:10px">No commit names this flag yet. Below is everything changed but not committed in the project right now: the fix is probably here, perhaps next to other work. It is not safe until it is committed.</div>`;
  c.docs.forEach((d, i) => { h += docCardHtml(d, i, f); });
  if (c.files.length) {
    const showFiles = review.open.has('files') || !c.docs.length;
    h += `<div class="sec">Other files · ${c.files.length} ${c.docs.length ? `<button ${on(() => { showFiles ? review.open.delete('files') : review.open.add('files'); renderFlag(f); })}>${showFiles ? 'Hide' : 'Show'}</button>` : ''}</div>`;
    if (showFiles) c.files.forEach((x, i) => { h += docCardHtml({ ...x, kind: 'file', qn: x.path, file: true }, 1000 + i, f); });
  }
  return h;
}

// ---------------------------------------------------------------- review a commit

const docCache = new Map(); // `${path}@${side}` → decoded unit (or null)
async function unitAt(path, side) {
  const k = `${path}@${side}`;
  if (!docCache.has(k)) docCache.set(k, api(`/api/unitat?path=${enc(path)}&side=${side}`).then((r) => r.doc).catch(() => null));
  return docCache.get(k);
}
// any document as text: MDL from mxcli when it can describe the kind, else its stored properties
async function textAt(d, side) {
  if (!side) return '';
  if (!['domainmodel'].includes(d.kind)) {
    try { const r = await api(`/api/describeat?side=${side}&kind=${enc(d.kind)}&qn=${enc(d.qn)}`); if (r.ok && r.text.trim()) return r.text; } catch { /* fall back */ }
  }
  const u = await unitAt(d.path, side);
  if (!u) return '';
  if (u.$Type === 'DomainModels$DomainModel') return domainText(u);
  const strip = (x) => (Array.isArray(x) ? x.map(strip) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => !['$ID', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId'].includes(k)).map(([k, v]) => [k, strip(v)])) : x);
  return JSON.stringify(strip(u), null, 1);
}

const review = { hash: null, data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map() };
const PICTURE = new Set(['microflow', 'nanoflow', 'domainmodel', 'page', 'snippet', 'layout', 'enumeration']);
// flows open on their steps, pages on the preview, the rest on the picture or text
const defaultMode = (d) => (d.file ? 'diff' : PV.has(d.kind) ? 'preview' : PICTURE.has(d.kind) && !FLOWS.has(d.kind) ? 'picture' : 'diff');

async function viewReview(hash, flagId, my) {
  const f = flagId ? state.flags.find((x) => x.id === flagId) : null;
  if (review.hash !== hash) Object.assign(review, { hash, data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map() });
  else review.diffs.clear(); // their buttons belonged to the last render
  if (!review.data) {
    $app.innerHTML = header('Review changes', `commit ${hash.slice(0, 7)}`, { back: f ? `#/flag/${f.id}` : '#/changes' }) + '<div class="loading">Reading the commit…</div>';
    review.data = await api(`/api/m/commit?hash=${enc(hash)}`);
    if (my !== routeSeq) return;
    if (review.data.docs.length === 1) review.open.add(0);
  }
  renderReview(f);
}

function renderReview(f) {
  if (f) return renderFlag(f);
  const c = review.data;
  const docs = c.docs, files = c.files;
  let h = header('Review changes', `commit ${c.short} · ${ago(c.at)} · ${docs.length} document${docs.length === 1 ? '' : 's'}`, { back: f ? `#/flag/${f.id}` : '#/changes' });
  h += '<div style="padding:12px 0 4px">';
  if (f) {
    const last = [...(f.thread || [])].reverse().find((m) => m.by === 'agent');
    h += `<div class="card" style="flex-direction:column;gap:6px"><span class="small muted">Your flag · ${esc(f.kind)}</span><span class="ttl">${esc(f.note)}</span>${last ? `<span class="q">Agent: ${esc(last.text)}</span>` : ''}</div>`;
    if (f.reviewed) h += `<div class="banner ok" style="margin:0 12px 8px;border-radius:10px;border:0">Reviewed ${esc(ago(f.reviewed))}.</div>`;
    if (f.context?.from === 'app') h += `<div class="sec">On screen</div><div style="padding:0 12px">${screenCard(f)}</div>`;
  } else {
    const flagCommit = on(() => {
      const anchors = docs.filter((d) => d.status !== 'D').map((d) => ({ doc: { type: d.kind, qn: d.qn, module: d.module } }));
      const [first, ...also] = anchors.length ? anchors : [{ doc: { type: 'project', qn: state.project.replace(/\.mpr$/, '') } }];
      flagSheet(first.doc ? { ...first, element: null } : first, { label: `commit ${c.short} · ${oneLine(c.subject, 60)}`, context: reviewContext(c), title: 'Flag this commit', also, snapshot: `Commit ${c.hash}: ${c.subject}\nDocuments: ${docs.map((d) => `${d.qn} (${STATUS_WORD[d.status] || d.status})`).join(', ')}` });
    });
    h += `<div class="card" style="flex-direction:column;gap:4px"><span class="ttl">${esc(c.subject)}</span>${c.flags.length ? `<span class="small muted">Resolves ${c.flags.map((id) => `<a href="#/flag/${id}">${esc(state.flags.find((x) => x.id === id)?.note ? oneLine(state.flags.find((x) => x.id === id).note, 40) : id)}</a>`).join(', ')}</span>` : ''}
      <button class="btn" style="align-self:flex-start;margin-top:6px" ${flagCommit}>${svg(I.flag, 16)} Flag this commit</button></div>`;
  }
  h += '<div class="sec">What changed</div>';
  if (!docs.length) h += '<div class="empty">No model documents changed in this commit.</div>';
  docs.forEach((d, i) => { h += docCardHtml(d, i, f); });
  if (files.length) {
    h += `<div class="sec">Other files · ${files.length}</div>`;
    files.forEach((x, i) => { h += docCardHtml({ ...x, kind: 'file', qn: x.path, file: true }, 1000 + i, f); });
  }
  h += '</div>';
  if (f && f.status === 'done' && !f.reviewed) {
    h += `<div class="actions"><button class="btn" ${on(() => notQuite(f))}>Not quite</button><button class="btn primary" ${on(async () => { await api(`/api/flags/${f.id}`, { reviewed: true }); await refresh(); toast('Marked reviewed.'); location.hash = '#/inbox'; })}>Looks good</button></div>`;
  }
  $app.innerHTML = h;
  for (const m of $app.querySelectorAll('.vis-mount')) { const v = review.vis.get(Number(m.dataset.i)); if (v) m.appendChild(v); }
  // load the diffs of open cards
  docs.forEach((d, i) => { if (review.open.has(i)) loadDiff(d, i, f); });
  files.forEach((x, i) => { if (review.open.has(1000 + i)) loadDiff({ ...x, kind: 'file', qn: x.path, file: true }, 1000 + i, f); });
}

// The screen before and after the fix, with a slider between them. "Before" is the same spot
// photographed by a real browser the moment the flag arrived (like for like with the after picture),
// or the tester's own screenshot when there is no such picture; the tester's screenshot is always one
// tap away. The flagged widget is boxed dashed on the before side, what the fix added or changed green
// on the after side.
function screenCard(f) {
  const a = f.afterShot, bs = f.beforeShot?.file ? f.beforeShot : null;
  const capture = (label, which = 'after') => `<button class="btn" ${on(async (btn) => {
    if (btn) { btn.disabled = true; btn.textContent = 'Capturing… (up to a minute)'; }
    try { const r = await api(`/api/flags/${f.id}/capture${which === 'before' ? '?which=before' : ''}`, {}); toast(r?.file ? `Captured the screen ${which === 'before' ? 'as it is now' : 'after the fix'}.` : `No picture: ${oneLine(r?.note || '', 80)}`); }
    catch (e) { toast(e.message); }
    await refresh(); route(true);
  })}>${label}</button>`;
  const box = (r, cls) => `<span class="shot-box ${cls}" style="left:${(r.x * 100).toFixed(2)}%;top:${(r.y * 100).toFixed(2)}%;width:${(r.w * 100).toFixed(2)}%;height:${(r.h * 100).toFixed(2)}%" title="${esc(r.name)}"></span>`;
  const t = (s) => (s?.at ? `&t=${enc(s.at)}` : '');
  const beforeSrc = bs ? `/api/flags/${f.id}/screenshot?which=before${t(bs)}` : f.screenshot ? `/api/flags/${f.id}/screenshot` : '';
  const beforeBoxes = bs ? (bs.rects || []).filter((r) => !r.below && r.name === bs.anchor).map((r) => box(r, 'anchor')).join('') : '';
  const theirs = f.screenshot && bs ? `<details class="shot-theirs"><summary>What the tester saw (their own screenshot)</summary><img class="shot-one" src="/api/flags/${f.id}/screenshot" alt="What the tester saw"></details>` : '';
  const beforeLine = bs ? `Before: the same spot in a real browser as ${esc(bs.user || '?')}, ${esc(ago(bs.at))}${bs.replayed ? ', scrolled to where the tester was' : ''}.${bs.note ? ` ${esc(bs.note)}` : ''}` : f.screenshot ? 'Before: the tester\'s own screenshot (redrawn in their browser, so icons and some colours can be off).' : '';
  if (!a?.file) {
    return `<div class="shot">${beforeSrc ? `<div class="shot-cmp"><img class="shot-after" src="${beforeSrc}" alt="Before"><div class="shot-boxes">${beforeBoxes}</div></div><div class="small muted" style="margin:6px 0 8px">${beforeLine}</div>` : ''}
      ${theirs}
      ${a?.note ? `<div class="banner" style="border-radius:10px;margin-bottom:8px">No after picture: ${esc(a.note)} The Structure tab of each page below shows the change as a mock-up.</div>` : `<div class="small muted" style="margin-bottom:8px">${f.status === 'done' ? (f.commit ? 'The after picture is taken automatically within half a minute.' : 'The after picture is taken automatically once a commit names this flag. Capture now photographs the app as it runs now, uncommitted fix included; changed widgets are boxed only once there is a commit.') : 'An after picture is taken when the agent finishes.'}</div>`}
      <div class="row" style="display:flex;gap:8px;flex-wrap:wrap">${capture(a?.note ? 'Try again' : 'Capture now')}${!bs && f.status !== 'done' ? capture('Photograph it as it is now', 'before') : ''}</div></div>`;
  }
  const changed = new Set(a.changed || []);
  const afterBoxes = (a.rects || []).filter((r) => !r.below && (changed.has(r.name) || !bs)).map((r) => box(r, r.name === a.anchor && !changed.has(r.name) ? 'anchor' : '')).join('');
  const below = (a.rects || []).filter((r) => r.below).length;
  return `<div class="shot">
    <div class="shot-cmp" style="--pos:50%">
      <img class="shot-after" src="/api/flags/${f.id}/screenshot?which=after${t(a)}" alt="After the fix">
      <div class="shot-boxes">${afterBoxes}</div>
      ${beforeSrc ? `<div class="shot-before"><img src="${beforeSrc}" alt="Before"><div class="shot-boxes">${beforeBoxes}</div></div>` : ''}
      ${beforeSrc ? '<span class="shot-line"></span><span class="shot-tag b">Before</span><span class="shot-tag a">After</span>' : ''}
    </div>
    ${beforeSrc ? '<input class="shot-range" type="range" min="0" max="100" value="50" aria-label="Before and after">' : ''}
    <div class="small muted" style="margin:6px 0 8px">${beforeLine ? beforeLine + '<br>' : ''}After: <span class="mono">${esc(a.url || '/')}</span> as ${esc(a.user || '?')}, ${esc(ago(a.at))}${a.replayed ? ', same scroll' : ''}.
      ${changed.size ? `Boxed: ${esc((a.found || []).filter((n) => changed.has(n)).join(', ') || 'none on this screen')}.` : ''}
      ${below ? `${below} more below the fold.` : ''}${(a.removed || []).length ? ` Removed: ${esc(a.removed.join(', '))}.` : ''}${a.note ? ` ${esc(a.note)}` : ''}</div>
    ${theirs}
    ${capture('Capture again')}</div>`;
}
document.addEventListener('input', (e) => {
  const r = e.target.closest?.('.shot-range');
  if (r) r.previousElementSibling?.style.setProperty('--pos', r.value + '%');
});

const STATUS_WORD = { A: 'added', M: 'changed', D: 'deleted' };
function docCardHtml(d, i, f) {
  const isOpen = review.open.has(i);
  const diff = review.diffs.get(i);
  const count = diff ? diff.count : '';
  return `<div class="doc"><button class="h" aria-expanded="${isOpen}" ${on(() => { isOpen ? review.open.delete(i) : review.open.add(i); renderReview(f); })}>
    ${d.file ? '<span class="dk" style="background:#64748b">F</span>' : docBadge(d.kind)}
    <span class="b"><b>${esc(d.file ? d.path.split('/').pop() : d.qn)}</b><small>${esc(d.file ? d.path : d.kind)} · ${STATUS_WORD[d.status] || d.status}</small></span>
    <span class="cnt">${count}</span><span class="chev">${svg(isOpen ? I.up : I.down, 18)}</span></button>
    ${isOpen ? `<div class="body" id="diff-${i}">${diff ? diff.html : '<div class="loading">Loading the diff… (the first look at a revision unpacks the model, a few seconds)</div>'}</div>` : ''}
  </div>`;
}

async function loadDiff(d, i, f) {
  if (review.diffs.has(i) && review.diffs.get(i).mode === (review.mode.get(i) || defaultMode(d))) return;
  const c = review.data;
  const before = d.status === 'A' ? null : c.parent, after = d.status === 'D' ? null : c.hash;
  const mode = review.mode.get(i) || defaultMode(d);
  let html = '', count = '';
  const setMode = (m) => on(() => { review.mode.set(i, m); review.diffs.delete(i); loadDiff(d, i, f); });
  const top = PICTURE.has(d.kind) && !d.file
    ? `<div class="seg seg-top" role="tablist" style="position:static">${PV.has(d.kind) ? `<button role="tab" aria-selected="${mode === 'preview'}" ${setMode('preview')}>Preview</button>` : ''}<button role="tab" aria-selected="${mode === 'picture'}" ${setMode('picture')}>${PV.has(d.kind) ? 'Structure' : 'Picture'}</button><button role="tab" aria-selected="${mode !== 'picture' && mode !== 'preview'}" ${setMode('diff')}>${FLOWS.has(d.kind) ? 'Steps' : 'Text'}</button></div>` : '';
  try {
    if (mode === 'preview') {
      // the page drawn in the app's theme, before and after, changed widgets outlined
      const [bu, au] = await Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]);
      const el = document.createElement('div');
      el.className = 'pv-host';
      const { counts: k } = mountCompare(el, { before: bu, after: au, kind: d.kind, api, revBefore: before, revAfter: after, layout: 'toggle', device: 'phone', onPick: (id, side, ids) => widgetSheet(side === 'before' ? bu : au, id, ids) });
      // a changed widget may look the same (paging, a data source, an action): say what changed in it
      const wl = widgetDiffs(bu, au);
      if (wl.length) {
        const list = document.createElement('div');
        list.className = 'wchg';
        list.innerHTML = `<div class="small muted" style="padding:8px 4px 4px">Inside the changed widgets${wl.every((w) => !w.visible) ? ' (none of it shows in the picture)' : ''}:</div>` + wl.map((w, j) => `<button class="wrow" data-j="${j}"><b>${esc(w.name)}</b> <span class="muted">${esc(w.type)}</span><span class="dt">${esc(w.rows.slice(0, 3).map(([kk, b, a]) => `${kk}: ${oneLine(String(b ?? '—'), 30)} → ${oneLine(String(a ?? '—'), 30)}`).join(' · '))}${w.rows.length > 3 ? ` · ${w.rows.length - 3} more` : ''}</span></button>`).join('');
        list.addEventListener('click', (e) => { const b = e.target.closest('.wrow'); if (b) { const w = wl[+b.dataset.j]; detailSheet({ title: w.name, kind: w.type, op: '~', rows: w.rows }); } });
        el.appendChild(list);
      }
      review.vis.set(i, el);
      count = k ? `${k.added ? `<span class="plus">+${k.added}</span> ` : ''}${k.removed ? `<span class="minus">−${k.removed}</span> ` : ''}${k.changed ? `<span class="tilde">~${k.changed}</span>` : ''}` : '';
      html = top + `<div class="vis-mount" data-i="${i}"></div>`;
    } else if (mode === 'picture') {
      const [bu, au] = await Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]);
      const v = (FLOWS.has(d.kind) ? flowVisual : d.kind === 'domainmodel' ? domainVisual : d.kind === 'enumeration' ? enumVisual : pageVisual)(bu, au, detailSheet);
      review.vis.set(i, v.el);
      const k = v.counts || {};
      count = `${k['+'] ? `<span class="plus">+${k['+']}</span> ` : ''}${k['-'] ? `<span class="minus">−${k['-']}</span> ` : ''}${k['~'] ? `<span class="tilde">~${k['~']}</span>` : ''}`;
      html = top + `<div class="vis-mount" data-i="${i}"></div>`;
    } else if (FLOWS.has(d.kind)) {
      const [bu, au] = await Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]);
      const ds = diffSteps(buildSteps(bu), buildSteps(au));
      const add = ds.filter((s) => s.op === '+').length, del = ds.filter((s) => s.op === '-').length, chg = ds.filter((s) => s.op === '~').length;
      count = `${add ? `<span class="plus">+${add}</span> ` : ''}${del ? `<span class="minus">−${del}</span> ` : ''}${chg ? `<span class="tilde">~${chg}</span>` : ''}`;
      const shown = mode === 'diff' ? ds : mode === 'before' ? ds.filter((s) => s.op !== '+').map((s) => (s.op === '~' ? { ...s.before, op: '' } : { ...s, op: '' })) : ds.filter((s) => s.op !== '-').map((s) => ({ ...s, op: '' }));
      const tabs = ['diff', 'before', 'after'].map((m) => `<button role="tab" aria-selected="${mode === m}" ${on(() => { review.mode.set(i, m); review.diffs.delete(i); loadDiff(d, i, f); })}>${m[0].toUpperCase() + m.slice(1)}</button>`).join('');
      html = top + `<div class="seg" role="tablist" style="position:static">${tabs}</div><div class="steps">${shown.map((s) => stepRow(s, { review: { d, f, c } })).join('')}</div>`;
      if (!ds.some((s) => s.op)) html += '<div class="loading">Only positions or layout changed: no step differs.</div>';
    } else {
      let a, b;
      if (d.file) {
        const [x, y] = await Promise.all([before ? api(`/api/fileat?path=${enc(d.path)}&side=${before}`) : { text: '' }, after ? api(`/api/fileat?path=${enc(d.path)}&side=${after}`) : { text: '' }]);
        if (x.binary || y.binary) { html = '<div class="loading">A binary file.</div>'; }
        a = x.text || ''; b = y.text || '';
      } else [a, b] = await Promise.all([textAt(d, before), textAt(d, after)]);
      if (!html) {
        const lines = diffLines(a, b);
        const add = lines.filter((l) => l.op === '+').length, del = lines.filter((l) => l.op === '-').length;
        count = `${add ? `<span class="plus">+${add}</span> ` : ''}${del ? `<span class="minus">−${del}</span>` : ''}`;
        html = top + `<div class="ld">${lines.map((l) => `<div class="${{ '+': 'a', '-': 'd', fold: 'f', '': '' }[l.op] ?? ''}">${esc(l.text) || ' '}</div>`).join('')}</div>`;
      }
    }
    if (!d.file) html += `<div class="tools">${d.status !== 'D' ? `<a class="btn" href="#/doc/${enc(d.kind)}/${enc(d.qn)}">Open</a>` : ''}<button class="btn" ${on(() => flagSheet({ doc: { type: d.kind, qn: d.qn, module: d.module } }, { label: d.qn, context: reviewContext(c), title: 'Flag this document' }))}>${svg(I.flag, 16)} Flag</button></div>`;
  } catch (e) { html = `<div class="loading">Could not load the diff: ${esc(e.message)}</div>`; }
  review.diffs.set(i, { html, count, mode });
  if (f ? location.hash === `#/flag/${f.id}` : location.hash.startsWith('#/review/' + c.hash.slice(0, 7))) renderReview(f);
}

// The property differences of each widget a page change kept but changed, for the list under the
// preview. Child widgets are compared on their own; property names of pluggable widgets come from
// their type's PropertyKey.
const WIDGET_RE = /^(Forms\$(?!Page$|Snippet$|Layout$)|CustomWidgets\$CustomWidget$)/;
const NOISE = new Set(['$ID', '$Type', 'TypePointer', 'Type', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId']);
function widgetDiffs(B, A) {
  if (!B || !A) return [];
  const collect = (d) => { const m = new Map(); const w = (o) => { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(w); if (o.$ID && 'Name' in o && WIDGET_RE.test(o.$Type || '')) m.set(o.$ID, o); for (const k in o) if (k !== 'Type') w(o[k]); }; w(d); return m; };
  const wb = collect(B), wa = collect(A), ids = new Set([...wb.keys(), ...wa.keys()]);
  const leaves = (o) => {
    const keys = new Map();
    const tw = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(tw); if (x.$ID && x.PropertyKey) keys.set(x.$ID, x.PropertyKey); Object.values(x).forEach(tw); };
    tw(o.Type);
    const out = new Map();
    const walk = (x, path) => {
      if (x && typeof x === 'object' && x !== o && x.$ID && ids.has(x.$ID)) return; // a child widget
      if (Array.isArray(x)) { const items = x.filter((y) => typeof y !== 'number' || x.indexOf(y) > 0); if (!items.length) return; items.forEach((y, n) => walk(y, path)); if (items.every((y) => typeof y !== 'object')) out.set(path, items.join(', ')); return; }
      if (x && typeof x === 'object') {
        const seg = x.TypePointer && keys.get(x.TypePointer);
        for (const [k, v] of Object.entries(x)) if (!NOISE.has(k)) walk(v, seg ? seg : path ? `${path}.${k}` : k);
        return;
      }
      if (x === '' || x == null) return;
      const p = path.replace(/\.(PrimitiveValue|Value|Expression|Text|Translations|Items|Object|Properties)(?=\.|$)/g, '');
      out.set(p || path, out.has(p || path) ? `${out.get(p || path)}; ${x}` : String(x));
    };
    walk(o, '');
    return out;
  };
  const res = [];
  for (const [id, a] of wa) {
    const b = wb.get(id);
    if (!b) continue;
    const lb = leaves(b), la = leaves(a), rows = [];
    for (const k of new Set([...lb.keys(), ...la.keys()])) if (lb.get(k) !== la.get(k)) rows.push([k, lb.get(k), la.get(k)]);
    if (!rows.length) continue;
    const visible = rows.some(([k]) => /caption|text|label|class|style|icon|image|title|placeholder|content/i.test(k));
    res.push({ name: a.Name || '(unnamed)', type: String(a.$Type).split('$').pop(), rows: rows.slice(0, 40), visible });
  }
  return res;
}

function detailSheet(x) {
  const val = (v) => (v === undefined ? '<span class="faint">—</span>' : esc(oneLine(String(v), 200)) || '<span class="faint">(empty)</span>');
  openSheet(`<h2>${esc(x.title)}</h2><div class="small muted" style="margin:-6px 0 10px">${esc(x.kind || '')} · <span class="op-${x.op === '+' ? 'add' : x.op === '-' ? 'del' : 'chg'}-t">${esc(OP_WORD[x.op] || '')}</span></div>
    ${x.detail ? `<div class="vis-det">${esc(x.detail)}</div>` : ''}
    ${x.rows?.length ? `<table class="vis-rows"><tr><th></th><th>Before</th><th>After</th></tr>${x.rows.map(([k, b, a]) => `<tr><td>${esc(k)}</td><td class="b">${val(b)}</td><td class="a">${val(a)}</td></tr>`).join('')}</table>` : x.op === '~' ? '<div class="small muted">Only settings the diagram does not show changed. The Steps or Text tab has the full difference.</div>' : ''}
    <button class="btn block" ${on(closeSheet)}>Close</button>`);
}

const reviewContext = (c) => ({ from: 'review', commits: [c.hash.slice(0, 12)], before: c.parent?.slice(0, 12), after: c.hash.slice(0, 12) });

function notQuite(f) {
  openSheet(`<h2>Not quite</h2><label class="l" for="nq">Tell the agent what is still wrong. The flag goes back to it as open, with this commit in the thread.</label>
    <textarea id="nq" placeholder="What should be different?"></textarea>
    <button class="btn primary block" ${on(async () => {
      const t = document.getElementById('nq').value.trim(); if (!t) return;
      await api(`/api/flags/${f.id}`, { reply: `Not quite (after ${f.commit?.hash || 'the change'}): ${t}`, status: 'open' });
      closeSheet(); await refresh(); toast('Sent back: the flag is open again.'); location.hash = `#/flag/${f.id}`;
    })}>Reopen the flag</button>
    <button class="btn block" ${on(async () => {
      const t = document.getElementById('nq').value.trim(); if (!t) return;
      await api(`/api/flags/${f.id}`, { reply: `Not quite (after ${f.commit?.hash || 'the change'}): ${t}`, status: 'open' });
      closeSheet(); await refresh(); sendToAgent([f.id]);
    })}>Reopen and send to the agent now</button>`);
}

// ---------------------------------------------------------------- steps

function stepRow(s, ctx) {
  const pad = 14 + s.depth * 20;
  const guide = s.depth ? `background-image:linear-gradient(#d0d5dd,#d0d5dd);background-size:2px 100%;background-position:${pad - 11}px 0;` : '';
  if (s.label) return `<div class="lab" style="padding-left:${pad}px;${guide}">${esc(s.label)}</div>`;
  const opc = { '+': 'op-add', '-': 'op-del', '~': 'op-chg' }[s.op] || '';
  const flags = ctx.flagsByEl?.get(s.id) || [];
  const sel = ctx.sel === s.id ? 'sel' : '';
  return `<button class="step ${opc} ${sel} ${s.disabled ? 'disabled' : ''}" id="s-${esc(s.id)}" style="padding-left:${pad}px;${guide}" ${on(() => stepSheet(s, ctx))}>
    ${stepBadge(s.kind)}<span class="b"><span class="tt">${esc(oneLine(s.title, 120))}${s.disabled ? ' (disabled)' : ''}</span>${s.detail ? `<span class="dt">${esc(oneLine(s.detail, 160))}</span>` : ''}${s.op === '~' && s.was ? `<span class="was">${esc(oneLine(s.was, 160))}</span>` : ''}</span>
    ${flags.length ? `<span class="fl">⚑ ${flags.length}</span>` : ''}</button>`;
}

function goesHref(qn) {
  if (!qn) return '';
  const node = flatTree().find((n) => n.qn === qn);
  return node ? `#/doc/${node.type}/${enc(qn)}` : '';
}

function stepSheet(s, ctx) {
  const before = s.op === '~' ? new Map(s.before.props) : null;
  const changed = new Set(s.changedProps || []);
  const props = s.props.length ? `<dl class="kv">${s.props.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="${changed.has(k) ? 'ch' : ''}">${esc(v)}${before && changed.has(k) && before.has(k) ? `\n<s style="color:var(--del-ink)">${esc(before.get(k))}</s>` : ''}</dd>`).join('')}</dl>` : '';
  const goes = s.goes ? goesHref(s.goes) : '';
  const doc = ctx.review ? { type: ctx.review.d.kind, qn: ctx.review.d.qn, module: ctx.review.d.module } : ctx.doc;
  const flags = ctx.flagsByEl?.get(s.id) || [];
  const opWord = { '+': 'Added in this commit', '-': 'Removed in this commit', '~': 'Changed in this commit' }[s.op];
  openSheet(`<h2>${stepBadge(s.kind)}<span>${esc(oneLine(s.title, 80))}</span></h2>
    ${opWord ? `<div class="small" style="font-weight:600;color:${s.op === '+' ? 'var(--add-ink)' : s.op === '-' ? 'var(--del-ink)' : '#b54708'}">${opWord}</div>` : ''}
    ${s.detail ? `<div class="mono" style="color:var(--ink);white-space:pre-wrap">${esc(s.detail)}</div>` : ''}
    ${goes ? `<a class="btn" href="${goes}" ${on(() => { closeSheet(); location.hash = goes; })}>Go to ${esc(short(s.goes))} ${svg(I.chev, 16)}</a>` : s.goes ? `<div class="small muted">Goes to ${esc(s.goes)}</div>` : ''}
    ${flags.map((f) => `<a class="card" style="margin:0;width:100%" href="#/flag/${f.id}" ${on(() => { closeSheet(); location.hash = `#/flag/${f.id}`; })}><span class="b"><span class="meta"><span class="chip ${f.status}">${STATUS_LABEL[f.status]}</span></span><span class="ttl">${esc(f.note)}</span></span></a>`).join('')}
    ${props ? `<details${s.op === '~' ? ' open' : ''}><summary class="small" style="min-height:32px">Properties</summary>${props}</details>` : ''}
    <div id="askout"></div>
    <div class="row">
      ${s.op === '-' ? '' : `<button class="btn" ${on(() => askAbout(doc, s))}>? Ask</button>`}
      <button class="btn primary" ${on(() => flagSheet({ doc, element: { kind: 'activity', id: s.id, label: oneLine(s.title, 80) } }, { label: `${short(doc.qn)} › ${oneLine(s.title, 60)}`, context: ctx.review ? reviewContext(ctx.review.c) : undefined, snapshot: [s.title, s.detail].filter(Boolean).join('\n') }))}>${svg(I.flag, 16)} Flag this step</button>
    </div>`);
}

async function askAbout(doc, s) {
  const out = document.getElementById('askout');
  const q = prompt(`Ask about “${oneLine(s.title, 50)}”`, 'Why is this here, and what would break without it?');
  if (!q) return;
  out.innerHTML = '<div class="msg agent">Thinking… (a read-only Claude looks at the model and the project notes)</div>';
  try {
    const mdl = (await api(`/api/describe?kind=${enc(doc.type)}&qn=${enc(doc.qn)}`).catch(() => ({}))).text || '';
    let r = await api('/api/ask', { question: q, qn: doc.qn, kind: doc.type, element: s.title, mdl });
    while (r.running) {
      await new Promise((res) => setTimeout(res, 1500));
      r = await api(`/api/ask/${r.id}`);
      const last = r.log.filter((l) => l.kind === 'text').pop();
      if (document.getElementById('askout') !== out) return;
      out.innerHTML = `<div class="msg agent">${esc(last?.text || 'Thinking…')}</div>`;
    }
    out.innerHTML = `<div class="msg agent">${esc(r.result || r.log.filter((l) => l.kind === 'text').pop()?.text || 'No answer.')}</div>`;
  } catch (e) { out.innerHTML = `<div class="msg agent">${esc(e.message)}</div>`; }
}

function flagSheet(anchor, { label, context, snapshot, title = 'Flag this', also } = {}) {
  openSheet(`<h2>${esc(title)}</h2><div class="mono" style="background:var(--bg);border-radius:8px;padding:8px 10px">${esc(label)}</div>
    <label class="l" for="fk">Kind</label>
    <select id="fk" style="height:44px;border:1px solid var(--line);border-radius:8px;padding:0 8px;background:#fff"><option value="change">Change: make it do something different</option><option value="bug">Bug: it is wrong</option><option value="question">Question: explain or advise</option></select>
    <label class="l" for="fn">What should be different? Write it as you would to a colleague.</label>
    <textarea id="fn" rows="4"></textarea>
    <button class="btn primary block" ${on(async () => {
      const note = document.getElementById('fn').value.trim(); if (!note) return toast('Write a note first.');
      try {
        const fl = await api('/api/flags', { kind: document.getElementById('fk').value, note, anchor, context, snapshot, ...(also?.length ? { also } : {}) });
        closeSheet(); await refresh(); toast(`Flag raised on ${oneLine(label, 40)}.`);
        if (location.hash.startsWith('#/doc/')) route(true);
        return fl;
      } catch (e) { toast(e.message); }
    })}>Raise flag</button>`);
}

// ---------------------------------------------------------------- a document

let treeLoad = null;
async function loadTree() {
  if (!state.tree) state.tree = await (treeLoad ||= api('/api/tree'));
  return state.tree;
}
let flat = null;
function flatTree() {
  if (flat || !state.tree) return flat || [];
  flat = [];
  const walk = (n, mod) => {
    const m = n.type === 'module' ? n.label : mod;
    if (n.qualifiedName && n.describable !== undefined && !['module', 'navprofile', 'navigation', 'settings', 'projectsecurity'].includes(n.type)) flat.push({ qn: n.qualifiedName, type: n.type, name: n.label, module: m });
    (n.children || []).forEach((c) => walk(c, m));
  };
  (Array.isArray(state.tree) ? state.tree : [state.tree]).forEach((n) => walk(n, ''));
  return flat;
}

async function viewDoc(kind, qn, el, my) {
  const flagsHere = state.flags.filter((f) => f.anchor?.doc?.qn === qn && !['done', 'wontfix'].includes(f.status));
  const docAnchor = { type: kind, qn, module: qn.split('.')[0] };
  const right = `<button class="ib" aria-label="Flag ${esc(qn)}" ${on(() => flagSheet({ doc: docAnchor }, { label: qn, title: 'Flag this document' }))}>${svg(I.flag)}</button>`;
  const APP_KIND = { settings: 'settings', navigation: 'navigation', navprofile: 'navigation profile', projectsecurity: 'project security', userrole: 'user role', demouser: 'demo user' };
  const sub = APP_KIND[kind] ? `App · ${APP_KIND[kind]}` : `${qn.split('.')[0]} · ${kind}`;
  $app.innerHTML = header(APP_KIND[kind] ? qn : short(qn), sub, { back: APP_KIND[kind] ? '#/browse?m=@app' : '#/browse', right }) + '<div class="loading">Loading…</div>';
  loadTree().catch(() => {});
  // flows open on their steps, pages on the preview, the domain model and enumerations on a picture
  const tabs = FLOWS.has(kind) ? ['steps', 'mdl'] : PV.has(kind) ? ['preview', 'picture', 'mdl'] : ['domainmodel', 'enumeration', 'entity', 'association'].includes(kind) ? ['picture', 'mdl'] : [];
  const tab = docTab.get(qn) || tabs[0] || 'mdl';
  const TAB_LABEL = { steps: 'Steps', preview: 'Preview', picture: PV.has(kind) ? 'Structure' : 'Picture', mdl: ['domainmodel', 'entity', 'association'].includes(kind) ? 'Text' : 'MDL' };
  const seg = tabs.length ? `<div class="seg" role="tablist">${tabs.map((t) => `<button role="tab" aria-selected="${tab === t}" ${on(() => { docTab.set(qn, t); route(true); })}>${TAB_LABEL[t]}</button>`).join('')}</div>` : '';
  let body = '', mount = null;
  if (tab === 'preview' || tab === 'picture') {
    const u = await api(`/api/unit?kind=${enc(kind)}&qn=${enc(qn)}`);
    if (my !== routeSeq) return;
    const host = document.createElement('div');
    if (tab === 'preview') {
      host.className = 'docpv';
      const ids = new Set();
      const w = (o) => { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(w); if (o.$ID && 'Name' in o && WIDGET_RE.test(o.$Type || '')) ids.add(o.$ID); for (const k in o) if (k !== 'Type') w(o[k]); };
      w(u.doc);
      mount = () => mountPreview(host, { getDoc: () => u.doc, kind, api, device: 'phone', onSelect: (id) => { if (id) widgetSheet(u.doc, id, ids); } });
      body = '<div class="small muted pad" style="padding-bottom:0">Placeholder data, every widget shown. Tap a widget for what it points at.</div>';
    } else {
      const v = (PV.has(kind) ? pageVisual : kind === 'enumeration' ? enumVisual : domainVisual)(null, u.doc, detailSheet);
      host.appendChild(v.el);
      if (kind === 'entity' || kind === 'association') {
        // the whole module's domain model, scrolled to the one you came for
        const nm = short(qn), hit = (u.doc.Entities || []).find((e) => e.Name === nm) || (u.doc.Associations || []).find((a) => a.Name === nm);
        if (hit) setTimeout(() => { const g = host.querySelector(`[data-id="${CSS.escape(hit.$ID)}"]`); if (g) { g.style.outline = '3px solid #2563eb'; g.scrollIntoView?.({ block: 'center', inline: 'center' }); } }, 50);
      }
    }
    body += '<div id="docvis"></div>';
    const prevMount = mount;
    mount = () => { document.getElementById('docvis')?.appendChild(host); prevMount?.(); };
  } else if (tab === 'steps') {
    const u = await api(`/api/unit?kind=${enc(kind)}&qn=${enc(qn)}`);
    if (my !== routeSeq) return;
    const steps = buildSteps(u.doc);
    const flagsByEl = new Map();
    for (const f of flagsHere) for (const a of [f.anchor, ...(f.also || [])]) if (a.element?.id) (flagsByEl.get(a.element.id) || flagsByEl.set(a.element.id, []).get(a.element.id)).push(f);
    const docText = u.doc.Documentation ? `<div class="pad small muted" style="background:#fff;border-bottom:1px solid var(--line2)">${esc(oneLine(u.doc.Documentation, 400))}</div>` : '';
    body = docText + `<div class="steps">${steps.map((s) => stepRow(s, { doc: docAnchor, flagsByEl, sel: el })).join('')}</div>`;
  } else if (kind === 'domainmodel') {
    const u = await api(`/api/unit?kind=domainmodel&qn=${enc(qn)}`);
    if (my !== routeSeq) return;
    body = `<pre class="mdl">${esc(domainText(u.doc))}</pre>`;
  } else {
    const r = await api(`/api/describe?kind=${enc(kind)}&qn=${enc(qn)}`);
    if (my !== routeSeq) return;
    body = `<pre class="mdl">${esc(r.text)}</pre>`;
  }
  const fl = flagsHere.length ? `<div class="sec">Open flags here</div>${flagsHere.map(flagCard).join('')}` : '';
  $app.innerHTML = header(short(qn), sub, { back: '#/browse', right }) + seg + body + `<div id="docnav"></div>` + fl;
  mount?.();
  if (el) document.getElementById('s-' + el)?.scrollIntoView({ block: 'center' });
  fillDocNav(kind, qn, my);
}

// tap a widget in a page preview: what it points at, each one a link
function widgetSheet(doc, id, ids) {
  let o = null;
  const find = (v) => { if (o || !v || typeof v !== 'object') return; if (v.$ID === id) { o = v; return; } Object.values(v).forEach(find); };
  find(doc);
  if (!o) return;
  const nodes = new Map(flatTree().map((n) => [n.qn, n]));
  const goes = new Map();
  const visit = (v) => {
    if (typeof v === 'string') {
      if (!QN_RE.test(v)) return;
      const n = nodes.get(v) || nodes.get(v.split('.').slice(0, 2).join('.'));
      if (n && !/role$/.test(n.type)) goes.set(n.qn, n);
    } else if (v && typeof v === 'object') { if (v !== o && v.$ID && ids.has(v.$ID)) return; Object.values(v).forEach(visit); }
  };
  visit(o);
  const name = o.Name || String(o.$Type || 'Widget').split('$').pop();
  const rows = [...goes.values()].map((n) => `<a class="card" href="#/doc/${enc(n.type)}/${enc(n.qn)}" ${on(() => { closeSheet(); location.hash = `#/doc/${n.type}/${enc(n.qn)}`; })}>${docBadge(n.type)}<span class="b"><span class="ttl">${esc(n.name)}</span><span class="where">${esc(n.qn)}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`).join('');
  openSheet(`<h2><span>${esc(name)}</span></h2><div class="small muted">${esc(String(o.$Type || '').split('$').pop())}</div>${rows || '<div class="small muted" style="padding:8px 0">Nothing to open from this widget.</div>'}`);
}

// "Goes to" (everything this document refers to) and "Used by" (everything that refers to it)
const QN_RE = /^[A-Za-z_]\w*\.[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;
const NAV_ORDER = ['page', 'snippet', 'layout', 'microflow', 'nanoflow', 'workflow', 'entity', 'enumeration'];
const navSort = (a, b) => (NAV_ORDER.indexOf(a.type) + 1 || 99) - (NAV_ORDER.indexOf(b.type) + 1 || 99) || a.qn.localeCompare(b.qn);
// project-level documents (settings, navigation, security, roles, demo users) are not model units
const PROJECT_KINDS = new Set(['settings', 'navigation', 'navprofile', 'projectsecurity', 'userrole', 'demouser']);
async function fillDocNav(kind, qn, my) {
  const slot = document.getElementById('docnav');
  if (!slot) return;
  if (PROJECT_KINDS.has(kind)) { slot.innerHTML = ''; return; }
  const card = (n, sub) => `<a class="card" href="#/doc/${enc(n.type)}/${enc(n.qn)}">${docBadge(n.type)}<span class="b"><span class="ttl">${esc(n.name)}</span><span class="where">${esc(n.qn)}${sub ? ' · ' + esc(sub) : ''}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`;
  const section = (title, rows, more) => rows.length ? `<div class="sec">${title}</div>${rows.slice(0, 6).join('')}${rows.length > 6 ? `<details><summary class="small muted" style="min-height:32px;padding:0 16px">${rows.length - 6} more</summary>${rows.slice(6).join('')}</details>` : ''}` : more || '';
  try {
    await loadTree();
    const nodes = new Map(flatTree().map((n) => [n.qn, n]));
    const [unit, used] = await Promise.all([
      kind === 'domainmodel' ? null : api(`/api/unit?kind=${enc(kind)}&qn=${enc(qn)}`).catch(() => null),
      kind === 'domainmodel' ? [] : api(`/api/refs?qn=${enc(qn)}`).catch(() => []),
    ]);
    if (my !== routeSeq) return;
    const goes = new Map();
    const visit = (v) => {
      if (typeof v === 'string') {
        if (!QN_RE.test(v)) return;
        const n = nodes.get(v) || nodes.get(v.split('.').slice(0, 2).join('.'));
        if (n && n.qn !== qn && !/role$/.test(n.type) && !n.qn.startsWith('System.')) goes.set(n.qn, n);
      } else if (v && typeof v === 'object') Object.values(v).forEach(visit);
    };
    if (unit?.doc) visit(unit.doc);
    const out = [...goes.values()].sort(navSort).map((n) => card(n));
    const ins = used.filter((r) => nodes.get(r.qn)).map((r) => ({ ...nodes.get(r.qn), kind: r.kind })).sort(navSort).map((n) => card(n, n.kind));
    slot.innerHTML = section('Goes to', out) + section('Used by', ins, `<div class="sec">Used by</div><div class="empty">Nothing refers to it.</div>`);
  } catch { slot.innerHTML = ''; }
}
const docTab = new Map();

// ---------------------------------------------------------------- browse

const browseCard = (n, sub = '') => `<a class="card" href="#/doc/${enc(n.type)}/${enc(n.qn)}">${docBadge(n.type)}<span class="b"><span class="ttl">${esc(n.name)}</span><span class="where">${esc(n.qn)}${sub ? ' · ' + esc(sub) : ''}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`;
const TYPE_ORDER = ['domainmodel', 'page', 'snippet', 'layout', 'microflow', 'nanoflow', 'enumeration', 'constant'];
async function viewBrowse(query, my) {
  const mod = parseHash().q.m || '';
  const dir = (parseHash().q.p || '').split('/').filter(Boolean);
  // two folders of our own, as in Studio Pro's App Explorer: the project's settings, navigation and
  // security (@app), and the modules installed from the Marketplace (@market)
  const FOLDER = { '@app': 'App', '@market': 'Marketplace Modules' };
  await loadTree();
  if (my !== routeSeq) return;
  const roots = Array.isArray(state.tree) ? state.tree : [state.tree];
  const isMarket = (m) => !!roots.find((n) => n.type === 'module' && n.label === m)?.marketplace;
  const up = dir.length ? `#/browse?m=${enc(mod)}${dir.length > 1 ? `&p=${enc(dir.slice(0, -1).join('/'))}` : ''}` : mod && isMarket(mod) ? '#/browse?m=@market' : '#/browse';
  const title = dir.length ? dir[dir.length - 1] : FOLDER[mod] || mod || 'Browse';
  const subtitle = mod === '@app' ? 'settings, security, navigation' : mod === '@market' ? 'installed from the Marketplace' : mod ? [isMarket(mod) ? 'Marketplace Modules' : '', mod, ...dir.slice(0, -1)].filter(Boolean).join(' / ') : state.project;
  $app.innerHTML = header(title, subtitle, mod ? { back: up } : {}) + '<div class="pad"><input type="search" id="bq" placeholder="Find a microflow, page, entity…" autocomplete="off" value="' + esc(query) + '"></div><div id="bres" class="loading">Loading the model…</div>';

  const input = document.getElementById('bq');
  // System's documents come with the runtime: browsable in their module, left out of search
  const every = flatTree(), all = every.filter((n) => !n.qn.startsWith('System.') && n.qn !== 'System');
  const show = () => {
    const q = input.value.trim().toLowerCase();
    history.replaceState(null, '', `#/browse${mod || q ? '?' : ''}${[mod ? `m=${enc(mod)}` : '', dir.length ? `p=${enc(dir.join('/'))}` : '', q ? `q=${enc(q)}` : ''].filter(Boolean).join('&')}`);
    const res = document.getElementById('bres');
    res.className = '';
    const pool = mod && !FOLDER[mod] ? every.filter((n) => n.module === mod || n.qn.split('.')[0] === mod)
      : mod === '@app' ? all.filter((n) => !n.module) : mod === '@market' ? all.filter((n) => isMarket(n.module)) : all;
    if (q) {
      const words = q.split(/\s+/);
      const list = pool.filter((n) => words.every((w) => n.qn.toLowerCase().includes(w))).sort((a, b) => (a.name.toLowerCase().startsWith(q) ? -1 : 0) - (b.name.toLowerCase().startsWith(q) ? -1 : 0) || a.qn.length - b.qn.length);
      res.innerHTML = list.slice(0, 60).map((n) => browseCard(n)).join('') + (list.length > 60 ? `<div class="empty">${list.length - 60} more: narrow the search.</div>` : !list.length ? '<div class="empty">Nothing matches.</div>' : '');
      return;
    }
    const folderCard = (href, label, sub, badge = '▸', bg = '#98a2b3') => `<a class="card" href="${href}"><span class="dk" style="background:${bg}">${esc(badge)}</span><span class="b"><span class="ttl">${esc(label)}</span><span class="where">${esc(sub)}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`;
    const modCard = (n) => folderCard(`#/browse?m=${enc(n.label)}`, n.label, `${plural(every.filter((d) => d.module === n.label).length, 'document')}${n.marketplace ? ` · v${n.marketplace}` : ''}`, n.label.slice(0, 2).toUpperCase(), n.marketplace ? '#7a5af8' : '#475467');
    // Studio Pro's module order: each module's NewSortIndex (sortIndex from the server), then the name
    const spOrder = (a, b) => (a.sortIndex ?? 1e9) - (b.sortIndex ?? 1e9) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
    const projCard = (n, sub) => `<a class="card" href="#/doc/${enc(n.type)}/${enc(n.qualifiedName)}">${docBadge(n.type)}<span class="b"><span class="ttl">${esc(n.label)}</span><span class="where">${esc(sub)}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`;
    if (mod === '@app') {
      // what Studio Pro 10+ lists under App, in its order: settings, security (user roles, demo users), navigation (a profile each)
      const top = (t) => roots.find((n) => n.type === t);
      const settings = top('settings'), nav = top('navigation'), sec = top('projectsecurity');
      const cat = (label) => (sec?.children || []).find((c) => c.label === label)?.children || [];
      const kids = (n) => (n?.children || []).filter((c) => c.qualifiedName && c.describable);
      let h = '';
      if (settings) h += `<div class="sec">Settings</div>${projCard(settings, 'runtime, languages, configurations')}`;
      if (sec) {
        h += `<div class="sec">Security</div>${projCard(sec, 'security level, demo users on, admin user')}`;
        const roles = cat('User Roles').filter((c) => c.describable), demo = cat('Demo Users').filter((c) => c.describable);
        if (roles.length) h += `<div class="sec">User roles · ${roles.length}</div>${roles.map((r) => projCard(r, 'user role: its module roles')).join('')}`;
        if (demo.length) h += `<div class="sec">Demo users · ${demo.length}</div>${demo.map((u) => projCard(u, 'demo user: entity and roles')).join('')}`;
      }
      if (nav) h += `<div class="sec">Navigation</div>${projCard(nav, `${plural(kids(nav).length, 'profile')}, all of them`)}${kids(nav).map((p) => projCard(p, 'navigation profile: home pages and menu')).join('')}`;
      res.innerHTML = h || '<div class="empty">Nothing here.</div>';
      return;
    }
    if (mod === '@market') {
      const mk = roots.filter((n) => n.type === 'module' && n.marketplace).sort(spOrder);
      res.innerHTML = mk.length ? `<div class="sec">${plural(mk.length, 'module')}</div>${mk.map(modCard).join('')}` : '<div class="empty">No Marketplace modules.</div>';
      return;
    }
    if (mod) {
      // one module, walked by the folders the project keeps its documents in
      const tree = Array.isArray(state.tree) ? state.tree : [state.tree];
      let node = tree.find((n) => n.type === 'module' && n.label === mod);
      for (const seg of dir) node = (node?.children || []).find((c) => c.type === 'folder' && c.label === seg);
      const known = new Map(pool.map((n) => [n.qn, n]));
      const count = (n) => (n.children || []).reduce((t, c) => t + (c.type === 'folder' ? count(c) : known.has(c.qualifiedName) ? 1 : 0), 0);
      const folders = (node?.children || []).filter((c) => c.type === 'folder').sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
      const docsHere = (node?.children || []).filter((c) => c.type !== 'folder' && known.has(c.qualifiedName)).map((c) => known.get(c.qualifiedName)).sort((a, b) => ((TYPE_ORDER.indexOf(a.type) + 1) || 99) - ((TYPE_ORDER.indexOf(b.type) + 1) || 99) || a.name.localeCompare(b.name));
      const dirCard = (f) => `<a class="card" href="#/browse?m=${enc(mod)}&p=${enc([...dir, f.label].join('/'))}"><span class="dk" style="background:#98a2b3">▸</span><span class="b"><span class="ttl">${esc(f.label)}</span><span class="where">${plural(count(f), 'document')}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`;
      const dm = !dir.length && (node?.children || []).find((c) => c.type === 'domainmodel');
      res.innerHTML = (dm ? browseCard({ type: 'domainmodel', qn: mod, name: 'Domain Model' }) : '') + (folders.length ? `<div class="sec">Folders</div>${folders.map(dirCard).join('')}` : '')
        + (docsHere.length ? `<div class="sec">${dir.length ? 'In this folder' : 'In the module'} · ${docsHere.length}</div>${docsHere.map((n) => browseCard(n)).join('')}` : '')
        || '<div class="empty">Nothing here.</div>';
      return;
    }
    const own = roots.filter((n) => n.type === 'module' && !n.marketplace).sort((a, b) => a.label === 'System' ? -1 : b.label === 'System' ? 1 : spOrder(a, b));
    const mk = roots.filter((n) => n.type === 'module' && n.marketplace).sort(spOrder);
    const appBits = roots.filter((n) => ['settings', 'projectsecurity', 'navigation'].includes(n.type)).sort((a, b) => ['settings', 'projectsecurity', 'navigation'].indexOf(a.type) - ['settings', 'projectsecurity', 'navigation'].indexOf(b.type)).map((n) => n.label.toLowerCase());
    // an IDE server older than the Marketplace marks sends none: say so rather than list them as ours
    const unmarked = !roots.some((n) => 'marketplace' in n) && !mk.length;
    res.innerHTML = `<div class="sec">App</div>${folderCard('#/browse?m=@app', 'App', appBits.join(', ') || 'settings, security, navigation', '⚙', '#344054')}`
      + `<div class="sec">Modules</div>${own.filter((n) => n.label === 'System').map(modCard).join('')}`
      + (mk.length ? folderCard('#/browse?m=@market', 'Marketplace Modules', `${plural(mk.length, 'module')}: ${mk.map((n) => n.label).sort().slice(0, 4).join(', ')}${mk.length > 4 ? '…' : ''}`, '▸', '#7a5af8') : '')
      + own.filter((n) => n.label !== 'System').map(modCard).join('')
      + (unmarked ? '<div class="pad small muted">The IDE server is older than this page, so it cannot tell Marketplace modules from yours: restart it to file them in their folder.</div>' : '');
  };
  input.addEventListener('input', show);
  show();
}

// ---------------------------------------------------------------- recent
//
// The documents that changed lately, one card each: the flagged ones first, then what is changed
// but not committed yet, then the last 30 documents the model's commits touched, by day.

async function viewRecent(my) {
  $app.innerHTML = header('Recent', 'documents that changed') + '<div class="loading">Reading the history…</div>';
  const [pending, recent] = await Promise.all([api('/api/m/pending').catch(() => null), api('/api/m/recent-docs').catch(() => []), loadTree().catch(() => {})]);
  if (my !== routeSeq) return;
  const WORD = { A: 'added', M: 'changed', D: 'deleted' };
  const now = (pending?.docs || []).filter((d) => d.status !== 'D' && d.qn);
  const gone = (pending?.docs || []).filter((d) => d.status === 'D');
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  let h = header('Recent', 'documents that changed');
  // documents with a flag still open (or a fix waiting for review) come first
  const flagged = new Set(state.flags.filter((f) => !['done', 'wontfix'].includes(f.status) || toReview(f)).map((f) => f.anchor?.doc?.qn));
  const fl = flatTree().filter((n) => flagged.has(n.qn));
  if (fl.length) h += `<div class="sec">Flagged, still open · ${fl.length}</div>${fl.map((n) => browseCard(n)).join('')}`;
  if (now.length || gone.length) {
    h += `<div class="sec">Not committed yet · ${now.length + gone.length}</div>`
      + now.map((d) => browseCard({ type: d.kind, qn: d.qn, name: d.kind === 'domainmodel' ? 'Domain Model' : d.qn.split('.').pop() }, WORD[d.status] || 'changed')).join('')
      + gone.map((d) => `<div class="card" style="opacity:.6">${docBadge(d.kind)}<span class="b"><span class="ttl">${esc(d.qn)}</span><span class="where">deleted</span></span></div>`).join('');
  }
  let day = '';
  for (const r of recent) {
    const d = dayOf(r.at);
    if (d !== day) { h += `<div class="sec">${esc(d)}</div>`; day = d; }
    h += browseCard(r.type === 'domainmodel' ? { ...r, name: 'Domain Model' } : r, `${time(r.at)} · ${r.hash}`);
  }
  if (!recent.length && !now.length) h += '<div class="empty">No document has changed lately.</div>';
  $app.innerHTML = h;
}

// ---------------------------------------------------------------- changes

async function viewChanges(my) {
  $app.innerHTML = header('Changes', 'recent commits to the model') + '<div class="loading">Reading the history…</div>';
  const list = await api('/api/m/commits');
  if (my !== routeSeq) return;
  let h = header('Changes', 'recent commits to the model');
  let day = '';
  for (const c of list) {
    const d = new Date(c.at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    if (d !== day) { h += `<div class="sec">${esc(d)}</div>`; day = d; }
    const fl = c.flags.map((id) => state.flags.find((f) => f.id === id)).filter(Boolean);
    const pending = fl.some(toReview);
    h += `<a class="card" href="#/review/${c.hash}"><span class="b">
      <span class="meta"><span class="mono">${esc(c.hash)}</span><span>${new Date(c.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span><span>${c.units} unit${c.units === 1 ? '' : 's'}</span>${pending ? '<span class="chip review">To review</span>' : fl.length ? '<span class="chip reviewed">Flag</span>' : ''}</span>
      <span class="ttl">${esc(oneLine(c.subject, 140))}</span></span><span class="chev">${svg(I.chev, 18)}</span></a>`;
  }
  if (!list.length) h += '<div class="empty">No commits touched the model yet.</div>';
  $app.innerHTML = h;
}

// ---------------------------------------------------------------- runs

function viewRuns() {
  const a = state.agent;
  let h = header('Runs', a.running ? 'the agent is working' : a.startedAt ? `last run ${ago(a.startedAt)}` : 'no run yet');
  if (!a.startedAt) h += '<div class="empty">No run since the IDE started. Send flags to the agent from the Inbox; its run shows here, live.</div>';
  else {
    h += `<div class="pad"><div class="mono">${esc(a.prompt)}</div><div class="small muted">${a.running ? 'Running since' : 'Ran'} ${esc(ago(a.startedAt))}${a.cost != null ? ` · $${Number(a.cost).toFixed(2)}` : ''}${a.sessionId ? ` · session ${esc(a.sessionId.slice(0, 8))}` : ''}</div>
      ${a.running ? '<div class="small muted" style="margin-top:6px">To stop it, use the desktop IDE.</div>' : ''}</div>`;
    if (a.result && !a.running) h += `<div class="pad"><div class="msg agent">${esc(a.result)}</div></div>`;
    h += `<div class="log">${(a.log || []).slice(-150).map((l) => `<div class="${esc(l.kind)}">${esc(l.text)}</div>`).join('')}</div>`;
  }
  const open = state.flags.filter((f) => f.status === 'open');
  if (!a.running && open.length) h += `<div class="pad"><button class="btn primary block" ${on(() => sendToAgent(open.map((f) => f.id)))}>Send ${plural(open.length, 'open flag')} to the agent</button></div>`;
  h += '<div id="runhist"></div>';
  $app.innerHTML = h;
  if (a.running) window.scrollTo(0, document.body.scrollHeight);
  fillRunHistory(a);
}

// earlier runs (kept by the server across restarts), each one opening to its log
let runOpen = null;
async function fillRunHistory(cur) {
  const list = (await api('/api/agent/runs').catch(() => [])).filter((r) => r.startedAt !== cur.startedAt);
  const slot = document.getElementById('runhist');
  if (!slot || !list.length) return;
  slot.innerHTML = '<div class="sec">Earlier runs</div>' + list.map((r, i) => {
    const flags = (r.ids || []).map((id) => state.flags.find((f) => f.id === id)).filter(Boolean);
    const isOpen = runOpen === r.startedAt;
    return `<div class="doc"><button class="h" aria-expanded="${isOpen}" data-run="${i}"><span class="b"><b>${esc(dayOf(r.startedAt))}, ${esc(new Date(r.startedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</b><small>${esc(r.prompt)}${r.cost != null ? ` · $${Number(r.cost).toFixed(2)}` : ''}${r.exit ? ` · exit ${r.exit}` : ''}</small></span><span class="chev">${svg(isOpen ? I.up : I.down, 18)}</span></button>
      ${isOpen ? `<div class="body">${flags.map((f) => flagCard(f)).join('')}${r.result ? `<div class="pad"><div class="msg agent">${esc(r.result)}</div></div>` : ''}<div class="log">${(r.log || []).map((l) => `<div class="${esc(l.kind)}">${esc(l.text)}</div>`).join('')}</div>${r.sessionId ? `<div class="pad small muted">Resume in a terminal: <span class="mono">claude --resume ${esc(r.sessionId)}</span></div>` : ''}</div>` : `<div class="pad small muted" style="padding-top:0">${esc(oneLine(r.result || '', 140))}</div>`}</div>`;
  }).join('');
  slot.querySelectorAll('[data-run]').forEach((b) => b.addEventListener('click', () => { const r = list[+b.dataset.run]; runOpen = runOpen === r.startedAt ? null : r.startedAt; fillRunHistory(cur); }));
}

// ---------------------------------------------------------------- the running app

async function viewApp(my) {
  const base = localStorage.getItem('mxm.appBase') || `${location.protocol}//${location.hostname}:${state.appPort || '8080'}`;
  let h = header('App', base) + `<div class="pad" style="display:flex;flex-direction:column;gap:8px">
    <a class="btn primary block" href="${esc(base)}/" target="mxapp">Open the app ${svg(I.ext, 16)}</a>
    <button class="btn block" ${on(() => { const v = prompt('Where the app runs', base); if (v) { localStorage.setItem('mxm.appBase', v.replace(/\/+$/, '')); route(true); } })}>Change address</button></div>`;
  $app.innerHTML = h + '<div class="loading">Reading the app log…</div>';
  const r = await api('/api/runtime-errors').catch(() => ({ errors: [] }));
  if (my !== routeSeq) return;
  const sig = (e) => `${e.message}|${e.frames?.[0]?.qn || ''}|${e.lastAt}`;
  const hidden = new Set(JSON.parse(localStorage.getItem('mxm.hiddenErrors') || '[]'));
  const all = r.errors || [];
  const current = all.filter((e) => e.current);
  const scope = localStorage.getItem('mxm.errScope') || (current.length ? 'run' : 'all');
  const shown = (scope === 'run' ? current : all).filter((e) => !hidden.has(sig(e)));
  const nHidden = (scope === 'run' ? current : all).length - shown.length;
  const setScope = (v) => on(() => { localStorage.setItem('mxm.errScope', v); route(true); });
  h += `<div class="sec">Errors in the app log</div><div class="seg" role="tablist" style="position:static"><button role="tab" aria-selected="${scope === 'run'}" ${setScope('run')}>Since the app started · ${current.length}</button><button role="tab" aria-selected="${scope === 'all'}" ${setScope('all')}>Whole log · ${all.length}</button></div>`;
  h += shown.length ? shown.slice(0, 20).map((e) => {
    const fr = e.frames?.[0];
    const href = fr?.qn ? `#/doc/microflow/${enc(fr.qn)}` : e.page?.qn ? `#/doc/page/${enc(e.page.qn)}` : '';
    const flagIt = on(() => {
      const doc = fr?.qn ? { type: 'microflow', qn: fr.qn, module: fr.qn.split('.')[0] } : e.page?.qn ? { type: 'page', qn: e.page.qn, module: e.page.qn.split('.')[0] } : { type: 'project', qn: state.project.replace(/\.mpr$/, '') };
      const element = fr?.qn ? { kind: 'activity', label: oneLine(fr.caption || fr.action, 80) } : e.page?.widget ? { kind: 'widget', name: e.page.widget } : null;
      flagSheet({ doc, element }, { label: `${doc.qn}${element ? ' › ' + (element.label || element.name) : ''}`, title: 'Flag this error', context: { from: 'app log', error: e.message, count: e.count, lastAt: e.lastAt },
        snapshot: `${e.message}\n${e.detail || ''}\n${(e.frames || []).map((x) => `  at ${x.qn} (${x.action} : '${x.caption}')`).join('\n')}`.trim() });
    });
    const hide = on(() => { hidden.add(sig(e)); localStorage.setItem('mxm.hiddenErrors', JSON.stringify([...hidden].slice(-200))); route(true); toast('Hidden. It comes back if it happens again.'); });
    return `<div class="card errc">${href ? `<a class="b" href="${href}">` : '<span class="b">'}<span class="meta">${e.current ? '<span class="chip needs-info">This run</span>' : ''}<span>${e.count}× · last ${esc(e.lastAt)}</span></span><span class="ttl">${esc(oneLine(e.message, 160))}</span>${fr ? `<span class="where">${esc(fr.qn)} › ${esc(oneLine(fr.caption || fr.action, 60))}</span>` : ''}${href ? '</a>' : '</span>'}
      <span class="acts"><button class="btn" ${flagIt}>${svg(I.flag, 16)} Flag</button><button class="btn" ${hide}>Hide</button></span></div>`;
  }).join('') : `<div class="empty">${scope === 'run' ? 'No errors since the app last started.' : 'No errors in the app log.'}</div>`;
  if (nHidden) h += `<div class="pad"><button class="btn block" ${on(() => { localStorage.removeItem('mxm.hiddenErrors'); route(true); })}>Show ${plural(nHidden, 'hidden error')}</button></div>`;
  $app.innerHTML = h;
}

// ---------------------------------------------------------------- start

(async () => {
  try {
    const me = await (await fetch('/api/m/me')).json();
    state.paired = me.paired; state.project = me.project; state.appPort = me.appPort; state.ui = me.ui;
  } catch { state.paired = false; }
  if (state.paired) await refresh();
  route();
})();
