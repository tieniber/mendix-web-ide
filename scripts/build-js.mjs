// Builds mxreview as one script that any Node 22.13+ runs, with the UI files (dist/, src/ui/*.css)
// beside it. The Studio Pro extension carries it and runs it on Studio Pro's own Node
// (studio-pro/pack.sh); the single executable (scripts/build-exe.mjs) packs the same script.
//
//   npm run build && node scripts/build-js.mjs [folder]      →  folder/mxreview.cjs, folder/dist/…, folder/src/ui/…
//
// The folder (by default build/mxreview-js) is emptied first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { ASSETS } from '../src/gen/assets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The one CommonJS script (a single executable runs CommonJS; so does any node). */
export async function bundleScript(outfile) {
  for (const a of ASSETS) if (!fs.existsSync(path.join(ROOT, a))) throw new Error(`${a} is missing: run npm run build first`);
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'bin', 'mxreview.mjs')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile,
    // esbuild only bundles the UI when dist/ is missing; @parcel/watcher is sass's optional native watcher
    external: ['esbuild', '@parcel/watcher'],
    logOverride: { 'empty-import-meta': 'silent' },
    minify: false, legalComments: 'inline',
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] || path.join(ROOT, 'build', 'mxreview-js'));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  await bundleScript(path.join(out, 'mxreview.cjs'));
  for (const a of ASSETS) {
    fs.mkdirSync(path.dirname(path.join(out, a)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, a), path.join(out, a));
  }
  const kb = [path.join(out, 'mxreview.cjs'), ...ASSETS.map((a) => path.join(out, a))].reduce((n, f) => n + fs.statSync(f).size, 0) >> 10;
  console.log(`${path.relative(process.cwd(), out) || '.'}: mxreview.cjs and ${ASSETS.length} UI files, ${kb} KB`);
}
