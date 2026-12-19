import fs from 'node:fs';
import { decodeUnit } from '../bson.mjs';
import { loadIndex, unitFile } from '../model.mjs';

// ---------- flagging from the running app ----------
//
// The bookmarklet (public/inapp.js, loaded into the app's own page) lets the user click a widget
// in the running app. Mendix renders each named widget with a `mx-name-<Name>` class, so the
// click gives a chain of widget names, innermost first. That chain, plus the URL (/p/<url> names a
// page), is matched against the widget names of every page and snippet in the model.

let widgetIx = { stamp: null, docs: [] };
function widgetIndex() {
  const ix = loadIndex();
  if (widgetIx.stamp === ix.stamp) return widgetIx.docs;
  const docs = [];
  for (const u of ix.units.values()) {
    if (!u.widgets || !u.module || !u.name) continue;
    docs.push({ type: u.kind, qn: `${u.module}.${u.name}`, module: u.module, url: u.url || '', names: u.widgets });
  }
  widgetIx = { stamp: ix.stamp, docs };
  return docs;
}

// How a page is reached by tapping: which widgets open it, read from the model. A widget opens a
// page directly (show page) or through a nanoflow or microflow that shows it (one call deep). The
// flag capture taps these when the page has no address of its own, or the phone layout ignores it.
let openIx = { stamp: null, byPage: new Map(), docOf: new Map() };
function openerIndex() {
  const ix = loadIndex();
  if (openIx.stamp === ix.stamp) return openIx;
  const flowShows = new Map(), flowCalls = new Map(), widgets = [], docOf = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  for (const u of ix.units.values()) {
    const isFlow = u.type === 'Microflows$Microflow' || u.type === 'Microflows$Nanoflow';
    const isForm = u.type === 'Forms$Page' || u.type === 'Forms$Snippet' || u.type === 'Forms$Layout';
    if (!isFlow && !isForm) continue;
    let doc; try { doc = decodeUnit(fs.readFileSync(unitFile(u.id))); } catch { continue; }
    const qn = `${u.module}.${u.name}`;
    if (isForm) docOf.set(qn, u.type === 'Forms$Page' ? 'page' : 'part');
    const walk = (o, owner) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach((x) => walk(x, owner));
      const t = String(o.$Type || '');
      const form = o.FormSettings?.Form || (typeof o.Form === 'string' ? o.Form : null);
      if (isFlow) {
        if (t === 'Microflows$ShowFormAction' && form) add(flowShows, qn, form);
        const sub = o.MicroflowCall?.Microflow || o.NanoflowCall?.Nanoflow;
        if (/CallAction$/.test(t) && typeof sub === 'string') add(flowCalls, qn, sub);
      } else if (owner && /Action$/.test(t)) {
        const flow = o.Nanoflow || o.MicroflowSettings?.Microflow || null;
        if (form) widgets.push({ name: owner, doc: qn, page: form });
        else if (typeof flow === 'string') widgets.push({ name: owner, doc: qn, flow });
      }
      const next = isForm && o.Name && o.$Type && o !== doc ? o.Name : owner;
      for (const [k, v] of Object.entries(o)) if (k !== '$ID') walk(v, next);
    };
    walk(doc, null);
  }
  const shows = (f) => new Set([...(flowShows.get(f) || []), ...[...(flowCalls.get(f) || [])].flatMap((g) => [...(flowShows.get(g) || [])])]);
  const byPage = new Map();
  for (const w of widgets) for (const pg of w.page ? [w.page] : shows(w.flow)) {
    if (pg === w.doc) continue;
    if (!byPage.has(pg)) byPage.set(pg, []);
    byPage.get(pg).push({ name: w.name, doc: w.doc });
  }
  openIx = { stamp: ix.stamp, byPage, docOf };
  return openIx;
}

// up to `max` tap routes to a page: lists of widget names, outermost first. A widget on a snippet or
// layout is tapped from wherever the app opens; one on another page needs that page reached first.
function routesTo(page, max = 6) {
  const { byPage, docOf } = openerIndex();
  const out = [];
  const go = (pg, tail, seen) => {
    if (out.length >= max || tail.length >= 3) return;
    for (const o of byPage.get(pg) || []) {
      if (seen.has(o.doc)) continue;
      const route = [o.name, ...tail];
      if (docOf.get(o.doc) !== 'page') out.push(route);
      else { out.push(route); go(o.doc, route, new Set([...seen, o.doc])); }
      if (out.length >= max) return;
    }
  };
  go(page, [], new Set([page]));
  // shortest first, and from a shared part (snippet, layout) before one that needs a page first
  return out.sort((a, b) => a.length - b.length);
}

function resolveWidget({ names = [], path: p = '' }) {
  const chain = names.filter((n) => typeof n === 'string' && /^\w+$/.test(n)).slice(0, 40);
  const url = (/\/p\/([^?#]+)/.exec(p) || [])[1] || '';
  const docs = widgetIndex();
  // innermost name first: the document that defines the clicked widget (a snippet's own widget is
  // in the snippet, not in the page that calls it); more of the chain matched breaks a tie, then
  // the page the URL names, then pages before snippets before layouts
  for (let i = 0; i < chain.length; i++) {
    const hits = docs.filter((d) => d.names.has(chain[i]));
    if (!hits.length) continue;
    const score = (d) => chain.slice(i).filter((n) => d.names.has(n)).length * 10 + (url && d.url === decodeURIComponent(url) ? 5 : 0) + (d.type === 'page' ? 2 : d.type === 'snippet' ? 1 : 0);
    hits.sort((a, b) => score(b) - score(a));
    const d = hits[0];
    // the URL can be stale (a page without a URL keeps the last one); trust it only if that page has the widgets
    const page = url ? docs.find((x) => x.type === 'page' && x.url === decodeURIComponent(url) && chain.some((n) => x.names.has(n))) : null;
    return {
      doc: { type: d.type, qn: d.qn, module: d.module },
      element: { kind: 'widget', name: chain[i], label: d.names.get(chain[i]) },
      page: page && page.qn !== d.qn ? page.qn : null,
      ambiguous: hits.length > 1 && score(hits[1]) === score(d) ? hits.slice(0, 5).map((x) => x.qn) : null,
    };
  }
  const page = url ? docs.find((x) => x.type === 'page' && x.url === decodeURIComponent(url)) : null;
  return page ? { doc: { type: 'page', qn: page.qn, module: page.module }, element: null, page: null } : { doc: null };
}

export { widgetIndex, routesTo, resolveWidget };
