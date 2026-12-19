import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME_LOGS } from '../project.mjs';

// ---------- runtime errors ----------
//
// The running app's log (where `mendix app run` writes it, or MXIDE_RUNTIME_LOG) carries a Mendix stack for
// each microflow error: `\tat Module.Flow (ActionType : 'caption')`, innermost first, after a
// `...MicroflowException: <message>` line. Data-source errors also name the page and widget:
// "Exception while retrieving data for 'Mod.Page.widget' on document 'Mod.Page'". Identical errors
// are grouped; `current` marks those seen since the app last started.

let rtCache = { key: '', data: null };

function runtimeErrors() {
  const RUNTIME_LOG = RUNTIME_LOGS.find((f) => fs.existsSync(f));
  let st; try { st = fs.statSync(RUNTIME_LOG); } catch { return { log: null, errors: [] }; }
  const key = `${st.size}:${st.mtimeMs}`;
  if (rtCache.key === key) return rtCache.data;
  const lines = fs.readFileSync(RUNTIME_LOG, 'utf8').split('\n');
  const groups = new Map();
  let run = 0, head = null, msg = null, extra = [], frames = [];
  const HEAD = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.\d+ (\w+) - ([^:]+): (.*)/;
  const FRAME = /^\s+at ([A-Za-z]\w*\.\w+)(\.nested\.\S+)?(?: \[[^\]]*\])? \((\w+) : '(.*)'\)\s*$/;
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
    if (line.startsWith('=== runtime start') || /^\d{4}-\d\d-\d\d [\d:.]+ INFO - Core: Mendix Runtime [\d.]+ \(build/.test(line)) { endHead(); run++; if (!line.startsWith('===')) head = null; continue; }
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

export { runtimeErrors };
