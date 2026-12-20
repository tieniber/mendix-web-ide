// The UI files the pages embed: read from the source tree (or beside the bundled script), or from the executable itself when
// MxReview runs as a single executable (scripts/build-exe.mjs packs them in as SEA assets).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc } from '../../../shared/util.js';

const sea = process.getBuiltinModule?.('node:sea');
const inSea = !!sea?.isSea?.();
// import.meta.url is not there once bundled (scripts/build-js.mjs): in the single executable nothing
// is read from disk; the bundled script, as the Studio Pro extension carries it, has the files beside it
const ROOT = inSea ? null
  : typeof import.meta.url === 'string' ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  : __dirname; // eslint-disable-line no-undef -- CommonJS, in the bundle

export const ASSETS = ['dist/review.css', 'src/ui/static.css', 'src/ui/picker.css', 'src/ui/dark.css', 'src/ui/theme.js', 'dist/ui.js', 'dist/picker.js', 'dist/history.js'];

const cache = new Map();
export async function asset(name) {
  if (cache.has(name)) return cache.get(name);
  let text;
  if (inSea) text = sea.getAsset(name, 'utf8');
  else {
    const f = path.join(ROOT, name);
    if (fs.existsSync(f)) text = fs.readFileSync(f, 'utf8');
    else if (name.startsWith('dist/')) text = await bundleNow(name);
    else throw new Error(`${name} is missing`);
  }
  cache.set(name, text);
  return text;
}

// dist/ not built yet (a fresh checkout without npm run build): bundled now.
async function bundleNow(name) {
  if (name === 'dist/review.css') return fs.readFileSync(path.join(ROOT, '..', 'shared', 'review', 'review.css'), 'utf8');
  const entry = { 'dist/ui.js': 'src/ui/review.js', 'dist/picker.js': 'src/ui/picker.js', 'dist/history.js': 'src/ui/history.js' }[name];
  const esbuild = await import('esbuild');
  const r = await esbuild.build({ entryPoints: [path.join(ROOT, entry)], bundle: true, format: 'esm', write: false, minify: true, target: 'es2022' });
  return r.outputFiles[0].text;
}

// light or dark: the script first, in the head, so the page never flashes the other one
export const themeHead = async () => `<script>${inlineScript(await asset('src/ui/theme.js'))}</script>`;

export const inlineScript = (js) => js.replace(/<\/script/gi, '<\\/script');
export { esc };
