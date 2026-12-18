#!/usr/bin/env node
// Mendix web IDE — server (mxcli-project-toolkit/web-ide).
//
// Reads:  <App>.mpr (SQLite unit index) + mprcontents/**/*.mxunit (BSON) for the visual editors,
//         `./mxcli project-tree` for the explorer, `./mxcli describe` for MDL source.
// Writes: never touches the model files itself. "Run" saves the MDL to mdlsource/ide/ and hands it
//         to ./bin/exec.sh, the project's guarded write path (check → exec → mxbuild delta gate).
//
// Usage: node <toolkit>/web-ide/server.mjs [--project /path/to/App.mpr] [--port 4317] [--app-url http://127.0.0.1:8080] [--lan]
//        or <toolkit>/bin/web-ide.sh <project-root> [...] (also installs the /work-flags skill)
// Binds to 127.0.0.1 only: the Run button mutates the model.

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { decodeUnit, uuidFromLE } from './bson.mjs';
import { listFlags, readFlag, createFlag, updateFlag, deleteFlag, saveScreenshot, screenshotPath, saveAfterShot, saveBeforeShot, FLAG_DIR } from './flags.mjs';
import { MPR, ROOT, MXCLI, PROJECT_NAME, APP_URL } from './project.mjs';
import { changedNames } from './public/m/pagetree.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const PORT = Number(opt('--port', 4317));
const CONTENTS = path.join(ROOT, 'mprcontents');
const PUBLIC = path.join(here, 'public');

// ---------- model index (SQLite + BSON) ----------

let index = null; // { stamp, units: Map<id, {id, container, containment, file}>, byKey: Map<string, id> }

function stamp() {
  return fs.statSync(MPR).mtimeMs;
}

function unitFile(id) {
  return path.join(CONTENTS, id.slice(0, 2), id.slice(2, 4), id + '.mxunit');
}

function loadIndex() {
  const s = stamp();
  if (index && index.stamp === s) return index;
  const t0 = Date.now();
  const db = new DatabaseSync(MPR, { readOnly: true });
  const rows = db.prepare('select UnitID, ContainerID, ContainmentName from Unit').all();
  db.close();
  const units = new Map();
  for (const r of rows) {
    const id = uuidFromLE(Buffer.from(r.UnitID));
    units.set(id, {
      id,
      container: r.ContainerID ? uuidFromLE(Buffer.from(r.ContainerID)) : null,
      containment: r.ContainmentName,
    });
  }
  // Read type + name of each unit. Full decode is ~29 MB of BSON; fast enough at startup.
  for (const u of units.values()) {
    try {
      const doc = decodeUnit(fs.readFileSync(unitFile(u.id)));
      u.type = doc.$Type;
      u.name = doc.Name ?? null;
      // what the microflow editor needs to type activity outputs
      if (doc.MicroflowReturnType) u.ret = doc.MicroflowReturnType;
      else if (doc.JavaReturnType) u.ret = doc.JavaReturnType;
      if (doc.$Type === 'DomainModels$DomainModel') u.dm = doc;
      // a module installed from the Marketplace (Studio Pro files these under "Marketplace modules")
      if (doc.$Type === 'Projects$ModuleImpl' && doc.FromAppStore) u.marketplace = doc.AppStoreVersion || '?';
      // Studio Pro's own module order in the App Explorer (ties fall back to the name)
      if (doc.$Type === 'Projects$ModuleImpl' && typeof doc.NewSortIndex === 'number') u.sortIndex = doc.NewSortIndex;
    } catch {
      u.type = '?';
    }
  }
  const moduleOf = (u) => {
    let cur = u;
    for (let n = 0; cur && n < 50; n++) {
      if (cur.type === 'Projects$ModuleImpl') return cur.name;
      cur = cur.container && cur.container !== cur.id ? units.get(cur.container) : null;
    }
    return null;
  };
  const byKey = new Map();
  for (const u of units.values()) {
    u.module = moduleOf(u);
    if (u.type === 'DomainModels$DomainModel') byKey.set('domainmodel:' + u.module, u.id);
    else if (u.name && u.module) byKey.set(u.type + ':' + u.module + '.' + u.name, u.id);
  }
  index = { stamp: s, units, byKey, types: buildTypes(units) };
  console.log(`indexed ${units.size} units in ${Date.now() - t0} ms`);
  return index;
}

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
  const moduleName = (u) => {
    let cur = u;
    for (let n = 0; cur && n < 50; n++) {
      if (cur.type === 'Projects$ModuleImpl') return cur.name;
      cur = cur.container && cur.container !== cur.id ? units.get(cur.container) : null;
    }
    return null;
  };
  const flows = {}, attrs = {}, assocs = {}, gens = {};
  for (const u of units.values()) {
    const mod = moduleName(u);
    if (u.ret && u.name && mod) flows[mod + '.' + u.name] = typeName(u.ret);
    if (!u.dm || !mod) continue;
    const byId = new Map(u.dm.Entities?.map((e) => [e.$ID, mod + '.' + e.Name]) || []);
    for (const e of u.dm.Entities || []) {
      for (const a of e.Attributes || []) attrs[`${mod}.${e.Name}.${a.Name}`] = typeName(a.NewType || a.Type);
      const g = e.MaybeGeneralization?.Generalization;
      if (g) gens[mod + '.' + e.Name] = g;
    }
    for (const a of u.dm.Associations || []) assocs[mod + '.' + a.Name] = { parent: byId.get(a.ParentPointer), child: byId.get(a.ChildPointer), type: a.Type };
    for (const a of u.dm.CrossAssociations || []) assocs[mod + '.' + a.Name] = { parent: byId.get(a.ParentPointer), child: a.Child, type: a.Type };
  }
  return { flows, attrs, assocs, gens };
}

const KIND_TO_TYPE = {
  microflow: 'Microflows$Microflow',
  nanoflow: 'Microflows$Nanoflow',
  page: 'Forms$Page',
  snippet: 'Forms$Snippet',
  layout: 'Forms$Layout',
  buildingblock: 'Forms$BuildingBlock',
  pagetemplate: 'Forms$PageTemplate',
  enumeration: 'Enumerations$Enumeration',
  constant: 'Constants$Constant',
};

// git's own id for a file's content, so a review mark follows the exact version reviewed
const blobSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
const unitHash = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

function unitFor(kind, qn) {
  const ix = loadIndex();
  let id;
  if (kind === 'domainmodel' || kind === 'entity' || kind === 'association') {
    id = ix.byKey.get('domainmodel:' + qn.split('.')[0]);
  } else if (KIND_TO_TYPE[kind]) {
    id = ix.byKey.get(KIND_TO_TYPE[kind] + ':' + qn);
  }
  if (!id) return null;
  const buf = fs.readFileSync(unitFile(id));
  return { id, file: path.relative(ROOT, unitFile(id)), hash: unitHash(buf), doc: decodeUnit(buf) };
}

// ---------- mxcli ----------

function run(cmd, argv, { timeout = 60000, cwd = ROOT } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, argv, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// project-tree node type → the DESCRIBE keyword(s) mxcli expects
const DESCRIBE_KW = {
  microflow: 'MICROFLOW', nanoflow: 'NANOFLOW', page: 'PAGE', snippet: 'SNIPPET', layout: 'LAYOUT',
  entity: 'ENTITY', association: 'ASSOCIATION', enumeration: 'ENUMERATION', constant: 'CONSTANT',
  javaaction: 'JAVA ACTION', javascriptaction: 'JAVASCRIPT ACTION', buildingblock: 'BUILDING BLOCK',
  importmapping: 'IMPORT MAPPING', exportmapping: 'EXPORT MAPPING', jsonstructure: 'JSON STRUCTURE',
  publishedrestservice: 'PUBLISHED REST SERVICE', scheduledevent: 'SCHEDULED EVENT',
  regularexpression: 'REGULAR EXPRESSION', imagecollection: 'IMAGE COLLECTION', modulerole: 'MODULE ROLE',
  userrole: 'USER ROLE', demouser: 'DEMO USER', navigation: 'NAVIGATION', navprofile: 'NAVIGATION',
  settings: 'SETTINGS', projectsecurity: 'PROJECT SECURITY',
};

let treeCache = null;
async function projectTree() {
  const s = stamp();
  if (treeCache && treeCache.stamp === s) return treeCache.json;
  const r = await run(MXCLI, ['project-tree', '-q', '-p', MPR]);
  if (r.code !== 0) throw new Error(r.stderr || r.stdout);
  // each module node says whether it came from the Marketplace, and which version
  let json = r.stdout;
  try {
    const tree = JSON.parse(json);
    const mods = [...loadIndex().units.values()].filter((u) => u.type === 'Projects$ModuleImpl');
    const market = new Map(mods.filter((u) => u.marketplace).map((u) => [u.name, u.marketplace]));
    const order = new Map(mods.filter((u) => u.sortIndex !== undefined).map((u) => [u.name, u.sortIndex]));
    for (const n of Array.isArray(tree) ? tree : [tree]) {
      if (n.type !== 'module') continue;
      if (market.has(n.label)) n.marketplace = market.get(n.label);
      if (order.has(n.label)) n.sortIndex = order.get(n.label);
    }
    json = JSON.stringify(tree);
  } catch { /* keep mxcli's answer as it is */ }
  treeCache = { stamp: s, json };
  return json;
}

async function describe(kind, qn, handles = false) {
  const kw = DESCRIBE_KW[kind];
  if (!kw) return { ok: false, text: `-- no DESCRIBE for ${kind}` };
  // project security has SHOW, not DESCRIBE; a demo user's name is a string literal
  const stmt = kind === 'projectsecurity' ? 'SHOW PROJECT SECURITY'
    : kind === 'demouser' ? `DESCRIBE ${kw} '${String(qn).replace(/'/g, "''")}'`
    : ['settings', 'navigation'].includes(kind) ? `DESCRIBE ${kw}` : `DESCRIBE ${kw} ${qn}`;
  const withHandles = handles && ['MICROFLOW', 'NANOFLOW'].includes(kw) ? ' WITH HANDLES' : '';
  let r = await run(MXCLI, ['-q', '-p', MPR, '-c', stmt + withHandles]);
  // WITH HANDLES is refused for nanoflows; their plain describe already prints every position
  if (r.code !== 0 && withHandles) r = await run(MXCLI, ['-q', '-p', MPR, '-c', stmt]);
  return { ok: r.code === 0, text: (r.stdout || r.stderr).trimEnd() + '\n' };
}

async function check(mdl) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mxide-')), 'check.mdl');
  fs.writeFileSync(tmp, mdl);
  const r = await run(MXCLI, ['check', tmp, '-p', MPR, '--format', 'json']);
  fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  try {
    // building the catalog can print status lines before the JSON document
    const i = r.stdout.search(/^\{/m);
    return JSON.parse(i >= 0 ? r.stdout.slice(i) : r.stdout);
  } catch {
    return { violations: [{ severity: 'error', message: (r.stderr || r.stdout).trim() }], summary: { errors: 1 } };
  }
}

let execBusy = false;
async function execScript(mdl, label, commitFirst = false) {
  if (execBusy) return { code: 409, output: 'Another run is in progress.' };
  if (!/^\s*mdl 1;/.test(mdl)) return { code: 2, output: 'Script must start with `mdl 1;`.' };
  execBusy = true;
  try {
    const dir = path.join(ROOT, 'mdlsource', 'ide');
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    const slug = String(label || 'edit').replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60);
    const file = path.join(dir, `${ts}-${slug}.mdl`);
    fs.writeFileSync(file, mdl.endsWith('\n') ? mdl : mdl + '\n');
    const argv = [...(commitFirst ? ['--commit-first'] : []), path.relative(ROOT, file)];
    const r = await run(path.join(ROOT, 'bin', 'exec.sh'), argv, { timeout: 600000 });
    index = null; treeCache = null;
    const output = r.stdout + r.stderr;
    // exec.sh prints one machine-readable verdict line
    const verdict = /MXTK-RESULT .*?verdict=(\S+).*?applied=(\S+)/.exec(output);
    const applied = verdict ? verdict[2] !== 'no' : r.code === 0;
    // a script that never touched the model is not worth keeping in mdlsource/ide/
    if (!applied) fs.rmSync(file, { force: true });
    return {
      code: r.code, applied, verdict: verdict?.[1] ?? null,
      file: applied ? path.relative(ROOT, file) : null,
      needsCommit: !applied && /Uncommitted model changes/i.test(output),
      output: output.slice(-20000),
    };
  } finally {
    execBusy = false;
  }
}

// ---------- navigation ----------

// mxcli prints a status line or two before the JSON document
const jsonTail = (out) => { const i = out.search(/^[[{]/m); try { return i >= 0 ? JSON.parse(out.slice(i)) : []; } catch { return []; } };
const QN = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*){1,2}$/;

async function refs(qn) {
  if (!QN.test(qn)) throw new Error('not a qualified name');
  const r = await run(MXCLI, ['refs', qn, '--json', '-q', '-p', MPR]);
  return jsonTail(r.stdout).map((x) => ({ qn: x.SourceName, type: String(x.SourceType || '').toLowerCase(), kind: x.RefKind }));
}

async function search(text) {
  const t = String(text).trim();
  if (!t) return [];
  const r = await run(MXCLI, ['search', t, '--json', '-q', '-p', MPR], { timeout: 180000 });
  return jsonTail(r.stdout).slice(0, 300).map((x) => ({ qn: x.qualifiedName, type: String(x.objectType || '').toLowerCase(), match: x.match, context: x.stringContext || x.source }));
}

// ---------- problems ----------

// `mxcli lint` over the whole project (about 4 s), cached per model write stamp
let lintCache = { stamp: null, p: null };
function lint() {
  const s = stamp();
  if (lintCache.stamp !== s || !lintCache.p) {
    lintCache = { stamp: s, p: run(MXCLI, ['lint', '-q', '-p', MPR, '--format', 'json'], { timeout: 180000 }).then((r) => {
      const j = jsonTail(r.stdout);
      return { stamp: s, violations: (j.violations || []).map((v) => ({ rule: v.ruleId, severity: v.severity, message: v.message, suggestion: v.suggestion || '', type: String(v.documentType || '').toLowerCase(), qn: v.document?.includes('.') ? v.document : `${v.module}.${v.document}`, module: v.module })) };
    }) };
  }
  return lintCache.p;
}

// ---------- history ----------

const REV = /^[0-9a-f]{4,40}\^?$|^HEAD(~\d+)?$/;

// the unit file as it was at a git revision (null when the unit did not exist then)
function unitAtRev(id, rev) {
  return new Promise((resolve) => {
    const rel = path.relative(ROOT, unitFile(id)).split(path.sep).join('/');
    execFile('git', ['show', `${rev}:${rel}`], { cwd: ROOT, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

// the last commit at or before a time
async function revAt(iso) {
  const r = await run('git', ['rev-list', '-1', `--before=${iso}`, 'HEAD'], { timeout: 15000 });
  return r.stdout.trim().slice(0, 12) || null;
}

// ---------- day diff ----------
//
// Everything that changed in a window of time: the commits in it, plus (when the window runs to
// now) what is staged, or staged and unstaged. Before = the last commit before the window opens.

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const TYPE_TO_KIND = Object.fromEntries(Object.entries(KIND_TO_TYPE).map(([k, v]) => [v, k]));
const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:?\d\d)?$/;
const SIDE = /^([0-9a-f]{7,40}|INDEX|WORKTREE)$/;

function readAt(rel, side) {
  if (side === 'WORKTREE') {
    try { return Promise.resolve(fs.readFileSync(path.join(ROOT, rel))); } catch { return Promise.resolve(null); }
  }
  const spec = side === 'INDEX' ? `:${rel}` : `${side}:${rel}`;
  return new Promise((resolve) => execFile('git', ['show', spec], { cwd: ROOT, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, out) => resolve(err ? null : out)));
}

const kindOfType = (t) => (t === 'DomainModels$DomainModel' ? 'domainmodel' : TYPE_TO_KIND[t] || String(t || '?').split('$').pop().toLowerCase());

// The model as it was at a revision, unpacked once into .mxtk/ide-revs/<rev>/ (gitignored) so
// mxcli can describe it. INDEX is the staged tree (git write-tree); WORKTREE is the live model.
const REV_DIR = path.join(ROOT, '.mxtk', 'ide-revs');
const revModels = new Map();
async function modelAt(side) {
  if (side === 'WORKTREE') return MPR;
  let rev = side;
  if (side === 'INDEX') rev = (await run('git', ['write-tree'])).stdout.trim();
  if (!/^[0-9a-f]{7,40}$/.test(rev)) throw new Error('bad revision');
  if (!revModels.has(rev)) {
    revModels.set(rev, (async () => {
      const dir = path.join(REV_DIR, rev);
      if (!fs.existsSync(path.join(dir, path.basename(MPR)))) {
        fs.mkdirSync(dir, { recursive: true });
        await new Promise((resolve, reject) => {
          const tar = execFile('tar', ['-x', '-C', dir], (err) => (err ? reject(err) : resolve()));
          const git = execFile('git', ['archive', rev, path.basename(MPR), 'mprcontents'], { cwd: ROOT, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 });
          git.stdout.pipe(tar.stdin);
          git.on('error', reject);
        });
        // keep the four most recent
        const all = fs.readdirSync(REV_DIR).map((d) => ({ d, t: fs.statSync(path.join(REV_DIR, d)).mtimeMs })).sort((a, b) => b.t - a.t);
        for (const x of all.slice(4)) fs.rmSync(path.join(REV_DIR, x.d), { recursive: true, force: true });
      }
      return path.join(dir, path.basename(MPR));
    })());
  }
  return revModels.get(rev).catch((e) => { revModels.delete(rev); throw e; });
}

async function describeAt(side, kind, qn) {
  const kw = DESCRIBE_KW[kind];
  if (!kw || !QN.test(qn)) return { ok: false, text: '' };
  const mpr = await modelAt(side);
  const r = await run(MXCLI, ['-q', '-p', mpr, '-c', `DESCRIBE ${kw} ${qn}`]);
  return { ok: r.code === 0 && !/not found/i.test(r.stderr), text: r.code === 0 ? r.stdout : '' };
}

// MDL that puts a document back the way it was at `before`: its old definition, or a drop when
// it did not exist then. Applied by the IDE through /api/exec (bin/exec.sh), like any other edit.
async function revertMdl({ kind, qn, before, status }) {
  if (!DESCRIBE_KW[kind] || !QN.test(qn)) throw new Error(`a ${kind} cannot be reverted from here`);
  if (['entity', 'association', 'domainmodel'].includes(kind)) throw new Error('Domain model changes drop or reshape tables: flag it for the agent instead.');
  if (status === 'A') return `mdl 1;\n\n-- revert: ${qn} did not exist before this range\ndrop ${DESCRIBE_KW[kind].toLowerCase()} ${qn};\n`;
  const r = await describeAt(before, kind, qn);
  if (!r.ok || !r.text.trim()) throw new Error(`could not describe ${qn} at ${before.slice(0, 12)}`);
  return r.text.startsWith('mdl 1;') ? r.text : `mdl 1;\n\n${r.text}`;
}

// files the toolkit rewrites on every gate run, and flag files: bookkeeping, not changes to review
const NOISE = /^(\.claude\/loop\/|\.claude\/\.doctor|architecture\/progress-report|docs\/flags\/|tests\/e2e\/artifacts\/)/;

async function dayDiff({ from, to, mode }) {
  if (!ISO.test(from) || (to && !ISO.test(to))) throw new Error('from/to must be ISO times');
  const rev1 = async (before) => (await run('git', ['rev-list', '-1', `--before=${before}`, 'HEAD'])).stdout.trim();
  const base = (await rev1(from)) || EMPTY_TREE;
  const headRev = to ? await rev1(to) : (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
  const after = to || mode === 'commits' ? headRev : mode === 'staged' ? 'INDEX' : 'WORKTREE';
  const diffArgs = after === 'INDEX' ? ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', base]
    : after === 'WORKTREE' ? ['diff', '--raw', '--no-abbrev', '--no-renames', base]
    : ['diff', '--raw', '--no-abbrev', '--no-renames', base, after];
  const [names, untracked, log] = await Promise.all([
    run('git', diffArgs, { timeout: 60000 }),
    after === 'WORKTREE' ? run('git', ['ls-files', '--others', '--exclude-standard'], { timeout: 30000 }) : { stdout: '' },
    base === EMPTY_TREE ? { stdout: '' } : run('git', ['log', '--format=%x1e%h%x09%cI%x09%s', '--name-only', `${base}..${headRev}`], { timeout: 60000 }),
  ]);
  const commits = [];
  const byFile = new Map();
  for (const rec of log.stdout.split('\x1e').slice(1)) {
    const [head, ...files] = rec.trim().split('\n');
    const [hash, at, subject] = head.split('\t');
    commits.push({ hash, at, subject });
    for (const f of files) if (f) (byFile.get(f) || byFile.set(f, []).get(f)).push(hash);
  }
  // with the working tree, new files git does not track yet count too (an all-zero blob is read from disk)
  const z = '0'.repeat(40);
  const added = untracked.stdout.split('\n').filter(Boolean).map((p) => `:000000 100644 ${z} ${z} A\t${p}`).join('\n');
  const { docs, files: all } = await rawDocs(names.stdout + '\n' + added, base, after, byFile);
  const files = all.filter((f) => !NOISE.test(f.path));
  return { from, to: to || null, mode: to ? 'commits' : mode, base: base === EMPTY_TREE ? null : base.slice(0, 12), before: base === EMPTY_TREE ? null : base, after, commits, docs, files };
}

// `git diff --raw` output → the model documents it touched (and the other files)
async function rawDocs(raw, base, after, byFile = new Map()) {
  const ix = loadIndex();
  const docs = [], files = [];
  for (const line of raw.split('\n')) {
    // :100644 100644 <old blob> <new blob> M\t<path>; the new blob is all zeros for an unstaged change
    const raw = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\w)\d*\t(.*)$/.exec(line);
    if (!raw) continue;
    const [, , newBlob, st, rel] = raw;
    let blob = /^0+$/.test(newBlob) ? null : newBlob;
    if (!blob && st !== 'D') { try { blob = blobSha(fs.readFileSync(path.join(ROOT, rel))); } catch { /* gone */ } }
    const m = /^mprcontents\/.*\/([0-9a-f-]{36})\.mxunit$/.exec(rel);
    if (!m) { if (rel !== path.basename(MPR)) files.push({ path: rel, status: st, blob, commits: byFile.get(rel) || [] }); continue; }
    const id = m[1];
    let u = ix.units.get(id);
    let type = u?.type, name = u?.name, module = u?.module;
    if (!u || st === 'D') {
      const buf = await readAt(rel, st === 'D' ? base : after);
      try { const d = buf && decodeUnit(buf); type = d?.$Type; name = d?.Name ?? null; } catch { /* unreadable */ }
    }
    const kind = kindOfType(type);
    // folders, modules and project-level units are containers, not documents
    if (/^(Projects\$(Folder|Module|Project)|Projects\$ModuleImpl)/.test(type || '')) continue;
    docs.push({ id, path: rel, status: st, blob, kind, type, module: module || '(no longer in the model)', qn: kind === 'domainmodel' ? module : module && name ? `${module}.${name}` : name || id, commits: byFile.get(rel) || [] });
  }
  docs.sort((a, b) => (a.module + a.qn).localeCompare(b.module + b.qn));
  return { docs, files };
}

// One commit: what it changed, before = its parent. The phone's review screen.
async function commitDiff(hash) {
  if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new Error('bad commit');
  const meta = await run('git', ['show', '-s', '--format=%H%x09%P%x09%cI%x09%s%x09%b', hash]);
  if (meta.code !== 0) throw new Error(`no commit ${hash}`);
  const [full, parents, at, subject, body = ''] = meta.stdout.trim().split('\t');
  const parent = parents.split(' ')[0] || EMPTY_TREE;
  const names = await run('git', ['diff', '--raw', '--no-abbrev', '--no-renames', parent, full], { timeout: 60000 });
  const { docs, files } = await rawDocs(names.stdout, parent, full);
  return { hash: full, short: full.slice(0, 7), parent: parent === EMPTY_TREE ? null : parent, at, subject, flags: [...body.matchAll(/^Flag:\s*(F-[\w-]+)/gm)].map((m) => m[1]), docs, files };
}

// Recent commits that changed the model, newest first. `git log -- mprcontents` takes about two
// seconds here, so the answer is kept until HEAD moves.
let commitsCache = { head: '', list: null };
const headRev = async () => (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
async function recentCommits(n = 40) {
  const head = await headRev();
  if (commitsCache.head === head && commitsCache.list) return commitsCache.list;
  const r = await run('git', ['log', '-n', String(n), '--format=%x1e%h%x09%cI%x09%s%x09%b%x1f', '--name-only', '--', 'mprcontents'], { timeout: 30000 });
  const list = r.stdout.split('\x1e').slice(1).map((rec) => {
    const [head, names = ''] = rec.split('\x1f');
    const [hash, at, subject, body = ''] = head.split('\t');
    return { hash, at, subject, flags: [...body.matchAll(/^Flag:\s*(F-[\w-]+)/gm)].map((m) => m[1]), units: names.split('\n').filter((l) => l.endsWith('.mxunit')).length };
  });
  commitsCache = { head, list };
  return list;
}

// What is changed but not committed yet (the working tree against HEAD), in the shape of
// commitDiff, so the phone can show a fix the agent applied but never committed.
async function pendingDiff() {
  const head = await headRev();
  const [names, untracked] = await Promise.all([
    run('git', ['diff', '--raw', '--no-abbrev', '--no-renames', head], { timeout: 60000 }),
    run('git', ['ls-files', '--others', '--exclude-standard'], { timeout: 30000 }),
  ]);
  // new files git does not track yet, in the same raw form (an all-zero blob is read from disk)
  const z = '0'.repeat(40);
  const added = untracked.stdout.split('\n').filter(Boolean).map((p) => `:000000 100644 ${z} ${z} A\t${p}`).join('\n');
  const { docs, files } = await rawDocs(names.stdout + '\n' + added, head, 'WORKTREE');
  return { hash: 'WORKTREE', short: 'not committed', parent: head, at: new Date().toISOString(), subject: 'Not committed yet', flags: [], pending: true,
    docs, files: files.filter((f) => !NOISE.test(f.path)) };
}

// The documents the most recent model commits touched, newest first (the phone's Browse tab)
let recentDocsCache = { head: '', list: null };
async function recentDocs(n = 30) {
  const head = await headRev();
  if (recentDocsCache.head === head && recentDocsCache.list) return recentDocsCache.list;
  const r = await run('git', ['log', '-n', '60', '--format=%x1e%h%x09%cI', '--name-only', '--', 'mprcontents'], { timeout: 30000 });
  const ix = loadIndex();
  const seen = new Map();
  for (const rec of r.stdout.split('\x1e').slice(1)) {
    const [hd, ...names] = rec.trim().split('\n');
    const [hash, at] = hd.split('\t');
    for (const rel of names) {
      const m = /([0-9a-f-]{36})\.mxunit$/.exec(rel);
      const u = m && ix.units.get(m[1]);
      if (!u || seen.has(u.id) || /^Projects\$/.test(u.type || '')) continue;
      const kind = kindOfType(u.type), module = u.module;
      if (!module || (!u.name && kind !== 'domainmodel')) continue;
      seen.set(u.id, { type: kind, qn: kind === 'domainmodel' ? module : `${module}.${u.name}`, name: u.name || `${module} domain model`, at, hash });
    }
    if (seen.size >= n) break;
  }
  const list = [...seen.values()].slice(0, n);
  recentDocsCache = { head, list };
  return list;
}

// ---------- agent runs ----------
//
// "Send to agent" runs `claude -p "/work-flags <ids>"` headless in the project. It works under the
// project's own permission rules (.claude/settings*.json), with file edits accepted and the flag
// helper allowed for this run; anything else outside the allowlist is refused and reported.
// One run at a time. The session id is kept so it can be resumed: `claude --resume <id>`.

let agentRun = null;

function startAgent(ids) {
  if (agentRun?.running) throw Object.assign(new Error('An agent run is already in progress.'), { code: 409 });
  const clean = (ids || []).filter((x) => /^F-[\w-]+$/.test(x));
  const prompt = `/work-flags${clean.length ? ' ' + clean.join(' ') : ''}`;
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
    '--allowedTools', `Bash(node ${path.join(here, 'flags.mjs')} *)`, '-n', 'work-flags (web IDE)'];
  const child = spawn('claude', args, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = agentRun = { running: true, prompt, ids: clean, startedAt: new Date().toISOString(), endedAt: null, log: [], result: null, sessionId: null, cost: null, exit: null, child };
  readStream(child, r);
  return agentView();
}

// claude -p --output-format stream-json: one JSON event per line
function readStream(child, r) {
  const push = (kind, text) => { r.log.push({ at: new Date().toISOString(), kind, text: String(text).slice(0, 4000) }); if (r.log.length > 400) r.log.shift(); };
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'system' && ev.subtype === 'init') { r.sessionId = ev.session_id; push('info', `session ${ev.session_id}`); }
      else if (ev.type === 'assistant') {
        for (const b of ev.message?.content || []) {
          if (b.type === 'text' && b.text.trim()) push('text', b.text.trim());
          else if (b.type === 'tool_use') push('tool', `${b.name}: ${b.input?.command || b.input?.file_path || b.input?.description || JSON.stringify(b.input).slice(0, 200)}`);
        }
      } else if (ev.type === 'user') {
        for (const b of ev.message?.content || []) if (b.type === 'tool_result' && b.is_error) push('error', typeof b.content === 'string' ? b.content : JSON.stringify(b.content).slice(0, 600));
      } else if (ev.type === 'result') { r.result = ev.result || ev.subtype; r.cost = ev.total_cost_usd ?? null; }
    }
  });
  child.stderr.on('data', (c) => push('stderr', c));
  child.on('error', (e) => { push('error', e.message); });
  child.on('close', (code) => { r.running = false; r.exit = code; r.endedAt = new Date().toISOString(); push('info', `finished (exit ${code})`); keepRun(r); });
}

// Finished runs, newest first, kept across IDE restarts in .mxtk/ide-agent-runs.json (gitignored):
// the last 15, each with the end of its log.
const RUNS_FILE = path.join(ROOT, '.mxtk', 'ide-agent-runs.json');
function agentHistory() {
  try { return JSON.parse(fs.readFileSync(RUNS_FILE, 'utf8')); } catch { return []; }
}
function keepRun(r) {
  const { child, ...v } = r;
  const slim = { ...v, log: v.log.slice(-150).map((l) => ({ ...l, text: l.text.slice(0, 600) })) };
  try {
    fs.mkdirSync(path.dirname(RUNS_FILE), { recursive: true });
    fs.writeFileSync(RUNS_FILE, JSON.stringify([slim, ...agentHistory()].slice(0, 15)));
  } catch (e) { console.error(`keep run: ${e.message}`); }
}

function agentView() {
  if (!agentRun) return { running: false };
  const { child, ...v } = agentRun;
  return v;
}

// ---------- runtime errors ----------
//
// The running app's log (.mxcli/runtime.log, appended across restarts) carries a Mendix stack for
// each microflow error: `\tat Module.Flow (ActionType : 'caption')`, innermost first, after a
// `...MicroflowException: <message>` line. Data-source errors also name the page and widget:
// "Exception while retrieving data for 'Mod.Page.widget' on document 'Mod.Page'". Identical errors
// are grouped; `current` marks those seen since the app last started.

const RUNTIME_LOG = path.join(ROOT, '.mxcli', 'runtime.log');
let rtCache = { key: '', data: null };

function runtimeErrors() {
  let st; try { st = fs.statSync(RUNTIME_LOG); } catch { return { log: null, errors: [] }; }
  const key = `${st.size}:${st.mtimeMs}`;
  if (rtCache.key === key) return rtCache.data;
  const lines = fs.readFileSync(RUNTIME_LOG, 'utf8').split('\n');
  const groups = new Map();
  let run = 0, head = null, msg = null, extra = [], frames = [];
  const HEAD = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.\d+ (\w+) - ([^:]+): (.*)/;
  const FRAME = /^\tat ([A-Za-z]\w*\.\w+)(\.nested\.\S+)?(?: \[[^\]]*\])? \((\w+) : '(.*)'\)\s*$/;
  // a head's traces are resolved together: the plain stack often comes before the exception line
  // that names the message (which follows under "Advanced stacktrace"), so they share it
  let pending = [];
  const flush = () => {
    if (frames.length) pending.push({ msg, extra, frames });
    frames = []; msg = null; extra = [];
  };
  const endHead = () => {
    flush();
    const named = pending.find((t) => t.msg);
    const seen = new Set();
    for (const t of pending) {
      const message = t.msg || named?.msg || '(no message)';
      const detail = (t.msg ? t.extra : named?.extra || []).join('\n');
      const sig = `${message}\n${t.frames.map((f) => `${f.qn}|${f.action}|${f.caption}`).join('\n')}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      const g = groups.get(sig) || { message, detail, frames: t.frames, count: 0, firstAt: head?.at, lastAt: null, run: 0, page: null };
      g.count++; g.lastAt = head?.at || g.lastAt; g.run = run;
      const pm = /for '(\w+\.\w+)\.(\w+)' on document '([\w.]+)'/.exec(head?.text || '');
      if (pm) g.page = { qn: pm[3], widget: pm[2] };
      groups.set(sig, g);
    }
    pending = [];
  };
  for (const line of lines) {
    if (line.startsWith('=== runtime start')) { endHead(); run++; continue; }
    const h = HEAD.exec(line);
    if (h) { endHead(); head = { at: h[1], level: h[2], node: h[3], text: h[4] }; continue; }
    const f = FRAME.exec(line);
    if (f) { frames.push({ qn: f[1], nested: !!f[2], action: f[3], caption: f[4] }); continue; }
    if (frames.length) flush();
    const m = /MicroflowException: (.*)/.exec(line);
    if (m) { msg = m[1]; extra = []; continue; }
    if (msg && extra.length < 6 && !/^\s*at |^Advanced stacktrace|^Caused by/.test(line) && line.trim()) extra.push(line.replace(/\s+$/, ''));
  }
  endHead();
  const errors = [...groups.values()].map((g) => ({ ...g, current: g.run === run })).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
  rtCache = { key, data: { log: path.relative(ROOT, RUNTIME_LOG), runs: run, errors } };
  return rtCache.data;
}

// ---------- build errors and failing tests, on demand ----------
//
// "Run mxbuild" is bin/verify-model.sh: the same gate exec.sh runs, which stamps a clean model and
// prints up to 15 errors as `    CODE  Document  message`. "Run tests" is `mxcli test tests/ --local`
// on a scratch copy (bin/test-scratch.sh) with JUnit output; a failing test is put on the first microflow its block calls.

let checkBusy = null;
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const TEST_XML = path.join(ROOT, '.mxtk', 'ide-tests.xml');
const xmlText = (s) => String(s || '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// test files the way `mxcli test tests/` picks them: *.test.mdl / *.test.md, in subfolders too, but
// never under a folder starting with `_` (those need a run of their own, e.g. tests/_apikey wants a
// dummy key constant). bin/test-scratch.sh expands a folder itself and does not skip them.
function testFiles(dir = path.join(ROOT, 'tests'), rel = 'tests') {
  const out = [];
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    if (e.isDirectory()) { if (!e.name.startsWith('_') && !e.name.startsWith('.') && e.name !== 'e2e') out.push(...testFiles(path.join(dir, e.name), `${rel}/${e.name}`)); }
    else if (/\.test\.(mdl|md)$/.test(e.name)) out.push(`${rel}/${e.name}`);
  }
  return out.sort();
}

// a failing test goes on the microflow it tests: one named in its title, else one whose result
// the @expect lines check, else the first one it calls
function testTargets(files) {
  const map = new Map();
  for (const f of files) {
    const txt = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const blocks = txt.split(/(?=\/\*\*[\s\S]*?@test\s)/);
    for (const b of blocks) {
      const tm = /@test\s+(.+)/.exec(b);
      if (!tm) continue;
      const title = tm[1].trim();
      const expects = [...b.matchAll(/@expect\s+(.+)/g)].map((m) => m[1]).join(' ');
      const calls = [...b.matchAll(/(?:\$(\w+)\s*=\s*)?call\s+microflow\s+"?(\w+)"?\s*\.\s*"?(\w+)"?/gi)].map((m) => ({ v: m[1], qn: `${m[2]}.${m[3]}`, name: m[3] }));
      const named = calls.filter((c) => title.includes(c.name)).sort((x, y) => title.indexOf(x.name) - title.indexOf(y.name));
      const pick = named[0] || calls.find((c) => c.v && new RegExp(`\\$${c.v}\\b`).test(expects)) || calls[0];
      map.set(title, { file: f, qn: pick?.qn || null });
    }
  }
  return map;
}

async function runCheck(what) {
  if (checkBusy) throw Object.assign(new Error(`${checkBusy} is already running`), { code: 409 });
  checkBusy = what === 'build' ? 'mxbuild' : 'the test run';
  try {
    if (what === 'build') {
      const r = await run('./bin/verify-model.sh', [], { timeout: 600000 });
      const output = (r.stdout + r.stderr).trim();
      const problems = [];
      for (const m of output.matchAll(/^ {4}(CE\d+|[A-Z]{2,}\d+)\s{2}(\S*)\s{2}(.*)$/gm)) {
        const doc = m[2];
        problems.push({ rule: m[1], severity: 'error', message: m[3], qn: doc.includes('.') ? doc : null, docName: doc, type: 'document', module: doc.split('.')[0] });
      }
      const head = output.split('\n').find((l) => /^[✓✗]/.test(l)) || `exit ${r.code}`;
      return { command: './bin/verify-model.sh', summary: head.replace(/^[✓✗]\s*/, ''), output: output.split('\n').slice(-40).join('\n'), problems };
    }
    fs.mkdirSync(path.dirname(TEST_XML), { recursive: true });
    fs.rmSync(TEST_XML, { force: true });
    // its own free ports: the defaults (8081/8091/6544) may belong to another app on this machine
    const [ap, mp, sp] = [await freePort(), await freePort(), await freePort()];
    // bin/test-scratch.sh runs it on a scratch copy: `mxcli test` injects a test runner and builds into
    // the live project otherwise, which has broken the running app here before (FINDINGS). hsqldb:
    // there is no PostgreSQL superuser on this machine to create the test database.
    const files = testFiles();
    if (!files.length) return { command: '', summary: 'no test files under tests/', output: '', problems: [] };
    const argv = ['--ports', `${ap} ${mp}`, '--', ...files, '--local', '--db-type', 'hsqldb', '-j', TEST_XML, '--app-port', String(ap), '--admin-port', String(mp), '--serve-port', String(sp)];
    // test-scratch.sh boots some files on their own and each boot rewrites the -j file: collect
    // every version of it while the run goes on (a boot takes minutes; the file is read each second)
    const suites = new Map();
    const collect = () => { try { for (const m of fs.readFileSync(TEST_XML, 'utf8').matchAll(/<testsuite\b[^>]*\bname="([^"]*)"[\s\S]*?<\/testsuite>/g)) suites.set(m[1], m[0]); } catch { /* not written yet */ } };
    const tick = setInterval(collect, 1000);
    let r;
    try { r = await run('./bin/test-scratch.sh', argv, { timeout: 1200000 }); } finally { clearInterval(tick); collect(); }
    const output = (r.stdout + r.stderr).trim();
    const problems = [];
    let total = 0, failed = 0;
    const xml = [...suites.values()].join('\n');
    const targets = testTargets(files);
    for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
      total++;
      const attr = (k) => xmlText((new RegExp(`${k}="([^"]*)"`).exec(m[1]) || [])[1]);
      const fail = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(m[3] || '');
      if (!fail) continue;
      failed++;
      const name = attr('name');
      const t = targets.get(name) || { file: attr('file') };
      const msg = xmlText((/message="([^"]*)"/.exec(fail[2]) || [])[1] || fail[3] || fail[1]);
      problems.push({ rule: `Test failed: ${name}`, severity: 'error', message: msg.trim().slice(0, 500), suggestion: `${t.file || attr('classname')}${fail[3] ? `\n${xmlText(fail[3]).trim().slice(0, 800)}` : ''}`, qn: t.qn, docName: t.file || attr('classname'), type: 'microflow', module: (t.qn || '').split('.')[0] });
    }
    const summary = xml ? `${total - failed} of ${total} passed${failed ? `, ${failed} failed` : ''}` : `no results (exit ${r.code}); see Output`;
    return { command: `./bin/test-scratch.sh ${argv.slice(0, 3).join(' ')} <${files.length} test files> ${argv.slice(3 + files.length).join(' ')}`, summary, output: output.split('\n').slice(-40).join('\n'), problems };
  } finally { checkBusy = null; }
}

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
    if (u.type !== 'Forms$Page' && u.type !== 'Forms$Snippet' && u.type !== 'Forms$Layout') continue;
    let doc; try { doc = decodeUnit(fs.readFileSync(unitFile(u.id))); } catch { continue; }
    const names = new Map();
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach(walk);
      if (o.Name && o.$Type && o !== doc) names.set(o.Name, String(o.$Type).split('$').pop());
      for (const [k, v] of Object.entries(o)) if (k !== '$ID') walk(v);
    };
    walk(doc);
    docs.push({ type: u.type === 'Forms$Page' ? 'page' : u.type === 'Forms$Snippet' ? 'snippet' : 'layout', qn: `${u.module}.${u.name}`, module: u.module, url: doc.Url || '', names });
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

// Feedback from the in-app button (DevFeedback module). The app's own server forwards it from the
// tester's browser, so it arrives from this machine: the phone never talks to the IDE.
// { kind, note, names, href, text, title, user, roles, screen, screenshot } → a flag on the widget
// the tester picked (or the page), with what they saw.
// where the tester was (JS_Feedback_Wait's spot()): tabs open, scroll offsets, the flagged widget's box
function cleanView(v) {
  if (!v || typeof v !== 'object') return undefined;
  const num = (n) => (Number.isFinite(+n) ? Math.round(+n) : 0);
  const scroll = (Array.isArray(v.scroll) ? v.scroll : []).slice(0, 12).map((x) => ({ sel: String(x?.sel || '').slice(0, 400), top: num(x?.top) }));
  const tabs = (Array.isArray(v.tabs) ? v.tabs : []).map(String).filter((t) => /^[\w-]{1,80}$/.test(t)).slice(0, 10);
  const r = v.rect && typeof v.rect === 'object' ? { x: num(v.rect.x), y: num(v.rect.y), w: num(v.rect.w), h: num(v.rect.h) } : null;
  return { scroll, tabs, rect: r };
}

async function inappFeedback(b) {
  const note = String(b.note || '').trim().slice(0, 8000);
  if (!note) throw new Error('a note is needed');
  const kind = ['bug', 'change', 'question'].includes(b.kind) ? b.kind : 'change';
  const names = Array.isArray(b.names) ? b.names : [];
  const r = resolveWidget({ names, path: String(b.href || '') });
  const doc = r.doc || { type: 'app', qn: '' };
  const snapshot = r.doc && !r.element ? await snapshotFor({ doc: r.doc }).catch(() => '') : '';
  const flag = createFlag({
    kind, note, anchor: { doc, ...(r.element ? { element: r.element } : {}) }, snapshot,
    context: {
      from: 'app', via: 'feedback button', url: String(b.href || '').slice(0, 300), chain: names.slice(0, 12), page: r.page || undefined,
      title: String(b.title || '').slice(0, 200) || undefined, text: String(b.text || '').slice(0, 200) || undefined,
      user: String(b.user || '').slice(0, 100) || undefined, roles: String(b.roles || '').slice(0, 200) || undefined,
      screen: String(b.screen || '').slice(0, 40) || undefined, view: cleanView(b.view),
    },
  });
  if (b.screenshot) saveScreenshot(flag.id, b.screenshot);
  // the same spot in a real browser, now, before anyone changes anything
  captureShot(flag.id, 'before').catch((e) => console.error(`before ${flag.id}: ${e.message}`));
  return { id: flag.id };
}

// What the app shows in "My feedback": each flag's status and its thread
function feedbackStatus(ids) {
  const want = ids.split(',').map((x) => x.trim()).filter((x) => /^F-[\w-]+$/.test(x)).slice(0, 50);
  const out = [];
  for (const id of want) {
    let f; try { f = readFlag(id); } catch { out.push({ id, gone: true }); continue; }
    out.push({ id, status: f.status, kind: f.kind, note: f.note, created: f.created, updated: f.updated, reviewed: f.reviewed || null,
      where: f.anchor?.doc?.qn ? `${f.anchor.doc.qn}${f.anchor.element?.name ? ' › ' + f.anchor.element.name : ''}` : '',
      thread: (f.thread || []).slice(-10), resolution: f.resolution?.summary || null });
  }
  return out;
}

// only the in-app endpoints answer other origins, and only a local or LAN app's
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/;
function inappCors(req, res) {
  const o = req.headers.origin;
  if (!o || !LOCAL_ORIGIN.test(o)) return false;
  res.setHeader('access-control-allow-origin', o);
  res.setHeader('vary', 'origin');
  res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-private-network', 'true');
  return true;
}

// ---------- ask about this ----------
//
// "Ask about this" runs a read-only Claude: only the Read, Grep and Glob tools, no MCP servers, no
// saved session. The element's MDL is in the prompt; the model files (mdlsource/, docs/brain/,
// architecture/) can be read for the why. It cannot run mxcli or change anything.

const asks = new Map();
let askSeq = 0;
function startAsk({ question, qn, kind, element, mdl }) {
  const id = String(++askSeq);
  const prompt = `You are answering a question about the Mendix app in this folder (project ${PROJECT_NAME}), asked from a web IDE. Answer in plain language, briefly, for someone who knows the app but not this element. Never show raw MDL unless asked; name documents by qualified name. You may read files (docs/brain/, architecture/, mdlsource/, analysis/) for why it was built this way; you cannot run commands or change anything.

The user is looking at: ${kind} ${qn}${element ? `, element: ${element}` : ''}.
Its MDL right now:
\`\`\`
${String(mdl || '(not available)').slice(0, 30000)}
\`\`\`

Question: ${question}`;
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--no-session-persistence'];
  const child = spawn('claude', args, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { id, running: true, question, qn, startedAt: new Date().toISOString(), log: [], result: null, cost: null, exit: null, child };
  asks.set(id, r);
  for (const k of [...asks.keys()].slice(0, -10)) asks.delete(k);
  readStream(child, r);
  return askView(r);
}
const askView = (r) => { const { child, ...v } = r; return v; };

// ---------- who can access ----------

function userRolesByModuleRole() {
  const ix = loadIndex();
  const map = new Map();
  for (const u of ix.units.values()) {
    if (u.type !== 'Security$ProjectSecurity') continue;
    const doc = decodeUnit(fs.readFileSync(unitFile(u.id)));
    for (const ur of doc.UserRoles || []) for (const mr of ur.ModuleRoles || []) (map.get(mr) || map.set(mr, []).get(mr)).push(ur.Name);
    return { map, level: doc.SecurityLevel || '' };
  }
  return { map, level: '' };
}

function access(kind, qn, entity) {
  const { map, level } = userRolesByModuleRole();
  const roles = (list) => (list || []).map((r) => ({ role: r, userRoles: map.get(r) || [] }));
  if (kind === 'domainmodel' && entity) {
    const dm = unitFor('domainmodel', qn);
    const e = (dm?.doc.Entities || []).find((x) => x.Name === entity);
    if (!e) return { error: 'no such entity' };
    if (e.Generalization?.Generalization && !(e.AccessRules || []).length) return { level, inherits: e.Generalization.Generalization, rules: [] };
    return {
      level, persistable: e.MaybeGeneralization?.Persistable ?? e.Generalization?.Persistable ?? null,
      rules: (e.AccessRules || []).map((a) => ({
        roles: roles(a.AllowedModuleRoles), create: !!a.AllowCreate, delete: !!a.AllowDelete, defaultRights: a.DefaultMemberAccessRights || '',
        xpath: a.XPathConstraint || '', members: (a.MemberAccesses || []).map((m) => ({ name: String(m.Attribute || m.Association).split('.').pop(), rights: m.AccessRights })),
      })),
    };
  }
  const u = unitFor(kind, qn);
  if (!u) return { error: 'no such document' };
  if (!('AllowedModuleRoles' in u.doc)) return { level, none: true };
  return { level, roles: roles(u.doc.AllowedModuleRoles) };
}

// ---------- flags ----------

// The commit that resolves a flag carries a `Flag: <id>` trailer (the /work-flags skill adds it).
let commitCache = { at: 0, map: new Map() };
async function flagCommits() {
  if (Date.now() - commitCache.at < 10000) return commitCache.map;
  const r = await run('git', ['log', '-n', '2000', '--grep=^Flag: F-', '--format=%h%x09%cI%x09%s%x09%b%x1e'], { timeout: 15000 });
  const map = new Map();
  for (const rec of r.stdout.split('\x1e')) {
    const [hash, at, subject, body = ''] = rec.trim().split('\t');
    if (!hash) continue;
    for (const m of body.matchAll(/^Flag:\s*(F-[\w-]+)/gm)) if (!map.has(m[1])) map.set(m[1], { hash, at, subject });
  }
  commitCache = { at: Date.now(), map };
  return map;
}

async function flagsWithCommits() {
  const commits = await flagCommits();
  return listFlags().map((f) => ({ ...f, commit: commits.get(f.id) || null }));
}

// ---------- the "after" screenshot ----------
//
// A flag raised from the running app carries the address the tester was on and their screen size.
// Once the fix is committed (its `Flag:` trailer), sign in as a demo user, open that address in the
// local app at that size, and photograph it, boxing the widgets the commit added or changed. The
// phone review shows it against the tester's own screenshot. Passwords come from the git-ignored
// theme/web/demo-login.local.js and go to the capture script on stdin; they are never logged.
const APP = APP_URL;
const PAGEISH = new Set(['page', 'snippet', 'layout']);
const capturing = new Set();
const autoTried = new Set();

function demoUsers() {
  try {
    const t = fs.readFileSync(path.join(ROOT, 'theme', 'web', 'demo-login.local.js'), 'utf8');
    const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
    return (j.users || []).filter((u) => u.u && u.p);
  } catch { return []; }
}

async function captureAfter(id) { return captureShot(id, 'after'); }

async function captureShot(id, which = 'after') {
  const key = `${id}:${which}`;
  if (capturing.has(key)) throw Object.assign(new Error('A capture for this flag is already running.'), { code: 409 });
  const f = readFlag(id);
  const c = f.context || {};
  if (c.from !== 'app') throw new Error('Only flags sent from the running app have an address to photograph.');
  capturing.add(key);
  const before = which === 'before';
  const save = before ? saveBeforeShot : saveAfterShot;
  try {
    const commit = before ? null : (await flagCommits()).get(id) || null;
    // what the fix changed on pages, snippets and layouts
    const names = new Set(), removed = new Set(), pageUrls = [];
    if (commit) {
      const cd = await commitDiff(commit.hash);
      for (const d of cd.docs.filter((x) => PAGEISH.has(x.kind))) {
        const [b, a] = await Promise.all([cd.parent ? readAt(d.path, cd.parent) : null, readAt(d.path, cd.hash)]);
        const bd = b ? decodeUnit(b) : null, ad = a ? decodeUnit(a) : null;
        const ch = changedNames(bd, ad);
        ch.added.concat(ch.changed).forEach((n) => names.add(n));
        ch.removed.forEach((n) => removed.add(n));
        if (d.kind === 'page' && ad?.Url) pageUrls.push(ad.Url);
      }
    }
    // where to look: the tester's own address (on this machine), then pages the fix or the flag names
    const urls = [];
    try { const u = new URL(c.url); urls.push(APP + u.pathname + u.search + u.hash); } catch { /* no address */ }
    const ix = widgetIndex();
    for (const qn of [c.page, f.anchor?.doc?.type === 'page' ? f.anchor.doc.qn : null]) {
      const p = qn && ix.find((d) => d.qn === qn && d.url);
      if (p) pageUrls.push(p.url);
    }
    for (const u of pageUrls) urls.push(`${APP}/p/${u.replace(/^\//, '')}`);
    if (!urls.length) urls.push(APP + '/');
    // who: the tester if they are a demo user, else MXIDE_CAPTURE_USER, else the first that is not an admin
    const users = demoUsers();
    const who = users.find((u) => u.u === c.user) || users.find((u) => u.u === process.env.MXIDE_CAPTURE_USER) || users.find((u) => !/admin/i.test(u.u)) || users[0];
    const fail = (note) => { save(id, { file: null, at: new Date().toISOString(), commit: commit?.hash || null, note }); return readFlag(id)[`${which}Shot`]; };
    if (!who) return fail('No demo users on this machine (theme/web/demo-login.local.js), so the app cannot be signed in to.');
    try { await fetch(APP + '/', { signal: AbortSignal.timeout(4000) }); } catch { return fail(`The app is not running at ${APP}.`); }
    const [, w = 390, h = 844, sc = 2] = /^(\d+)x(\d+)(?:@([\d.]+))?/.exec(c.screen || '') || [];
    const file = `${id}.${which}.jpg`;
    // pages reached only by tapping: the widgets that open them, from the model
    const targets = [...new Set([c.page, f.anchor?.doc?.type === 'page' ? f.anchor.doc.qn : null].filter(Boolean))];
    const routes = targets.flatMap((qn) => routesTo(qn));
    const job = { app: APP, urls: [...new Set(urls)], user: who.u, pass: who.p, width: +w, height: +h, scale: +sc, mobile: +w < 768, view: c.view || null, title: c.title || null,
      names: [...names], anchor: f.anchor?.element?.name || (c.chain || [])[0] || null, routes, out: path.join(FLAG_DIR, file) };
    const r = await new Promise((resolve) => {
      const ch = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'capture.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      const t = setTimeout(() => ch.kill('SIGKILL'), 200000);
      ch.stdout.on('data', (d) => { out += d; });
      ch.stderr.on('data', (d) => { err += d; });
      ch.on('close', () => { clearTimeout(t); try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { resolve({ ok: false, note: (err.trim().split('\n').pop() || 'the capture script stopped').slice(0, 300) }); } });
      ch.stdin.end(JSON.stringify(job));
    });
    if (!r.ok) return fail(r.note);
    const notes = [r.note || '', before || commit ? '' : 'No commit names this flag yet, so nothing is boxed but the flagged widget.',
      who.u !== c.user ? `Signed in as ${who.u}, not ${c.user || 'the tester'}, so the data may differ.` : ''].filter(Boolean);
    save(id, { file, at: new Date().toISOString(), commit: commit?.hash || null, user: who.u, url: r.url.replace(APP, ''),
      rects: r.rects, found: r.found, changed: [...names], removed: [...removed], anchor: job.anchor, replayed: !!r.replayed, note: notes.join(' ') });
    return readFlag(id)[`${which}Shot`];
  } finally { capturing.delete(key); }
}

// Done app flags whose fix is committed get their after picture once, without anyone asking.
setInterval(async () => {
  try {
    const commits = await flagCommits();
    for (const f of listFlags()) {
      if (f.status !== 'done' || f.context?.from !== 'app' || f.afterShot || autoTried.has(f.id) || !commits.has(f.id)) continue;
      autoTried.add(f.id);
      await captureAfter(f.id).catch((e) => console.error(`capture ${f.id}: ${e.message}`));
    }
  } catch { /* next round */ }
}, 30000).unref();

// A flag on a whole document, entity or association with no snapshot from the IDE gets the
// element's MDL here, so the agent sees what the user saw.
async function snapshotFor(anchor) {
  const e = anchor.element;
  if (e?.kind === 'entity' || e?.kind === 'attribute') return (await describe('entity', `${anchor.doc.qn.split('.')[0]}.${e.entity || e.name}`)).text;
  if (e?.kind === 'association') return (await describe('association', `${anchor.doc.qn.split('.')[0]}.${e.name}`)).text;
  if (!e && anchor.doc.qn && DESCRIBE_KW[anchor.doc.type]) return (await describe(anchor.doc.type, anchor.doc.qn)).text;
  return '';
}

// the phone page's own code: a page left open on the phone reloads when this changes
// newest change to the IDE's own code (public/ and public/m/), so open pages can tell they are stale
const uiStamp = () => {
  const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
  try {
    const files = [pub, path.join(pub, 'm')].flatMap((dir) => fs.readdirSync(dir).filter((n) => /\.(js|css|html)$/.test(n)).map((n) => path.join(dir, n)));
    return String(Math.max(...files.map((f) => fs.statSync(f).mtimeMs)) | 0);
  } catch { return ''; }
};

// What the page preview needs besides the widget tree: Atlas design properties (Key + option →
// CSS class, from every module's design-properties.json) and where each image document's file is.
function previewAssets() {
  const props = {};
  const ts = path.join(ROOT, 'themesource');
  for (const m of (fs.existsSync(ts) ? fs.readdirSync(ts) : [])) {
    const f = path.join(ts, m, 'web', 'design-properties.json');
    let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    for (const [widget, list] of Object.entries(j)) for (const d of list || []) {
      if (!d?.name) continue;
      const side = (list) => (list || []).map((o) => ({ name: o.name, top: o.top?.class, right: o.right?.class, bottom: o.bottom?.class, left: o.left?.class }));
      const e = { type: d.type, class: d.class || '', options: (d.options || []).map((o) => ({ name: o.name, class: o.class || '' })), margin: side(d.margin), padding: side(d.padding) };
      (props[d.name] ||= {})[widget] = e;
    }
  }
  const images = {};
  const img = path.join(ROOT, 'deployment', 'web', 'img');
  for (const n of (fs.existsSync(img) ? fs.readdirSync(img) : [])) { const m = /^(.+)\.[a-z]+$/i.exec(n); if (m) images[m[1].replace(/\$/g, '.')] = 'img/' + n; }
  const css = ['theme.compiled.css'].filter((n) => fs.existsSync(path.join(ROOT, 'deployment', 'web', n)));
  return { props, images, css };
}

// ---------- phone access ----------
//
// The server listens on loopback only unless started with --lan. A request from another machine
// needs a session cookie, got by typing a 6-digit pairing code that the desktop IDE shows (valid
// five minutes, five wrong guesses lock pairing for ten). Writes to the model (exec, revert, the
// gates) stay loopback-only whatever the cookie says.

const LAN = args.includes('--lan');
const SESSIONS_FILE = path.join(ROOT, '.mxtk', 'ide-phone-sessions.json');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const loadSessions = () => { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')); } catch { return {}; } };
const saveSessions = (s) => { fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true }); fs.writeFileSync(SESSIONS_FILE, JSON.stringify(s, null, 2), { mode: 0o600 }); };
let pairing = null; // { code, expires }
const pairFails = [];

// "This machine" means: a loopback connection, addressed to a local host name, that no proxy forwarded.
// A tunnel (ngrok) also connects from loopback, but sends its own Host and X-Forwarded-* headers, so
// tunnelled requests are treated like any other device: pairing first, and never the LOCAL_ONLY calls.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const PROXIED = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'ngrok-trace-id'];
const isLoopback = (req) => /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '')
  && LOCAL_HOST.test(String(req.headers.host || ''))
  && !PROXIED.some((h) => h in req.headers);
const viaHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
function sessionOf(req) {
  const m = /(?:^|;\s*)mxm=([0-9a-f]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const all = loadSessions();
  const s = all[sha(m[1])];
  if (!s) return null;
  if (Date.now() - Date.parse(s.lastSeen || 0) > 60000) { s.lastSeen = new Date().toISOString(); saveSessions(all); }
  return s;
}
function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}/m/`);
  return out;
}
// a public tunnel to this IDE, if ngrok is running one (its local API on :4040)
async function tunnelUrls() {
  try {
    const r = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(800) });
    const { tunnels = [] } = await r.json();
    return tunnels.filter((t) => String(t.config?.addr || '').endsWith(':' + PORT) && t.public_url?.startsWith('https:')).map((t) => t.public_url + '/m/');
  } catch { return []; }
}
async function newPairingCode() {
  pairing = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expires: Date.now() + 5 * 60000 };
  return { code: pairing.code, expiresAt: new Date(pairing.expires).toISOString(), lan: LAN, urls: [...(LAN ? lanUrls() : []), ...await tunnelUrls()], phones: Object.values(loadSessions()).map((s) => ({ name: s.name, created: s.created, lastSeen: s.lastSeen })) };
}
function pair(req, res, { code, name }) {
  const now = Date.now();
  while (pairFails.length && now - pairFails[0] > 10 * 60000) pairFails.shift();
  if (pairFails.length >= 5) return send(res, 429, { error: 'Too many wrong codes. Wait ten minutes, then get a new code on the desktop.' });
  if (!pairing || now > pairing.expires || String(code || '').trim() !== pairing.code) {
    pairFails.push(now);
    return send(res, 403, { error: 'That code is wrong or has expired. Get a new one on the desktop: Phone button in the IDE header.' });
  }
  pairing = null;
  const token = crypto.randomBytes(32).toString('hex');
  const all = loadSessions();
  const at = new Date().toISOString();
  all[sha(token)] = { name: String(name || 'Phone').slice(0, 60), created: at, lastSeen: at };
  saveSessions(all);
  res.setHeader('set-cookie', `mxm=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 90}${viaHttps(req) ? '; Secure' : ''}`);
  return send(res, 200, { paired: true });
}
// what a paired phone may not do: change the model directly or run the gates
const LOCAL_ONLY = new Set(['/api/exec', '/api/revertmdl', '/api/check', '/api/run-check', '/api/m/code', '/api/m/signout-all', '/api/agent/stop']);

// ---------- http ----------

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req, max = 5e6) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > max) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const q = Object.fromEntries(url.searchParams);
  try {
    if (!isLoopback(req)) {
      const open = (req.method === 'GET' && (url.pathname === '/m' || url.pathname.startsWith('/m/'))) || (url.pathname === '/api/m/pair' && req.method === 'POST') || url.pathname === '/api/m/me';
      if (!open && !sessionOf(req)) {
        if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'Pair this device first', pair: true });
        res.writeHead(302, { location: '/m/' }); return res.end();
      }
      if (LOCAL_ONLY.has(url.pathname)) return send(res, 403, { error: 'Only from the desktop' });
    }
    if (url.pathname === '/m') { res.writeHead(302, { location: '/m/' }); return res.end(); }
    if (url.pathname === '/api/m/me') return send(res, 200, { local: isLoopback(req), paired: isLoopback(req) || !!sessionOf(req), project: path.basename(MPR), appPort: new URL(APP).port || '80', ui: uiStamp() });
    if (url.pathname === '/api/m/pair' && req.method === 'POST') return pair(req, res, await readBody(req));
    if (url.pathname === '/api/m/code' && req.method === 'POST') return send(res, 200, await newPairingCode());
    if (url.pathname === '/api/m/signout-all' && req.method === 'POST') { saveSessions({}); return send(res, 200, { phones: [] }); }
    if (url.pathname === '/api/m/commit') return send(res, 200, await commitDiff(String(q.hash || '')));
    if (url.pathname === '/api/m/commits') return send(res, 200, await recentCommits());
    if (url.pathname === '/api/m/pending') return send(res, 200, await pendingDiff());
    if (url.pathname === '/api/m/recent-docs') return send(res, 200, await recentDocs());
    if (url.pathname === '/api/agent/runs') return send(res, 200, agentHistory());
    if (url.pathname.startsWith('/api/inapp/')) {
      const ok = inappCors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(ok ? 204 : 403); return res.end(); }
      if (req.headers.origin && !ok) return send(res, 403, { error: 'origin not allowed' });
      if (url.pathname === '/api/inapp/resolve' && req.method === 'POST') return send(res, 200, resolveWidget(await readBody(req)));
      if (url.pathname === '/api/inapp/flag' && req.method === 'POST') {
        const b = await readBody(req);
        const r = resolveWidget(b);
        if (!r.doc) return send(res, 400, { error: 'no page in the model has these widgets' });
        const note = String(b.note || '').trim();
        const snapshot = r.element ? '' : await snapshotFor({ doc: r.doc }).catch(() => '');
        return send(res, 200, createFlag({ kind: b.kind || 'change', note, anchor: { doc: r.doc, ...(r.element ? { element: r.element } : {}) }, snapshot, context: { from: 'app', url: String(b.href || '').slice(0, 300), chain: (b.names || []).slice(0, 12), page: r.page || undefined, text: String(b.text || '').slice(0, 200) || undefined } }));
      }
      if (url.pathname === '/api/inapp/feedback' && req.method === 'POST') return send(res, 200, await inappFeedback(await readBody(req, 12e6)));
      if (url.pathname === '/api/inapp/feedback/status') return send(res, 200, feedbackStatus(String(q.ids || '')));
      const rm = /^\/api\/inapp\/feedback\/(F-[\w-]+)\/reply$/.exec(url.pathname);
      if (rm && req.method === 'POST') {
        const text = String((await readBody(req)).text || '').trim().slice(0, 4000);
        if (!text) return send(res, 400, { error: 'empty reply' });
        updateFlag(rm[1], { reply: text });
        return send(res, 200, feedbackStatus(rm[1])[0] || {});
      }
      return send(res, 404, { error: 'not found' });
    }
    const cm = /^\/api\/flags\/(F-[\w-]+)\/capture$/.exec(url.pathname);
    if (cm && req.method === 'POST') {
      try { readFlag(cm[1]); } catch { return send(res, 404, { error: 'no such flag' }); }
      try { return send(res, 200, await captureShot(cm[1], q.which === 'before' ? 'before' : 'after')); } catch (e) { return send(res, e.code === 409 ? 409 : 400, { error: e.message }); }
    }
    const sm = /^\/api\/flags\/(F-[\w-]+)\/screenshot$/.exec(url.pathname);
    if (sm) {
      let f; try { f = readFlag(sm[1]); } catch { return send(res, 404, 'no such flag', 'text/plain'); }
      const p = screenshotPath(q.which === 'after' ? f.afterShot?.file : q.which === 'before' ? f.beforeShot?.file : f.screenshot);
      if (!p || !fs.existsSync(p)) return send(res, 404, 'no screenshot', 'text/plain');
      res.writeHead(200, { 'content-type': p.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(p));
    }
    // The page preview (public/preview.js) styles its mock DOM with the app's own built theme: the
    // CSS, fonts and images under deployment/web, served read-only (no scripts, so never the
    // demo-login file), whether or not the app is running.
    if (url.pathname.startsWith('/appasset/')) {
      const rel = decodeURIComponent(url.pathname.slice('/appasset/'.length));
      const webDir = path.join(ROOT, 'deployment', 'web');
      const p = path.resolve(webDir, rel);
      const types = { css: 'text/css', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2', eot: 'application/vnd.ms-fontobject', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
      const ext = path.extname(p).slice(1).toLowerCase();
      if (!p.startsWith(webDir + path.sep) || !types[ext] || !fs.existsSync(p)) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': types[ext], 'cache-control': 'no-cache' });
      return res.end(fs.readFileSync(p));
    }
    if (url.pathname === '/api/preview-assets') return send(res, 200, previewAssets());
    if (url.pathname === '/api/info') {
      return send(res, 200, { project: path.basename(MPR), name: PROJECT_NAME, root: ROOT, appUrl: APP });
    }
    if (url.pathname === '/api/tree') return send(res, 200, await projectTree());
    // the model's write stamp; the IDE polls it to refresh tabs the model changed under
    if (url.pathname === '/api/stamp') return send(res, 200, { stamp: stamp() });
    if (url.pathname === '/api/hashes' && req.method === 'POST') {
      const { ids = [] } = await readBody(req);
      const out = {};
      for (const id of ids) {
        if (!/^[0-9a-f-]{36}$/.test(id)) continue;
        try { out[id] = unitHash(fs.readFileSync(unitFile(id))); } catch { out[id] = null; }
      }
      return send(res, 200, out);
    }
    if (url.pathname === '/api/types') return send(res, 200, loadIndex().types);
    if (url.pathname === '/api/describe') return send(res, 200, await describe(q.kind, q.qn || '', q.handles === '1'));
    if (url.pathname === '/api/unit' && q.rev) {
      if (!REV.test(q.rev)) return send(res, 400, { error: 'bad revision' });
      const u = unitFor(q.kind, q.qn || '');
      if (!u) return send(res, 404, { error: `no unit for ${q.kind} ${q.qn}` });
      const buf = await unitAtRev(u.id, q.rev);
      if (!buf) return send(res, 404, { error: `${q.qn} did not exist at ${q.rev}`, missing: true });
      return send(res, 200, { id: u.id, rev: q.rev, hash: unitHash(buf), doc: decodeUnit(buf) });
    }
    if (url.pathname === '/api/daydiff') return send(res, 200, await dayDiff({ from: String(q.from || ''), to: String(q.to || ''), mode: ['commits', 'staged', 'worktree'].includes(q.mode) ? q.mode : 'staged' }));
    if (url.pathname === '/api/unitat') {
      if (!/^mprcontents\/[0-9a-f/]+\/[0-9a-f-]{36}\.mxunit$/.test(q.path || '') || !SIDE.test(q.side || '')) return send(res, 400, { error: 'bad path or side' });
      const buf = await readAt(q.path, q.side);
      if (!buf) return send(res, 404, { error: 'not there', missing: true });
      return send(res, 200, { hash: unitHash(buf), doc: decodeUnit(buf) });
    }
    if (url.pathname === '/api/fileat') {
      const rel = path.normalize(String(q.path || ''));
      if (rel.startsWith('..') || path.isAbsolute(rel) || !SIDE.test(q.side || '')) return send(res, 400, { error: 'bad path or side' });
      const buf = await readAt(rel, q.side);
      if (!buf) return send(res, 200, { text: null });
      if (buf.length > 1e6 || buf.subarray(0, 8000).includes(0)) return send(res, 200, { binary: true, size: buf.length });
      return send(res, 200, { hash: unitHash(buf), text: buf.toString('utf8') });
    }
    if (url.pathname === '/api/describeat') {
      if (!SIDE.test(q.side || '')) return send(res, 400, { error: 'bad side' });
      return send(res, 200, await describeAt(q.side, q.kind, String(q.qn || '')));
    }
    if (url.pathname === '/api/revertmdl' && req.method === 'POST') return send(res, 200, { mdl: await revertMdl(await readBody(req)) });
    if (url.pathname === '/api/runtime-errors') return send(res, 200, runtimeErrors());
    if (url.pathname === '/api/access') return send(res, 200, access(q.kind, q.qn || '', q.entity || ''));
    if (url.pathname === '/api/ask' && req.method === 'POST') return send(res, 200, startAsk(await readBody(req)));
    const am = /^\/api\/ask\/(\d+)$/.exec(url.pathname);
    if (am) { const r = asks.get(am[1]); return r ? send(res, 200, askView(r)) : send(res, 404, { error: 'no such question' }); }
    if (url.pathname === '/api/run-check' && req.method === 'POST') {
      const { what } = await readBody(req);
      if (what !== 'build' && what !== 'test') return send(res, 400, { error: 'what must be build or test' });
      try { return send(res, 200, await runCheck(what)); } catch (e) { return send(res, e.code === 409 ? 409 : 500, { error: e.message }); }
    }
    if (url.pathname === '/api/agent' && req.method === 'GET') return send(res, 200, agentView());
    if (url.pathname === '/api/agent' && req.method === 'POST') {
      try { return send(res, 200, startAgent((await readBody(req)).ids)); } catch (e) { return send(res, e.code || 500, { error: e.message }); }
    }
    if (url.pathname === '/api/agent/stop' && req.method === 'POST') { agentRun?.child?.kill('SIGINT'); return send(res, 200, agentView()); }
    if (url.pathname === '/api/lint') return send(res, 200, await lint());
    if (url.pathname === '/api/refs') return send(res, 200, await refs(String(q.qn || '')));
    if (url.pathname === '/api/search') return send(res, 200, await search(q.q || ''));
    if (url.pathname === '/api/revat') return send(res, 200, { rev: await revAt(String(q.time || '')) });
    if (url.pathname === '/api/unit') {
      const u = unitFor(q.kind, q.qn || '');
      if (u) return send(res, 200, u);
      const sys = (q.qn || '').split('.')[0] === 'System';
      return send(res, 404, { error: sys ? 'The System module is built into the Mendix runtime; it is not stored in the project, so there is nothing to draw. Use the MDL view.' : `no unit for ${q.kind} ${q.qn}` });
    }
    if (url.pathname === '/api/flags' && req.method === 'GET') return send(res, 200, await flagsWithCommits());
    if (url.pathname === '/api/flags' && req.method === 'POST') {
      const b = await readBody(req);
      const snapshot = b.snapshot || await snapshotFor(b.anchor || {}).catch(() => '');
      return send(res, 200, createFlag({ ...b, snapshot }));
    }
    const fm = /^\/api\/flags\/(F-[\w-]+)$/.exec(url.pathname);
    if (fm && req.method === 'POST') {
      const b = await readBody(req);
      if (b.delete) {
        if (!isLoopback(req)) return send(res, 403, { error: 'Only from the desktop' });
        deleteFlag(fm[1]); return send(res, 200, { deleted: fm[1] });
      }
      return send(res, 200, updateFlag(fm[1], b));
    }
    if (url.pathname === '/api/check' && req.method === 'POST') {
      const { mdl } = await readBody(req);
      return send(res, 200, await check(String(mdl || '')));
    }
    if (url.pathname === '/api/exec' && req.method === 'POST') {
      const { mdl, label, commitFirst } = await readBody(req);
      return send(res, 200, await execScript(String(mdl || ''), label, commitFirst === true));
    }
    // static
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.endsWith('/') ? url.pathname.slice(1) + 'index.html' : url.pathname.slice(1);
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file, 'utf8'), MIME[path.extname(file)] || 'text/plain');
  } catch (e) {
    return send(res, 500, { error: String(e?.message || e) });
  }
});

loadIndex();
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`Mendix web IDE: http://127.0.0.1:${PORT}  (${MPR})`);
  if (LAN) console.log(`Phone: ${lanUrls().join('  ')}  (pair with the code from the Phone button)`);
});
