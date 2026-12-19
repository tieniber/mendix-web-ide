// The model, read straight from the project's files: <App>.mpr (a SQLite index of units) and
// mprcontents/**/*.mxunit (one BSON document per unit). Everything the IDE needs to browse comes
// from here, with no other tool: the App Explorer tree, who uses what, and text search.
//
// The index is incremental. A unit whose file did not change (same size and write time) keeps its
// summary, so a model write by the agent re-reads only the units it touched. Decoded documents are
// not kept (they are several times the size of the files); a small cache holds the ones last read.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { decodeUnit, uuidFromLE } from './bson.mjs';
import { MPR, ROOT } from './project.mjs';

export const CONTENTS = path.join(ROOT, 'mprcontents');
export const unitFile = (id) => path.join(CONTENTS, id.slice(0, 2), id.slice(2, 4), id + '.mxunit');
export const unitHash = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

// ---------- kinds ----------
//
// A document's kind is the short word the IDE uses for its type in URLs, the tree and flags.
// The few below have their own word; every other type is its name in lower case (Microflows$Rule
// → rule, JavaActions$JavaAction → javaaction), so a new document type needs nothing here.

export const KIND_TO_TYPE = {
  microflow: 'Microflows$Microflow', nanoflow: 'Microflows$Nanoflow', rule: 'Microflows$Rule',
  page: 'Forms$Page', snippet: 'Forms$Snippet', layout: 'Forms$Layout',
  buildingblock: 'Forms$BuildingBlock', pagetemplate: 'Forms$PageTemplate',
  enumeration: 'Enumerations$Enumeration', constant: 'Constants$Constant',
  domainmodel: 'DomainModels$DomainModel', navigation: 'Navigation$NavigationDocument',
  settings: 'Settings$ProjectSettings', projectsecurity: 'Security$ProjectSecurity', security: 'Security$ModuleSecurity',
};
const TYPE_TO_KIND = Object.fromEntries(Object.entries(KIND_TO_TYPE).map(([k, v]) => [v, k]));
export const kindOfType = (t) => TYPE_TO_KIND[t] || String(t || '?').split('$').pop().toLowerCase();

// units that hold the project together but are not documents anyone opens
const CONTAINERS = /^Projects\$(Folder|Module|ModuleImpl|Project|ProjectImpl)$/;
const HIDDEN = /^(Projects\$(ModuleSettings|ModuleGuidMapping|ProjectConversion|SetupSettings)|Texts\$SystemTextCollection|CustomIcons\$)/;
export const isContainer = (t) => CONTAINERS.test(t || '');
export const isHidden = (t) => HIDDEN.test(t || '');

// ---------- summaries ----------

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QNAME = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*){1,2}$/;
const INLINE = /[A-Za-z_]\w*\.[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?/g;
const LAYOUT_KEYS = new Set(['$ID', '$Type', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId', 'OriginBezierVector', 'DestinationBezierVector']);
const SECRET_KEYS = new Set(['Password', 'AdminPassword']);

const textOf = (t) => (t && typeof t === 'object' ? t.Items?.find((i) => i.Text)?.Text ?? '' : typeof t === 'string' ? t : '');

function menuItems(items) {
  return (items || []).map((m) => {
    const a = m.Action || {};
    const target = a.FormSettings?.Form || a.MicroflowSettings?.Microflow || a.Nanoflow || a.Microflow || '';
    return { caption: textOf(m.Caption), target: typeof target === 'string' ? target : '', items: menuItems(m.Items) };
  });
}

// What the index keeps of one unit: its identity, every qualified name it mentions (and under
// which property), and its text, for search. `own` is the document's name, set by the caller.
function summarize(doc) {
  const u = { type: doc.$Type, name: doc.Name ?? null, refs: new Map(), strings: [] };
  const ref = (qn, how) => { if (!u.refs.has(qn)) u.refs.set(qn, how); };
  // project security holds the admin's and the demo users' passwords: never in the search index
  const secret = doc.$Type === 'Security$ProjectSecurity';
  const walk = (o, key) => {
    if (o == null) return;
    if (Array.isArray(o)) { for (const x of o) walk(x, key); return; }
    if (typeof o === 'object') { for (const [k, v] of Object.entries(o)) if (!LAYOUT_KEYS.has(k) && !(secret && SECRET_KEYS.has(k))) walk(v, k); return; }
    if (typeof o !== 'string' || o.length < 2 || GUID.test(o)) return;
    u.strings.push([key, o]);
    if (QNAME.test(o)) ref(o, key);
    else if (o.length < 4000 && o.includes('.')) for (const m of o.match(INLINE) || []) ref(m, 'expression');
  };
  walk(doc, '');
  // what the microflow editor needs to type activity outputs
  if (doc.MicroflowReturnType) u.ret = doc.MicroflowReturnType;
  else if (doc.JavaReturnType) u.ret = doc.JavaReturnType;
  switch (doc.$Type) {
    case 'DomainModels$DomainModel': u.dm = doc; break;
    case 'Projects$ModuleImpl':
      // a module installed from the Marketplace, and Studio Pro's own module order in the App Explorer
      if (doc.FromAppStore) u.marketplace = doc.AppStoreVersion || '?';
      if (typeof doc.NewSortIndex === 'number') u.sortIndex = doc.NewSortIndex;
      break;
    case 'Security$ModuleSecurity': u.roles = (doc.ModuleRoles || []).map((r) => r.Name).filter(Boolean); break;
    case 'Security$ProjectSecurity':
      u.userRoles = (doc.UserRoles || []).map((r) => r.Name).filter(Boolean);
      u.demoNames = (doc.DemoUsers || []).map((d) => d.UserName).filter(Boolean);
      // demo users, for signing in to take a flag's pictures: kept in memory, never sent to a browser
      u.demo = doc.EnableDemoUsers ? (doc.DemoUsers || []).filter((d) => d.UserName && d.Password).map((d) => ({ u: d.UserName, p: d.Password })) : [];
      break;
    case 'Settings$ProjectSettings':
      u.language = (doc.Settings || []).find((x) => x?.DefaultLanguageCode)?.DefaultLanguageCode || null;
      break;
    case 'Navigation$NavigationDocument':
      u.profiles = (doc.Profiles || []).map((p) => ({ name: p.Name || p.Kind, home: p.HomePage?.Page || p.HomePage?.Microflow || '', menu: menuItems(p.Menu?.Items) }));
      break;
    case 'Microflows$Microflow': case 'Microflows$Nanoflow': {
      // the pages it shows and the flows it calls: how a page is reached by tapping (server/widgets.mjs)
      const shows = new Set(), calls = new Set();
      const edges = (o) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) return o.forEach(edges);
        const t = String(o.$Type || '');
        const form = o.FormSettings?.Form || (typeof o.Form === 'string' ? o.Form : null);
        if (t === 'Microflows$ShowFormAction' && form) shows.add(form);
        const sub = o.MicroflowCall?.Microflow || o.NanoflowCall?.Nanoflow;
        if (/CallAction$/.test(t) && typeof sub === 'string') calls.add(sub);
        for (const [k, v] of Object.entries(o)) if (k !== '$ID') edges(v);
      };
      edges(doc);
      if (shows.size) u.shows = [...shows];
      if (calls.size) u.calls = [...calls];
      break;
    }
    case 'Forms$Page': case 'Forms$Snippet': case 'Forms$Layout': {
      // the names of its widgets: a click in the running app is matched against these.
      // `opens`: which of them open a page, directly or through a flow, for the same tap routes
      u.url = doc.Url || '';
      u.widgets = new Map();
      u.opens = [];
      const names = (o, owner) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) return o.forEach((x) => names(x, owner));
        if (o.Name && o.$Type && o !== doc) u.widgets.set(o.Name, String(o.$Type).split('$').pop());
        if (owner && /Action$/.test(String(o.$Type || ''))) {
          const form = o.FormSettings?.Form || (typeof o.Form === 'string' ? o.Form : null);
          const flow = o.Nanoflow || o.MicroflowSettings?.Microflow || null;
          if (form) u.opens.push({ name: owner, page: form });
          else if (typeof flow === 'string') u.opens.push({ name: owner, flow });
        }
        const next = o.Name && o.$Type && o !== doc ? o.Name : owner;
        for (const [k, v] of Object.entries(o)) if (k !== '$ID') names(v, next);
      };
      names(doc, null);
      break;
    }
    default:
  }
  return u;
}

// ---------- index ----------

let index = null; // { mtime, rev, stamp, units: Map<id, unit>, byKey: Map<'kind:qn', id>, types, retryAt, retries }

// When the .mpr was last written. While it is being replaced it may not be there for an instant:
// then the model is what it was.
function mprTime() {
  try { return fs.statSync(MPR).mtimeMs; } catch (e) { if (index) return index.mtime; throw e; }
}

// The model's version, for "has it changed?": the .mpr's write time, plus a count of the times
// units turned out to have changed without it (see the second look in loadIndex).
// the app's default language (project settings): translatable text is shown in it
export const language = () => { const ix = loadIndex(); return ix.units.get(ix.byKey.get('settings'))?.language || null; };

export const stamp = () => loadIndex().stamp;

function moduleOf(units, u) {
  let cur = u;
  for (let n = 0; cur && n < 50; n++) {
    if (cur.type === 'Projects$ModuleImpl') return cur.name;
    cur = cur.container && cur.container !== cur.id ? units.get(cur.container) : null;
  }
  return null;
}

// the three project documents have no module and no name: they go by what they are
const PROJECT_QN = { 'Navigation$NavigationDocument': 'Navigation', 'Settings$ProjectSettings': 'Settings', 'Security$ProjectSecurity': 'ProjectSecurity' };
export const qnOf = (u) => (u.type === 'DomainModels$DomainModel' ? u.module : u.module && u.name ? `${u.module}.${u.name}` : u.name || PROJECT_QN[u.type] || null);

export function loadIndex() {
  const s = mprTime();
  if (index && index.mtime === s && !(index.retryAt && Date.now() >= index.retryAt)) return index;
  const t0 = Date.now();
  let rows;
  try {
    const db = new DatabaseSync(MPR, { readOnly: true });
    try { rows = db.prepare('select UnitID, ContainerID, ContainmentName from Unit').all(); } finally { db.close(); }
  } catch (e) {
    // the model is being written this instant: keep what we have, and look again on the next call
    if (index) return index;
    throw e;
  }
  const prev = index?.units;
  const units = new Map();
  let read = 0, failed = 0;
  for (const r of rows) {
    const id = uuidFromLE(Buffer.from(r.UnitID));
    const base = { id, container: r.ContainerID ? uuidFromLE(Buffer.from(r.ContainerID)) : null, containment: r.ContainmentName };
    let sig = null;
    try { const st = fs.statSync(unitFile(id)); sig = `${st.size}:${st.mtimeMs}`; } catch { /* no file */ }
    const old = prev?.get(id);
    if (old && sig && old.sig === sig && old.type !== '?') { units.set(id, { ...old, ...base }); continue; }
    try {
      units.set(id, { ...summarize(decodeUnit(fs.readFileSync(unitFile(id)))), ...base, sig });
      read++;
    } catch {
      // half-written, or gone between the index and the file: it is read again shortly
      units.set(id, { ...base, sig: null, type: '?', name: null, refs: new Map(), strings: [] });
      failed++;
    }
  }
  const byKey = new Map();
  for (const u of units.values()) {
    u.module = moduleOf(units, u);
    u.kind = kindOfType(u.type);
    const qn = qnOf(u);
    if (u.type === 'DomainModels$DomainModel') byKey.set('domainmodel:' + u.module, u.id);
    else if (u.type === 'Security$ModuleSecurity') byKey.set('security:' + u.module, u.id);
    else if (qn && u.module) byKey.set(`${u.kind}:${qn}`, u.id);
    else if (['navigation', 'settings', 'projectsecurity'].includes(u.kind)) byKey.set(u.kind, u.id);
  }
  const same = index?.mtime === s;
  const retries = failed ? (same ? (index.retries || 0) + 1 : 1) : 0;
  // A second look, a moment after every change: a unit file written after the .mpr (a save or a
  // checkout still going) was read too early, or not at all. What that look finds counts as a
  // change of its own (rev), so open pages refresh, and it looks once more until nothing moves.
  const moved = same && (read > 0 || units.size !== index.units.size);
  const rev = same ? index.rev + (moved ? 1 : 0) : 0;
  const again = (failed && retries <= 5) || !same || moved;
  if (!same || moved || failed) console.log(`indexed ${units.size} units (${read} read${failed ? `, ${failed} unreadable` : ''}) in ${Date.now() - t0} ms`);
  index = { mtime: s, rev, stamp: `${s}.${rev}`, units, byKey, types: buildTypes(units), tree: same && !moved && !failed ? index.tree : null, retries, retryAt: again ? Date.now() + 1500 : null };
  return index;
}

// ---------- reading units ----------

const docCache = new Map(); // id → { sig, hash, doc }, the most recently read last
const DOC_CACHE = 48;

// One unit's file, decoded: { hash, doc }. Throws when the unit has no readable file.
export function readUnit(id) {
  const file = unitFile(id);
  const st = fs.statSync(file);
  const sig = `${st.size}:${st.mtimeMs}`;
  const hit = docCache.get(id);
  if (hit && hit.sig === sig) { docCache.delete(id); docCache.set(id, hit); return hit; }
  const buf = fs.readFileSync(file);
  const entry = { sig, hash: unitHash(buf), doc: decodeUnit(buf) };
  docCache.set(id, entry);
  if (docCache.size > DOC_CACHE) docCache.delete(docCache.keys().next().value);
  return entry;
}

// kinds that live inside another unit: which unit, for the kind and name the IDE uses
function unitIdFor(kind, qn) {
  const ix = loadIndex();
  const mod = String(qn || '').split('.')[0];
  if (kind === 'domainmodel' || kind === 'entity' || kind === 'association') return ix.byKey.get('domainmodel:' + mod);
  if (kind === 'modulerole' || kind === 'security') return ix.byKey.get('security:' + mod);
  if (kind === 'userrole' || kind === 'demouser' || kind === 'projectsecurity') return ix.byKey.get('projectsecurity');
  if (kind === 'navprofile' || kind === 'navigation') return ix.byKey.get('navigation');
  if (kind === 'settings') return ix.byKey.get('settings');
  return ix.byKey.get(`${kind}:${qn}`);
}

export function unitFor(kind, qn) {
  const id = unitIdFor(kind, qn);
  if (!id) return null;
  let u; try { u = readUnit(id); } catch { return null; }
  return { id, file: path.relative(ROOT, unitFile(id)), hash: u.hash, doc: u.doc };
}

// Passwords in the project security unit are for the capture script only: a browser gets the unit without them.
export function redact(doc) {
  if (doc?.$Type !== 'Security$ProjectSecurity') return doc;
  return { ...doc, ...('AdminPassword' in doc ? { AdminPassword: '•••' } : {}), DemoUsers: (doc.DemoUsers || []).map((d) => ({ ...d, Password: '•••' })) };
}

// ---------- types (activity outputs) ----------

// Type names as Studio Pro prints them under an activity's output.
function typeName(t) {
  if (!t || typeof t !== 'object') return '';
  const k = String(t.$Type || '').split('$').pop();
  switch (k) {
    case 'VoidType': case 'UnknownType': return '';
    case 'BooleanType': return 'Boolean';
    case 'IntegerType': case 'LongType': case 'IntegerAttributeType': case 'LongAttributeType': case 'AutoNumberAttributeType': return 'Integer/Long';
    case 'DecimalType': case 'DecimalAttributeType': case 'FloatType': return 'Decimal';
    case 'StringType': case 'StringAttributeType': case 'HashedStringAttributeType': return 'String';
    case 'DateTimeType': case 'DateTimeAttributeType': return 'Date and time';
    case 'BinaryType': case 'BinaryAttributeType': return 'Binary';
    case 'BooleanAttributeType': return 'Boolean';
    case 'ObjectType': case 'ConcreteEntityType': return t.Entity || 'Object';
    case 'ParameterizedEntityType': case 'EntityTypeParameterType': return 'Object';
    case 'ListType': return 'List of ' + (t.Entity || typeName(t.Parameter) || 'Object');
    case 'EnumerationType': case 'EnumerationAttributeType': return t.Enumeration || 'Enumeration';
    default: return '';
  }
}

function buildTypes(units) {
  const flows = {}, attrs = {}, assocs = {}, gens = {};
  for (const u of units.values()) {
    const mod = moduleOf(units, u);
    if (u.ret && u.name && mod) flows[mod + '.' + u.name] = typeName(u.ret);
    if (!u.dm || !mod) continue;
    const byId = new Map(u.dm.Entities?.map((e) => [e.$ID, mod + '.' + e.Name]) || []);
    for (const e of u.dm.Entities || []) {
      for (const a of e.Attributes || []) attrs[`${mod}.${e.Name}.${a.Name}`] = typeName(a.NewType || a.Type);
      const g = (e.MaybeGeneralization || e.Generalization)?.Generalization;
      if (g) gens[mod + '.' + e.Name] = g;
    }
    for (const a of u.dm.Associations || []) assocs[mod + '.' + a.Name] = { parent: byId.get(a.ParentPointer), child: byId.get(a.ChildPointer), type: a.Type };
    for (const a of u.dm.CrossAssociations || []) assocs[mod + '.' + a.Name] = { parent: byId.get(a.ParentPointer), child: a.Child, type: a.Type };
  }
  return { flows, attrs, assocs, gens };
}

// ---------- the App Explorer tree ----------
//
// Nodes are { type, label, qualifiedName?, describable?, children? }. A node with `describable` opens
// as a document. Folders first, then documents, each by name, as Studio Pro lists them.

const byLabel = (a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });

export function projectTree() {
  const ix = loadIndex();
  if (ix.tree) return ix.tree;
  const kids = new Map();
  for (const u of ix.units.values()) if (u.container && u.container !== u.id) (kids.get(u.container) || kids.set(u.container, []).get(u.container)).push(u);

  const menuNodes = (items) => items.map((m) => ({ type: 'navmenuitem', label: m.target ? `${m.caption || '(no caption)'} → ${m.target}` : m.caption || '(no caption)', ...(m.items.length ? { children: menuNodes(m.items) } : {}) }));
  const node = (u) => {
    if (HIDDEN.test(u.type) || u.type === '?') return null;
    const below = () => {
      const all = (kids.get(u.id) || []).map(node).filter(Boolean);
      const rank = (n) => (n.type === 'domainmodel' ? 0 : n.type === 'security' ? 1 : n.type === 'folder' ? 2 : 3);
      return all.sort((a, b) => rank(a) - rank(b) || byLabel(a, b));
    };
    switch (u.type) {
      case 'Projects$ModuleImpl': case 'Projects$Module':
        return { type: 'module', label: u.name, qualifiedName: u.name, ...(u.marketplace ? { marketplace: u.marketplace } : {}), ...(u.sortIndex !== undefined ? { sortIndex: u.sortIndex } : {}), children: below() };
      case 'Projects$Folder':
        return { type: 'folder', label: u.name || '(folder)', children: below() };
      case 'DomainModels$DomainModel': {
        const m = u.module;
        const ents = (u.dm.Entities || []).map((e) => ({ type: 'entity', label: e.Name, qualifiedName: `${m}.${e.Name}`, describable: true })).sort(byLabel);
        const assocs = [...(u.dm.Associations || []), ...(u.dm.CrossAssociations || [])].map((a) => ({ type: 'association', label: a.Name, qualifiedName: `${m}.${a.Name}`, describable: true })).sort(byLabel);
        return { type: 'domainmodel', label: 'Domain Model', qualifiedName: m, describable: true, children: [...ents, ...assocs] };
      }
      case 'Security$ModuleSecurity':
        return { type: 'security', label: 'Security', children: (u.roles || []).map((r) => ({ type: 'modulerole', label: r, qualifiedName: `${u.module}.${r}`, describable: true })) };
      case 'Navigation$NavigationDocument':
        return { type: 'navigation', label: 'Navigation', qualifiedName: 'Navigation', describable: true, children: (u.profiles || []).map((p) => ({
          type: 'navprofile', label: p.name, qualifiedName: p.name, describable: true,
          children: [...(p.home ? [{ type: 'navhome', label: `Home: ${p.home}` }] : []), ...(p.menu.length ? [{ type: 'navmenu', label: 'Menu', children: menuNodes(p.menu) }] : [])],
        })) };
      case 'Security$ProjectSecurity':
        return { type: 'projectsecurity', label: 'Project Security', qualifiedName: 'ProjectSecurity', describable: true, children: [
          { type: 'category', label: 'User Roles', children: (u.userRoles || []).map((r) => ({ type: 'userrole', label: r, qualifiedName: r, describable: true })) },
          { type: 'category', label: 'Demo Users', children: (u.demoNames || []).map((r) => ({ type: 'demouser', label: r, qualifiedName: r, describable: true })) },
        ] };
      case 'Settings$ProjectSettings':
        return { type: 'settings', label: 'Settings', qualifiedName: 'Settings', describable: true };
      default:
        if (!u.name || !u.module) return null;
        return { type: u.kind, label: u.name, qualifiedName: `${u.module}.${u.name}`, describable: true };
    }
  };
  // the project unit contains itself (or nothing does); its children are the modules and project documents
  const roots = [...ix.units.values()].filter((u) => !u.container || u.container === u.id || !ix.units.has(u.container));
  const tree = roots.flatMap((r) => (/^Projects\$Project/.test(r.type) ? (kids.get(r.id) || []) : [r])).map(node).filter(Boolean);
  ix.tree = tree;
  return tree;
}

// ---------- who uses what ----------

// The documents that mention a qualified name: a document (Module.Name), an entity or association,
// or an attribute (Module.Entity.Attribute). A name with two parts also matches its members, so an
// entity's usages include every use of its attributes. `kind` says under which property it was found.
export function refsTo(qn) {
  if (!QNAME.test(qn)) throw Object.assign(new Error('not a qualified name'), { status: 400 });
  const ix = loadIndex();
  const pre = qn + '.';
  // an entity is also used wherever one of its associations is (a retrieve over it, a path through it)
  const over = Object.entries(ix.types.assocs).filter(([, a]) => a.parent === qn || a.child === qn).map(([name]) => name);
  const out = [];
  for (const u of ix.units.values()) {
    if (!u.refs.size || isContainer(u.type)) continue;
    const own = qnOf(u);
    if (!own || own === qn) continue;
    let how = u.refs.get(qn);
    if (!how && qn.split('.').length === 2) for (const [r, h] of u.refs) if (r.startsWith(pre)) { how = h; break; }
    if (!how) { const a = over.find((name) => u.refs.has(name)); if (a) how = `over ${a.split('.').pop()}`; }
    if (!how) continue;
    // an entity mentioned by its own domain model is not a usage (its attributes and access rules name it)
    if (u.type === 'DomainModels$DomainModel' && qn.startsWith(u.module + '.') && [...(u.dm.Entities || []), ...(u.dm.Associations || []), ...(u.dm.CrossAssociations || [])].some((e) => `${u.module}.${e.Name}` === qn.split('.').slice(0, 2).join('.'))) continue;
    out.push({ qn: own, type: u.kind, kind: how.startsWith('over ') ? how : String(how).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() });
  }
  return out.sort((a, b) => a.qn.localeCompare(b.qn));
}

// ---------- search ----------

// Every stored text that contains the words typed: captions, messages, documentation, expressions,
// names. `match` marks the hit with >>> and <<<; `context` is the property it was found under.
export function searchModel(text, limit = 300) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return [];
  const ix = loadIndex();
  const out = [];
  for (const u of ix.units.values()) {
    if (isContainer(u.type) || HIDDEN.test(u.type)) continue;
    const qn = qnOf(u);
    if (!qn) continue;
    const seen = new Set();
    for (const [key, s] of u.strings) {
      const i = s.toLowerCase().indexOf(t);
      if (i < 0 || seen.has(s)) continue;
      seen.add(s);
      const a = Math.max(0, i - 40), b = Math.min(s.length, i + t.length + 60);
      const cut = (x) => x.replace(/\s+/g, ' ');
      out.push({ qn, type: u.kind, context: key, match: `${a ? '…' : ''}${cut(s.slice(a, i))}>>>${cut(s.slice(i, i + t.length))}<<<${cut(s.slice(i + t.length, b))}${b < s.length ? '…' : ''}` });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
