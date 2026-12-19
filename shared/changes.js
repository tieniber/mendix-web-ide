// Which changed documents really changed. Saving a document again (a Mendix upgrade, Studio Pro,
// an mxcli script) rewrites its file (field order, new $IDs, empty lists for new fields) without
// changing anything in it. git lists such a file as changed; a review sets it aside.
import { canon } from './canon.js';

// the same content, whatever bytes it was stored as
export const sameContent = (a, b) => !!a && !!b && canon(a) === canon(b);

// docs (each with a git status) → { changed, resaved }, both in the order given. isSame(d) says
// whether a document's two sides hold the same content (see sameContent); one that cannot be read
// stays in the list. each(done, total), optional: called before every document.
export async function splitResaved(docs, isSame, each) {
  const changed = [], resaved = [];
  for (const [i, d] of docs.entries()) {
    each?.(i, docs.length);
    let same = false;
    if (d.status === 'M') { try { same = await isSame(d); } catch { /* unreadable: show it */ } }
    (same ? resaved : changed).push(d);
  }
  return { changed, resaved };
}
