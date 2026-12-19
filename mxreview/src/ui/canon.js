// Content equality for model objects. A model rewrite (an mxcli script, Studio Pro saving) may store
// an object's fields in another order and give nested parts new $IDs without changing anything a
// person would see, so a comparison by JSON text marked every widget "changed" (2026-12-09,
// flag F-20261209-023607-qxe). stable() is the one stable form, used both to decide what changed
// and for the Text view, so the two agree: keys sorted ($Type first), $ID left out, Windows line
// ends as \n, and any key or nested object `skip(key, value)` names left out too (in a list it
// leaves a null, so a count change still shows). An empty list or null equals a missing field.
const order = (a, b) => (a === '$Type' ? -1 : b === '$Type' ? 1 : a < b ? -1 : a > b ? 1 : 0);

export function stable(v, skip = null) {
  const walk = (x, top) => {
    // a skipped element keeps its place (null), so adding or removing one still counts
    if (Array.isArray(x)) return x.map((y, i) => (skip && skip(String(i), y, false) ? null : walk(y, false)));
    if (typeof x === 'string') return x.replace(/\r\n?/g, '\n');
    if (!x || typeof x !== 'object') return x;
    const out = {};
    for (const k of Object.keys(x).sort(order)) {
      if (k === '$ID') continue;
      const y = x[k];
      if (skip && skip(k, y, top)) continue;
      const w = walk(y, false);
      // an empty list or null is the same as the field not being stored at all
      if (w !== undefined && w !== null && !(Array.isArray(w) && !w.length)) out[k] = w;
    }
    return out;
  };
  return walk(v, true);
}

// stable() as one line of text, to compare
export const canon = (v, skip = null) => JSON.stringify(stable(v, skip));
