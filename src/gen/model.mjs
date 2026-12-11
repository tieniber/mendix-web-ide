// The model at one side of a review (a commit, read from git without a checkout, or the working
// tree): the .mpr's Unit table (the unit tree) and each mprcontents/**/<uuid>.mxunit (MPR v2 only).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeUnit, uuidFromLE } from './bson.mjs';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// $Type → the kind the review UI (and mxcli DESCRIBE) speaks
const KIND = {
  'Microflows$Microflow': 'microflow', 'Microflows$Nanoflow': 'nanoflow', 'Microflows$Rule': 'rule',
  'Forms$Page': 'page', 'Forms$Snippet': 'snippet', 'Forms$Layout': 'layout', 'Forms$BuildingBlock': 'buildingblock', 'Forms$PageTemplate': 'pagetemplate',
  'DomainModels$DomainModel': 'domainmodel', 'Enumerations$Enumeration': 'enumeration', 'Constants$Constant': 'constant',
  'Settings$ProjectSettings': 'settings', 'Navigation$NavigationDocument': 'navigation', 'Security$ProjectSecurity': 'projectsecurity',
  'Security$ModuleSecurity': 'modulesecurity', 'Texts$SystemTextCollection': 'systemtexts',
};
export const kindOfType = (t) => KIND[t] || String(t || '?').split('$').pop().toLowerCase();
// project-level units have no module and often no name
const PROJECT_LABEL = { settings: 'Project settings', navigation: 'Navigation', projectsecurity: 'Project security', systemtexts: 'System texts' };

// Top-level string fields of a BSON document ($Type, Name, …) without decoding the rest: every
// other value is skipped by its length, so no unit can make this throw on an unexpected type.
export function topStrings(b, keys = ['$Type', 'Name']) {
  const out = {};
  const end = b.readInt32LE(0) - 1;
  const fixed = { 0x01: 8, 0x06: 0, 0x07: 12, 0x08: 1, 0x09: 8, 0x0a: 0, 0x10: 4, 0x11: 8, 0x12: 8, 0x13: 16, 0x7f: 0, 0xff: 0 };
  let i = 4;
  while (i < end) {
    const t = b[i++];
    const z = b.indexOf(0, i);
    const k = b.toString('utf8', i, z);
    i = z + 1;
    if (t === 0x02 || t === 0x0d || t === 0x0e) {
      const n = b.readInt32LE(i);
      if (t === 0x02 && keys.includes(k)) out[k] = b.toString('utf8', i + 4, i + 4 + n - 1);
      i += 4 + n;
    } else if (t === 0x03 || t === 0x04) i += b.readInt32LE(i);
    else if (t === 0x05) i += 5 + b.readInt32LE(i);
    else if (t in fixed) i += fixed[t];
    else throw new Error(`BSON type 0x${t.toString(16)}`);
  }
  return out;
}

const sideName = (side) => (side.worktree ? 'in the working tree' : `at ${side.sha.slice(0, 7)}`);

// The one .mpr on a side (or the one named).
export async function findMpr(side, wanted) {
  if (wanted) return wanted;
  const out = [...(await side.list()).keys()].filter((p) => p.endsWith('.mpr'));
  if (out.length !== 1) throw new Error(out.length ? `more than one .mpr ${sideName(side)}: ${out.join(', ')}; pass --mpr` : `no .mpr ${sideName(side)}: is this a Mendix app?`);
  return out[0];
}

// The Mendix version that last saved the app on a side, from the .mpr alone (quick: for the picker).
export async function mendixVersion(side, mprPath) {
  const mpr = await side.read(mprPath);
  if (!mpr) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-'));
  try {
    fs.writeFileSync(path.join(tmp, 'm.mpr'), mpr);
    if (side.worktree) { const wal = await side.read(mprPath + '-wal'); if (wal) fs.writeFileSync(path.join(tmp, 'm.mpr-wal'), wal); }
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(path.join(tmp, 'm.mpr'));
    try { return db.prepare('select _ProductVersion as v from _MetaData').get()?.v || null; } catch { return null; } finally { db.close(); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export async function loadModel(side, mprPath) {
  const dir = path.posix.dirname(mprPath);
  const contents = (dir === '.' ? '' : dir + '/') + 'mprcontents';
  // the Unit table: written to a temp file, since node:sqlite opens files only
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-'));
  const tmpMpr = path.join(tmp, 'model.mpr');
  const mpr = await side.read(mprPath);
  if (!mpr) throw new Error(`no ${mprPath} ${sideName(side)}`);
  fs.writeFileSync(tmpMpr, mpr);
  // Studio Pro may have changes in the write-ahead log that are not in the .mpr itself yet
  if (side.worktree) { const wal = await side.read(mprPath + '-wal'); if (wal) fs.writeFileSync(tmpMpr + '-wal', wal); }
  // node:sqlite on first use, so the CLI can quiet its experimental warning first (src/gen/quiet.mjs)
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(tmpMpr, { readOnly: !side.worktree });
  const cols = db.prepare("select name from pragma_table_info('Unit')").all().map((r) => r.name);
  const rows = db.prepare('select UnitID, ContainerID, ContainmentName from Unit').all();
  let version = null;
  try { version = db.prepare('select _ProductVersion as v from _MetaData').get()?.v || null; } catch { /* older layout */ }
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  const blobs = await side.list([contents]);
  if (!blobs.size) {
    if (cols.includes('Contents')) throw new Error('this app uses the single-file format (MPR v1), which MxReview does not read yet');
    throw new Error(`no ${contents}/ ${sideName(side)}`);
  }
  const units = new Map();
  for (const r of rows) {
    const id = uuidFromLE(Buffer.from(r.UnitID));
    const p = `${contents}/${id.slice(0, 2)}/${id.slice(2, 4)}/${id}.mxunit`;
    units.set(id, { id, container: r.ContainerID ? uuidFromLE(Buffer.from(r.ContainerID)) : null, containment: r.ContainmentName, path: p, entry: blobs.get(p) || null });
  }
  await Promise.all([...units.values()].map(async (u) => {
    if (!u.entry) return;
    const b = await side.readEntry(u.entry);
    try { Object.assign(u, topStrings(b)); } catch { u.$Type = '?'; }
    u.type = u.$Type; delete u.$Type;
    u.name = u.Name ?? null; delete u.Name;
  }));
  for (const u of units.values()) {
    let cur = u;
    for (let n = 0; cur && n < 60; n++) {
      if (cur.type === 'Projects$ModuleImpl') { u.module = cur.name; break; }
      cur = cur.container && cur.container !== cur.id ? units.get(cur.container) : null;
    }
    u.kind = kindOfType(u.type);
    u.qn = u.kind === 'domainmodel' ? u.module : u.kind === 'modulesecurity' && u.module ? `${u.module} module security` : PROJECT_LABEL[u.kind] && !u.module ? PROJECT_LABEL[u.kind] : u.module && u.name ? `${u.module}.${u.name}` : u.name || u.id;
  }
  const byPath = new Map([...units.values()].map((u) => [u.path, u]));
  const byKind = new Map();
  for (const u of units.values()) if (u.name && u.module) byKind.set(`${u.kind}:${u.module}.${u.name}`, u);
  return {
    rev: side.id, side, mprPath, contents, version, units, byPath,
    find: (kind, qn) => byKind.get(`${kind}:${qn}`) || null,
    doc: async (u) => (u?.entry ? decodeUnit(await side.readEntry(u.entry)) : null),
  };
}
