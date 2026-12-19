// A document as plain text, made from the stored unit alone: the Text view, a flag's snapshot, and
// both sides of a before/after text diff. It needs no tool and no open project, so it works for any
// revision git can show. Shared by the browser and the server (as pagetree.js is).
//
// Flows read as their steps, a domain model as entities and associations, a page as its widget
// outline; everything else is an outline of what the unit stores. Ids, positions and empty values
// are left out, so two versions differ only where something a person would see differs.

import { buildSteps, domainText } from './steps.js';
import { textOf as translated } from './language.js';
import { childWidgets, widgetKind, widgetText, dataTypeName } from './widgets.js';

const SKIP = new Set(['$ID', '$Type', 'Name', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId', 'GUID',
  'OriginBezierVector', 'DestinationBezierVector', 'OriginConnectionIndex', 'DestinationConnectionIndex', 'Line']);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QNAME = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*){1,2}$/;
const short = (t) => String(t || '').split('$').pop();
const textOf = (t) => translated(t) || (t?.Items?.find((i) => i?.Text)?.Text ?? '');
const val = (v) => (typeof v === 'string' ? (QNAME.test(v) || /^[\w-]+$/.test(v) ? v : JSON.stringify(v)) : String(v));
const roles = (doc) => (doc.AllowedModuleRoles?.length ? [`  allowed roles: ${doc.AllowedModuleRoles.join(', ')}`] : []);

function emit(out, pad, key, v) {
  if (v == null || v === '' || v === false) return;
  if (v?.$Type === 'Texts$Text') { const t = textOf(v); if (t) out.push(`${pad}${key}: ${JSON.stringify(t)}`); return; }
  if (Array.isArray(v)) {
    const items = v.filter((x) => x != null && x !== '');
    if (!items.length) return;
    if (items.every((x) => typeof x !== 'object')) { out.push(`${pad}${key}: ${items.map(val).join(', ')}`); return; }
    out.push(`${pad}${key}:`);
    for (const x of items) { if (typeof x === 'object') block(out, pad + '  ', x, '- '); else out.push(`${pad}  - ${val(x)}`); }
    return;
  }
  if (typeof v === 'object') { block(out, pad, v, `${key}: `); return; }
  if (typeof v === 'string' && GUID.test(v)) return;
  out.push(`${pad}${key}: ${val(v)}`);
}

function block(out, pad, o, lead = '') {
  out.push(`${pad}${lead}${short(o.$Type) || 'object'}${o.Name ? ' ' + o.Name : ''}`);
  for (const [k, v] of Object.entries(o)) if (!SKIP.has(k)) emit(out, pad + '  ', k, v);
}

// Anything, as an indented outline of what it stores.
export function outline(o) {
  const out = [];
  block(out, '', o);
  return out.join('\n') + '\n';
}

function flowText(doc) {
  const out = [`${short(doc.$Type).toLowerCase()} ${doc.Name || ''}`.trim()];
  for (const o of doc.ObjectCollection?.Objects || []) {
    if (/^Microflows\$MicroflowParameter(Object)?$/.test(o.$Type)) out.push(`  parameter ${o.Name}: ${dataTypeName(o.VariableType) || '?'}`);
  }
  const ret = dataTypeName(doc.MicroflowReturnType);
  if (ret) out.push(`  returns ${ret}`);
  out.push(...roles(doc));
  if (doc.Documentation) out.push(`  -- ${String(doc.Documentation).replace(/\s+/g, ' ').trim()}`);
  out.push('');
  for (const s of buildSteps(doc)) {
    const pad = '  '.repeat(s.depth || 0);
    if (s.label) { out.push(`${pad}${s.label}:`); continue; }
    if (s.kind === 'start') continue;
    out.push(`${pad}- ${s.title}${s.detail ? `: ${String(s.detail).replace(/\s+/g, ' ').trim()}` : ''}`);
  }
  return out.join('\n') + '\n';
}

// one widget: its kind, name and text, then what it points at (a page, a flow, an attribute)
function widgetLine(o, kids) {
  const own = new Set(kids);
  const extra = [];
  const walk = (x, key, depth) => {
    if (x == null || extra.length >= 6 || depth > 6) return;
    if (Array.isArray(x)) { for (const y of x) walk(y, key, depth + 1); return; }
    if (typeof x === 'object') {
      if (own.has(x) || x.$Type === 'Texts$Text') return;
      for (const [k, y] of Object.entries(x)) if (!SKIP.has(k) && k !== 'Widgets' && k !== 'Widget') walk(y, k, depth + 1);
      return;
    }
    if (typeof x !== 'string' || !x) return;
    if (QNAME.test(x) && !/^(Forms|Texts|CustomWidgets)\./.test(x)) extra.push(`${key}: ${x}`);
    else if (key === 'Class') extra.push(`class: ${x}`);
  };
  walk(o, '', 0);
  const text = widgetText(o) || textOf(o.CaptionTemplate?.Template) || textOf(o.Caption);
  return `${widgetKind(o)}${o.Name ? ' ' + o.Name : ''}${text ? ' ' + JSON.stringify(String(text).replace(/\s+/g, ' ').slice(0, 120)) : ''}${extra.length ? `  [${[...new Set(extra)].join('; ')}]` : ''}`;
}

export function widgetOutline(o, depth = 0, out = []) {
  const kids = childWidgets(o);
  out.push('  '.repeat(depth) + widgetLine(o, kids));
  for (const k of kids) widgetOutline(k, depth + 1, out);
  return out;
}

function pageText(doc) {
  const out = [`${short(doc.$Type).toLowerCase()} ${doc.Name || ''}`.trim()];
  const layout = (doc.FormCall || doc.LayoutCall)?.Form;
  if (layout) out.push(`  layout: ${layout}`);
  const title = textOf(doc.Title);
  if (title) out.push(`  title: ${JSON.stringify(title)}`);
  if (doc.Url) out.push(`  url: ${doc.Url}`);
  for (const p of doc.Parameters || []) out.push(`  parameter ${p.Name}: ${dataTypeName(p.ParameterType) || p.ParameterType?.Entity || '?'}`);
  out.push(...roles(doc));
  if (doc.Documentation) out.push(`  -- ${String(doc.Documentation).replace(/\s+/g, ' ').trim()}`);
  out.push('');
  for (const w of childWidgets(doc)) widgetOutline(w, 0, out);
  return out.join('\n') + '\n';
}

// the lines of a domain model's text that are about one entity or one association
function domainPart(dm, element) {
  const lines = domainText(dm).split('\n');
  const out = [];
  if (element.kind === 'association') return lines.filter((l) => l.startsWith(`association ${element.name}:`)).join('\n') + '\n';
  let on = false;
  for (const l of lines) {
    if (!l.startsWith(' ')) on = l === `entity ${element.name}` || l.startsWith(`entity ${element.name} `);
    if (on) out.push(l);
    else if (l.startsWith('association ') && new RegExp(`[: ]${element.name}( |$)`).test(l.slice(l.indexOf(':')))) out.push(l);
  }
  return out.join('\n') + '\n';
}

// A unit as text. `element` narrows a domain model to one entity or association: { kind, name }.
export function unitText(doc, { element = null } = {}) {
  if (!doc) return '';
  const t = String(doc.$Type || '');
  if (/^Microflows\$(Microflow|Nanoflow|Rule)$/.test(t)) return flowText(doc);
  if (t === 'DomainModels$DomainModel') return element ? domainPart(doc, element) : domainText(doc) + '\n';
  if (/^Forms\$(Page|Snippet|Layout|BuildingBlock|PageTemplate)$/.test(t)) return pageText(doc);
  return outline(doc);
}
