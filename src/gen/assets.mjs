// The UI files the pages embed: read from the source tree, or from the executable itself when
// MxReview runs as a single executable (scripts/build-exe.mjs packs them in as SEA assets).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sea = process.getBuiltinModule?.('node:sea');
const inSea = !!sea?.isSea?.();
// import.meta.url is not there in the bundled executable, where nothing is read from disk
const ROOT = inSea ? null : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const ASSETS = ['src/ui/review.css', 'src/ui/static.css', 'src/ui/picker.css', 'dist/ui.js', 'dist/picker.js'];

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

// dist/*.js not built yet (a fresh checkout without npm run build): bundled now.
async function bundleNow(name) {
  const entry = { 'dist/ui.js': 'src/ui/review.js', 'dist/picker.js': 'src/ui/picker.js' }[name];
  const esbuild = await import('esbuild');
  const r = await esbuild.build({ entryPoints: [path.join(ROOT, entry)], bundle: true, format: 'esm', write: false, minify: true, target: 'es2022' });
  return r.outputFiles[0].text;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const inlineScript = (js) => js.replace(/<\/script/gi, '<\\/script');
