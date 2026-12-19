// Feedback sent from inside the running app (the DevFeedback module, or the bookmarklet).

import { createFlag, readFlag, saveScreenshot } from '../flags.mjs';
import { resolveWidget } from './widgets.mjs';
import { bad } from './http.mjs';
import { snapshotFor } from './describe.mjs';
import { captureShot } from './shots.mjs';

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
  if (!note) throw bad('a note is needed');
  const kind = ['bug', 'change', 'question'].includes(b.kind) ? b.kind : 'change';
  const names = Array.isArray(b.names) ? b.names : [];
  const r = resolveWidget({ names, path: String(b.href || '') });
  const doc = r.doc || { type: 'app', qn: '' };
  const snapshot = r.doc ? await snapshotFor({ doc: r.doc, element: r.element }).catch(() => '') : '';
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
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
function inappCors(req, res) {
  const o = req.headers.origin;
  if (!o || !LOCAL_ORIGIN.test(o)) return false;
  res.setHeader('access-control-allow-origin', o);
  res.setHeader('vary', 'origin');
  res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type, x-ide-token');
  res.setHeader('access-control-allow-private-network', 'true');
  return true;
}

export { inappFeedback, feedbackStatus, inappCors };
