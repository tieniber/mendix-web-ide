// Which Mendix project the web IDE (and the flags CLI) works on, resolved once at import.
//
//   an argument that is a folder or an .mpr (before or after the options), or --project <App.mpr | folder>, or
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
// The flags CLI (mendix-web-ide-flags <verb> <id> <free text>) shares this file: its words are not
// options, so only --project is read from them. Everything else is the IDE's own command line.
const FLAGS_CLI = !!globalThis.__MXIDE_FLAGS_CLI || /flags/.test(path.basename(process.argv[1] || ''));

const VALUE_OPTS = ['--project', '--port', '--app-url'];
const BOOL_OPTS = ['--lan', '-h', '--help'];
// The IDE's command line: [project] and options in any order. A typo is an error, not a default.
function parseArgs(list) {
  const opts = {}, rest = [];
  for (let k = 0; k < list.length; k++) {
    let a = list[k], v;
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) { v = a.slice(eq + 1); a = a.slice(0, eq); }
    if (VALUE_OPTS.includes(a)) {
      if (v === undefined) { v = list[++k]; if (v === undefined || v.startsWith('-')) throw new Error(`${a} needs a value.`); }
      opts[a] = v;
    } else if (BOOL_OPTS.includes(a) && v === undefined) opts[a] = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option ${list[k]}. Options: --port <n>, --app-url <url>, --project <App.mpr | folder>, --lan.`);
    else rest.push(a);
  }
  if (rest.length > 1) throw new Error(`One project at a time: got ${rest.join(' and ')}.`);
  if (rest.length && opts['--project']) throw new Error(`The project is named twice: ${rest[0]} and --project ${opts['--project']}.`);
  if (opts['--port'] !== undefined && !(/^\d+$/.test(opts['--port']) && +opts['--port'] >= 1 && +opts['--port'] <= 65535)) throw new Error(`--port must be a number from 1 to 65535, not ${opts['--port']}.`);
  if (opts['--app-url'] !== undefined && !/^https?:\/\//.test(opts['--app-url'])) throw new Error(`--app-url must start with http:// or https://, not ${opts['--app-url']}.`);
  return { opts, project: opts['--project'] || rest[0] || null };
}

let mpr, opts = {};
try {
  let given;
  if (FLAGS_CLI) {
    const i = argv.indexOf('--project');
    given = i >= 0 ? argv[i + 1] : null;
  } else {
    const p = parseArgs(argv);
    opts = p.opts; given = p.project;
  }
  mpr = resolve(given || process.env.MXIDE_PROJECT);
} catch (e) {
  // The caller's mistake (no project here, a mistyped option). Importing this file never ends the
  // process: it throws, marked `usage`, and the launchers in bin/ print the message and exit 2.
  // Run without a launcher, Node prints it as it stands, so the stack is the message alone.
  const err = Object.defineProperty(new Error(e.message), 'usage', { value: true });
  err.stack = `web-ide: ${e.message}`;
  throw err;
}
export const PORT = Number(opts['--port'] || 4317);
export const LAN = !!opts['--lan'];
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
export const APP_URL = (opts['--app-url'] || process.env.MXIDE_APP_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');

// the IDE's own state (unpacked revisions, phone sessions): one folder that ignores itself in git
export const STATE_DIR = path.join(ROOT, '.web-ide');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const gi = path.join(STATE_DIR, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# written by the Mendix web IDE: nothing here belongs in git\n*\n');
} catch { /* a read-only checkout still browses; revisions and pairing just do not persist */ }
