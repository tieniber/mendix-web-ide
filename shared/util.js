// Small helpers every view uses: kept here once, so the copies cannot drift apart.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// Text made safe for HTML and SVG, in element content and in quoted attributes.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

// "Module.Name" → "Name"
export const short = (qn) => String(qn || '').split('.').pop();

// "Microflows$CreateObjectAction" → "Create Object"
export const humanize = (t) => short(String(t).split('$').pop()).replace(/Action$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

// "3 files", "1 file"; the plural is given when it is not the word plus s
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// Text cut to n characters, with … when cut
export const clip = (t, n) => (t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t);

// Any text on one line (whitespace runs become one space), cut to n characters
export const oneLine = (s, n = 90) => clip(String(s ?? '').replace(/\s+/g, ' ').trim(), n);

// What happened to an item, as a word: '+' added, '~' changed, '-' removed
export const OP_WORD = { '+': 'added', '~': 'changed', '-': 'removed' };

// The type of a domain model attribute as Studio Pro writes it: String(200), Enum Colour, Integer …
export function attrType(a) {
  if (a.__type != null) return a.__type; // a diff view's 'old → new'
  const t = a.NewType || a.Type || {}; // the BSON key is NewType
  const k = String(t.$Type || '').split('$').pop().replace(/AttributeType$/, '');
  if (k === 'String') return t.Length ? `String(${t.Length})` : 'String(unlimited)';
  if (k === 'Enumeration') return 'Enum ' + short(t.Enumeration);
  return k || '?';
}
