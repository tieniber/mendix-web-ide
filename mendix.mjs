// The Mendix CLI (`mendix`), when it is installed: an optional extra, never a requirement.
//
// It gives two things the model files alone do not:
//   - a document as the agent reads it (microflow-view, page-view, entity-view …), with the step
//     numbers the agent uses to address a flow's activities;
//   - the consistency check (`mendix app check`): the errors and warnings Studio Pro would show.
//
// Both only read. Views run as a dry run (`script run --dry-run`), which works while Studio Pro or
// another session holds the project; nothing is written or saved. A project the installed engine
// cannot open, or a missing binary, just means the IDE shows its own text and no check.

import { execFile } from 'node:child_process';
import { MPR, ROOT, MENDIX } from './project.mjs';

const exec = (argv, { timeout = 60000 } = {}) => new Promise((resolve) => {
  execFile(MENDIX, argv, { cwd: ROOT, timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, missing: err?.code === 'ENOENT', stdout: String(stdout), stderr: String(stderr) });
  });
});

// at most two processes at a time: each one opens the whole project
let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= 2) await new Promise((go) => waiting.push(go));
  running++;
  try { return await fn(); } finally { running--; waiting.shift()?.(); }
}

// A failure is not kept for good: the CLI may be installed, or its path fixed, while the IDE runs.
export const RETRY_MS = 30000;
let probed = null, probedAt = 0, probeFailed = false;
// { ok, version } or { ok: false, why }
export function mendixCli() {
  if (!MENDIX) return Promise.resolve({ ok: false, why: 'The Mendix CLI is switched off (MXIDE_MENDIX=off).' });
  if (probed && probeFailed && Date.now() - probedAt > RETRY_MS) probed = null;
  if (!probed) {
    probeFailed = false;
    probed = exec(['--version'], { timeout: 15000 }).then((r) => {
      probedAt = Date.now();
      if (r.code === 0) return { ok: true, version: r.stdout.trim().split('\n')[0] };
      probeFailed = true;
      return { ok: false, why: r.missing ? `The Mendix CLI (${MENDIX}) is not installed, or not on PATH.` : `mendix --version failed: ${(r.stderr || r.stdout).trim().split('\n')[0]}` };
    });
  }
  return probed;
}

// ---------- s-expressions ----------

// Reads one printed datum into nested arrays of atoms (strings stay quoted; #<…> is one atom).
export function parseDatum(src) {
  let i = 0;
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  const read = () => {
    ws();
    if (i >= src.length) throw new Error('unexpected end');
    const c = src[i];
    if (c === '(') {
      i++;
      const list = [];
      for (;;) { ws(); if (i >= src.length) throw new Error('unbalanced'); if (src[i] === ')') { i++; return list; } list.push(read()); }
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      const s = src.slice(i, j + 1); i = j + 1; return s;
    }
    if (c === '#' && src[i + 1] === '<') { const j = src.indexOf('>', i); const s = src.slice(i, j + 1); i = j + 1; return s; }
    let j = i;
    while (j < src.length && !/[\s()]/.test(src[j])) j++;
    const s = src.slice(i, j); i = j; return s;
  };
  return read();
}

const flat = (d) => (Array.isArray(d) ? `(${d.map(flat).join(' ')})` : d);

// One datum over several lines: a list that fits stays on its line; a longer one puts its head
// (and a leading number or name) first and each part below it, indented.
export function pretty(d, indent = 0, width = 100) {
  const pad = ' '.repeat(indent);
  const one = flat(d);
  if (!Array.isArray(d) || indent + one.length <= width) return pad + one;
  let head = 0;
  while (head < d.length && head < 3 && !Array.isArray(d[head])) head++;
  const first = d.slice(0, head).map(flat).join(' ');
  const rest = d.slice(head).map((x) => pretty(x, indent + 2, width));
  if (!first) return `${pad}(${rest.join('\n').trimStart()})`;
  return `${pad}(${first}${rest.length ? '\n' + rest.join('\n') : ''})`;
}

// ---------- views ----------

const QN = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*){0,2}$/;
const ref = (qn, type) => `(ref '${qn} '${type})`;
// kind → the script that reads it. A kind missing here has no view of its own: the IDE's text is used.
const VIEW = {
  microflow: (qn) => `(microflow-view ${ref(qn, 'Microflow')})`,
  nanoflow: (qn) => `(microflow-view ${ref(qn, 'Nanoflow')})`,
  rule: (qn) => `(microflow-view ${ref(qn, 'Rule')})`,
  page: (qn) => `(page-view ${ref(qn, 'Page')})`,
  snippet: (qn) => `(page-view ${ref(qn, 'Snippet')})`,
  layout: (qn) => `(page-view ${ref(qn, 'Layout')})`,
  buildingblock: (qn) => `(page-view ${ref(qn, 'BuildingBlock')})`,
  pagetemplate: (qn) => `(page-view ${ref(qn, 'PageTemplate')})`,
  entity: (qn) => `(entity-view ${ref(qn, 'Entity')})`,
  domainmodel: (qn) => `(domain-view '${qn})`,
  enumeration: (qn) => `(enumeration-view ${ref(qn, 'Enumeration')})`,
  constant: (qn) => `(constant-view ${ref(qn, 'Constant')})`,
  javaaction: (qn) => `(java-action-view ${ref(qn, 'JavaAction')})`,
  javascriptaction: (qn) => `(javascript-action-view ${ref(qn, 'JavaScriptAction')})`,
  scheduledevent: (qn) => `(scheduled-event-view ${ref(qn, 'ScheduledEvent')})`,
  regularexpression: (qn) => `(regular-expression-view ${ref(qn, 'RegularExpression')})`,
  workflow: (qn) => `(workflow-view ${ref(qn, 'Workflow')})`,
  navigation: () => '(navigation-view)',
  projectsecurity: () => '(security-view)',
  modulesecurity: (qn) => `(security-view '${qn.split('.')[0]})`,
};
const STEPS = { microflow: 'Microflow', nanoflow: 'Nanoflow', rule: 'Rule' };
export const hasView = (kind) => kind in VIEW;

const views = new Map(); // `${stamp}|${mpr}|${kind}|${qn}` → promise
// A document as the Mendix CLI shows it: { text, steps? } or null when it cannot (no CLI, no view
// for this kind, a project it will not open). For a flow, `steps` maps an activity's $ID to its step
// number and `stepText` a step number to that step's text.
export function view(kind, qn, { mpr = MPR, stamp = 0 } = {}) {
  if (!VIEW[kind] || !QN.test(qn || 'x')) return Promise.resolve(null);
  const key = `${stamp}|${mpr}|${kind}|${qn}`;
  if (!views.has(key)) {
    if (views.size > 300) views.clear();
    const p = (async () => {
      if (!(await mendixCli()).ok) return null;
      const body = VIEW[kind](qn);
      const script = STEPS[kind] ? `(list ${body} (map element-id (microflow-steps ${ref(qn, STEPS[kind])})))` : body;
      const r = await slot(() => exec(['script', 'run', mpr, '--dry-run', '--value', '--output-limit', '400000', '--time', '45', '-e', script]));
      if (r.code !== 0 || !r.stdout.trim()) return null;
      try {
        const d = parseDatum(r.stdout);
        if (!STEPS[kind]) return { text: pretty(d) + '\n' };
        const steps = {};
        (d[1] || []).forEach((id, n) => { steps[String(id).replace(/"/g, '')] = n; });
        // each numbered step's own text, so one activity can be quoted on its own
        const stepText = {};
        for (const x of d[0]) if (Array.isArray(x) && /^\d+$/.test(x[0])) stepText[x[0]] = pretty(x);
        return { text: pretty(d[0]) + '\n', steps, stepText };
      } catch { return null; }
    })();
    views.set(key, p);
    // "it cannot" is not kept: the next request asks again (the CLI may be back, a busy project free)
    p.then((v) => { if (!v && views.get(key) === p) views.delete(key); });
  }
  return views.get(key);
}

// ---------- the check ----------

// `mendix app check`: { ok, problems: [{ rule, severity, message, suggestion, module, unitId, elementId, element }] }
// A finding with several locations becomes one problem per location.
export async function check({ mpr = MPR } = {}) {
  const cli = await mendixCli();
  if (!cli.ok) return { ok: false, why: cli.why, problems: [] };
  const r = await slot(() => exec(['app', 'check', mpr, '--warnings', '--deprecations', '--json', '-', '--read-only-cache'], { timeout: 240000 }));
  let j;
  try { j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch {
    return { ok: false, why: `mendix app check gave no result: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`.slice(0, 300), problems: [] };
  }
  const problems = [];
  for (const [list, severity] of [[j.errors, 'error'], [j.warnings, 'warning'], [j.deprecations, 'info']]) {
    for (const f of list || []) {
      const locs = f.locations?.length ? f.locations : [{}];
      for (const l of locs) {
        problems.push({ rule: f.code, severity, message: f.message, suggestion: f.advice || '', module: l['module-name'] || '',
          unitId: l['unit-id'] || '', elementId: l['element-id'] || '', element: l['element-name'] && l['element-name'] !== '-' ? l['element-name'] : '' });
      }
    }
  }
  return { ok: true, version: cli.version, problems };
}
