// One changed document in a review: a card that opens on its views (views.js).
import { badgeOf } from '../kinds.js';
import { esc } from '../util.js';
import { on } from './act.js';

export const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const STATUS_WORD = { A: 'added', M: 'changed', D: 'deleted' };

export const docBadge = (kind) => { const [t, c] = badgeOf(kind); return `<span class="dk" style="background:${c}">${esc(t)}</span>`; };

// +3 −1 ~2, from counts by '+', '-' and '~'
export const countBadge = (k = {}) => [['+', 'plus', '+'], ['-', 'minus', '−'], ['~', 'tilde', '~']].filter(([op]) => k[op]).map(([op, cls, sign]) => `<span class="${cls}">${sign}${k[op]}</span>`).join(' ');

// a changed file that is no model document, in the shape of one; its card is numbered from 1000
export const fileDoc = (x) => ({ ...x, kind: 'file', qn: x.path, file: true });

// The card's HTML. i: its number (#doc-<i>, its body #diff-<i>); o: { isOpen, toggle(), count (HTML),
// body (HTML, when open), note (HTML after the status), side (HTML before the arrow), cls, attrs }
export function docCardHtml(d, i, { isOpen, toggle, count = '', body = '', note = '', side = '', cls = '', attrs = '' }) {
  return `<div class="doc${cls ? ` ${cls}` : ''}" id="doc-${i}"${attrs ? ` ${attrs}` : ''}><button class="h" aria-expanded="${isOpen}" ${on(toggle)}>
    ${d.file ? '<span class="dk" style="background:#64748b">F</span>' : docBadge(d.kind)}
    <span class="b"><b>${esc(d.file ? d.path.split('/').pop() : d.qn)}</b><small>${esc(d.file ? d.path : d.kind)} · ${STATUS_WORD[d.status] || d.status}${note}</small></span>
    <span class="cnt">${count}</span>${side}<span class="chev">${svg(isOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6', 18)}</span></button>
    ${isOpen ? `<div class="body" id="diff-${i}">${body}</div>` : ''}
  </div>`;
}
