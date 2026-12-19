// "Flag this" in a review opened on this machine: what the page sends, as a flag in the app's
// docs/flags/, where the web IDE lists it and the work-flags skill picks it up. The only thing
// MxReview ever writes in a repository, and only when the reviewer asks for it.
import fs from 'node:fs';
import path from 'node:path';
import { bad, createFlagIn } from '../../shared/node/flags.mjs';

// the kinds and names the web IDE knows the app's own documents by, where they differ from a review's
const IDE_DOC = {
  settings: () => ({ type: 'settings', qn: 'Settings' }), navigation: () => ({ type: 'navigation', qn: 'Navigation' }),
  projectsecurity: () => ({ type: 'projectsecurity', qn: 'ProjectSecurity' }), modulesecurity: (d) => ({ type: 'security', qn: d.module }),
};
const ELEMENTS = ['entity', 'association', 'activity', 'widget'];
const text = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

// r: an open review (openReview); body: { path (a document of the review), kind, note, element, snapshot }
export function flagFromReview(r, body) {
  const d = r.docs.find((x) => x.path === body.path);
  if (!d) throw bad('that document is not in this review');
  const app = path.dirname(path.join(r.repo, r.mprPath));
  if (!fs.existsSync(path.join(r.repo, r.mprPath))) throw bad(`the app is not on disk here (${r.mprPath}): check out a branch that has it, then flag`);
  const e = body.element;
  const element = e && ELEMENTS.includes(e.kind) && (text(e.name, 200) || text(e.id, 200))
    ? { kind: e.kind, name: text(e.name, 200), id: text(e.id, 200), label: text(e.label, 200) } : null;
  const doc = IDE_DOC[d.kind]?.(d) || { type: d.kind, qn: d.qn };
  return createFlagIn(path.join(app, 'docs', 'flags'), {
    kind: body.kind, note: String(body.note || '').slice(0, 8000), snapshot: text(body.snapshot, 60000),
    anchor: { doc: { ...doc, ...(d.module && d.module !== '(App)' ? { module: d.module } : {}) }, element },
    context: { from: 'review', before: r.base.id.slice(0, 12), after: r.head.worktree ? 'WORKTREE' : r.head.id.slice(0, 12) },
  });
}
