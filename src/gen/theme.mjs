// The app's web theme for page previews. `deployment/` is gitignored in Mendix apps, so the
// compiled theme Studio Pro writes there is not in the repository. Instead the theme SCSS is
// compiled here, with Dart Sass, in the order Studio Pro combines it:
//   theme/web/custom-variables  →  each themesource/<module>/web/main  →  theme/web/main
// It is an approximation of Studio Pro's build (module order, Sass version), good enough for a
// design-mode preview. A module whose SCSS does not compile is left out and named in the review.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function exportDirs(side, dirs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-theme-'));
  await side.export(dirs, tmp);
  return { tmp };
}

// Atlas core first (it defines the base styles the others build on), then the rest by name.
const firstModules = ['atlas_core', 'atlas_web_content', 'datawidgets'];
const moduleOrder = (a, b) => ((firstModules.indexOf(a) + 1 || 99) - (firstModules.indexOf(b) + 1 || 99)) || a.localeCompare(b);

export async function compileTheme(side, appDir = '.') {
  const pre = appDir === '.' ? '' : appDir + '/';
  const { tmp } = await exportDirs(side, [`${pre}theme/web`, `${pre}themesource`]);
  try {
    const root = path.join(tmp, appDir);
    const web = path.join(root, 'theme', 'web');
    const ts = path.join(root, 'themesource');
    const mods = fs.existsSync(ts) ? fs.readdirSync(ts).filter((m) => fs.existsSync(path.join(ts, m, 'web', 'main.scss'))).sort(moduleOrder) : [];
    if (!mods.length && !fs.existsSync(path.join(web, 'main.scss'))) return { css: '', error: 'no theme/web/main.scss or themesource/*/web/main.scss in the repository' };
    const sass = await import('sass');
    const vars = fs.existsSync(path.join(web, 'custom-variables.scss')) ? `@import "theme/web/custom-variables";\n` : '';
    const parts = [...mods.map((m) => `themesource/${m}/web/main`), ...(fs.existsSync(path.join(web, 'main.scss')) ? ['theme/web/main'] : [])];
    const opts = { loadPaths: [root], style: 'compressed', quietDeps: true, silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'mixed-decls', 'slash-div'], logger: sass.Logger?.silent };
    // first try everything at once, as Studio Pro does
    try {
      return { css: await inlineAssets(sass.compileString(vars + parts.map((p) => `@import "${p}";`).join('\n'), opts).css, side, pre) };
    } catch { /* fall through: find the part that breaks */ }
    let css = '';
    const skipped = [];
    for (const p of parts) {
      try { css += sass.compileString(vars + `@import "${p}";`, opts).css + '\n'; } catch (e) { skipped.push(`${p}: ${String(e.message).split('\n')[0]}`); }
    }
    return { css: await inlineAssets(css, side, pre), skipped, warnings: skipped.length ? `${skipped.length} part(s) skipped` : '' };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The fonts and small images the theme refers to, as data: URLs, so a preview (a srcdoc frame, or a
// review file opened from disk) draws with them. A Mendix app serves theme/web/ and each
// themesource/<module>/public/ at its root, so `/resources/x` and `./resources/x` are looked up
// there. Each @font-face keeps one file, in the best format there is (woff2, woff, ttf, otf), and
// only the weights a page is likely to use (300 to 700 upright, 400 and 700 italic): the browser
// draws any other weight from the nearest one. Images up to IMAGE_MAX bytes are inlined.
const MIME = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', svg: 'image/svg+xml', png: 'image/png', gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const FONT_PREF = ['woff2', 'woff', 'ttf', 'otf'];
const IMAGE_MAX = 100 * 1024;
const URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const extOf = (u) => (u.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();

export async function inlineAssets(css, side, pre = '') {
  const files = new Set((await side.list([`${pre}theme/web`, `${pre}themesource`])).keys());
  const roots = [`${pre}theme/web/`, ...[...new Set([...files].map((f) => f.slice(pre.length).match(/^themesource\/[^/]+\/public\//)?.[0]).filter(Boolean))].map((r) => pre + r)];
  const resolve = (u) => {
    if (/^(data:|https?:|\/\/|#)/i.test(u)) return null;
    const rel = path.posix.normalize(u.split(/[?#]/)[0]).replace(/^(\.\.?\/)+|^\//g, '');
    for (const r of roots) if (files.has(r + rel)) return r + rel;
    return null;
  };
  const cache = new Map();
  const dataUrl = async (f) => {
    if (!cache.has(f)) cache.set(f, side.read(f).then((b) => `data:${MIME[extOf(f)]};base64,${Buffer.from(b).toString('base64')}`).catch(() => null));
    return cache.get(f);
  };
  const weight = (body) => { const w = body.match(/font-weight:\s*([a-z0-9]+)/i)?.[1] || '400'; return w === 'normal' ? 400 : w === 'bold' ? 700 : Number(w) || 400; };
  // @font-face blocks: one inlined source each, or dropped
  let out = '';
  let last = 0;
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    out += css.slice(last, m.index);
    last = m.index + m[0].length;
    const body = m[1];
    const found = [...body.matchAll(URL_RE)].map((u) => ({ ext: extOf(u[2]), file: resolve(u[2]) })).filter((x) => x.file && FONT_PREF.includes(x.ext));
    if (!found.length) { out += m[0]; continue; }
    const w = weight(body), italic = /font-style:\s*(italic|oblique)/i.test(body);
    if (w < 300 || w > 700 || (italic && w !== 400 && w !== 700)) continue;
    const best = found.sort((a, b) => FONT_PREF.indexOf(a.ext) - FONT_PREF.indexOf(b.ext))[0];
    const data = await dataUrl(best.file);
    if (!data) { out += m[0]; continue; }
    const rest = body.split(';').map((d) => d.trim()).filter((d) => d && !/^src\s*:/i.test(d) && !/^format\(|^url\(/i.test(d));
    out += `@font-face{${[...rest, `src:url(${data}) format("${{ ttf: 'truetype', otf: 'opentype' }[best.ext] || best.ext}")`].join(';')}}`;
  }
  out += css.slice(last);
  out = await remoteFontImports(out);
  // small images anywhere else
  const imgs = new Map();
  for (const m of out.matchAll(URL_RE)) {
    const u = m[2];
    if (imgs.has(u) || !MIME[extOf(u)] || FONT_PREF.includes(extOf(u))) continue;
    const f = resolve(u);
    if (!f) continue;
    const size = await side.read(f).then((b) => b.length).catch(() => Infinity);
    imgs.set(u, size <= IMAGE_MAX ? await dataUrl(f) : null);
  }
  return out.replace(URL_RE, (all, q, u) => (imgs.get(u) ? `url("${imgs.get(u)}")` : all));
}

// `@import` of a web font stylesheet (Google Fonts) only works at the very top of the CSS, but the
// theme's parts are compiled one after another, so it lands in the middle and the browser ignores
// it. Google Fonts stylesheets are fetched now and their Latin and Latin Extended files inlined,
// so the preview has the app's fonts offline too; other alphabets keep their links. Any other
// remote @import, or one that cannot be fetched, moves to the top.
const IMPORT_RE = /@import\s*(?:url\(\s*)?(["'])(https?:\/\/[^"']+)\1\s*\)?\s*([^;]*);/g;
const KEEP_SUBSETS = /^(latin|latin-ext)$/;
const FETCH_MS = 8000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'; // woff2

async function fetchOk(url, as) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(FETCH_MS) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return as === 'text' ? r.text() : Buffer.from(await r.arrayBuffer());
}

export async function remoteFontImports(css, fetcher = fetchOk) {
  const imports = [...css.matchAll(IMPORT_RE)];
  if (!imports.length) return css;
  let rest = css.replace(IMPORT_RE, '');
  const head = [];
  for (const [stmt, , url, media] of imports) {
    let host = '';
    try { host = new URL(url).host; } catch { /* keep it */ }
    if (host !== 'fonts.googleapis.com' || media.trim()) { head.push(stmt); continue; }
    try {
      const sheet = await fetcher(url, 'text');
      // each @font-face follows a /* subset */ comment
      // a variable font is one file for every weight: one @font-face, with the weights as a range
      const faces = new Map(); // body without its weight → { body, min, max }
      for (const m of sheet.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g)) {
        const [, subset, raw] = m;
        const w = raw.match(/font-weight:\s*(\d+)(?:\s+(\d+))?/);
        const key = (subset || '') + raw.replace(/font-weight:[^;]*;/, '');
        const f = faces.get(key);
        if (f && w) { f.min = Math.min(f.min, +w[1]); f.max = Math.max(f.max, +(w[2] || w[1])); continue; }
        faces.set(key, { subset, body: raw, min: w ? +w[1] : 0, max: w ? +(w[2] || w[1]) : 0 });
      }
      const parts = [];
      for (const { subset, body: raw, min, max } of faces.values()) {
        const body = min ? raw.replace(/font-weight:[^;]*;/, `font-weight: ${min === max ? min : `${min} ${max}`};`) : raw;
        const src = body.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/)?.[1];
        if (src && (!subset || KEEP_SUBSETS.test(subset))) {
          const data = (await fetcher(src, 'bytes')).toString('base64');
          parts.push(`@font-face{${body.replace(src, `data:font/woff2;base64,${data}`).replace(/\s*\n\s*/g, '')}}`);
        } else parts.push(`@font-face{${body.replace(/\s*\n\s*/g, '')}}`);
      }
      if (!parts.length) throw new Error('no @font-face');
      rest = parts.join('') + rest;
    } catch { head.push(stmt); }
  }
  return head.join('') + rest;
}

// Atlas design properties (themesource/*/web/design-properties.json) → the class each option adds,
// in the shape preview.js reads.
export async function designProperties(side, appDir = '.') {
  const pre = appDir === '.' ? '' : appDir + '/';
  const list = [...(await side.list([`${pre}themesource`])).keys()].filter((p) => /\/web\/design-properties\.json$/.test(p));
  const props = {};
  for (const f of list) {
    let j;
    try { j = JSON.parse(String(await side.read(f))); } catch { continue; }
    for (const [widget, items] of Object.entries(j)) for (const d of items || []) {
      if (!d?.name) continue;
      const side = (l) => (l || []).map((x) => ({ name: x.name, top: x.top?.class, right: x.right?.class, bottom: x.bottom?.class, left: x.left?.class }));
      (props[d.name] ||= {})[widget] = { type: d.type, class: d.class || '', options: (d.options || []).map((x) => ({ name: x.name, class: x.class || '' })), margin: side(d.margin), padding: side(d.padding) };
    }
  }
  return props;
}
