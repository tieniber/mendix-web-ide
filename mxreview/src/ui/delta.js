// A document stored as its differences from another. A changed document's two versions are mostly
// the same, so the review keeps the new one whole and the old one as delta(old, new); patch(new, d)
// gives the old one back exactly, key order included. Used by the generator (src/gen) to write the
// page and by the page to read it.
//
// The format, chosen to stay small in JSON: a delta is undefined (no difference) or an object with
//   ~v   the old value, whole
//   ~d   an object's changed keys, each a delta; { ~x: 1 } for a key the old object did not have
//   ~k   the old object's key order, only when it differs from the new one's
//   ~l   a list: per old item, the index of an equal new item, { ~h: i, ~p: delta } for a changed
//        one, or { ~v: item } for one the new list does not have. Items are matched by $ID when
//        they carry one (moved and inserted widgets stay cheap), else by position.
// Model keys never start with '~', so the markers cannot collide with stored fields.
const isObj = (x) => x !== null && typeof x === 'object';

export function delta(a, b) {
  if (a === b) return undefined;
  if (!isObj(a) || !isObj(b) || Array.isArray(a) !== Array.isArray(b)) return { '~v': a };
  if (Array.isArray(a)) {
    const byId = new Map();
    b.forEach((x, i) => { if (isObj(x) && x.$ID != null) byId.set(x.$ID, i); });
    const out = [];
    let same = a.length === b.length;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      const j = isObj(x) && x.$ID != null ? (byId.has(x.$ID) ? byId.get(x.$ID) : -1) : i < b.length && !(isObj(b[i]) && b[i].$ID != null) ? i : -1;
      if (j < 0) { out.push({ '~v': x }); same = false; continue; }
      const d = delta(x, b[j]);
      if (j !== i || d !== undefined) same = false;
      out.push(d === undefined ? j : { '~h': j, '~p': d });
    }
    return same ? undefined : { '~l': out };
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  const d = {};
  let any = false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) { d[k] = { '~v': a[k] }; any = true; continue; }
    const s = delta(a[k], b[k]);
    if (s !== undefined) { d[k] = s; any = true; }
  }
  for (const k of kb) if (!Object.prototype.hasOwnProperty.call(a, k)) { d[k] = { '~x': 1 }; any = true; }
  const sameOrder = ka.length === kb.length && ka.every((k, i) => k === kb[i]);
  if (!any && sameOrder) return undefined;
  const r = { '~d': d };
  if (!sameOrder) r['~k'] = ka;
  return r;
}

// The old value from the new one and their delta. The result shares unchanged parts with `b`.
export function patch(b, d) {
  if (d === undefined) return b;
  if ('~v' in d) return d['~v'];
  if ('~l' in d) return d['~l'].map((e) => (typeof e === 'number' ? b[e] : '~v' in e ? e['~v'] : patch(b[e['~h']], e['~p'])));
  const dd = d['~d'], out = {};
  for (const k of d['~k'] || Object.keys(b)) {
    const e = dd[k];
    if (e === undefined) out[k] = b[k];
    else if (!('~x' in e)) out[k] = patch(b ? b[k] : undefined, e);
  }
  return out;
}
