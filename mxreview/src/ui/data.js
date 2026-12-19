// Where a page's answers come from: the block #mxr-data a review file carries (written by
// src/gen/static.mjs), or the local server (src/server.mjs), asked as they are needed. Either way
// the page asks api('/api/...') and gets the same answer.
import { patch } from './delta.js';

// The captured answers, as the generator wrote them: gzip + base64 by default, plain JSON with
// --no-compress. Unpacked by the browser itself (DecompressionStream), nothing fetched from a server.
export async function loadData() {
  const srv = document.getElementById('mxr-server');
  if (srv) return { server: JSON.parse(srv.textContent) };
  const el = document.getElementById('mxr-data');
  if (el.dataset.encoding !== 'gzip+base64') return JSON.parse(el.textContent);
  if (typeof DecompressionStream === 'undefined') {
    document.getElementById('app').innerHTML = '<div class="empty">This browser cannot unpack the review (it needs DecompressionStream: Chrome or Edge 80+, Safari 16.4+, Firefox 113+).</div>';
    throw new Error('no DecompressionStream');
  }
  const bin = await (await fetch('data:application/octet-stream;base64,' + el.textContent.trim())).blob();
  return JSON.parse(await new Response(bin.stream().pipeThrough(new DecompressionStream('gzip'))).text());
}

export function makeApi(DATA) {
  // The captured answers. A URL the generator did not capture is "not in this review". An old-side
  // answer may be stored as a delta from its new side (src/ui/delta.js): rebuilt once, on first use.
  const rebuilt = new Map();
  function resolve(url) {
    const v = DATA.api[url];
    if (!v || !v['~of']) return v;
    if (!rebuilt.has(url)) rebuilt.set(url, structuredClone(patch(resolve(v['~of']), v['~delta'] ?? undefined)));
    return rebuilt.get(url);
  }
  const fetched = new Map();
  async function api(url) {
    if (DATA.server) {
      // relative to the review's own address (…/r/<id>/), which the server answers under api/…
      if (!fetched.has(url)) fetched.set(url, fetch(url.slice(1)).then(async (r) => {
        if (r.status === 404) throw new Error('not in this review');
        if (!r.ok) throw new Error((await r.text()) || `the MxReview server answered ${r.status}`);
        return r.json();
      }).catch((e) => { fetched.delete(url); throw e.name === 'TypeError' ? new Error('MxReview is no longer running: start it again') : e; }));
      const v = await fetched.get(url);
      if (v && v.$error) throw new Error(v.$error);
      return v;
    }
    if (!Object.prototype.hasOwnProperty.call(DATA.api, url)) throw new Error('not captured in this review');
    const v = resolve(url);
    if (v && v.$error) throw new Error(v.$error);
    return v;
  }
  return api;
}
