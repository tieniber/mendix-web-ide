// The app's web theme for page previews. `deployment/` is gitignored in Mendix apps, so the
// compiled theme Studio Pro writes there is not in the repository. Instead the theme SCSS is
// compiled here, with Dart Sass, in the order Studio Pro combines it:
//   theme/web/custom-variables  →  each themesource/<module>/web/main  →  theme/web/main
// It is an approximation of Studio Pro's build (module order, Sass version), good enough for a
// design-mode preview. A module whose SCSS does not compile is left out and named in the review.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { git } from './git.mjs';

async function exportDirs(repo, rev, dirs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-theme-'));
  const present = [];
  for (const d of dirs) if ((await git(repo, ['ls-tree', '--name-only', rev, '--', d])).trim()) present.push(d);
  if (!present.length) return { tmp, present };
  await new Promise((resolve, reject) => {
    const tar = execFile('tar', ['-x', '-C', tmp], (err) => (err ? reject(err) : resolve()));
    const g = execFile('git', ['archive', rev, ...present], { cwd: repo, encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 });
    g.stdout.pipe(tar.stdin);
    g.on('error', reject);
  });
  return { tmp, present };
}

// Atlas core first (it defines the base styles the others build on), then the rest by name.
const firstModules = ['atlas_core', 'atlas_web_content', 'datawidgets'];
const moduleOrder = (a, b) => ((firstModules.indexOf(a) + 1 || 99) - (firstModules.indexOf(b) + 1 || 99)) || a.localeCompare(b);

export async function compileTheme(repo, rev, appDir = '.') {
  const pre = appDir === '.' ? '' : appDir + '/';
  const { tmp } = await exportDirs(repo, rev, [`${pre}theme/web`, `${pre}themesource`]);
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
      return { css: sass.compileString(vars + parts.map((p) => `@import "${p}";`).join('\n'), opts).css };
    } catch { /* fall through: find the part that breaks */ }
    let css = '';
    const skipped = [];
    for (const p of parts) {
      try { css += sass.compileString(vars + `@import "${p}";`, opts).css + '\n'; } catch (e) { skipped.push(`${p}: ${String(e.message).split('\n')[0]}`); }
    }
    return { css, skipped, warnings: skipped.length ? `${skipped.length} part(s) skipped` : '' };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Atlas design properties (themesource/*/web/design-properties.json) → the class each option adds,
// in the shape preview.js reads.
export async function designProperties(repo, rev, appDir = '.') {
  const pre = appDir === '.' ? '' : appDir + '/';
  const list = (await git(repo, ['ls-tree', '-r', '--name-only', rev, '--', `${pre}themesource`])).split('\n').filter((p) => /\/web\/design-properties\.json$/.test(p));
  const props = {};
  for (const f of list) {
    let j;
    try { j = JSON.parse(await git(repo, ['show', `${rev}:${f}`])); } catch { continue; }
    for (const [widget, items] of Object.entries(j)) for (const d of items || []) {
      if (!d?.name) continue;
      const side = (l) => (l || []).map((x) => ({ name: x.name, top: x.top?.class, right: x.right?.class, bottom: x.bottom?.class, left: x.left?.class }));
      (props[d.name] ||= {})[widget] = { type: d.type, class: d.class || '', options: (d.options || []).map((x) => ({ name: x.name, class: x.class || '' })), margin: side(d.margin), padding: side(d.padding) };
    }
  }
  return props;
}
