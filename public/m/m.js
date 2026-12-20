// Phone web IDE: an inbox for flags, a review of what the agent changed, and the model as step
// lists. It talks to the same server as the desktop IDE; model writes stay on the desktop.
import { buildSteps, domainText } from '../../shared/steps.js';
import { setLanguage } from '../../shared/language.js';
import { setDevicePrefs } from '../../shared/device.js';
import { domainVisual, pageVisual, enumVisual } from '../../shared/visual.js';
import { mountPreview } from '../../shared/preview.js';
import { esc, oneLine, plural, short } from '../../shared/util.js';
import { FLOW_KINDS as FLOWS, PREVIEW_KINDS as PV } from '../../shared/kinds.js';
import { on, openSheet, closeSheet, sheetOpen, resetActs } from '../../shared/review/act.js';
import { docBadge, docCardHtml, countBadge, fileDoc, svg, STATUS_WORD } from '../../shared/review/card.js';
import { detailSheet, stepRow, widgetSheet, flagForm, flagSheet as flagSheetOf } from '../../shared/review/sheets.js';
import { makeViews, defaultMode, viewFor } from '../../shared/review/views.js';
import { foldPref } from '../../shared/review/fold.js';
import { STATUS_LABEL, toReview, notClosed, stalled, attention as waiting, wantsPending, agentCount, flagState as sharedState } from '../../shared/flag-state.js';

// always the phone size here, whatever the desktop page last showed in this browser
setDevicePrefs({ key: 'mxide.m.pvDevice', fallback: 'phone' });

const $app = document.getElementById('app');
const $tabs = document.getElementById('tabs');
const $toast = document.getElementById('toast');

const enc = encodeURIComponent;

// ---------------------------------------------------------------- plumbing

async function api(url, body) {
  const r = await fetch(url, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.pair) { state.paired = false; route(); throw new Error('not paired'); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

let toastTimer;
function toast(text) {
  $toast.textContent = text; $toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $toast.hidden = true; }, 3500);
}

const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 172800) return 'yesterday';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const I = { back: 'M15 6l-6 6 6 6', chev: 'M9 6l6 6-6 6', flag: 'M5 21V4h11l-2 4 2 4H5', ext: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6' };

// ---------------------------------------------------------------- state and polling

const state = { paired: null, project: '', flags: [], tree: null, seen: null };
// which state a flag is in is shared with the desktop: shared/flag-state.js
const attention = () => waiting(state.flags);
// unread agent messages: how many agent messages each flag had when you last opened it
const seenMsgs = (() => { try { return JSON.parse(localStorage.getItem('mxm.seenMsgs')) || {}; } catch { return {}; } })();
const unread = (f) => seenMsgs && f.id in seenMsgs ? agentCount(f) > seenMsgs[f.id] : false;
function markRead(f) {
  if (!seenMsgs || seenMsgs[f.id] === agentCount(f)) return;
  seenMsgs[f.id] = agentCount(f);
  localStorage.setItem('mxm.seenMsgs', JSON.stringify(seenMsgs));
}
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
    const flags = await api('/api/flags');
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
    const changed = JSON.stringify(flags) !== JSON.stringify(state.flags);
    state.flags = flags;
    const n = attention();
    document.title = `${n ? `(${n}) ` : ''}Web IDE`;
    renderTabs();
    // re-render live views, but never under an open sheet or a half-written reply
    const busy = sheetOpen() || [...document.querySelectorAll('textarea, input[type=text]')].some((t) => t.value.trim() || t === document.activeElement);
    if (changed && !busy && /^(#\/?(inbox)?|#\/flag\/.*|#\/runs)?$/.test(location.hash)) route(true);
  } catch { /* offline for a moment: keep what is shown */ }
}
setInterval(() => { if (!document.hidden) refresh(); }, 5000);
// A page left open (a home-screen app keeps running for days) would keep showing old code after
// the IDE is updated: reload when the phone page's files change, unless something is half-written.
async function checkUi() {
  try {
    const me = await (await fetch('/api/m/me')).json();
    const busy = sheetOpen() || [...document.querySelectorAll('textarea, input[type=text]')].some((t) => t.value.trim());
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
];
function renderTabs() {
  const cur = parseHash().parts[0] || 'inbox';
  const tab = { flag: 'inbox', review: 'changes', doc: 'browse' }[cur] || cur;
  const n = attention();
  $tabs.innerHTML = TABS.map(([k, label, icon]) => `<a href="#/${k}" ${tab === k ? 'aria-current="page"' : ''}>${svg(icon, 22)}<span>${label}</span>${k === 'inbox' && n ? `<span class="n">${n}</span>` : ''}</a>`).join('');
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
  if (!soft) { resetActs(); closeSheet(); if (state.paired) setTimeout(refresh, 0); }
  if (state.paired === false) return viewPair();
  const { parts, q } = parseHash();
  const [r, a, b] = parts;
  document.body.classList.toggle('no-tabs', r === 'review' && !!q.flag);
  $tabs.hidden = r === 'review' && !!q.flag;
  renderTabs();
  const scroll = soft ? window.scrollY : 0;
  if (soft) resetActs();
  try {
    if (r === 'flag' && a) await viewFlag(a, my);
    else if (r === 'review' && a && q.flag) location.replace(`#/flag/${q.flag}`); // a flag's changes live on its own page
    else if (r === 'review' && a) await viewReview(a, null, my);
    else if (r === 'doc' && a && b) await viewDoc(a, b, q.el, my);
    else if (r === 'changes') await viewChanges(my);
    else if (r === 'browse') await viewBrowse(q.q || '', my);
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

// the phone has no chip colour of its own for "not closed": it wears the one for "needs you"
const flagState = (f) => { const [key, label] = sharedState(f); return [key === 'notclosed' ? 'needs-info' : key, label]; };
function flagCard(f) {
  const st = flagState(f);
  const lastAgent = [...(f.thread || [])].reverse().find((m) => m.by === 'agent');
  return `<a class="card" href="#/flag/${f.id}"><span class="b">
    <span class="meta"><span class="chip ${st[0]}">${st[1]}</span>${unread(f) ? '<span class="chip unread">New reply</span>' : ''}<span>${esc(f.kind)} · ${esc(ago(f.updated || f.created))}</span></span>
    <span class="ttl">${esc(f.note)}</span>
    <span class="where">${esc(anchorText(f.anchor))}</span>
    ${f.status === 'needs-info' && lastAgent ? `<span class="q">Agent: ${esc(oneLine(lastAgent.text, 160))}</span>` : ''}
    ${stalled(f) ? `<span class="q">Marked in progress ${esc(ago(f.updated || f.created))}, and nothing has been written since.</span>` : ''}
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
  const stuck = groups[2][1];
  if (stuck.length) h += `<div class="banner warn">${svg('M12 8v5M12 16v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 18)}<span>${stuck.length} flag${stuck.length > 1 ? 's have a' : ' has its'} fix committed but still say${stuck.length > 1 ? '' : 's'} in progress. Open ${stuck.length > 1 ? 'one' : 'it'} to close it.</span></div>`;
  if (asks) h += `<div class="banner warn">${svg('M12 8v5M12 16v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 18)}<span>The agent has a question on ${asks} flag${asks > 1 ? 's' : ''}.</span></div>`;
  for (const [label, list] of groups) if (list.length) h += `<div class="sec">${label}</div>` + byDay(list.slice().sort((a, b) => (b.updated || b.created).localeCompare(a.updated || a.created)));
  if (!groups.some(([, l]) => l.length)) h += `<div class="empty">Nothing waiting. Flag something from the Browse tab, from a review, or from the desktop IDE.</div>`;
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
    ${flagForm(async ({ kind, note }) => {
      const qn = document.getElementById('nf-doc').value.trim();
      let doc;
      if (qn) {
        const n = flatTree().find((x) => x.qn === qn) || flatTree().find((x) => x.qn.toLowerCase() === qn.toLowerCase());
        if (!n) throw new Error(`No document called ${qn}. Pick one from the list, or leave it empty.`);
        doc = { type: n.type, qn: n.qn, module: n.qn.split('.')[0] };
      } else doc = { type: 'project', qn: state.project.replace(/\.mpr$/, '') };
      const fl = await api('/api/flags', { kind, note, anchor: { doc }, context: { from: 'phone' } });
      closeSheet(); await refresh(); toast('Flag raised.'); location.hash = `#/flag/${fl.id}`;
    })}`);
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
    if (review.hash !== hash) newReview({ hash });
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
      if (!keep) newReview({ hash: 'WORKTREE', forFlag: f.id });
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

function renderFlag(f) {
  const st = flagState(f);
  const href = anchorHref(f.anchor);
  const from = f.context?.from === 'app' ? `${f.context.via === 'feedback button' ? 'Feedback in the app' : 'Raised in the app'}${f.context.user ? ` by ${f.context.user}` : ''}${f.context.page ? ` on ${f.context.page}` : ''}` : f.context?.from ? `Raised from a ${f.context.from}` : '';
  const fixed = f.status === 'done' || !!f.commit; // there is something to look at
  const verdict = f.status === 'done' && !f.reviewed;
  const lastAgent = [...(f.thread || [])].reverse().find((m) => m.by === 'agent');
  const thread = (f.thread || []).map((m) => `<div class="msg ${m.by === 'agent' ? 'agent' : 'user'}"><div class="by">${m.by === 'agent' ? 'Agent' : 'You'} · ${esc(ago(m.at))}</div>${esc(m.text)}</div>`).join('');
  const working = f.status === 'in-progress';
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
        c.docs.forEach((d, i) => { h += cardHtml(d, i, f); });
        h += resavedHtml(c);
        if (c.files.length) {
          const showFiles = review.open.has('files');
          h += `<div class="sec">Other files · ${c.files.length} <button ${on(() => { showFiles ? review.open.delete('files') : review.open.add('files'); renderFlag(f); })}>${showFiles ? 'Hide' : 'Show'}</button></div>`;
          if (showFiles) c.files.forEach((x, i) => { h += cardHtml(fileDoc(x), 1000 + i, f); });
        }
      }
    } else h += pendingHtml(f);
  }
  // stalled: the file says in progress, nothing is running
  if (!fixed && stalled(f)) {
    h += `<div class="banner warn" style="flex-direction:column;align-items:stretch;gap:8px"><span>This flag was marked in progress ${esc(ago(f.updated || f.created))} and nothing has happened since. A session may have claimed it and stopped.</span>
      <div class="row" style="display:flex;gap:8px"><button class="btn" ${on(async () => { await api(`/api/flags/${f.id}`, { status: 'open' }); await refresh(); route(true); toast('Back in the queue as open.'); })}>Put back to open</button></div></div>`;
    h += pendingHtml(f);
  }
  // 5. the conversation: open while the flag is being worked, folded once there is a fix
  const replyBox = `<div class="pad reply" style="background:#fff;border-top:1px solid var(--line)">
    <label class="l" for="reply">${f.status === 'needs-info' ? 'Answer the agent. Replying puts the flag back in the queue.' : 'Add to the thread'}</label>
    <textarea id="reply" placeholder="Write a reply…"></textarea>
    <div class="row">
      <button class="btn" ${on(async () => { const t = document.getElementById('reply').value.trim(); if (!t) return; await api(`/api/flags/${f.id}`, { reply: t }); document.getElementById('reply').value = ''; await refresh(); route(true); toast('Reply added.'); })}>Reply</button>
      ${['done', 'wontfix'].includes(f.status) ? (verdict ? '' : `<button class="btn" ${on(async () => { await api(`/api/flags/${f.id}`, { status: 'open' }); await refresh(); route(true); toast('Reopened.'); })}>Reopen</button>`)
        : ''}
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
    c.files.forEach((x, i) => { if (review.open.has(1000 + i)) loadDiff(fileDoc(x), 1000 + i, f); });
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
  c.docs.forEach((d, i) => { h += cardHtml(d, i, f); });
  h += resavedHtml(c);
  if (c.files.length) {
    const showFiles = review.open.has('files') || !c.docs.length;
    h += `<div class="sec">Other files · ${c.files.length} ${c.docs.length ? `<button ${on(() => { showFiles ? review.open.delete('files') : review.open.add('files'); renderFlag(f); })}>${showFiles ? 'Hide' : 'Show'}</button>` : ''}</div>`;
    if (showFiles) c.files.forEach((x, i) => { h += cardHtml(fileDoc(x), 1000 + i, f); });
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

// open: the cards opened; mode: each card's tab; diffs: each card's drawn tab; vis: each card's live
// picture, kept over a redraw; unfolded: the folds opened in each card's Steps
const review = {};
const newReview = (o) => Object.assign(review, { hash: null, forFlag: null, data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map(), unfolded: new Map(), ...o });
newReview();
// a small screen: flows open on their steps, not the diagram
const modeOf = (d, i) => review.mode.get(i) || (FLOWS.has(d.kind) ? 'diff' : defaultMode(d));
const views = makeViews({ api, unitAt });

async function viewReview(hash, flagId, my) {
  const f = flagId ? state.flags.find((x) => x.id === flagId) : null;
  if (review.hash !== hash) newReview({ hash });
  else review.diffs.clear(); // their buttons belonged to the last render
  if (!review.data) {
    $app.innerHTML = header('Review changes', `commit ${hash.slice(0, 7)}`, { back: f ? `#/flag/${f.id}` : '#/changes' }) + '<div class="loading">Reading the commit…</div>';
    review.data = await api(`/api/m/commit?hash=${enc(hash)}`);
    if (my !== routeSeq) return;
    if (review.data.docs.length === 1) review.open.add(0);
  }
  renderReview(f);
}

// documents whose file changed but whose content did not: said, not listed as changes
const resavedHtml = (c) => (c.resaved?.length ? `<details class="pad small muted"><summary>${plural(c.resaved.length, 'document')} saved again with no change</summary>${c.resaved.map((d) => esc(d.qn)).join('<br>')}</details>` : '');

function renderReview(f) {
  if (f) return renderFlag(f);
  const c = review.data;
  const docs = c.docs, files = c.files;
  let h = header('Review changes', `commit ${c.short} · ${ago(c.at)} · ${docs.length} document${docs.length === 1 ? '' : 's'}`, { back: f ? `#/flag/${f.id}` : '#/changes' });
  h += '<div style="padding:12px 0 4px">';
  if (f) {
    const last = [...(f.thread || [])].reverse().find((m) => m.by === 'agent');
    h += `<div class="card" style="flex-direction:column;gap:6px"><span class="small muted">Your flag · ${esc(f.kind)}</span><span class="ttl">${esc(f.note)}</span>${last ? `<span class="q">Agent: ${esc(last.text)}</span>` : ''}</div>`;
    if (f.reviewed) h += `<div class="banner ok" style="margin:0 12px 8px;border-radius:10px;border:0">Approved ${esc(ago(f.reviewed))}.</div>`;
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
  docs.forEach((d, i) => { h += cardHtml(d, i, f); });
  h += resavedHtml(c);
  if (files.length) {
    h += `<div class="sec">Other files · ${files.length}</div>`;
    files.forEach((x, i) => { h += cardHtml(fileDoc(x), 1000 + i, f); });
  }
  h += '</div>';
  if (f && f.status === 'done' && !f.reviewed) {
    h += `<div class="actions"><button class="btn" ${on(() => notQuite(f))}>Not quite</button><button class="btn primary" ${on(async () => { await api(`/api/flags/${f.id}`, { reviewed: true }); await refresh(); toast('Marked reviewed.'); location.hash = '#/inbox'; })}>Looks good</button></div>`;
  }
  $app.innerHTML = h;
  for (const m of $app.querySelectorAll('.vis-mount')) { const v = review.vis.get(Number(m.dataset.i)); if (v) m.appendChild(v); }
  // load the diffs of open cards
  docs.forEach((d, i) => { if (review.open.has(i)) loadDiff(d, i, f); });
  files.forEach((x, i) => { if (review.open.has(1000 + i)) loadDiff(fileDoc(x), 1000 + i, f); });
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

function cardHtml(d, i, f) {
  const diff = review.diffs.get(i);
  return docCardHtml(d, i, {
    isOpen: review.open.has(i),
    toggle: () => { review.open.delete(i) || review.open.add(i); renderReview(f); },
    count: diff?.count,
    body: diff ? diff.html : '<div class="loading">Loading the diff… (the first look at a revision unpacks the model, a few seconds)</div>',
  });
}

async function loadDiff(d, i, f) {
  const mode = modeOf(d, i);
  if (review.diffs.get(i)?.mode === mode) return;
  const c = review.data;
  const again = () => { review.diffs.delete(i); loadDiff(d, i, f); };
  const doc = { type: d.kind, qn: d.qn, module: d.module };
  loadTree().catch(() => {}); // what the sheets can link to
  const r = await views.draw(d, {
    key: i, mode, before: d.status === 'A' ? null : c.parent, after: d.status === 'D' ? null : c.hash,
    unfolded: review.unfolded.get(i),
    setMode: (m) => { review.mode.set(i, m); again(); },
    openFold: (key) => { if (!review.unfolded.has(i)) review.unfolded.set(i, new Set()); review.unfolded.get(i).add(key); again(); },
    // the switch holds for every flow: their Changes tabs are drawn again
    switchFolding: () => {
      foldPref(!foldPref()); review.unfolded.clear();
      for (const [j, x] of [...review.diffs]) if (j < 1000 && x.mode === 'diff' && viewFor(c.docs[j], 'diff') === 'steps') review.diffs.delete(j);
      renderReview(f);
    },
    flag: (what) => flagSheet({ doc, element: what.element || null }, { label: `${short(d.qn)} › ${what.label}`, context: reviewContext(c), snapshot: what.snapshot }),
    ask: (s) => askAbout(doc, s), link: docLink,
  });
  if (review.data !== c || modeOf(d, i) !== mode) return; // another review, or another tab, was opened meanwhile
  let html = r.html;
  if (!d.file) html += `<div class="tools">${d.status !== 'D' ? `<a class="btn" href="#/doc/${enc(d.kind)}/${enc(d.qn)}">Open</a>` : ''}<button class="btn" ${on(() => flagSheet({ doc }, { label: d.qn, context: reviewContext(c), title: 'Flag this document' }))}>${svg(I.flag, 16)} Flag</button></div>`;
  if (r.el) review.vis.set(i, r.el); else review.vis.delete(i);
  review.diffs.set(i, { html, count: countBadge(r.counts), mode });
  if (f ? location.hash === `#/flag/${f.id}` : location.hash.startsWith('#/review/' + c.hash.slice(0, 7))) renderReview(f);
}

// what a widget is, in a stored page
const WIDGET_RE = /^(Forms\$(?!Page$|Snippet$|Layout$)|CustomWidgets\$CustomWidget$)/;

const reviewContext = (c) => ({ from: 'review', commits: [c.hash.slice(0, 12)], before: c.parent?.slice(0, 12), after: c.hash.slice(0, 12) });

function notQuite(f) {
  openSheet(`<h2>Not quite</h2><label class="l" for="nq">Tell the agent what is still wrong. The flag goes back to it as open, with this commit in the thread.</label>
    <textarea id="nq" placeholder="What should be different?"></textarea>
    <button class="btn primary block" ${on(async () => {
      const t = document.getElementById('nq').value.trim(); if (!t) return;
      await api(`/api/flags/${f.id}`, { reply: `Not quite (after ${f.commit?.hash || 'the change'}): ${t}`, status: 'open' });
      closeSheet(); await refresh(); toast('Sent back: the flag is open again.'); location.hash = `#/flag/${f.id}`;
    })}>Reopen the flag</button>`);
}

// ---------------------------------------------------------------- steps

// a document the phone can open, for the sheets' links; an attribute opens its entity
function docLink(qn) {
  const n = flatTree().find((x) => x.qn === qn) || flatTree().find((x) => x.qn === qn.split('.').slice(0, 2).join('.'));
  return n && !/role$/.test(n.type) ? { href: `#/doc/${enc(n.type)}/${enc(n.qn)}`, type: n.type, name: n.name, qn: n.qn } : null;
}

async function askAbout(doc, s) {
  const out = document.getElementById('askout');
  const q = prompt(`Ask about “${oneLine(s.title, 50)}”`, 'Why is this here, and what would break without it?');
  if (!q) return;
  out.innerHTML = '<div class="msg agent">Thinking… (a read-only Claude looks at the model and the project notes)</div>';
  try {
    const mdl = (await api(`/api/describe?kind=${enc(doc.type)}&qn=${enc(doc.qn)}`).catch(() => ({}))).text || '';
    let r = await api('/api/ask', { question: q, qn: doc.qn, kind: doc.type, element: s.title, text: mdl });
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

function flagSheet(anchor, { label, context, snapshot, title, also } = {}) {
  flagSheetOf(label, async ({ kind, note }) => {
    await api('/api/flags', { kind, note, anchor, context, snapshot, ...(also?.length ? { also } : {}) });
    closeSheet(); await refresh(); toast(`Flag raised on ${oneLine(label, 40)}.`);
    if (location.hash.startsWith('#/doc/')) route(true);
  }, { title });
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
  const sheetOpts = {
    link: docLink, ask: (s) => askAbout(docAnchor, s),
    flag: (what) => flagSheet({ doc: docAnchor, element: what.element || null }, { label: `${short(qn)} › ${what.label}`, snapshot: what.snapshot }),
  };
  const right = `<button class="ib" aria-label="Flag ${esc(qn)}" ${on(() => flagSheet({ doc: docAnchor }, { label: qn, title: 'Flag this document' }))}>${svg(I.flag)}</button>`;
  const APP_KIND = { settings: 'settings', navigation: 'navigation', navprofile: 'navigation profile', projectsecurity: 'project security', userrole: 'user role', demouser: 'demo user' };
  const sub = APP_KIND[kind] ? `App · ${APP_KIND[kind]}` : `${qn.split('.')[0]} · ${kind}`;
  $app.innerHTML = header(APP_KIND[kind] ? qn : short(qn), sub, { back: APP_KIND[kind] ? '#/browse?m=@app' : '#/browse', right }) + '<div class="loading">Loading…</div>';
  loadTree().catch(() => {});
  // flows open on their steps, pages on the preview, the domain model and enumerations on a picture
  const tabs = FLOWS.has(kind) ? ['steps', 'mdl'] : PV.has(kind) ? ['preview', 'picture', 'mdl'] : ['domainmodel', 'enumeration', 'entity', 'association'].includes(kind) ? ['picture', 'mdl'] : [];
  const tab = docTab.get(qn) || tabs[0] || 'mdl';
  const TAB_LABEL = { steps: 'Steps', preview: 'Preview', picture: PV.has(kind) ? 'Structure' : 'Picture', mdl: 'Text' };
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
      mount = () => mountPreview(host, { getDoc: () => u.doc, kind, api, device: 'phone', onSelect: (id) => { if (id) widgetSheet(u.doc, id, ids, sheetOpts); } });
      body = '<div class="small muted pad" style="padding-bottom:0">Placeholder data, every widget shown. Tap a widget for what it points at.</div>';
    } else {
      const v = (PV.has(kind) ? pageVisual : kind === 'enumeration' ? enumVisual : domainVisual)(null, u.doc, (x) => detailSheet(x, sheetOpts));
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
    body = docText + `<div class="steps">${steps.map((s) => stepRow(s, { ...sheetOpts, sel: el, flagsOn: (id) => (flagsByEl.get(id) || []).map((f) => ({ href: `#/flag/${f.id}`, status: f.status, label: STATUS_LABEL[f.status], note: f.note })) })).join('')}</div>`;
  } else if (kind === 'domainmodel') {
    const u = await api(`/api/unit?kind=domainmodel&qn=${enc(qn)}`);
    if (my !== routeSeq) return;
    body = `<pre class="mdl">${esc(domainText(u.doc))}</pre>`;
  } else {
    const r = await api(`/api/describe?kind=${enc(kind)}&qn=${enc(qn)}&own=1`);
    if (my !== routeSeq) return;
    body = `<pre class="mdl">${esc(r.text)}</pre>`;
  }
  const fl = flagsHere.length ? `<div class="sec">Open flags here</div>${flagsHere.map(flagCard).join('')}` : '';
  $app.innerHTML = header(short(qn), sub, { back: '#/browse', right }) + seg + body + `<div id="docnav"></div>` + fl;
  mount?.();
  if (el) document.getElementById('s-' + el)?.scrollIntoView({ block: 'center' });
  fillDocNav(kind, qn, my);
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
    state.paired = me.paired; state.project = me.project; state.appPort = me.appPort; state.ui = me.ui; setLanguage(me.language);
  } catch { state.paired = false; }
  if (state.paired) await refresh();
  route();
})();
