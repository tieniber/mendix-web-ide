// Which Mendix project the web IDE (and the flags CLI) works on, resolved once at import.
//
//   a first argument that is a folder or an .mpr, or --project <App.mpr | folder>, or
//   MXIDE_PROJECT=<App.mpr | folder>, or
//   the first folder at or above the current directory that holds exactly one .mpr.
//
// Everything per-project lives in that project: flags in docs/flags/,
// the IDE's own state in .web-ide/ (which ignores itself in git). The IDE never writes the model.

import fs from 'node:fs';
import path from 'node:path';

function mprIn(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.mpr')); } catch { return null; }
  if (names.length === 1) return path.join(dir, names[0]);
  if (names.length > 1) throw new Error(`${dir} holds ${names.length} .mpr files (${names.join(', ')}): name one with --project.`);
  return null;
}

function resolve(given) {
  if (given) {
    const p = path.resolve(given);
    if (p.endsWith('.mpr')) { if (!fs.existsSync(p)) throw new Error(`No such project: ${p}`); return p; }
    const m = mprIn(p);
    if (!m) throw new Error(`No .mpr in ${p}.`);
    return m;
  }
  for (let d = process.cwd(); ; d = path.dirname(d)) {
    const m = mprIn(d);
    if (m) return m;
    if (path.dirname(d) === d) break;
  }
  throw new Error('No Mendix project here: run it from the project folder, or pass --project <App.mpr> (or set MXIDE_PROJECT).');
}

const argv = process.argv.slice(2);
const i = argv.indexOf('--project');
// a first argument names the project only when it is one: the flags CLI's first argument is a verb
const positional = argv[0] && !argv[0].startsWith('-') && (argv[0].endsWith('.mpr') || (fs.existsSync(argv[0]) && fs.statSync(argv[0]).isDirectory())) ? argv[0] : null;
let mpr;
try { mpr = resolve(i >= 0 ? argv[i + 1] : positional || process.env.MXIDE_PROJECT); } catch (e) { console.error(`web-ide: ${e.message}`); process.exit(2); }
export const MPR = mpr;
export const ROOT = path.dirname(MPR);
export const PROJECT_NAME = path.basename(MPR, '.mpr');
// The Mendix CLI, if there is one: `mendix` on PATH, or MXIDE_MENDIX=<path>. It is optional (the IDE
// reads the model files itself); MXIDE_MENDIX=off leaves it out even when it is installed.
export const MENDIX = /^(off|none|0)$/i.test(process.env.MXIDE_MENDIX || '') ? null : process.env.MXIDE_MENDIX || 'mendix';
// the running app's log: MXIDE_RUNTIME_LOG, else where `mendix app run` writes it
export const RUNTIME_LOGS = process.env.MXIDE_RUNTIME_LOG
  ? [path.resolve(ROOT, process.env.MXIDE_RUNTIME_LOG)]
  : [path.join(ROOT, '.mendix-cache', 'cli', 'run', 'runtime.log'), path.join(ROOT, 'deployment', 'log', 'runtime.log')];
export const FLAG_DIR = path.join(ROOT, 'docs', 'flags');
// the running app: --app-url, MXIDE_APP_URL, else Mendix's default local port
const j = argv.indexOf('--app-url');
export const APP_URL = ((j >= 0 ? argv[j + 1] : process.env.MXIDE_APP_URL) || 'http://127.0.0.1:8080').replace(/\/$/, '');

// the IDE's own state (unpacked revisions, phone sessions): one folder that ignores itself in git
export const STATE_DIR = path.join(ROOT, '.web-ide');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const gi = path.join(STATE_DIR, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# written by the Mendix web IDE: nothing here belongs in git\n*\n');
} catch { /* a read-only checkout still browses; revisions and pairing just do not persist */ }
