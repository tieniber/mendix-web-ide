// What the pages are served from, and what the page preview needs from the project.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from '../project.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
// code the pages share with the server, served at /shared/
const SHARED = path.join(PUBLIC, '..', 'shared');

// the phone page's own code: a page left open on the phone reloads when this changes
// newest change to the IDE's own code (public/ and public/m/), so open pages can tell they are stale
const uiStamp = () => {
  const pub = PUBLIC;
  try {
    const files = [pub, path.join(pub, 'app'), path.join(pub, 'm'), SHARED, path.join(SHARED, 'review')].flatMap((dir) => fs.readdirSync(dir).filter((n) => /\.(js|css|html)$/.test(n)).map((n) => path.join(dir, n)));
    return String(Math.max(...files.map((f) => fs.statSync(f).mtimeMs)) | 0);
  } catch { return ''; }
};

// What the page preview needs besides the widget tree: Atlas design properties (Key + option →
// CSS class, from every module's design-properties.json) and where each image document's file is.
function previewAssets() {
  const props = {};
  const ts = path.join(ROOT, 'themesource');
  for (const m of (fs.existsSync(ts) ? fs.readdirSync(ts) : [])) {
    const f = path.join(ts, m, 'web', 'design-properties.json');
    let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    for (const [widget, list] of Object.entries(j)) for (const d of list || []) {
      if (!d?.name) continue;
      const side = (list) => (list || []).map((o) => ({ name: o.name, top: o.top?.class, right: o.right?.class, bottom: o.bottom?.class, left: o.left?.class }));
      const e = { type: d.type, class: d.class || '', options: (d.options || []).map((o) => ({ name: o.name, class: o.class || '' })), margin: side(d.margin), padding: side(d.padding) };
      (props[d.name] ||= {})[widget] = e;
    }
  }
  const images = {};
  const img = path.join(ROOT, 'deployment', 'web', 'img');
  for (const n of (fs.existsSync(img) ? fs.readdirSync(img) : [])) { const m = /^(.+)\.[a-z]+$/i.exec(n); if (m) images[m[1].replace(/\$/g, '.')] = 'img/' + n; }
  const css = ['theme.compiled.css'].filter((n) => fs.existsSync(path.join(ROOT, 'deployment', 'web', n)));
  // what the preview frame loads: the built theme, and its images and fonts relative to it
  const head = `<base href="/appasset/">${css.map((c) => `<link rel="stylesheet" href="${c}">`).join('')}`;
  return { props, images, head };
}

export { PUBLIC, SHARED, uiStamp, previewAssets };
