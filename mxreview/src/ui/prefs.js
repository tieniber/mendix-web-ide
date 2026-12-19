// Choices kept in this browser (localStorage), in one place. Every read and write survives a
// browser that refuses storage (private mode): the default is used and nothing is kept.
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, v) => { try { localStorage.setItem(key, v); } catch { /* private mode */ } };

// The device a page preview or structure is drawn for, in Studio Pro's names for the profiles, Web
// first. Its own key: a phone default stored by the web IDE does not carry over. Web by default.
export const DEVICES = { phone: [390, 844], tablet: [768, 1024], desktop: [1280, 800] };
const DEVICE_NAMES = [['desktop', 'Web'], ['tablet', 'Tablet'], ['phone', 'Mobile']];
const DEVICE_KEY = 'mxreview.pvDevice';
export const savedDevice = () => { const d = read(DEVICE_KEY); return DEVICES[d] ? d : 'desktop'; };
export const saveDevice = (d) => write(DEVICE_KEY, d);
export const deviceButtons = () => DEVICE_NAMES.map(([k, n]) => `<button data-dev="${k}" title="${n} profile">${n}</button>`).join('');

// Folding unchanged flow steps (steps.js foldSteps): on unless switched off.
const FOLD_KEY = 'mxreview.foldSteps';
export function foldPref(set) {
  if (set === undefined) return read(FOLD_KEY) !== 'off';
  write(FOLD_KEY, set ? 'on' : 'off');
  return set;
}

// Documents marked seen, per exact content (git blob id), so a document that changes again in a
// later run of the review comes back unticked.
const SEEN_KEY = 'mxreview.seen';
const seenSet = (() => { try { return new Set(JSON.parse(read(SEEN_KEY)) || []); } catch { return new Set(); } })();
const seenId = (d) => `${d.path}@${d.blob || 'deleted'}`;
export const isSeen = (d) => seenSet.has(seenId(d));
export function setSeen(d, yes) {
  yes ? seenSet.add(seenId(d)) : seenSet.delete(seenId(d));
  write(SEEN_KEY, JSON.stringify([...seenSet]));
}
