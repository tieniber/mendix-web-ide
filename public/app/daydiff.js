// Changes by day: every document and file changed on a day or in a commit, to review.
import { mountCompare } from '../../shared/preview.js';
import { buildSteps, diffSteps } from '../../shared/steps.js';
import { esc } from '../../shared/util.js';
import { toReview, flagState as stateOf } from '../../shared/flag-state.js';
import { $, api, store } from './core.js';
import { FLOWS, PREVIEWABLE, nodeByQn } from './explorer.js';
import { FLOW_KINDS } from '../../shared/kinds.js';
import { stepRowHtml } from './documents.js';
import { flags, DM_TYPES, flagDialogCore, anchorLabel, ago, findNode } from './flags.js';
import { diffTable, POSITIONAL, renderCompare, hasScreen, mountScreen, looksGood, notQuite, sideLayout } from './compare.js';
import { openAt } from './links.js';
import { openAppDialog, openPhoneDialog } from './running.js';

// ------------------------------------------------------------ day diff
//
// Everything that changed on a given day: the commits made that day and, for today, what is
// staged (or staged and unstaged). Before = the last commit before the day began.

const DIFF_KINDS = new Set([...FLOW_KINDS, 'page', 'snippet', 'domainmodel']);
const STATUS = { A: 'added', M: 'changed', D: 'deleted' };

// scalar leaves of an object, by path; arrays of objects are keyed by Name (or id), so a list
// that grew does not shift every later path; nested drawn objects are left to their own rows
function flatten(o, drawn, prefix = '', out = new Map(), root = o) {
  if (o === null || typeof o !== 'object') { out.set(prefix, o); return out; }
  if (o !== root && o.$ID && drawn?.has(o.$ID)) return out;
  if (Array.isArray(o)) {
    o.forEach((x, i) => flatten(x, drawn, `${prefix}[${x && typeof x === 'object' ? x.Name || x.Caption?.Items?.[0]?.Text || String(x.$Type || '').split('$').pop() + '#' + String(x.$ID || i).slice(0, 4) : i}]`, out, root));
    return out;
  }
  for (const [k, v] of Object.entries(o)) {
    if (k === '$ID' || POSITIONAL.has(k)) continue;
    flatten(v, drawn, prefix ? `${prefix}.${k}` : k, out, root);
  }
  return out;
}

const objLabel = (o) => {
  if (!o) return '';
  const t = o.Action?.$Type ? String(o.Action.$Type).split('$').pop() : String(o.$Type || '').split('$').pop();
  const v = o.Action?.ResultVariableName || o.Action?.VariableName || o.Action?.OutputVariableName || o.Action?.ChangeVariableName || o.Action?.CommitVariableName || '';
  const cap = o.Caption?.Items?.[0]?.Text || (typeof o.Caption === 'string' ? o.Caption : '');
  return `${t}${o.Name ? ' ' + o.Name : v ? ' $' + v : cap ? ' “' + cap + '”' : ''}`;
};

function propRows(before, after, drawn) {
  const a = flatten(before, drawn), b = flatten(after, drawn);
  const rows = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (k === '$Type' || k.endsWith('.$Type') || k.endsWith(']$Type')) continue;
    const x = a.get(k), y = b.get(k);
    if (JSON.stringify(x) !== JSON.stringify(y)) rows.push({ path: k, before: x, after: y });
  }
  return rows;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let idLabel = () => null; // set per document: object id → readable label
const fmtVal = (v) => (v === undefined ? '<span class="muted">—</span>' : typeof v === 'string' && GUID.test(v) && idLabel(v) ? `<span title="${esc(v)}">→ ${esc(idLabel(v))}</span>` : esc(typeof v === 'string' ? v : JSON.stringify(v)));

function propTable(groups) {
  if (!groups.length) return '<div class="ok muted">No property changes (only positions moved, or nothing stored changed).</div>';
  return groups.map((g, gi) => `<div class="pg-h" ${g.id ? `data-id="${esc(g.id)}"` : ''}>${esc(g.label)} <span class="muted">${g.what}</span>${g.id ? ` <button class="gflag" data-g="${gi}" title="Flag this change for the agent">⚑</button>` : ''}</div>
    <table class="difft props-d"><tr><th>Property</th><th>Before</th><th>After</th></tr>${g.rows.slice(0, 200).map((r) => `<tr class="${r.before === undefined ? 'add' : r.after === undefined ? 'del' : 'chg'}"><td>${esc(r.path)}</td><td>${fmtVal(r.before)}</td><td>${fmtVal(r.after)}</td></tr>`).join('')}</table>${g.rows.length > 200 ? `<p class="muted">+${g.rows.length - 200} more</p>` : ''}`).join('');
}

// review marks: per file and exact content (git blob id), so a document the agent changes again
// shows up unreviewed again
const reviewed = store.json('reviewed', {});
const revKey = (x) => `${x.path}@${x.blob || ''}`;
const isReviewed = (x) => !!reviewed[revKey(x)];
function setReviewed(x, on) {
  if (on) reviewed[revKey(x)] = new Date().toISOString(); else delete reviewed[revKey(x)];
  // a mark is per content, so they only pile up: keep the newest 2,000
  const keys = Object.keys(reviewed);
  if (keys.length > 2000) for (const k of keys.sort((a, b) => String(reviewed[a]).localeCompare(String(reviewed[b]))).slice(0, keys.length - 2000)) delete reviewed[k];
  store.set('reviewed', JSON.stringify(reviewed));
}

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Also reviews one range that is not a day: a commit ({ commit }), or the working tree against
// HEAD ({ pending }), optionally for a flag ({ flag }): its note, fix and verdict sit on top. Any
// two versions ({ compare: { base, head } }, picked in the dialog), and the versions of one
// document ({ history: { kind, qn, module } }): the list on the left is then its commits, each
// with the two sides it compares (before, after) on the item itself.
async function openDayDiff(opts = {}) {
  if (opts instanceof Event) opts = {};
  const hist = opts.history || null, cmp = opts.compare || null;
  const range = !!(opts.commit || opts.pending || hist || cmp), fl = opts.flag || null;
  const dlg = document.createElement('dialog');
  dlg.className = 'cmpdlg daydlg';
  const today = localDay(new Date());
  dlg.innerHTML = `<div class="cmp-head"><h3>${hist ? `History of ${esc(hist.qn)}` : cmp ? 'Compare versions' : opts.commit ? `Commit <code>${esc(opts.commit.slice(0, 7))}</code>` : opts.pending ? 'Not committed yet' : 'Changes by day'}</h3>
      <span class="day-ctl"${range ? ' hidden' : ''}><label>Day <input type="date" name="day" value="${today}" max="${today}"></label>
      <button data-a="prev" title="Previous day">‹</button><button data-a="next" title="Next day">›</button>
      <label>Include <select name="mode"><option value="worktree">commits + staged + unstaged</option><option value="staged">commits + staged</option><option value="commits">commits only</option></select></label>
      <button data-a="cmp" title="Compare any two branches, tags or commits">Compare versions…</button></span>
      ${cmp ? `<form class="day-ctl"><label>Before <input name="base" list="verList" value="${esc(cmp.base || 'HEAD')}" placeholder="branch, tag or commit" autocomplete="off" spellcheck="false"></label>
      <label>After <input name="head" list="verList" value="${esc(cmp.head || '')}" placeholder="the files on disk" autocomplete="off" spellcheck="false" title="A branch, tag or commit; empty: the files on disk, committed or not"></label>
      <label title="As a pull request does: what landed on Before since the two parted is left out"><input type="checkbox" name="split" checked> from where they split</label>
      <button>Compare</button><datalist id="verList"></datalist></form>` : ''}
      ${hist ? '<label>Compare with <select name="with"><option value="">the version before</option></select></label>' : ''}
      <button data-a="close">Close</button></div>
    ${fl ? `<div class="rv-flag"></div>` : ''}
    <div class="cmp-sub day-sub muted"></div>
    <div class="day-main"><div class="day-list"></div><div class="day-view"><div class="empty">Pick a document on the left.</div></div></div>`;
  document.body.appendChild(dlg);
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('[data-a=close]').addEventListener('click', close);
  dlg.addEventListener('cancel', close);
  const dayIn = dlg.querySelector('[name=day]'), modeIn = dlg.querySelector('[name=mode]');
  modeIn.value = store.get('dayMode') || 'worktree';
  const shift = (n) => { const d = new Date(dayIn.value + 'T12:00'); d.setDate(d.getDate() + n); const v = localDay(d); if (v <= today) { dayIn.value = v; load(); } };
  dlg.querySelector('[data-a=prev]').addEventListener('click', () => shift(-1));
  dlg.querySelector('[data-a=next]').addEventListener('click', () => shift(1));
  dayIn.addEventListener('change', load);
  modeIn.addEventListener('change', () => { store.set('dayMode', modeIn.value); load(); });
  dlg.querySelector('[data-a=cmp]').addEventListener('click', () => { close(); openDayDiff({ compare: {} }); });
  dlg.querySelector('form.day-ctl')?.addEventListener('submit', (e) => { e.preventDefault(); load(); });
  dlg.querySelector('[name=with]')?.addEventListener('change', () => pairVersions());
  dlg.showModal();
  if (cmp) api('/api/versions').then((v) => {
    dlg.querySelector('#verList').innerHTML = [...v.branches.map((b) => [b, 'branch']), ...v.tags.map((x) => [x, 'tag']), ...v.commits.map((c) => [c.hash.slice(0, 10), c.subject])].map(([x, what]) => `<option value="${esc(x)}">${esc(what)}</option>`).join('');
  }).catch(() => { /* a name can still be typed */ });
  let data = null, seq = 0;
  const when = (at) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: '2-digit', minute: '2-digit' });
  // the two sides a document is compared between: its own (a version in a history), else the range's
  const beforeOf = (d) => (d.before !== undefined ? d.before : data.before), afterOf = (d) => d.after || data.after;

  function drawFlag() {
    const box = dlg.querySelector('.rv-flag');
    if (!box) return;
    const f = flags.find((x) => x.id === fl.id) || fl;
    box.innerHTML = `<div class="rvf-h"><span class="chip">${esc(stateOf(f)[1])}</span> <b>${esc(anchorLabel(f.anchor))}</b> <span class="muted">${esc(f.kind)} · ${esc(f.id)}</span></div>
      <div class="rvf-note">${esc(f.note)}</div>
      ${f.resolution?.summary ? `<div class="rvf-fix"><b>The fix</b> ${esc(f.resolution.summary)}</div>` : ''}
      ${opts.pending ? '<div class="rvf-warn">No commit names this flag, so this is everything changed or added in the working tree against the last commit: other work in progress shows too.</div>' : ''}
      <div class="rvf-acts">${toReview(f) ? '<button data-a="good" class="ok">✓ Looks good</button><button data-a="nq">Not quite…</button>' : f.reviewed ? `<span class="muted">You approved this ${ago(f.reviewed)}.</span>` : `<span class="muted">${esc(stateOf(f)[1])}</span>`}</div>`;
    box.querySelector('[data-a=good]')?.addEventListener('click', async () => { await looksGood(f); drawFlag(); });
    box.querySelector('[data-a=nq]')?.addEventListener('click', async () => { if (await notQuite(f)) close(); });
  }

  async function loadRange() {
    const my = ++seq;
    const list = dlg.querySelector('.day-list'), sub = dlg.querySelector('.day-sub');
    list.innerHTML = '<div class="empty spin">Loading</div>';
    if (cmp || hist) { viewSeq++; dlg.querySelector('.day-view').innerHTML = `<div class="empty">Pick a ${hist ? 'version' : 'document'} on the left.</div>`; sub.textContent = ''; }
    const q = (o) => new URLSearchParams(o).toString();
    const val = (n) => dlg.querySelector(`[name=${n}]`).value.trim();
    try {
      const r = await api(hist ? `/api/history?${q({ kind: hist.kind, qn: hist.qn })}`
        : cmp ? `/api/compare?${q({ base: val('base') || 'HEAD', head: val('head') || 'WORKTREE', split: dlg.querySelector('[name=split]').checked ? '1' : '' })}`
        : opts.commit ? `/api/m/commit?hash=${encodeURIComponent(opts.commit)}` : '/api/m/pending');
      if (my !== seq) return;
      if (hist) { data = { ...r, docs: [], files: [], commits: [], base: null, before: null, after: null }; return drawHistory(); }
      data = { ...r, base: r.parent?.slice(0, 12) || null, before: r.parent || null, after: r.hash, commits: opts.commit ? [{ hash: r.short, at: r.at, subject: r.subject }] : r.commits || [] };
    } catch (e) { if (my === seq) list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    for (const d of data.docs) d.commits ||= [];
    for (const f of data.files) f.commits ||= [];
    // the flag's own files and machine bookkeeping are not part of the change (as in Changes by day)
    data.files = data.files.filter((f) => !/^(\.claude\/loop\/|\.claude\/\.doctor|architecture\/progress-report|docs\/flags\/|tests\/e2e\/artifacts\/)/.test(f.path));
    if (cmp) {
      sub.innerHTML = `Before: <code>${esc(data.base)}</code>${data.split ? `, where ${esc(val('base'))} and ${esc(val('head') || 'the current branch')} split` : ''}. After: ${data.after === 'WORKTREE' ? 'the files on disk' : `<code>${esc(data.short)}</code>`}.${commitList('between them')}`;
      wireCommits(sub);
    } else sub.innerHTML = opts.commit ? `${esc(data.subject)} <span class="muted">· ${esc(new Date(data.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))} · before: its parent <code>${esc(data.base || 'none')}</code></span>${data.flags?.length ? ` <span class="muted">· resolves ${data.flags.map(esc).join(', ')}</span>` : ''}`
      : `Before: the last commit <code>${esc(data.base || '?')}</code>. After: the working tree (staged, unstaged and new files).`;
    drawList();
  }

  const commitList = (what) => `
      <details><summary>${data.commits.length} commit${data.commits.length === 1 ? '' : 's'} ${what}</summary>${data.commits.map((c) => `<div><a href="#" data-commit="${esc(c.hash)}" title="Review this commit on its own"><code>${esc(c.hash)}</code></a> ${esc(cmp ? when(c.at) : new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))} ${esc(c.subject)}</div>`).join('')}</details>`;
  const wireCommits = (el) => el.querySelectorAll('[data-commit]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openDayDiff({ commit: a.dataset.commit }); }));

  // ---- one document's versions, newest first; one that only saved it again is left out
  function drawHistory() {
    const all = data.versions, skipped = all.filter((v) => v.resaved).length;
    const word = (v) => (v.worktree ? 'not committed' : v.sha.slice(0, 7));
    dlg.querySelector('[name=with]').innerHTML = '<option value="">the version before</option>' + [...all].reverse().filter((v) => !v.resaved && !v.deleted).map((v) => `<option value="${esc(v.rev)}">${esc(word(v))} · ${esc(when(v.at))} · ${esc(v.subject.slice(0, 60))}</option>`).join('');
    // with older versions left out, the oldest one read is only there to compare the next with
    data.docs = all.filter((v, i) => !v.resaved && (i || !data.more)).reverse().map((v) => ({ id: data.path, path: data.path, v, blob: v.blob, kind: hist.kind, qn: hist.qn, module: hist.module, commits: v.sha ? [v.sha.slice(0, 7)] : [] }));
    dlg.querySelector('.day-sub').innerHTML = `${data.docs.length} version${data.docs.length === 1 ? '' : 's'}${data.more ? ', older ones not shown' : ''}${skipped ? ` <span class="muted">· ${skipped} more only saved it again, with no change</span>` : ''}`;
    dlg.querySelector('.day-list').innerHTML = data.docs.length ? data.docs.map(({ v }, i) => `<div class="dl-i dl-v" data-i="${i}" title="${esc(v.subject)}"><div><span class="st st-${v.status}">${v.status}</span>${esc(v.subject)}</div><div class="muted">${esc(word(v))} · ${esc(when(v.at))}${v.author ? ` · ${esc(v.author)}` : ''}</div></div>`).join('') : '<div class="ok muted">No commit has this document yet.</div>';
    dlg.querySelectorAll('.dl-i').forEach((el) => el.addEventListener('click', () => pick(el)));
    pairVersions();
  }
  // each version with the one it is compared with: the one before it, or the one picked (the older first)
  function pairVersions() {
    const all = data?.versions, w = dlg.querySelector('[name=with]').value;
    if (!all) return;
    for (const d of data.docs) {
      const i = all.indexOf(d.v), j = w ? all.findIndex((v) => v.rev === w) : i - 1;
      const [b, a] = j > i ? [all[i], all[j]] : [all[j], all[i]];
      d.before = b && !b.deleted ? b.rev : null;
      d.after = a.deleted ? null : a.rev;
      d.status = !d.before ? 'A' : !d.after ? 'D' : 'M';
    }
    const el = dlg.querySelector('.dl-i.on') || dlg.querySelector('.dl-i');
    if (el) pick(el);
  }

  async function load() {
    if (range) return loadRange();
    const my = ++seq;
    const isToday = dayIn.value === today;
    modeIn.disabled = !isToday;
    const from = new Date(dayIn.value + 'T00:00'), to = new Date(from); to.setDate(to.getDate() + 1);
    const list = dlg.querySelector('.day-list'), view = dlg.querySelector('.day-view'), sub = dlg.querySelector('.day-sub');
    viewSeq++;
    list.innerHTML = '<div class="empty spin">Loading</div>';
    view.innerHTML = '<div class="empty">Pick a document on the left.</div>';
    try {
      const r = await api(`/api/daydiff?from=${encodeURIComponent(from.toISOString())}${isToday ? '' : `&to=${encodeURIComponent(to.toISOString())}`}&mode=${modeIn.value}`);
      if (my !== seq) return; // another day was asked for meanwhile
      data = r;
    } catch (e) { if (my === seq) list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const afterText = data.after === 'INDEX' ? 'staged (the index)' : data.after === 'WORKTREE' ? 'the working tree (staged and unstaged)' : isToday ? 'the last commit' : 'the end of the day';
    sub.innerHTML = `Before: ${data.base ? `<code>${esc(data.base)}</code>, the last commit before ${esc(dayIn.value)}` : 'nothing (no earlier commit)'}. After: ${afterText}.${commitList('that day')}`;
    wireCommits(sub);
    drawList();
  }

  function drawList() {
    const list = dlg.querySelector('.day-list');
    const byMod = new Map();
    for (const d of data.docs) (byMod.get(d.module) || byMod.set(d.module, []).get(d.module)).push(d);
    const screenRow = fl && hasScreen(fl) ? '<div class="dl-m">The flag</div><div class="dl-i dl-screen" data-s="1"><span class="st st-S">▣</span>On screen <span class="muted">before / after</span></div>' : '';
    list.innerHTML = `<div class="dl-count"></div>` + screenRow + (data.docs.length ? [...byMod].map(([m, ds]) => `<div class="dl-m">${esc(m)}</div>${ds.map((d) => `<div class="dl-i${isReviewed(d) ? ' rv' : ''}" data-i="${data.docs.indexOf(d)}" title="${esc(d.path)}"><span class="st st-${d.status}">${d.status}</span>${esc(d.kind === 'domainmodel' ? 'Domain model' : d.qn.split('.').pop())} <span class="muted">${esc(d.kind)}${d.commits.length ? ` · ${d.commits.length}c` : ''}</span></div>`).join('')}`).join('') : '<div class="ok muted">No model documents changed.</div>')
      + (data.files.length ? `<div class="dl-m">Other files</div>${data.files.map((f, i) => `<div class="dl-i${isReviewed(f) ? ' rv' : ''}" data-f="${i}" title="${esc(f.path)}"><span class="st st-${f.status}">${f.status}</span>${esc(f.path.split('/').pop())} <span class="muted">${esc(f.path.split('/').slice(0, -1).join('/'))}</span></div>`).join('')}` : '')
      // their files changed (field order, internal ids), their content did not
      + (data.resaved?.length ? `<details class="dl-re"><summary>${data.resaved.length} saved again with no change</summary>${data.resaved.map((d) => `<div title="${esc(d.path)}">${esc(d.qn)} <span class="muted">${esc(d.kind)}</span></div>`).join('')}</details>` : '');
    list.querySelectorAll('.dl-i').forEach((el) => el.addEventListener('click', () => pick(el)));
    countReviewed();
    // a flag's review opens on the flagged document
    if (fl) {
      const a = fl.anchor.doc;
      const i = data.docs.findIndex((d) => DM_TYPES.has(a.type) ? d.kind === 'domainmodel' && d.module === a.module : d.qn === a.qn);
      const el = list.querySelector('.dl-screen') || list.querySelector(i >= 0 ? `.dl-i[data-i="${i}"]` : '.dl-i');
      if (el) pick(el);
    }
  }

  const itemOf = (el) => (el.dataset.s ? null : el.dataset.i ? data.docs[+el.dataset.i] : data.files[+el.dataset.f]);
  // which view was asked for last: an answer that arrives after the user moved on is dropped
  let viewSeq = 0;

  function showScreen() {
    viewSeq++;
    const view = dlg.querySelector('.day-view');
    const draw = (f) => {
      if (!dlg.querySelector('.dl-screen.on')) return;
      view.innerHTML = `<div class="dv-head"><b>On screen</b> <span class="muted">the app where the flag was raised, before and after the fix</span></div><div class="cmp-body on shot-host"></div>`;
      mountScreen(view.querySelector('.shot-host'), f, draw);
    };
    draw(flags.find((x) => x.id === fl.id) || fl);
  }
  function pick(el) {
    const list = dlg.querySelector('.day-list');
    list.querySelectorAll('.dl-i.on').forEach((x) => x.classList.remove('on'));
    el.classList.add('on');
    el.scrollIntoView({ block: 'nearest' });
    if (el.dataset.s) showScreen(); else if (el.dataset.i) showDoc(data.docs[+el.dataset.i]); else showFile(data.files[+el.dataset.f]);
  }
  function countReviewed() {
    const all = [...data.docs, ...data.files];
    const n = all.filter(isReviewed).length;
    const c = dlg.querySelector('.dl-count');
    if (c) c.innerHTML = all.length ? `Seen <b>${n}</b> of ${all.length} <span class="muted">· R marks seen, N next</span>` : '';
  }
  function toggleReviewed(x, next = true) {
    const on = !isReviewed(x);
    setReviewed(x, on);
    const el = [...dlg.querySelectorAll('.dl-i')].find((e) => itemOf(e) === x);
    el?.classList.toggle('rv', on);
    countReviewed();
    const b = dlg.querySelector('.dv-head [data-a=rv]');
    if (b) b.textContent = on ? '✓ Seen' : 'Mark seen';
    if (on && next) nextUnreviewed();
  }
  function nextUnreviewed() {
    const items = [...dlg.querySelectorAll('.dl-i:not(.dl-screen)')];
    const cur = items.findIndex((e) => e.classList.contains('on'));
    const nxt = [...items.slice(cur + 1), ...items.slice(0, cur + 1)].find((e) => !e.classList.contains('rv'));
    if (nxt) pick(nxt);
  }
  dlg.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = dlg.querySelector('.dl-i.on');
    if (hist) return; // a version is read, not ticked off
    if (e.key.toLowerCase() === 'r' && cur && itemOf(cur)) { e.preventDefault(); toggleReviewed(itemOf(cur)); }
    if (e.key.toLowerCase() === 'n') { e.preventDefault(); nextUnreviewed(); }
  });

  // the same shape the phone sends for a flag raised from a review
  const ctx = (d) => ({ from: 'review', ...(range ? {} : { day: dayIn.value }), ...(fl ? { flag: fl.id } : {}), before: beforeOf(d)?.slice(0, 12) || null, after: /^[0-9a-f]+$/.test(afterOf(d)) ? afterOf(d).slice(0, 12) : afterOf(d) });
  const rangeName = () => (hist ? 'its history' : cmp ? `${dlg.querySelector('[name=base]').value || 'HEAD'} → ${dlg.querySelector('[name=head]').value || 'the files on disk'}` : range ? (opts.commit ? `commit ${opts.commit.slice(0, 7)}` : 'the uncommitted changes') : dayIn.value);

  function flagFromDiff(d, o, what, rows, label = null) {
    const kind = d.kind === 'domainmodel' ? 'domainmodel' : d.kind;
    const doc = { type: kind, qn: d.kind === 'domainmodel' ? d.module : d.qn, module: d.module };
    let element = null;
    if (o) {
      const t = String(o.$Type || '');
      if (t === 'DomainModels$EntityImpl') element = { kind: 'entity', name: o.Name, id: o.$ID };
      else if (/Association$/.test(t)) element = { kind: 'association', name: o.Name, id: o.$ID };
      else if (d.kind === 'page' || d.kind === 'snippet') element = { kind: 'widget', name: o.Name || undefined, id: o.Name ? undefined : o.$ID, label: objLabel(o) };
      else element = { kind: 'activity', id: o.$ID, label: objLabel(o) };
    }
    const snap = rows?.length ? rows.map((r) => `${r.path}: ${JSON.stringify(r.before)} → ${JSON.stringify(r.after)}`).join('\n') : '';
    flagDialogCore({
      doc, sel: element ? { element } : null, context: { ...ctx(d), commits: d.commits }, snapshot: snap,
      where: `${element ? `${label || objLabel(o)} (${what}) in ` : ''}${doc.qn} · review of ${rangeName()}`,
      prefill: { note: `Reviewing ${rangeName()}: ${element ? (label || objLabel(o)) + ' was ' + what : d.qn + ' was ' + (STATUS[d.status] || 'changed')}.\n\n`, kind: 'change' },
    });
  }

  async function showDoc(d) {
    const view = dlg.querySelector('.day-view');
    view.innerHTML = '<div class="empty spin">Loading</div>';
    const get = (side) => (side ? api(`/api/unitat?path=${encodeURIComponent(d.path)}&side=${side}`).then((r) => r.doc).catch(() => null) : Promise.resolve(null));
    const seq = ++viewSeq;
    const [b, a] = await Promise.all([d.status === 'A' ? null : get(beforeOf(d)), d.status === 'D' ? null : get(afterOf(d))]);
    if (seq !== viewSeq) return;
    const node = nodeByQn.get(d.qn) || (d.kind === 'domainmodel' ? findNode('domainmodel', d.module) : null);
    const diagram = DIFF_KINDS.has(d.kind) && (a || b);
    const describable = true;
    view.innerHTML = `<div class="dv-head"><b>${esc(d.qn)}</b> <span class="muted">${esc(d.kind)} · ${STATUS[d.status] || d.status}${d.commits.length ? ` · commits ${d.commits.map(esc).join(', ')}` : ''}</span>
        <span class="seg">${diagram && PREVIEWABLE.has(d.kind) ? '<button data-v="preview">Preview</button>' : ''}${diagram ? '<button data-v="diagram">Diagram</button>' : ''}${FLOWS.has(d.kind) ? '<button data-v="steps" title="The flow as a list, with the steps added, removed or changed marked">Steps</button>' : ''}<button data-v="props">Properties</button>${describable ? '<button data-v="mdl">Text</button>' : ''}</span>${node && d.status !== 'D' ? '<button data-a="open">Open</button>' : ''}</div>
      <div class="dv-acts">${hist ? (d.v.sha ? '<button data-a="commit" title="Everything this commit changed">Whole commit</button>' : '') : `<button data-a="rv">${isReviewed(d) ? '✓ Seen' : 'Mark seen'}</button>`}<button data-a="flag">⚑ Flag</button></div>
      <div class="cmp-body" data-v="diagram"></div><div class="cmp-body cmp-pv" data-v="preview"></div><div class="cmp-body" data-v="steps"></div><div class="cmp-body" data-v="props"></div><div class="cmp-body" data-v="mdl"><div class="empty">Loading</div></div>`;
    view.querySelector('[data-a=rv]')?.addEventListener('click', () => toggleReviewed(d));
    view.querySelector('[data-a=commit]')?.addEventListener('click', () => openDayDiff({ commit: d.v.sha }));
    view.querySelector('[data-a=flag]').addEventListener('click', () => flagFromDiff(d, null));
    if (describable) {
      const mdlHost = view.querySelector('.cmp-body[data-v=mdl]');
      const side = (s2) => (s2 ? api(`/api/describeat?side=${s2}&kind=${encodeURIComponent(d.kind)}&qn=${encodeURIComponent(d.qn)}&path=${encodeURIComponent(d.path)}`).then((r) => (r.ok ? r.text : '')).catch(() => '') : Promise.resolve(''));
      Promise.all([d.status === 'A' ? '' : side(beforeOf(d)), d.status === 'D' ? '' : side(afterOf(d))])
        .then(([x, y]) => { mdlHost.innerHTML = diffTable(x, y).replace('When flagged', 'Before').replace('<th>Now</th>', '<th>After</th>'); });
    }
    const showV = (v) => { view.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x.dataset.v === v)); view.querySelectorAll('.cmp-body').forEach((x) => x.classList.toggle('on', x.dataset.v === v)); };
    view.querySelector('.seg').addEventListener('click', (e) => e.target.dataset.v && showV(e.target.dataset.v));
    view.querySelector('[data-a=open]')?.addEventListener('click', () => { close(); openAt(node); });
    let groups;
    if (diagram) {
      if (PREVIEWABLE.has(d.kind)) mountCompare(view.querySelector('.cmp-body[data-v=preview]'), { before: b, after: a, kind: d.kind, api, revBefore: beforeOf(d), revAfter: afterOf(d), layout: sideLayout() });
      const res = renderCompare(view.querySelector('.cmp-body[data-v=diagram]'), d.kind, b, a);
      groups = [];
      const objOf = (id) => res.A?.objects.get(id) || res.B?.objects.get(id);
      const base = (id) => { const o = objOf(id); return o && !/Flow$/.test(o.$Type) ? objLabel(o) : null; };
      idLabel = base;
      const label = (id) => { const o = objOf(id); return /Flow$/.test(o?.$Type || '') ? `${String(o.$Type).split('$').pop()} ${base(o.OriginPointer) || '?'} → ${base(o.DestinationPointer) || '?'}` : objLabel(o); };
      for (const id of res.changed) groups.push({ id, obj: objOf(id), label: label(id), what: 'changed', rows: propRows(res.B.objects.get(id), res.A.objects.get(id), res.drawn) });
      for (const id of res.added) groups.push({ id, obj: objOf(id), label: label(id), what: 'added', rows: propRows({}, res.A.objects.get(id), res.drawn) });
      for (const id of res.removed) groups.push({ id, obj: objOf(id), label: label(id), what: 'removed', rows: propRows(res.B.objects.get(id), {}, res.drawn) });
      // document-level properties (name, documentation, parameters, return type, security…)
      const docRows = a && b ? propRows(b, a, new Set([...res.drawn, ...[...(res.A?.objects.keys() || [])]])).filter((r) => !/^(ObjectCollection|Widgets|Entities|Associations|CrossAssociations|Flows|LayoutCall)\b/.test(r.path)) : [];
      if (docRows.length) groups.unshift({ id: null, label: 'Document', what: 'properties', rows: docRows });
      const host = view.querySelector('.cmp-body[data-v=diagram]');
      host.querySelectorAll('.cmp-new, .cmp-chg, .cmp-del').forEach((el) => el.addEventListener('click', () => {
        showV('props');
        view.querySelector(`.pg-h[data-id="${CSS.escape(el.dataset.id)}"]`)?.scrollIntoView({ block: 'start' });
      }));
    } else {
      groups = [{ id: null, label: d.qn, what: STATUS[d.status] || '', rows: propRows(b || {}, a || {}, null) }];
    }
    if (FLOWS.has(d.kind)) {
      // the phone's Steps comparison: the new flow, with removed steps put back where they were
      const ds = diffSteps(buildSteps(b), buildSteps(a));
      const k = (o) => ds.filter((x) => x.op === o).length;
      const sum = [k('+') && `<span class="plus">+${k('+')} added</span>`, k('-') && `<span class="minus">−${k('-')} removed</span>`, k('~') && `<span class="tilde">~${k('~')} changed</span>`].filter(Boolean).join(' · ');
      const host = view.querySelector('.cmp-body[data-v=steps]');
      host.innerHTML = `<div class="steps-view"><div class="st-doc">${sum || 'No step differs: only positions or layout changed.'} <span class="muted">· click a step to see it on the diagram</span></div>${ds.map((x) => stepRowHtml(x)).join('')}</div>`;
      host.addEventListener('click', (e) => {
        const r = e.target.closest('.st-row');
        if (!r) return;
        showV('diagram');
        const el = view.querySelector(`.cmp-body[data-v=diagram] .cmp-pane:${r.classList.contains('op-del') ? 'first' : 'last'}-child [data-id="${CSS.escape(r.dataset.id)}"]`)
          || view.querySelector(`.cmp-body[data-v=diagram] [data-id="${CSS.escape(r.dataset.id)}"]`);
        el?.scrollIntoView({ block: 'center', inline: 'center' });
      });
    }
    const shown = groups.filter((g) => g.rows.length || g.what !== 'changed');
    view.querySelector('.cmp-body[data-v=props]').innerHTML = propTable(shown);
    view.querySelectorAll('.gflag').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const g = shown[+b.dataset.g];
      flagFromDiff(d, g.obj, g.what, g.rows, g.label);
    }));
    view.querySelectorAll('.pg-h[data-id]').forEach((h) => h.addEventListener('click', () => {
      showV('diagram');
      view.querySelector(`.cmp-body[data-v=diagram] [data-id="${CSS.escape(h.dataset.id)}"]`)?.scrollIntoView({ block: 'center', inline: 'center' });
    }));
    showV(diagram ? (PREVIEWABLE.has(d.kind) ? 'preview' : 'diagram') : 'props');
    // drawn while hidden, so scroll to the first change now that it is laid out
    const host = view.querySelector('.cmp-body[data-v=diagram]');
    (host.querySelector('.cmp-pane:last-child .cmp-new, .cmp-pane:last-child .cmp-chg') || host.querySelector('.cmp-del'))?.scrollIntoView({ block: 'center', inline: 'center' });
  }

  async function showFile(f) {
    const view = dlg.querySelector('.day-view');
    view.innerHTML = '<div class="empty spin">Loading</div>';
    const get = (side) => (side ? api(`/api/fileat?path=${encodeURIComponent(f.path)}&side=${side}`) : Promise.resolve({ text: '' }));
    const seq = ++viewSeq;
    let b, a;
    try { [b, a] = await Promise.all([f.status === 'A' ? { text: '' } : get(data.before), f.status === 'D' ? { text: '' } : get(data.after)]); } catch (e) {
      if (seq === viewSeq) view.innerHTML = `<div class="empty">Could not read ${esc(f.path)}: ${esc(e.message)}</div>`;
      return;
    }
    if (seq !== viewSeq) return;
    view.innerHTML = `<div class="dv-head"><b>${esc(f.path)}</b> <span class="muted">${STATUS[f.status] || f.status}${f.commits.length ? ` · commits ${f.commits.map(esc).join(', ')}` : ''}</span><span class="dv-acts" style="margin-left:auto"><button data-a="rv">${isReviewed(f) ? '✓ Seen' : 'Mark seen'}</button></span></div>
      <div class="cmp-body on" style="display:block;overflow:auto">${a.binary || b.binary ? '<div class="empty">Binary file.</div>' : diffTable(b.text ?? '', a.text ?? '').replace('When flagged', 'Before').replace('<th>Now</th>', '<th>After</th>')}</div>`;
    view.querySelector('[data-a=rv]').addEventListener('click', () => toggleReviewed(f));
  }

  if (fl) drawFlag();
  load();
}

$('#btnDay').addEventListener('click', () => openDayDiff());
$('#btnApp').addEventListener('click', openAppDialog);
$('#btnPhone').addEventListener('click', openPhoneDialog);

export { openDayDiff };
