// Raising a flag: a note pinned to a part of the model, one JSON file in the project's docs/flags/.
// Both the IDE and MxReview raise them. What a flag holds, and everything that happens to it
// afterwards, is in flags.mjs.
import fs from 'node:fs';
import path from 'node:path';

export const KINDS = ['bug', 'change', 'question'];
export const ID = /^F-\d{8}-\d{6}-[a-z0-9]{3}$/;

// the caller's mistake: a server answers 400 with the message
export const bad = (message) => Object.assign(new Error(message), { status: 400 });
export const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

function newId() {
  const t = now().replace(/[-:]/g, '').replace('T', '-').replace('Z', '');
  return `F-${t}-${Math.random().toString(36).slice(2, 5).padEnd(3, '0')}`;
}

export function writeFlagFile(dir, f) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, f.id + '.json');
  // its own temp name: two writers must not share one
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(f, null, 2) + '\n');
  fs.renameSync(tmp, p);
  return f;
}

// dir: the project's docs/flags/
export function createFlagIn(dir, { kind, note, anchor, snapshot, also, context, screenshot }) {
  if (!KINDS.includes(kind)) throw bad(`kind must be one of ${KINDS.join(', ')}`);
  if (!String(note || '').trim()) throw bad('a flag needs a note');
  if (!anchor?.doc?.qn && !anchor?.doc?.type) throw bad('a flag needs a document');
  const at = now();
  // an id is a second and three letters: one already taken (a flag or an archived one) is not reused
  let id = newId();
  while (fs.existsSync(path.join(dir, id + '.json')) || fs.existsSync(path.join(dir, 'archive', id + '.json'))) id = newId();
  return writeFlagFile(dir, {
    id, created: at, updated: at, status: 'open', kind, note: String(note).trim(),
    anchor: { doc: anchor.doc, element: anchor.element || null },
    // more elements the same request is about (selected together in the IDE)
    ...(Array.isArray(also) && also.length ? { also: also.slice(0, 50) } : {}),
    // where it was raised from, e.g. a review of a day's changes: { from, commits, before, after }
    ...(context && typeof context === 'object' ? { context } : {}),
    snapshot: snapshot || '', thread: [], resolution: null,
    // a picture of the screen when it was raised (in-app feedback): .web-ide/pictures/<file>
    ...(screenshot ? { screenshot } : {}),
  });
}
