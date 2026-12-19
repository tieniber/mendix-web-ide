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
//
// A running app adds to its log all the time, so the log is read once and after that only what was
// added: the reader keeps its place (`offset`), the line it is in the middle of (`tail`) and the
// trace it is in the middle of. A log that got shorter or was replaced is read from the start.

const HEAD = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.\d+ (\w+) - ([^:]+): (.*)/;
const FRAME = /^\s+at ([A-Za-z]\w*\.\w+)(\.nested\.\S+)?(?: \[[^\]]*\])? \((\w+) : '(.*)'\)\s*$/;
const START = /^\d{4}-\d\d-\d\d [\d:.]+ INFO - Core: Mendix Runtime [\d.]+ \(build/;
const CHUNK = 8 * 1024 * 1024;

const fresh = (file, ino) => ({ file, ino, offset: 0, tail: Buffer.alloc(0), run: 0, head: null, msg: null, extra: [], frames: [], pending: [], groups: new Map() });

// a head's traces are resolved together: the plain stack often comes before the exception line
// that names the message (which follows under "Advanced stacktrace"), so they share it
function resolve(pending, head, run, groups) {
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
}

function flush(s) {
  if (s.frames.length) s.pending.push({ msg: s.msg, extra: s.extra, frames: s.frames });
  s.frames = []; s.msg = null; s.extra = [];
}
function endHead(s) {
  flush(s);
  resolve(s.pending, s.head, s.run, s.groups);
  s.pending = [];
}

function feed(s, line) {
  if (line.startsWith('=== runtime start') || START.test(line)) { endHead(s); s.run++; if (!line.startsWith('===')) s.head = null; return; }
  const h = HEAD.exec(line);
  if (h) { endHead(s); s.head = { at: h[1], level: h[2], node: h[3], text: h[4] }; return; }
  const f = FRAME.exec(line);
  if (f) { s.frames.push({ qn: f[1], nested: !!f[2], action: f[3], caption: f[4] }); return; }
  if (s.frames.length) flush(s);
  const m = /MicroflowException: (.*)/.exec(line);
  if (m) { s.msg = m[1]; s.extra = []; return; }
  if (s.msg && s.extra.length < 6 && !/^\s*at |^Advanced stacktrace|^Caused by/.test(line) && line.trim()) s.extra.push(line.replace(/\s+$/, ''));
}

// what was added since the last read, a few megabytes at a time, whole lines only
function readMore(s, size) {
  const fd = fs.openSync(s.file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, Math.max(1, size - s.offset)));
    while (s.offset < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - s.offset), s.offset);
      if (n <= 0) break;
      s.offset += n;
      const data = s.tail.length ? Buffer.concat([s.tail, buf.subarray(0, n)]) : buf.subarray(0, n);
      const end = data.lastIndexOf(10);
      if (end < 0) { s.tail = Buffer.from(data); continue; }
      for (const line of data.toString('utf8', 0, end).split('\n')) feed(s, line);
      s.tail = Buffer.from(data.subarray(end + 1));
    }
  } finally { fs.closeSync(fd); }
}

// The errors as of now. The trace the log is in the middle of counts too, on a copy, so reading
// on later does not count it twice.
function errorsOf(s) {
  const groups = new Map([...s.groups].map(([k, g]) => [k, { ...g }]));
  const pending = s.frames.length ? [...s.pending, { msg: s.msg, extra: s.extra, frames: s.frames }] : s.pending;
  resolve(pending, s.head, s.run, groups);
  return [...groups.values()].map((g) => ({ ...g, current: g.run === s.run })).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
}

let state = null;
let rtCache = { key: '', data: null };

function runtimeErrors() {
  const file = RUNTIME_LOGS.find((f) => fs.existsSync(f));
  let st; try { st = fs.statSync(file); } catch { return { log: null, errors: [] }; }
  const key = `${file}:${st.ino}:${st.size}:${st.mtimeMs}`;
  if (rtCache.key === key) return rtCache.data;
  if (!state || state.file !== file || state.ino !== st.ino || st.size < state.offset) state = fresh(file, st.ino);
  try { readMore(state, st.size); } catch { /* gone this instant: what was read stands */ }
  rtCache = { key, data: { log: path.relative(ROOT, file), runs: state.run, errors: errorsOf(state) } };
  return rtCache.data;
}

export { runtimeErrors };
