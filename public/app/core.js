// What every part of the desktop page uses: element lookup, the API call, and the few values
// more than one part changes (`ui`).

// the few values more than one part of the page changes; everything else belongs to one part
const ui = {
  booted: false, restoring: false, openFlagLast: null, // workspace: see restoreWorkspace
  flagSig: '', flagFilter: 'open', // the Flags panel: what it last drew, and its filter
  projectName: '', appName: 'the app', // from /api/info
  defaultAppBase: 'http://localhost:8080', // the server's --app-url, from /api/info
};


const $ = (s, r = document) => r.querySelector(s);
const pt = (s) => (typeof s === 'string' && s.includes(';') ? s.split(';').map(Number) : [0, 0]);
const api = async (url, body) => {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};

// Replace an element's content without losing what the user is in the middle of: where it was
// scrolled to, the text typed into its fields, and the focus and caret. A field is found again
// by keyOf(field), so give each one a key that survives the rebuild (the id of its row, say);
// fields with no key, and fields the new content no longer has, are let go.
function rebuild(el, html, keyOf) {
  const scroll = el.scrollTop;
  const fields = () => [...el.querySelectorAll('textarea, input[type=text], input:not([type])')];
  const kept = new Map();
  let typing = null;
  for (const f of fields()) {
    const key = keyOf(f);
    if (key == null) continue;
    if (f.value) kept.set(key, f.value);
    if (document.activeElement === f) typing = { key, start: f.selectionStart, end: f.selectionEnd };
  }
  el.innerHTML = html;
  for (const f of fields()) {
    const key = keyOf(f);
    if (key == null) continue;
    if (kept.has(key)) f.value = kept.get(key);
    if (typing?.key === key) { f.focus(); f.setSelectionRange(typing.start, typing.end); }
  }
  el.scrollTop = scroll;
}

export { $, pt, api, ui, rebuild };
