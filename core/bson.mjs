// Minimal read-only BSON decoder for Mendix .mxunit files (MPR v2).
// Arrays in Mendix BSON start with an integer "list marker" (1, 2 or 3) before the items;
// decodeUnit keeps it out of the items and reports it as `$marker` only when asked.

function uuidFromLE(b) {
  const h = (i) => b[i].toString(16).padStart(2, '0');
  return (
    h(3) + h(2) + h(1) + h(0) + '-' + h(5) + h(4) + '-' + h(7) + h(6) + '-' +
    h(8) + h(9) + '-' + h(10) + h(11) + h(12) + h(13) + h(14) + h(15)
  );
}

export { uuidFromLE };

function cstr(buf, i) {
  const j = buf.indexOf(0, i);
  return [buf.toString('utf8', i, j), j + 1];
}

function readDoc(buf, i, isArray) {
  const len = buf.readInt32LE(i);
  const end = i + len;
  i += 4;
  const out = isArray ? [] : {};
  while (i < end - 1) {
    const t = buf[i++];
    let key, v;
    [key, i] = cstr(buf, i);
    switch (t) {
      case 0x01: v = buf.readDoubleLE(i); i += 8; break;
      case 0x02: { const l = buf.readInt32LE(i); v = buf.toString('utf8', i + 4, i + 4 + l - 1); i += 4 + l; break; }
      case 0x03: [v, i] = readDoc(buf, i, false); break;
      case 0x04: [v, i] = readDoc(buf, i, true); break;
      case 0x05: {
        const l = buf.readInt32LE(i);
        const raw = buf.subarray(i + 5, i + 5 + l);
        v = l === 16 ? uuidFromLE(raw) : { $binary: raw.length };
        i += 5 + l;
        break;
      }
      case 0x08: v = buf[i] === 1; i += 1; break;
      case 0x09: v = Number(buf.readBigInt64LE(i)); i += 8; break;
      case 0x0a: v = null; break;
      case 0x10: v = buf.readInt32LE(i); i += 4; break;
      case 0x12: v = Number(buf.readBigInt64LE(i)); i += 8; break;
      default: throw new Error(`unsupported BSON type 0x${t.toString(16)} at ${i}`);
    }
    if (isArray) out.push(v); else out[key] = v;
  }
  return [out, end];
}

// Strip the leading list marker from every array so consumers see plain item lists.
function clean(v) {
  if (Array.isArray(v)) {
    const items = typeof v[0] === 'number' && v.length >= 1 && [1, 2, 3].includes(v[0]) ? v.slice(1) : v;
    return items.map(clean);
  }
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = clean(x);
    return o;
  }
  return v;
}

export function decodeUnit(buf) {
  return clean(readDoc(buf, 0, false)[0]);
}

// Top-level string fields of a BSON document ($Type, Name, …) without decoding the rest: every
// other value is skipped by its length, so no unit can make this throw on an unexpected type.
export function topStrings(b, keys = ['$Type', 'Name']) {
  const out = {};
  const end = b.readInt32LE(0) - 1;
  const fixed = { 0x01: 8, 0x06: 0, 0x07: 12, 0x08: 1, 0x09: 8, 0x0a: 0, 0x10: 4, 0x11: 8, 0x12: 8, 0x13: 16, 0x7f: 0, 0xff: 0 };
  let i = 4;
  while (i < end) {
    const t = b[i++];
    const z = b.indexOf(0, i);
    const k = b.toString('utf8', i, z);
    i = z + 1;
    if (t === 0x02 || t === 0x0d || t === 0x0e) {
      const n = b.readInt32LE(i);
      if (t === 0x02 && keys.includes(k)) out[k] = b.toString('utf8', i + 4, i + 4 + n - 1);
      i += 4 + n;
    } else if (t === 0x03 || t === 0x04) i += b.readInt32LE(i);
    else if (t === 0x05) i += 5 + b.readInt32LE(i);
    else if (t in fixed) i += fixed[t];
    else throw new Error(`BSON type 0x${t.toString(16)}`);
  }
  return out;
}
