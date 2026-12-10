// Content equality for model objects. A model rewrite (an mxcli script, Studio Pro saving) may store
// an object's fields in another order and give nested parts new $IDs without changing anything a
// person would see, so a comparison by JSON text marked every widget "changed" (2026-12-09,
// flag F-20261209-023607-qxe). canon() is a stable text form: keys sorted, $ID left out, and any
// key or nested object `skip(key, value)` names left out too (in a list it leaves a null, so
// a count change still shows). An empty list or null equals a missing field.
export function canon(v, skip = null) {
  const walk = (x, top) => {
    // a skipped element keeps its place (null), so adding or removing one still counts
    if (Array.isArray(x)) return x.map((y, i) => (skip && skip(String(i), y, false) ? null : walk(y, false)));
    if (!x || typeof x !== 'object') return x;
    const out = {};
    for (const k of Object.keys(x).sort()) {
      if (k === '$ID') continue;
      const y = x[k];
      if (skip && skip(k, y, top)) continue;
      const w = walk(y, false);
      // an empty list or null is the same as the field not being stored at all
      if (w !== undefined && w !== null && !(Array.isArray(w) && !w.length)) out[k] = w;
    }
    return out;
  };
  return JSON.stringify(walk(v, true));
}
