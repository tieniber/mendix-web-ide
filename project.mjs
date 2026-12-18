// Which Mendix project the web IDE (and the flags CLI) works on, resolved once at import.
//
//   --project <App.mpr | folder>   on the command line, or
//   MXIDE_PROJECT=<App.mpr | folder>, or
//   the first folder at or above the current directory that holds exactly one .mpr.
//
// Everything per-project lives in that project: flags in docs/flags/, its ./mxcli, its bin/exec.sh,
// demo sign-ins in theme/web/demo-login.local.js. The IDE's own files hold nothing of any project.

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
let mpr;
try { mpr = resolve(i >= 0 ? argv[i + 1] : process.env.MXIDE_PROJECT); } catch (e) { console.error(`web-ide: ${e.message}`); process.exit(2); }
export const MPR = mpr;
export const ROOT = path.dirname(MPR);
export const PROJECT_NAME = path.basename(MPR, '.mpr');
// ./mxcli in the project is the convention; an mxcli on PATH is the fallback
export const MXCLI = fs.existsSync(path.join(ROOT, 'mxcli')) ? path.join(ROOT, 'mxcli') : 'mxcli';
export const FLAG_DIR = path.join(ROOT, 'docs', 'flags');
// the running app: --app-url, MXIDE_APP_URL, else Mendix's default local port
const j = argv.indexOf('--app-url');
export const APP_URL = ((j >= 0 ? argv[j + 1] : process.env.MXIDE_APP_URL) || 'http://127.0.0.1:8080').replace(/\/$/, '');
