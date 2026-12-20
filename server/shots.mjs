import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodeUnit } from '../core/bson.mjs';
import { listFlags, readFlag, saveAfterShot, saveBeforeShot, picturePath } from '../flags.mjs';
import { ROOT, APP_URL } from '../project.mjs';
import { loadIndex } from '../model.mjs';
import { changedNames } from '../shared/pagetree.js';
import { flagCommits, commitDiff, readAt } from './git.mjs';
import { widgetIndex, routesTo } from './widgets.mjs';

// ---------- the "after" screenshot ----------
//
// A flag raised from the running app carries the address the tester was on and their screen size.
// Once the fix is committed (its `Flag:` trailer), sign in as a demo user, open that address in the
// local app at that size, and photograph it, boxing the widgets the commit added or changed. The
// phone review shows it against the tester's own screenshot. It signs in as one of the model's demo
// users (project security, demo users enabled); the password goes to the capture script on stdin and
// is never logged or sent to the browser.
const APP = APP_URL;
const PAGEISH = new Set(['page', 'snippet', 'layout']);
const capturing = new Set();
const autoTried = new Set();

function demoUsers() {
  for (const u of loadIndex().units.values()) if (u.demo) return u.demo;
  return [];
}

async function captureAfter(id) { return captureShot(id, 'after'); }

async function captureShot(id, which = 'after') {
  const key = `${id}:${which}`;
  if (capturing.has(key)) throw Object.assign(new Error('A capture for this flag is already running.'), { code: 409 });
  const f = readFlag(id);
  const c = f.context || {};
  if (c.from !== 'app') throw Object.assign(new Error('Only flags sent from the running app have an address to photograph.'), { status: 400 });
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
    if (!who) return fail('The model has no demo users enabled (project security), so the app cannot be signed in to.');
    try { await fetch(APP + '/', { signal: AbortSignal.timeout(4000) }); } catch { return fail(`The app is not running at ${APP}.`); }
    const [, w = 390, h = 844, sc = 2] = /^(\d+)x(\d+)(?:@([\d.]+))?/.exec(c.screen || '') || [];
    const file = `${id}.${which}.jpg`;
    // pages reached only by tapping: the widgets that open them, from the model
    const targets = [...new Set([c.page, f.anchor?.doc?.type === 'page' ? f.anchor.doc.qn : null].filter(Boolean))];
    const routes = targets.flatMap((qn) => routesTo(qn));
    const job = { app: APP, urls: [...new Set(urls)], user: who.u, pass: who.p, width: +w, height: +h, scale: +sc, mobile: +w < 768, view: c.view || null, title: c.title || null,
      names: [...names], anchor: f.anchor?.element?.name || (c.chain || [])[0] || null, routes, out: picturePath(file, { forWrite: true }) };
    const r = await new Promise((resolve) => {
      const ch = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'capture.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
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
// Started with the server, not on import, so a test can leave it out.
function startAutoCapture() {
  return setInterval(async () => {
    try {
      const commits = await flagCommits();
      for (const f of listFlags()) {
        if (f.status !== 'done' || f.context?.from !== 'app' || f.afterShot || autoTried.has(f.id) || !commits.has(f.id)) continue;
        autoTried.add(f.id);
        await captureAfter(f.id).catch((e) => console.error(`capture ${f.id}: ${e.message}`));
      }
    } catch { /* next round */ }
  }, 30000).unref();
}

export { captureShot, startAutoCapture };
