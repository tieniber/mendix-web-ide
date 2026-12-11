#!/usr/bin/env node
// MxReview generator, as the CI action calls it: one self-contained HTML file for base...head.
// (For people: the mxreview command, src/cli.mjs, which also opens a version picker and serves
// reviews locally.)
//
//   node src/gen/generate.mjs --base origin/main --head HEAD [--repo .] [--out mxreview.html]
//        [--working-tree] [--mpr App.mpr] [--title "PR title"] [--base-ref main] [--head-ref feature]
//        [--repo-name owner/app] [--mxcli ./mxcli] [--no-theme] [--show-resaved] [--max-mb 50]
//        [--no-compress] [--json summary.json] [--merge-base SHA]
import './quiet.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openReview } from './review.mjs';
import { staticReview } from './static.mjs';
import { checkTools } from './check.mjs';

export function parseGenerateArgs(argv) {
  const o = { repo: '.', out: 'mxreview.html', theme: true, maxMb: 50, compress: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--repo') o.repo = next();
    else if (a === '--base') o.base = next();
    else if (a === '--head') o.head = next();
    else if (a === '--working-tree' || a === '--uncommitted') o.worktree = true;
    else if (a === '--out') o.out = next();
    else if (a === '--mpr') o.mpr = next();
    else if (a === '--title') o.title = next();
    else if (a === '--base-ref') o.baseRef = next();
    else if (a === '--head-ref') o.headRef = next();
    else if (a === '--repo-name') o.repoName = next();
    else if (a === '--mxcli') o.mxcli = next();
    else if (a === '--json') o.json = next();
    else if (a === '--no-theme') o.theme = false;
    else if (a === '--show-resaved') o.showResaved = true;
    else if (a === '--max-mb') { o.maxMb = Number(next()); if (!(o.maxMb > 0)) throw new Error('--max-mb needs a positive number'); }
    else if (a === '--no-compress') o.compress = false;
    else if (a === '--merge-base') o.mergeBase = next();
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

export const log = (s) => console.error(`mxreview: ${s}`);

// One review into one file (and its summary JSON).
export async function writeReviewFile(o) {
  const t0 = Date.now();
  const r = await openReview({ ...o, log });
  try {
    const { html, summary } = await staticReview(r, { maxMb: o.maxMb, compress: o.compress, log });
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
    fs.writeFileSync(o.out, html);
    log(`${r.docs.length} documents, ${r.files.length} other files → ${o.out} (${Math.round(html.length / 1024)} KB) in ${Date.now() - t0} ms`);
    if (o.json) fs.writeFileSync(o.json, JSON.stringify(summary, null, 2));
    return summary;
  } finally { r.close(); }
}

// this file, when run from source (not inside the bundled executable, where import.meta is empty)
const self = typeof import.meta.url === 'string' ? fileURLToPath(import.meta.url) : null;

async function main() {
  const o = parseGenerateArgs(process.argv.slice(2));
  if (o.help) { console.log(fs.readFileSync(self, 'utf8').split('\n').slice(4, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return; }
  if (!o.base || (!o.head && !o.worktree)) throw new Error('--base and --head (or --working-tree) are required');
  checkTools();
  await writeReviewFile(o);
}

if (self && process.argv[1] && path.resolve(process.argv[1]) === self) main().catch((e) => { log(e.message); process.exit(1); });
