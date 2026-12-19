// The summary card's parts and the documents set aside: what the size budget left out, the commits
// in the comparison, documents converted by a Mendix upgrade or re-saved with no change.
// groups: which of the foldable groups are open (kept across redraws, by data-g).
import { badgeOf } from '../../../shared/kinds.js';
import { esc, plural } from '../../../shared/util.js';

export const docBadge = (kind) => { const [t, c] = badgeOf(kind); return `<span class="dk" style="background:${c}">${esc(t)}</span>`; };

// +3 −1 ~2, from counts by '+', '-' and '~'
export const countBadge = (k = {}) => [['+', 'plus', '+'], ['-', 'minus', '−'], ['~', 'tilde', '~']].filter(([op]) => k[op]).map(([op, cls, sign]) => `<span class="${cls}">${sign}${k[op]}</span>`).join(' ');

// What the size budget left out, in one sentence, or nothing.
export function budgetNote(b) {
  if (!b || !(b.notCaptured || b.previewsPartial)) return '';
  const parts = [];
  if (b.notCaptured) parts.push(`${plural(b.notCaptured, 'document or file is', 'documents or files are')} listed without their contents`);
  if (b.previewsPartial) parts.push(`${plural(b.previewsPartial, 'page preview')} ${b.previewsPartial === 1 ? 'misses' : 'miss'} some layouts or snippets`);
  const t = parts.join(', and ');
  return `<span class="small" style="color:#b45309">${t[0].toUpperCase() + t.slice(1)}: the review stays under ${esc(b.maxMb)} MB, and the domain model, pages and flows come first. Run MxReview with a larger <code>--max-mb</code> to see everything.</span>`;
}

export function commitsHtml(c, groups) {
  const k = c.commits;
  if (!k) return '';
  const list = k.list || [];
  if (!list.length) return c.worktree ? '' : '<span class="small muted">No commits between the two versions.</span>';
  const when = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); };
  const rows = list.map((x) => `<li${x.merge ? ' class="merge"' : ''}><div class="cm-h"><code>${esc(x.sha.slice(0, 7))}</code> <b>${esc(x.subject)}</b></div>
    <div class="small muted">${esc(x.author)} · ${esc(when(x.at))}${x.merge ? ' · merge' : ''}</div>${x.body ? `<pre class="cm-b">${esc(x.body)}</pre>` : ''}</li>`).join('');
  const note = [k.more ? `the newest ${list.length} shown` : '', k.partial ? 'the history was not fetched, so the list may be incomplete' : ''].filter(Boolean).join('; ');
  return `<details class="commits" data-g="commits"${groups.commits ? ' open' : ''}><summary class="small"><b>${plural(list.length, 'commit')}${k.more ? '+' : ''}</b>${c.worktree ? ' and the uncommitted changes' : ''}${note ? ` <span class="muted">(${esc(note)})</span>` : ''}</summary><ol class="cm">${rows}</ol></details>`;
}

// The documents taken out of the list, so a reviewer can still see what they were: converted by a
// Mendix upgrade (grouped by the fields the converter touched), and re-saved with nothing changed.
export function setAsideHtml(c, groups) {
  let h = '';
  const conv = c.converted || [], res = c.resaved || [];
  const names = (list) => list.map((d) => `${docBadge(d.kind)} ${esc(d.qn)}`).join('<br>');
  if (conv.length) {
    const byFields = new Map();
    for (const d of conv) { const k = `${d.kind}|${(d.fields || []).join(', ')}`; if (!byFields.has(k)) byFields.set(k, []); byFields.get(k).push(d); }
    const up = c.upgrade ? `Mendix ${esc(c.upgrade.from)} → ${esc(c.upgrade.to)}` : 'the Mendix upgrade';
    h += `<div class="sec">Converted by ${up} · ${conv.length}</div>
      <div class="card setaside"><p class="small muted">The same automatic change in many documents, made by the upgrade rather than by a person. A document with any other change is in the list above.</p>`;
    let gi = 0;
    for (const [k, list] of byFields) {
      const [kind, fields] = k.split('|');
      h += `<details data-g="c${gi}"${groups['c' + gi] ? ' open' : ''}><summary>${docBadge(kind)} ${plural(list.length, kind, kind.endsWith('s') ? kind : kind + 's')} · <code>${esc(fields)}</code></summary><div class="small">${names(list)}</div></details>`;
      gi++;
    }
    h += '</div>';
  }
  if (res.length) {
    h += `<details class="card setaside" data-g="r"${groups.r ? ' open' : ''}><summary>${plural(res.length, 'document')} re-saved with no change to the model</summary>
      <p class="small muted">Their files changed (field order, internal ids, empty fields a newer version stores), their content did not.</p><div class="small">${names(res)}</div></details>`;
  }
  return h;
}
