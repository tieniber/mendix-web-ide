// The units of a Mendix app, and what each is called: the part of reading a model that is the same
// for the files on disk and for any version in git. An app is its .mpr, a SQLite table of units, and
// mprcontents/**/<unit id>.mxunit, one BSON document each (MPR v2 only).
//
//   live.mjs reads the files on disk whole and keeps an index of them (the IDE: tree, usages, search)
//   loadModel (below) reads the outline of any version: enough to know what is in it and where
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kindOfType, PROJECT_LABEL } from '../shared/kinds.js';
import { decodeUnit, topStrings, uuidFromLE } from './bson.mjs';

export { kindOfType };

// ---------- files ----------

// The folder of the units, beside the .mpr, and a unit's file in it. Paths as git writes them.
export const contentsOf = (mprPath) => { const dir = path.posix.dirname(mprPath); return (dir === '.' ? '' : dir + '/') + 'mprcontents'; };
export const unitPath = (id) => `${id.slice(0, 2)}/${id.slice(2, 4)}/${id}.mxunit`;
export const unitIdIn = (file) => /(?:^|\/)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.mxunit$/.exec(file)?.[1] || null;

// The .mpr's units: { units: [{ id, container, containment }], version (the Mendix version that saved
// it), v1 (the contents are inside the .mpr: the single-file format) }
export function readMpr(file, { readOnly = true } = {}) {
  // node:sqlite on first use, so MxReview's command can quiet its experimental warning first (src/gen/quiet.mjs)
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file, { readOnly });
  try {
    const units = db.prepare('select UnitID, ContainerID, ContainmentName from Unit').all().map((r) => ({
      id: uuidFromLE(Buffer.from(r.UnitID)), container: r.ContainerID ? uuidFromLE(Buffer.from(r.ContainerID)) : null, containment: r.ContainmentName,
    }));
    return { units, version: mprVersion(db), v1: db.prepare("select name from pragma_table_info('Unit')").all().some((r) => r.name === 'Contents') };
  } finally { db.close(); }
}
const mprVersion = (db) => { try { return db.prepare('select _ProductVersion as v from _MetaData').get()?.v || null; } catch { return null; } };

// ---------- what a unit is ----------

// Units that hold the project together: not documents anyone opens or reviews.
const CONTAINERS = /^Projects\$(Folder|Module|ModuleImpl|Project|ProjectImpl)$/;
const BOOKKEEPING = /^Projects\$(ModuleSettings|ModuleGuidMapping|ProjectConversion|SetupSettings)/;
export const isContainer = (t) => CONTAINERS.test(t || '');
export const isBookkeeping = (t) => BOOKKEEPING.test(t || '');

// The module a unit is in, up its containers (a Map of units by id, each with type, name, container).
export function moduleOf(units, u) {
  let cur = u;
  for (let n = 0; cur && n < 60; n++) {
    if (cur.type === 'Projects$ModuleImpl') return cur.name;
    cur = cur.container && cur.container !== cur.id ? units.get(cur.container) : null;
  }
  return null;
}

// ---------- names ----------
//
// A document goes by its kind and its name: in links, flags and addresses. Most are Module.Name; a
// domain model and a module's security go by the module, and the three project documents by what they are.

const PROJECT_QN = { 'Navigation$NavigationDocument': 'Navigation', 'Settings$ProjectSettings': 'Settings', 'Security$ProjectSecurity': 'ProjectSecurity' };
export const qnOf = (u) => (u.type === 'DomainModels$DomainModel' ? u.module : u.module && u.name ? `${u.module}.${u.name}` : u.name || PROJECT_QN[u.type] || null);
export const docName = (u) => (u.type === 'Security$ModuleSecurity' && u.module ? u.module : qnOf(u));
// the same as a review lists it, in words
const titleOf = (u) => (u.type === 'Security$ModuleSecurity' && u.module ? `${u.module} module security` : (!u.module && PROJECT_LABEL[u.kind]) || qnOf(u) || u.id);

// Units by kind and name: Map<key, unit id>, read with unitIdOf.
export function unitKeys(units) {
  const keys = new Map();
  for (const u of units.values()) {
    const qn = qnOf(u);
    if (u.type === 'DomainModels$DomainModel') keys.set('domainmodel:' + u.module, u.id);
    else if (u.type === 'Security$ModuleSecurity') keys.set('modulesecurity:' + u.module, u.id);
    else if (qn && u.module) keys.set(`${u.kind}:${qn}`, u.id);
    else if (['navigation', 'settings', 'projectsecurity'].includes(u.kind)) keys.set(u.kind, u.id);
  }
  return keys;
}
// The unit a kind and name mean. Some kinds live inside another unit (an entity, a module role).
export function unitIdOf(keys, kind, qn) {
  const mod = String(qn || '').split('.')[0];
  if (kind === 'domainmodel' || kind === 'entity' || kind === 'association') return keys.get('domainmodel:' + mod);
  // 'security': what flags and links made before 0.4.0 call it
  if (kind === 'modulerole' || kind === 'modulesecurity' || kind === 'security') return keys.get('modulesecurity:' + mod);
  if (kind === 'userrole' || kind === 'demouser' || kind === 'projectsecurity') return keys.get('projectsecurity');
  if (kind === 'navprofile' || kind === 'navigation') return keys.get('navigation');
  if (kind === 'settings') return keys.get('settings');
  return keys.get(`${kind}:${qn}`);
}

// the app's default language, in its project settings
export const languageIn = (settings) => (settings?.Settings || []).find((x) => x && typeof x === 'object' && x.DefaultLanguageCode)?.DefaultLanguageCode || null;

// ---------- a model at any version ----------

export const MPR_V1 = 'this app uses the single-file format (MPR v1), which cannot be read yet';
const sideName = (side) => (side.worktree ? 'in the working tree' : `at ${side.sha.slice(0, 7)}`);

// The one .mpr on a side (or the one named).
export async function findMpr(side, wanted) {
  if (wanted) return wanted;
  const out = [...(await side.list()).keys()].filter((p) => p.endsWith('.mpr'));
  if (out.length !== 1) throw new Error(out.length ? `more than one .mpr ${sideName(side)}: ${out.join(', ')}; pass --mpr` : `no .mpr ${sideName(side)}: is this a Mendix app?`);
  return out[0];
}

// A side's .mpr, read through a copy: SQLite opens files only.
async function mprOn(side, mprPath) {
  const mpr = await side.read(mprPath);
  if (!mpr) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-'));
  try {
    const copy = path.join(tmp, 'model.mpr');
    fs.writeFileSync(copy, mpr);
    // Studio Pro may have changes in the write-ahead log that are not in the .mpr itself yet
    if (side.worktree) { const wal = await side.read(mprPath + '-wal'); if (wal) fs.writeFileSync(copy + '-wal', wal); }
    return readMpr(copy, { readOnly: !side.worktree });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// The Mendix version that last saved the app on a side, from the .mpr alone (quick: for the picker).
export const mendixVersion = async (side, mprPath) => (await mprOn(side, mprPath))?.version || null;

// progress (optional): called as the units are read, with how many are done and how many there are
// (first with none of either, while the files are listed)
export async function loadModel(side, mprPath, progress) {
  progress?.(0, 0);
  const contents = contentsOf(mprPath);
  const mpr = await mprOn(side, mprPath);
  if (!mpr) throw new Error(`no ${mprPath} ${sideName(side)}`);
  const blobs = await side.list([contents]);
  if (!blobs.size) {
    if (mpr.v1) throw new Error(MPR_V1);
    throw new Error(`no ${contents}/ ${sideName(side)}`);
  }
  const units = new Map();
  for (const r of mpr.units) {
    const p = `${contents}/${unitPath(r.id)}`;
    units.set(r.id, { ...r, path: p, entry: blobs.get(p) || null });
  }
  const total = [...units.values()].filter((u) => u.entry).length;
  let done = 0;
  if (total) progress?.(0, total);
  await Promise.all([...units.values()].map(async (u) => {
    if (!u.entry) return;
    const b = await side.readEntry(u.entry);
    if (++done % 50 === 0 || done === total) progress?.(done, total);
    try { Object.assign(u, topStrings(b)); } catch { u.$Type = '?'; }
    u.type = u.$Type; delete u.$Type;
    u.name = u.Name ?? null; delete u.Name;
  }));
  for (const u of units.values()) {
    u.module = moduleOf(units, u);
    u.kind = kindOfType(u.type);
    u.qn = titleOf(u);
  }
  const byPath = new Map([...units.values()].map((u) => [u.path, u]));
  const keys = unitKeys(units);
  const doc = async (u) => (u?.entry ? decodeUnit(await side.readEntry(u.entry)) : null);
  return {
    rev: side.id, side, mprPath, contents, version: mpr.version, units, byPath,
    find: (kind, qn) => units.get(unitIdOf(keys, kind, qn)) || null,
    doc,
    language: async () => languageIn(await doc(units.get(keys.get('settings')))),
  };
}
