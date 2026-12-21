// When Studio Pro shows the page (the extension started mxreview serve): opening a document, its
// history or a review asks Studio Pro for a tab of its own, and "Open in Studio Pro" opens the
// document's editor. The server makes the addresses (src/server.mjs, route host) and hands the
// request to the extension. Elsewhere (a browser, a review file) there is no host: null.
import { openSheet } from '../../../shared/review/act.js';
import { esc } from '../../../shared/util.js';

export function makeHost(server) {
  if (!server?.host) return null;
  const theme = new URLSearchParams(location.search).get('theme') || undefined;
  return async (req) => {
    try {
      const r = await fetch(server.host, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...req, theme }) })
        .catch(() => { throw new Error('MxReview is no longer running: open it again from the Extensions menu'); });
      const v = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(v.error || `the MxReview server answered ${r.status}`);
    } catch (e) {
      if (document.getElementById('sheet')) openSheet(`<h2>Could not open it</h2><div class="small">${esc(e.message)}</div>`);
      else alert(e.message);
    }
  };
}
