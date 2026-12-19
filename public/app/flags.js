// Flags: the dialog that raises one, the pins on a diagram, and the Flags panel.
import { esc } from '../../shared/util.js';
import { LIVE, toReview, isClosed, notClosed, stalled, attention, wantsPending, agentCount, flagState as stateOf } from '../../shared/flag-state.js';
import { $, api, ui, rebuild, store } from './core.js';
import { DIAGRAM, treeData } from './explorer.js';
import { docs, active, activeDoc, moduleOf, openDoc, showView, activate, select, ownStep } from './documents.js';
import { showPanel } from './panels.js';
import { looksGood, notQuite, compareFlag } from './compare.js';
import { drawProblemPins } from './problems.js';
import { notifyOn, toggleNotify, notifyFlagChanges } from './notify.js';
import { setHash } from './workspace.js';

// ------------------------------------------------------------ flags (notes for an agent)
//
// A flag pins a note to a document or one element in it and queues it in docs/flags/ for the
// /work-flags skill. Elements are anchored the way ALTER addresses them: entities, attributes and
// associations by name, widgets by name, activities by handle (and their model id while it lasts).

let flags = [];
const openFlag = new Set();
// which state a flag is in (To review, Not closed, Stalled…) is shared with the phone: shared/flag-state.js
const DM_TYPES = new Set(['domainmodel', 'entity', 'association']);
const projectAnchor = () => ({ type: 'project', qn: ui.projectName.replace(/\.mpr$/, ''), module: '' });

// unread agent messages: how many each flag had when you last opened it here
const seenMsgs = store.json('seenMsgs', {});
const unread = (f) => f.id in seenMsgs && agentCount(f) > seenMsgs[f.id];
function seedSeen(list) {
  const first = !store.get('seenMsgs');
  let changed = first;
  for (const f of list) if (!(f.id in seenMsgs)) { seenMsgs[f.id] = first ? agentCount(f) : 0; changed = true; }
  if (changed) store.set('seenMsgs', JSON.stringify(seenMsgs));
}
function markRead(f) {
  if (seenMsgs[f.id] === agentCount(f)) return false;
  seenMsgs[f.id] = agentCount(f);
  store.set('seenMsgs', JSON.stringify(seenMsgs));
  return true;
}

async function pollFlags() {
  try {
    const list = await api('/api/flags');
    const sig = JSON.stringify(list.map((f) => [f.id, f.updated, f.commit?.hash]));
    if (sig === ui.flagSig) return;
    ui.flagSig = sig;
    notifyFlagChanges(flags, list);
    seedSeen(list);
    flags = list;
    renderFlags();
    for (const d of docs.values()) drawPins(d);
    const d = activeDoc();
    if (d && d.view === 'diagram' && d.finalDoc) flagsInProps(d);
  } catch { /* server restarting */ }
}

function docAnchor(d) {
  const n = d.node;
  return { type: n.type, qn: n.qualifiedName || n.label, module: moduleOf(d) };
}

function flagOnDoc(f, d) {
  const a = f.anchor.doc;
  if (d.ek === 'dm') return DM_TYPES.has(a.type) && a.module === moduleOf(d) && (f.anchor.element || a.type === d.node.type && a.qn === (d.node.qualifiedName || d.node.label));
  return a.type === d.node.type && a.qn === (d.node.qualifiedName || d.node.label);
}

const firstLine = (s) => String(s || '').trim().split('\n')[0].slice(0, 80);

// The selected element as an anchor. The server adds what it looks like now (the flag's snapshot).
function selectedElement(d) {
  if ((d.view !== 'diagram' && d.view !== 'steps') || !d.sel) return null;
  const o = d.objects?.get(d.sel);
  if (!o || String(o.$ID).startsWith('new-') || o.__pending === 'new') return null;
  const t = String(o.$Type || '');
  if (d.ek === 'dm') {
    if (t === 'DomainModels$EntityImpl') return { element: { kind: 'entity', name: o.Name, id: o.$ID }, attrs: (o.Attributes || []).map((a) => a.Name) };
    if (/Association$/.test(t)) return { element: { kind: 'association', name: o.Name, id: o.$ID } };
    return null;
  }
  if (d.ek === 'mf') {
    const step = d.handles?.steps[o.$ID];
    return { element: { kind: 'activity', id: o.$ID, ...(step != null ? { step } : {}), label: firstLine(ownStep(d, o.$ID)) || t.split('$').pop() } };
  }
  if (d.ek === 'pg') return { element: { kind: 'widget', name: o.Name || undefined, id: o.Name ? undefined : o.$ID, label: t.split('$').pop() } };
  return null;
}

function flagSelected(d) {
  const sel = selectedElement(d);
  return flagDialog(d, sel);
}

function flagDialog(d, sel, prefill = {}) {
  const doc = docAnchor(d);
  const basket = (d.basket || []).filter((x) => !sel || anchorKey(x.element) !== anchorKey(sel.element));
  if (!sel && basket.length) sel = basket.shift();
  const where = sel ? `${sel.element.kind} ${sel.element.name || sel.element.handle || sel.element.label} in ${doc.qn}${basket.length ? ` + ${basket.length} more` : ''}` : `${d.node.type} ${doc.qn} (the whole document)`;
  return flagDialogCore({ doc, where, sel, also: basket.map((x) => x.element), prefill, attrs: basket.length ? null : sel?.attrs })
    .then((flag) => { if (flag && d.basket?.length) { d.basket = []; markBasket(d); } return flag; });
}

const anchorKey = (e) => (e ? `${e.kind}:${e.name || ''}:${e.id || ''}:${e.handle || ''}` : '');

// The dialog itself: `doc` and `sel` (the main element, with its snapshot) make the anchor;
// `also` adds more elements; `context` says where it was raised from (a review, a problem).
function flagDialogCore({ doc, where, sel, also = [], context = null, snapshot = null, prefill = {}, attrs = null }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask flagdlg';
    dlg.innerHTML = `<form><h3>⚑ Flag for the agent</h3>
      <p class="where">${esc(where)}</p>
      ${attrs?.length ? `<label>Attribute <select name="attr"><option value="">(the entity as a whole)</option>${attrs.map((a) => `<option>${esc(a)}</option>`).join('')}</select></label>` : ''}
      <label>Kind <select name="kind"><option value="change">Change: make it do something different</option><option value="bug">Bug: it is wrong</option><option value="question">Question: explain or advise</option></select></label>
      <label>Note <textarea name="note" rows="6" required placeholder="What should change, and why. Write it as you would to a colleague.">${esc(prefill.note || '')}</textarea></label>
      <p class="hint">${context ? 'The review context (commits, before and after) is attached.' : sel ? 'The element as it is now is attached, so the agent sees what you saw.' : 'Select an element on the diagram first to flag just that; Shift+F adds more elements to one flag.'} Run /work-flags in Claude Code to have them worked.</p>
      <menu><button type="button" data-a="cancel">Cancel</button><button class="primary">Flag</button></menu></form>`;
    document.body.appendChild(dlg);
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector('[data-a=cancel]').addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      let element = sel?.element || null;
      if (f.attr) element = { kind: 'attribute', entity: element.name, name: f.attr, id: element.id };
      try {
        const flag = await api('/api/flags', { kind: f.kind, note: f.note, anchor: { doc, element }, also, context, snapshot: snapshot || '' });
        finish(flag);
        ui.flagSig = '';
        await pollFlags();
        showPanel('flags');
      } catch (err) { alert(err.message); }
    });
    if (prefill.kind) dlg.querySelector('[name=kind]').value = prefill.kind;
    dlg.showModal();
    dlg.querySelector('textarea').focus();
  });
}

// Shift+F puts the selected element in this document's flag group; F then flags them together.
function toggleBasket(d) {
  const sel = selectedElement(d);
  if (!sel) return;
  d.basket = d.basket || [];
  const k = anchorKey(sel.element);
  const i = d.basket.findIndex((x) => anchorKey(x.element) === k);
  if (i >= 0) d.basket.splice(i, 1); else d.basket.push(sel);
  markBasket(d);
}
// F flags the selection (or the document); Shift+F groups. Not while typing, and not under a dialog.
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'f' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  const d = activeDoc();
  if (!d) return;
  e.preventDefault();
  if (e.shiftKey) toggleBasket(d); else flagSelected(d);
});
function markBasket(d) {
  d.canvas?.querySelectorAll('.in-basket').forEach((x) => x.classList.remove('in-basket'));
  for (const x of d.basket || []) {
    const id = anchorObjectId(d, x.element);
    if (id) d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('in-basket');
  }
  const b = d.el.querySelector('.flagbtn');
  if (b) b.dataset.basket = d.basket?.length ? `${d.basket.length} grouped` : '';
}

// the diagram object an anchored element is drawn as, or null if it is not on this diagram
function anchorObjectId(d, e) {
  if (!e || !d.finalDoc) return null;
  if (d.ek === 'dm') {
    if (e.kind === 'entity' || e.kind === 'attribute') return (d.finalDoc.Entities || []).find((x) => x.Name === (e.entity || e.name))?.$ID ?? null;
    if (e.kind === 'association') return [...(d.finalDoc.Associations || []), ...(d.finalDoc.CrossAssociations || [])].find((x) => x.Name === e.name)?.$ID ?? null;
    return null;
  }
  if (d.ek === 'mf') {
    if (e.id && d.objects?.has(e.id)) return e.id;
    return null;
  }
  if (d.ek === 'pg') {
    if (e.name) return d.pview?.querySelector(`[data-name="${CSS.escape(e.name)}"]`)?.dataset.id ?? null;
    return e.id && d.objects?.has(e.id) ? e.id : null;
  }
  return null;
}

function drawPins(d) {
  if (!d.el) return;
  const mine = flags.filter((f) => flagOnDoc(f, d));
  const live = mine.filter((f) => LIVE.has(f.status));
  const fc = d.el.querySelector('.flagbtn .fc');
  if (fc) fc.textContent = live.length ? ` ${live.length}` : '';
  if (!d.canvas || d.view !== 'diagram' && !d.canvas.isConnected) return;
  d.canvas.querySelectorAll('.pin').forEach((p) => p.remove());
  d.canvas.querySelectorAll('.flagged').forEach((p) => p.classList.remove('flagged'));
  const byObj = new Map();
  for (const f of mine) {
    if (!f.anchor.element) continue;
    if (!LIVE.has(f.status) && !(f.status === 'done' && Date.now() - Date.parse(f.updated) < 7 * 864e5)) continue;
    for (const e of [f.anchor.element, ...(f.also || [])]) {
      const id = anchorObjectId(d, e);
      if (id && !(byObj.get(id) || []).includes(f)) (byObj.get(id) || byObj.set(id, []).get(id)).push(f);
    }
  }
  for (const [id, fl] of byObj) {
    const el = d.canvas.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!el) continue;
    const st = fl.some((f) => f.status === 'needs-info') ? 'needs-info' : fl.some((f) => LIVE.has(f.status)) ? 'open' : 'done';
    const pin = document.createElement('button');
    pin.className = `pin s-${st}`;
    pin.textContent = '⚑' + (fl.length > 1 ? fl.length : '');
    pin.title = fl.map((f) => `${stateOf(f)[1]}: ${firstLine(f.note)}`).join('\n');
    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => { e.stopPropagation(); fl.forEach((f) => openFlag.add(f.id)); ui.flagFilter = fl.some((f) => !isClosed(f)) ? 'open' : 'all'; showPanel('flags'); renderFlags(fl[0].id); });
    if (d.ek === 'pg') {
      el.classList.add('flagged');
      (el.querySelector(':scope > .wh') || el).appendChild(pin);
    } else {
      const b = el.getBoundingClientRect(), c = d.canvas.getBoundingClientRect();
      pin.style.left = `${b.right - c.left + d.canvas.scrollLeft - 9}px`;
      pin.style.top = `${b.top - c.top + d.canvas.scrollTop - 11}px`;
      d.canvas.appendChild(pin);
    }
  }
  drawProblemPins(d);
  if (d.basket?.length) markBasket(d);
}

// flags on the selected element (or the document) at the foot of the Properties pane
function flagsInProps(d) {
  if (!d || d.key !== active) return;
  const body = $('#props');
  const was = body.querySelector('.flagbox'); // replaced where it stands: the poller redraws it
  const sel = selectedElement(d);
  const id = sel ? anchorObjectId(d, sel.element) : null;
  const here = flags.filter((f) => flagOnDoc(f, d) && (sel ? f.anchor.element && anchorObjectId(d, f.anchor.element) === id : !f.anchor.element));
  const box = document.createElement('div');
  box.className = 'flagbox';
  box.innerHTML = `<div class="sub">Flags</div>${here.map((f) => `<div class="fl s-${esc(f.status)}" data-id="${esc(f.id)}"><span class="chip">${esc(stateOf(f)[1])}</span> ${esc(firstLine(f.note))}</div>`).join('') || '<p class="muted" style="margin:2px 0 6px">None.</p>'}
    <button data-a="flag">⚑ Flag ${sel ? 'this ' + esc(sel.element.kind) : 'this document'}…</button>`;
  box.querySelector('[data-a=flag]').addEventListener('click', () => flagDialog(d, sel));
  box.querySelectorAll('.fl').forEach((x) => x.addEventListener('click', () => { openFlag.add(x.dataset.id); ui.flagFilter = 'all'; showPanel('flags'); renderFlags(x.dataset.id); }));
  if (was) was.replaceWith(box); else body.appendChild(box);
}

const anchorLabel = (a) => {
  const e = a.element;
  const doc = a.doc.qn;
  if (a.doc.type === 'project') return `${doc} (the whole app)`;
  if (!e) return doc;
  const what = e.kind === 'attribute' ? `${e.entity}.${e.name}` : e.kind === 'activity' ? (e.label || e.handle) : e.name || e.label;
  return `${doc} › ${e.kind} ${what}`;
};
const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

function renderFlags(focusId) {
  const live = flags.filter((f) => !isClosed(f));
  const waiting = attention(flags);
  $('#flagCount').textContent = live.length;
  $('#flagCount').classList.toggle('pending', live.length > 0 && !waiting);
  $('#flagCount').classList.toggle('bad', waiting > 0);
  $('#flagCount').title = waiting ? `${waiting} waiting on you (an answer or a review)` : '';
  // Open is grouped as the phone's Inbox is, in the order you act on them; the others newest first
  const newest = (a, b) => (b.updated || '').localeCompare(a.updated || '');
  const GROUPS = [['Waiting on you', (f) => f.status === 'needs-info'], ['To review', toReview], ['Fix committed, not closed', notClosed],
    ['Stalled', stalled], ['Agent working', (f) => f.status === 'in-progress' && !notClosed(f) && !stalled(f)], ['Open', (f) => f.status === 'open']];
  const grouped = ui.flagFilter === 'open' ? GROUPS.map(([h, t]) => [h, live.filter(t).sort(newest)]).filter(([, l]) => l.length)
    : [[null, flags.filter((f) => ui.flagFilter === 'all' || isClosed(f)).sort(newest)]];
  const shown = grouped.flatMap(([, l]) => l);
  const heads = new Map(grouped.filter(([h]) => h).map(([h, l]) => [l[0].id, `${h} (${l.length})`]));
  const p = $('#panel-flags');
  // the panel is rebuilt whenever a flag changes: a reply being typed, and the caret, carry over
  rebuild(p, `<div class="chg-bar"><span class="seg">${[['open', `Open (${live.length})`], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button data-filter="${k}" class="${ui.flagFilter === k ? 'on' : ''}">${l}</button>`).join('')}</span>
      <button data-a="flag-app" title="A flag on the app as a whole, not on one document">⚑ Flag the app</button>
      <button data-a="notify" title="Desktop notifications when the agent asks something or finishes a flag">${notifyOn() ? '🔔 On' : '🔕 Notify me'}</button>
      <span class="muted" style="align-self:center">F flags the selection; Shift+F groups.</span></div>
    ${shown.length ? `<ul class="flags">${shown.map((f) => `${heads.has(f.id) ? `<li class="fgroup">${esc(heads.get(f.id))}</li>` : ''}<li class="flag s-${esc(f.status)} st-${esc(stateOf(f)[0])}${openFlag.has(f.id) ? ' open' : ''}" data-id="${esc(f.id)}">
      <div class="fh"><span class="chip">${esc(stateOf(f)[1])}</span>${unread(f) ? '<span class="chip unread">New reply</span>' : ''}<span class="kind">${esc(f.kind)}</span>
        <a href="#" data-a="goto" title="Open it">${esc(anchorLabel(f.anchor))}</a><span class="note1">${esc(firstLine(f.note))}</span><span class="muted when">${ago(f.updated)}</span></div>
      <div class="fb">
        ${stalled(f) ? `<div class="stallbar">It says in progress, but nothing has been written for ${ago(f.updated || f.created).replace(' ago', '')}. A terminal session may have claimed it and stopped. <button data-s="open">Put back to open</button></div>` : ''}
        <div class="note">${esc(f.note)}</div>${f.screenshot ? `<a href="/api/flags/${f.id}/screenshot" target="_blank" title="What the tester saw"><img src="/api/flags/${f.id}/screenshot" alt="Screenshot from the app" style="max-width:100%;max-height:220px;border:1px solid #d0d5dd;border-radius:6px;margin:4px 0"></a>` : ''}${f.context?.via === 'feedback button' ? `<div class="muted">From the in-app Feedback button${f.context.user ? ` · ${esc(f.context.user)}` : ''}${f.context.title ? ` · on “${esc(f.context.title)}”` : ''}</div>` : ''}
        ${f.thread.map((m) => `<div class="msg ${m.by === 'agent' ? 'agent' : 'user'}"><b>${m.by === 'agent' ? 'Agent' : 'You'}</b> <span class="muted">${ago(m.at)}</span><div>${esc(m.text)}</div></div>`).join('')}
        ${f.resolution?.summary ? `<div class="msg agent fix"><b>The fix</b> <span class="muted">${ago(f.resolution.at)}</span><div>${esc(f.resolution.summary)}</div></div>` : ''}
        ${f.commit ? `<div class="msg agent"><b>Commit</b> <code>${esc(f.commit.hash)}</code> ${esc(f.commit.subject)}</div>` : ''}
        ${f.snapshot ? `<details><summary>As it was when flagged</summary><pre class="mdlsnip">${esc(f.snapshot)}</pre></details>` : ''}
        <form class="reply"><textarea name="t" rows="2" placeholder="${f.status === 'needs-info' ? 'Answer the agent’s question…' : 'Add a note…'}"></textarea><button>${f.status === 'needs-info' ? 'Answer' : 'Add'}</button></form>
        ${f.reviewed ? `<div class="muted">You approved this ${ago(f.reviewed)}.</div>` : ''}
        ${toReview(f) ? `<div class="verdict"><span>${f.commit || wantsPending(f) ? 'Check the change, then:' : 'Done, with no commit naming it. Then:'}</span><button data-a="cmp" class="primary">Review the change</button><button data-a="good" class="ok">✓ Looks good</button><button data-a="nq">Not quite…</button></div>` : ''}
        <div class="btns">${toReview(f) ? '' : `<button data-a="cmp">${f.commit || wantsPending(f) ? 'Review the change' : 'Before / after'}</button>`}${LIVE.has(f.status) ? '<button data-s="done">Mark done</button><button data-s="wontfix">Won’t fix</button>' : toReview(f) ? '<button data-s="wontfix">Won’t fix</button>' : '<button data-s="open">Reopen</button>'}<button data-a="del" class="danger">Delete</button><span class="muted">${esc(f.id)}</span></div>
      </div></li>`).join('')}</ul>` : `<div class="ok muted">${ui.flagFilter === 'open' ? 'Nothing open and nothing to review.' : 'Nothing here.'}</div>`}`, (field) => field.closest('li.flag')?.dataset.id);
  p.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { ui.flagFilter = b.dataset.filter; renderFlags(); }));
  p.querySelector('[data-a=notify]').addEventListener('click', toggleNotify);
  p.querySelector('[data-a=flag-app]').addEventListener('click', () => flagDialogCore({ doc: projectAnchor(), where: `${projectAnchor().qn} (the whole app)`, sel: null }));
  p.querySelectorAll('li.flag').forEach((li) => {
    const id = li.dataset.id, f = flags.find((x) => x.id === id);
    li.querySelector('.fh').addEventListener('click', (e) => {
      if (e.target.closest('[data-a=goto]')) return;
      openFlag.has(id) ? openFlag.delete(id) : openFlag.add(id);
      li.classList.toggle('open');
      if (openFlag.has(id) && markRead(f)) li.querySelector('.chip.unread')?.remove();
      ui.openFlagLast = openFlag.has(id) ? id : null;
      setHash();
    });
    li.querySelector('[data-a=goto]').addEventListener('click', (e) => { e.preventDefault(); gotoFlag(f); });
    li.querySelectorAll('[data-a=cmp]').forEach((b) => b.addEventListener('click', () => compareFlag(f)));
    li.querySelector('[data-a=good]')?.addEventListener('click', () => looksGood(f));
    li.querySelector('[data-a=nq]')?.addEventListener('click', () => notQuite(f));
    const upd = async (body) => { try { await api(`/api/flags/${id}`, body); ui.flagSig = ''; await pollFlags(); return true; } catch (err) { alert(err.message); return false; } };
    const ta = li.querySelector('form.reply textarea');
    li.querySelector('form.reply').addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = ta.value;
      if (!t.trim()) return;
      ta.value = ''; // sent: the rebuilt panel must not bring it back
      if (!(await upd({ reply: t })) && ta.isConnected) ta.value = t;
    });
    li.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => upd({ status: b.dataset.s })));
    li.querySelector('[data-a=del]').addEventListener('click', () => { if (confirm('Delete this flag? Its file in docs/flags/ is removed (git still has it if it was committed).')) upd({ delete: true }); });
  });
  if (focusId) p.querySelector(`li[data-id="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'nearest' });
}

function findNode(type, qn) {
  let hit = null;
  const walk = (ns) => ns.forEach((n) => { if (!hit && n.type === type && (n.qualifiedName || n.label) === qn) hit = n; else if (!hit) walk(n.children || []); });
  walk(treeData);
  return hit;
}

async function gotoFlag(f) {
  const a = f.anchor, e = a.element;
  if (a.doc.type === 'project') { openFlag.add(f.id); showPanel('flags'); return renderFlags(f.id); }
  let n = null;
  if (DM_TYPES.has(a.doc.type)) {
    const ent = e && (e.kind === 'entity' || e.kind === 'attribute') ? `${a.doc.module}.${e.entity || e.name}` : null;
    n = (ent && findNode('entity', ent)) || findNode(a.doc.type, a.doc.qn) || findNode('domainmodel', a.doc.module);
  } else n = findNode(a.doc.type, a.doc.qn);
  if (!n) return alert(`${a.doc.qn} is no longer in the project.`);
  const existing = [...docs.values()].find((d) => d.node === n || (DM_TYPES.has(n.type) && d.ek === 'dm' && moduleOf(d) === a.doc.module));
  if (existing) { activate(existing.key); if (existing.view !== 'diagram' && DIAGRAM.has(n.type)) await showView(existing, 'diagram'); }
  else await openDoc(n);
  const d = existing || activeDoc();
  if (!e) return;
  for (let i = 0; i < 50 && (!d.finalDoc || (d.ek === 'mf' && !d.handles)); i++) await new Promise((r) => setTimeout(r, 100));
  const id = anchorObjectId(d, e);
  if (!id) return alert('The flagged element is not on the diagram any more: it may have been renamed or removed. The flag’s snapshot shows what it was.');
  select(d, id);
  d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', inline: 'center' });
}

export { flags, openFlag, DM_TYPES, markRead, pollFlags, docAnchor, flagOnDoc, firstLine, selectedElement, flagSelected, flagDialog, flagDialogCore, anchorObjectId, drawPins, flagsInProps, anchorLabel, ago, renderFlags, findNode };
