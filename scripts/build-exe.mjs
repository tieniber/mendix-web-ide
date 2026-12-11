// Builds the mxreview single executable for the OS and CPU it runs on: Node itself, with MxReview
// bundled into one script and the UI files (dist/, src/ui/*.css) packed in as assets.
// (https://nodejs.org/api/single-executable-applications.html)
//
//   npm run build && node scripts/build-exe.mjs      →  build/mxreview[.exe]
//
// It needs a Node 22.13+ that is an official build (nodejs.org, nvm, fnm, volta, setup-node; not
// Homebrew's). On macOS it builds for the Mac's own architecture. The release workflow
// (.github/workflows/release.yml) runs it on Windows, macOS and Linux runners, one per platform.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { ASSETS } from '../src/gen/assets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'build');
const exe = path.join(out, process.platform === 'win32' ? 'mxreview.exe' : 'mxreview');
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const a of ASSETS) if (!fs.existsSync(path.join(ROOT, a))) throw new Error(`${a} is missing: run npm run build first`);

// 1. one CommonJS script (a single executable runs CommonJS)
await esbuild.build({
  entryPoints: [path.join(ROOT, 'bin', 'mxreview.mjs')],
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: path.join(out, 'mxreview.cjs'),
  // esbuild only bundles the UI when dist/ is missing; @parcel/watcher is sass's optional native watcher
  external: ['esbuild', '@parcel/watcher'],
  logOverride: { 'empty-import-meta': 'silent' },
  minify: false, legalComments: 'inline',
});

// 2. the preparation blob: the script and the assets
const config = {
  main: path.join(out, 'mxreview.cjs'), output: path.join(out, 'sea-prep.blob'),
  disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false,
  assets: Object.fromEntries(ASSETS.map((a) => [a, path.join(ROOT, a)])),
};
fs.writeFileSync(path.join(out, 'sea-config.json'), JSON.stringify(config, null, 2));
run(process.execPath, ['--experimental-sea-config', path.join(out, 'sea-config.json')]);

// 3. a copy of this node, with the blob injected
fs.copyFileSync(process.execPath, exe);
fs.chmodSync(exe, 0o755);
if (process.platform === 'darwin') {
  // Homebrew's node keeps its code in a shared libnode, which a single executable cannot use
  const libs = execFileSync('otool', ['-L', process.execPath], { encoding: 'utf8' });
  if (/libnode\.\d+\.dylib/.test(libs)) throw new Error(`${process.execPath} is Homebrew's Node, which cannot make a single executable: run this with an official build (nodejs.org, nvm, fnm, volta), e.g. ~/.nvm/versions/node/v22.x/bin/node scripts/build-exe.mjs`);
  // the nodejs.org installer's node is universal (Intel and Apple silicon in one file), and the
  // injector finds its marker once in each: keep only this Mac's architecture
  const archs = execFileSync('lipo', ['-archs', exe], { encoding: 'utf8' }).trim().split(/\s+/);
  if (archs.length > 1) {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    run('lipo', [exe, '-thin', arch, '-output', exe + '.thin']);
    fs.renameSync(exe + '.thin', exe);
    console.log(`${path.relative(ROOT, exe)}: ${archs.join(' + ')} → ${arch} only`);
  }
  run('codesign', ['--remove-signature', exe]);
}
run(process.execPath, [path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js'), exe, 'NODE_SEA_BLOB', path.join(out, 'sea-prep.blob'),
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : [])]);
if (process.platform === 'darwin') run('codesign', ['--sign', '-', exe]);

// 4. it runs
const v = execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim();
console.log(`${path.relative(ROOT, exe)}: mxreview ${v}, ${Math.round(fs.statSync(exe).size / 1048576)} MB`);
