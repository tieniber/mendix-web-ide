// mxreview pick: the version picker in the terminal, for when a browser is not at hand. Numbered
// lists (no arrow keys, so it works in any terminal, Windows' included) with a filter.
import readline from 'node:readline/promises';
import { listRefs, repoState, previewComparison } from './pick.mjs';
import { resolveCommit, WORKTREE } from './gen/review.mjs';

const tty = process.stdout.isTTY;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c(1), dim = c(2), yellow = c(33), cyan = c(36);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  for (const [n, u] of [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'min']]) if (s >= n) return `${Math.floor(s / n)} ${u} ago`;
  return 'just now';
}

// → { base, head } or { base, worktree: true }, or null when the person quits
export async function terminalPick(repo) {
  if (!process.stdin.isTTY) throw new Error('mxreview pick needs a terminal: name the versions instead (mxreview <base> <head>)');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const st = await repoState(repo);
    const refs = await listRefs(repo);
    console.log(`\n${bold('MxReview')} · ${bold(st.name)}${st.version ? ` · Mendix ${st.version}` : ''} · on ${st.branch || 'a detached HEAD'}${st.uncommitted ? `, ${plural(st.uncommitted, 'uncommitted file')}` : ''}`);
    if (st.error) console.log(yellow(st.error));

    const base = await choose(rl, repo, refs, { question: 'Compare which version? (the older one, usually the branch it goes into)', fallback: st.defaultBase || st.branch || 'HEAD' });
    if (!base) return null;
    const baseSha = refs.find((r) => r.name === base)?.sha;
    const headDefault = st.uncommitted ? WORKTREE : st.branch && st.branch !== base && st.branch !== base.replace(/^[^/]+\//, '') ? st.branch
      : refs.find((r) => r.type !== 'tag' && r.name !== base && r.sha !== baseSha)?.name || 'HEAD';
    const head = await choose(rl, repo, refs, { question: `With which? (the newer one: its changes since it split from ${base})`, fallback: headDefault, worktree: st });
    if (!head) return null;

    const p = await previewComparison(repo, base, head);
    const name = head === WORKTREE ? 'the uncommitted changes' : head;
    console.log(`\n${bold(`${base} ← ${name}`)}: ${plural(p.units, 'model file')} and ${plural(p.others, 'other file')} changed${p.ahead ? `, ${plural(p.ahead, 'commit')}` : ''}${p.mendix.head ? dim(` · Mendix ${p.mendix.base && p.mendix.base !== p.mendix.head ? `${p.mendix.base} → ` : ''}${p.mendix.head}`) : ''}`);
    for (const w of p.warnings) console.log(yellow(`  ${w}`));
    if (!p.units && !p.others) return null;
    const a = (await rl.question(`\nOpen the review? ${dim('[Y]es in the browser, [f]ile, [n]o')} `)).trim().toLowerCase();
    if (a.startsWith('n') || a.startsWith('q')) return null;
    const out = a.startsWith('f') ? (await rl.question(`File name ${dim('[mxreview.html]')} `)).trim() || 'mxreview.html' : null;
    return { base, ...(head === WORKTREE ? { worktree: true } : { head }), ...(out ? { out } : {}) };
  } finally { rl.close(); }
}

// One version: by number from the list, by name, or a commit id; other text filters the list.
async function choose(rl, repo, refs, { question, fallback, worktree }) {
  let filter = '';
  for (;;) {
    const f = filter.toLowerCase();
    const items = [];
    if (worktree && (!f || 'uncommitted changes'.includes(f))) items.push({ name: WORKTREE, line: `${bold('Uncommitted changes')} ${dim(`the files on disk: ${worktree.branch || 'HEAD'} plus ${worktree.uncommitted ? plural(worktree.uncommitted, 'file') + ' not committed' : 'nothing uncommitted now'}`)}` });
    for (const type of ['branch', 'remote', 'tag']) {
      const rs = refs.filter((r) => r.type === type && (!f || `${r.name} ${r.subject} ${r.author}`.toLowerCase().includes(f)));
      for (const r of rs.slice(0, f ? 30 : type === 'tag' ? 5 : 10)) items.push({ name: r.name, line: `${bold(r.name)} ${dim(`${type === 'branch' ? '' : type + ' · '}${ago(r.date)} · ${r.author} · ${r.subject}`)}` });
    }
    console.log(`\n${cyan(question)}`);
    items.forEach((it, i) => console.log(`  ${String(i + 1).padStart(2)}  ${it.name === fallback ? '› ' : '  '}${it.line}`.slice(0, (process.stdout.columns || 120) + 30)));
    if (!items.length) console.log(dim('  nothing matches'));
    const label = fallback === WORKTREE ? 'Uncommitted changes' : fallback;
    const a = (await rl.question(`${dim(`number, name or commit id; other text filters; q quits [${label}]`)} > `)).trim();
    if (a === 'q') return null;
    if (!a) return fallback;
    if (/^\d+$/.test(a) && items[Number(a) - 1]) return items[Number(a) - 1].name;
    if (refs.some((r) => r.name === a)) return a;
    if (await resolveCommit(repo, a).then(() => true, () => false)) return a;
    filter = a;
  }
}
