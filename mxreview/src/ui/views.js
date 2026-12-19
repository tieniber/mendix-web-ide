// A document's views, shared by the review page and the history page: Preview (pages), the picture
// (named Structure next to a Preview, Overview for the configuration documents) and Steps (flows)
// or Text, each comparing two versions of the document. Flows open on their steps, pages on the
// preview, the rest on the picture or text.
//
// draw(d, c) gives { html, counts: { '+', '-', '~' }, el } for one card: el, a live picture, is
// mounted where html has its .vis-mount. d: { path, kind, qn, file }. c, the card:
//   key            names the card (its .vis-mount)
//   before, after  the versions compared (a commit id, 'worktree'), null where the document is not
//   mode           the tab: 'preview', 'picture', or Steps' and Text's 'diff' (Steps also 'before', 'after')
//   unfolded       the folds opened in Steps
//   setMode(m), openFold(key), switchFolding()   what the card's buttons do
//   flag(what)     optional: flags a part of the document (sheets.js buttons)
import { buildSteps, diffSteps, diffLines, foldSteps, FOLD_MIN } from '../../../shared/steps.js';
import { flowVisual, domainVisual, pageVisual, enumVisual } from '../../../shared/visual.js';
import { mountCompare } from '../../../shared/preview.js';
import { pageDiff } from '../../../shared/pagetree.js';
import { FLOW_KINDS, PREVIEW_KINDS, PICTURE_KINDS, viewOf } from '../../../shared/kinds.js';
import { settingsVisual, navigationVisual, projectSecurityVisual, moduleSecurityVisual } from './config.js';
import { canon, stable } from '../../../shared/canon.js';
import { redact } from '../../../shared/redact.js';
import { unitText } from '../../../shared/text.js';
import { esc, oneLine, plural } from '../../../shared/util.js';
import { on } from './act.js';
import { detailSheet, stepRow, widgetSheet } from './sheets.js';
import { foldPref } from './prefs.js';

const FLOWS = FLOW_KINDS, PV = PREVIEW_KINDS, PICTURE = PICTURE_KINDS;
const enc = encodeURIComponent;
const CONFIG = { settings: settingsVisual, navigation: navigationVisual, projectsecurity: projectSecurityVisual, modulesecurity: moduleSecurityVisual };
// what each kind's picture tab draws (kinds.js `view`)
const VISUAL = { flow: flowVisual, domain: domainVisual, enum: enumVisual, preview: pageVisual };
const visualOf = (kind) => (viewOf(kind) === 'overview' ? CONFIG[kind] : VISUAL[viewOf(kind)]);

export const defaultMode = (d) => (d.file ? 'diff' : PV.has(d.kind) ? 'preview' : PICTURE.has(d.kind) ? 'picture' : 'diff');
// the view a mode is drawn by; Steps has its own Before / Changes / After modes
export const viewFor = (d, mode) => (mode === 'preview' || mode === 'picture' ? mode : FLOWS.has(d.kind) && !d.file ? 'steps' : 'text');

export function tabsHtml(d, c) {
  if (!PICTURE.has(d.kind) || d.file) return '';
  const tab = (m, label, sel = c.mode === m) => `<button role="tab" aria-selected="${sel}" ${on(() => c.setMode(m))}>${label}</button>`;
  const picture = PV.has(d.kind) ? 'Structure' : viewOf(d.kind) === 'overview' ? 'Overview' : 'Picture';
  return `<div class="seg seg-top" role="tablist" style="position:static">${PV.has(d.kind) ? tab('preview', 'Preview') : ''}${tab('picture', picture)}${tab('diff', FLOWS.has(d.kind) ? 'Steps' : 'Text', c.mode !== 'picture' && c.mode !== 'preview')}</div>`;
}

// mdl(): whether documents can be asked for as MDL (mxcli ran)
export function makeViews({ api, mdl = () => true }) {
  async function unitAt(path, side) {
    try { return (await api(`/api/unitat?path=${enc(path)}&side=${side}`)).doc; } catch { return null; }
  }
  const unitsOf = (d, c) => Promise.all([c.before ? unitAt(d.path, c.before) : null, c.after ? unitAt(d.path, c.after) : null]);

  // Both versions of a document as text: MDL when mxcli was there to write it, else the text made
  // from the stored unit (shared/text.js), as the web IDE shows it. The two sides always come from
  // the same source. Either leaves out details, so `stored` has every stored property as well, and
  // is all there is (a, b null) when the text shows no difference.
  async function textsOf(d, c) {
    const raw = await unitsOf(d, c), units = raw.map(redact);
    // the same stable form that decides what changed, so a re-save that only reorders fields shows none
    const stored = units.map((u) => (u ? JSON.stringify(stable(u), null, 1) : ''));
    const secret = !!(raw[0] && raw[1]) && stored[0] === stored[1] && canon(raw[0]) !== canon(raw[1]); // only a password differs
    const tries = [];
    if (d.kind !== 'domainmodel' && mdl()) tries.push(() => Promise.all([c.before, c.after].map(async (side, i) => {
      if (!side || !units[i]) return '';
      const r = await api(`/api/describeat?side=${side}&kind=${enc(d.kind)}&qn=${enc(d.qn)}`);
      if (!r.ok || !r.text.trim()) throw new Error('no MDL');
      return r.text;
    })));
    tries.push(async () => units.map((u) => unitText(u)));
    for (const t of tries) {
      try { const [a, b] = await t(); if (a !== b || stored[0] === stored[1]) return { a, b, stored, secret }; } catch { /* the next one */ }
    }
    return { a: null, b: null, stored, secret };
  }

  const mount = (c) => `<div class="vis-mount" data-i="${esc(c.key)}"></div>`;
  const VIEWS = {
    // the page drawn in the app's theme, before and after, changed widgets outlined
    async preview(d, c) {
      const [bu, au] = await unitsOf(d, c);
      const el = document.createElement('div');
      el.className = 'pv-host';
      const { counts: k } = mountCompare(el, { before: bu, after: au, kind: d.kind, api, revBefore: c.before, revAfter: c.after, layout: 'toggle', onPick: (id, side, ids) => widgetSheet(side === 'before' ? bu : au, id, ids, c.flag) });
      // a changed widget may look the same (paging, a data source, an action): say what changed in it
      const wl = bu && au ? pageDiff(bu, au).widgets : [];
      if (wl.length) {
        const list = document.createElement('div');
        list.className = 'wchg';
        list.innerHTML = `<div class="small muted" style="padding:8px 4px 4px">Inside the changed widgets${wl.every((w) => !w.visible) ? ' (none of it shows in the picture)' : ''}:</div>` + wl.map((w, j) => `<button class="wrow" data-j="${j}"><b>${esc(w.name)}</b> <span class="muted">${esc(w.type)}</span><span class="dt">${esc(w.rows.slice(0, 3).map(([kk, b, a]) => `${kk}: ${oneLine(String(b ?? '—'), 30)} → ${oneLine(String(a ?? '—'), 30)}`).join(' · '))}${w.rows.length > 3 ? ` · ${w.rows.length - 3} more` : ''}</span></button>`).join('');
        list.addEventListener('click', (e) => { const b = e.target.closest('.wrow'); if (b) { const w = wl[+b.dataset.j]; detailSheet({ title: w.name, kind: w.type, op: '~', rows: w.rows, element: w.element }, c.flag); } });
        el.appendChild(list);
      }
      return { el, counts: k && { '+': k.added, '-': k.removed, '~': k.changed }, html: mount(c) };
    },

    // the document's own picture: a flow diagram, the domain model, a page's structure, an overview
    async picture(d, c) {
      const [bu, au] = await unitsOf(d, c);
      const v = visualOf(d.kind)(bu, au, (x) => detailSheet(x, c.flag));
      return { el: v.el, counts: v.counts, html: mount(c) };
    },

    // a flow's steps in order, Before / Changes / After; in Changes, runs of unchanged steps fold away
    // (a long flow with one change reads as that change)
    async steps(d, c) {
      const mode = c.mode;
      const [bu, au] = await unitsOf(d, c);
      const ds = diffSteps(buildSteps(bu), buildSteps(au));
      const counts = { '+': 0, '-': 0, '~': 0 };
      for (const s of ds) if (s.op) counts[s.op]++;
      const shown = mode === 'diff' ? ds : mode === 'before' ? ds.filter((s) => s.op !== '+').map((s) => (s.op === '~' ? { ...s.before, op: '' } : { ...s, op: '' })) : ds.filter((s) => s.op !== '-').map((s) => ({ ...s, op: '' }));
      const tabs = [['before', 'Before'], ['diff', 'Changes'], ['after', 'After']].map(([m, label]) => `<button role="tab" aria-selected="${mode === m}" ${on(() => c.setMode(m))}>${label}</button>`).join('');
      const changed = ds.some((s) => s.op);
      const folding = mode === 'diff' && foldPref() && changed;
      const rows = folding ? foldSteps(shown, c.unfolded || new Set()) : shown;
      const foldSwitch = mode === 'diff' && changed && shown.length > FOLD_MIN
        ? `<label class="foldsw small"><input type="checkbox" ${foldPref() ? 'checked' : ''} ${on(c.switchFolding)}> Collapse unchanged steps</label>` : '';
      let html = `<div class="seg" role="tablist" style="position:static">${tabs}</div>${foldSwitch}<div class="steps">${rows.map((s) => (s.fold
        ? `<button class="step-fold" style="padding-left:${14 + s.depth * 20}px" ${on(() => c.openFold(s.key))}>⋯ ${plural(s.n, 'unchanged step')}<span class="muted"> · show</span></button>`
        : stepRow(s, c.flag))).join('')}</div>`;
      if (!changed) html += '<div class="loading">Only positions or layout changed: no step differs.</div>';
      return { counts, html };
    },

    // the two versions as text, line by line: an other file, or a document (textsOf)
    async text(d, c) {
      const table = (lines) => `<div class="ld">${lines.map((l) => `<div class="${{ '+': 'a', '-': 'd', fold: 'f', '': '' }[l.op] ?? ''}">${esc(l.text) || ' '}</div>`).join('')}</div>`;
      const countsOf = (lines) => ({ '+': lines.filter((l) => l.op === '+').length, '-': lines.filter((l) => l.op === '-').length });
      if (d.file) {
        const [x, y] = await Promise.all([c.before ? api(`/api/fileat?path=${enc(d.path)}&side=${c.before}`) : { text: '' }, c.after ? api(`/api/fileat?path=${enc(d.path)}&side=${c.after}`) : { text: '' }]);
        if (x.binary || y.binary) return { html: '<div class="loading">A binary file.</div>' };
        const lines = diffLines(x.text || '', y.text || '');
        return { counts: countsOf(lines), html: table(lines) };
      }
      const t = await textsOf(d, c);
      const stored = diffLines(...t.stored);
      const note = (s) => `<div class="small muted" style="padding:8px 14px">${s}</div>`;
      if (t.a === null) return { counts: countsOf(stored), html: note('The text reads the same in both versions. What differs is stored with the document:') + table(stored) };
      const lines = diffLines(t.a, t.b);
      // the text leaves out details: a changed document has the rest one click away
      const rest = c.before && c.after && t.stored[0] !== t.stored[1] ? `<details class="stored"><summary class="small">Every stored property that differs</summary>${table(stored)}</details>` : '';
      return { counts: countsOf(lines), html: (t.secret ? note('Only a password changed. Passwords are not shown.') : '') + table(lines) + rest };
    },
  };

  // the card's tab, with the tabs above it; a failure is said in the card
  async function draw(d, c) {
    let r;
    try { r = await VIEWS[viewFor(d, c.mode)](d, c); } catch (e) { r = { html: `<div class="loading">Could not load the diff: ${esc(e.message)}</div>` }; }
    return { ...r, html: tabsHtml(d, c) + r.html };
  }
  return { draw };
}
