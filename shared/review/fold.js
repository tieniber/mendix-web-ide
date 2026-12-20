// Folding unchanged flow steps in a comparison (steps.js foldSteps): on unless switched off, kept in
// this browser. One that refuses storage (private mode) folds and keeps nothing.
const KEY = 'mxreview.foldSteps';
let pref = (() => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } })();
export function foldPref(set) {
  if (set === undefined) return pref;
  pref = set;
  try { localStorage.setItem(KEY, set ? 'on' : 'off'); } catch { /* private mode */ }
  return set;
}
