// MxReview on this machine: a small web server for the version picker and for reviews, whose
// documents load as they are opened (no size budget).
//
// Safety: it listens on 127.0.0.1 only, under a random token every address must carry, and it
// answers only requests addressed to that host and port (so a web page cannot reach it through a
// DNS name that points at 127.0.0.1). It reads the repository; "Fetch" updates the
// remote-tracking branches, "Flag this" adds a file to the app's docs/flags/, and nothing else is written.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { openReview, WORKTREE } from './gen/review.mjs';
import { flagFromReview } from './flag.mjs';
import { openHistory } from './gen/history.mjs';
import { staticReview, reviewPage } from './gen/static.mjs';
import { asset, esc, inlineScript, themeHead } from './gen/assets.mjs';
import { repoRoot, repoState, listRefs, listCommits, previewComparison, fetchRemotes, recentRepos, rememberRepo, suggestedRepos } from './pick.mjs';

const KEEP_REVIEWS = 4;

// opts: { repo (or null: the picker asks), reviewOptions (mpr, theme, showResaved, maxMb),
//         port, log, exitWhenClosed, host }
// host: a function that hands a request to the program that started mxreview serve (the Studio Pro
// extension): { open: { title, url } } for a new tab, { edit: { id, name } } for a document's editor.
export async function startServer(opts) {
  const log = opts.log || (() => {});
  const token = crypto.randomBytes(16).toString('hex');
  const prefix = `/t/${token}/`;
  const state = { repo: opts.repo || null, reviews: new Map(), histories: new Map(), lastPing: 0, pinged: false };
  if (state.repo) rememberRepo(state.repo);

  const server = http.createServer((req, res) => handle(req, res).catch((e) => send(res, 500, e.message, 'text/plain')));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(opts.port || 0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  // A review: opened once (the working tree: again on Refresh), kept while it may be looked at. With
  // background, answered at once: its page shows how far the reading has come (and any error).
  async function addReview(spec, { background = false } = {}) {
    const id = crypto.randomBytes(6).toString('hex');
    const entry = { id, spec, r: null, progress: { step: 'start' }, error: null };
    state.reviews.set(id, entry);
    entry.pending = openReview({ ...opts.reviewOptions, ...spec, log, progress: (p) => { entry.progress = p; } }).then(
      (r) => { if (state.reviews.get(id) === entry) entry.r = r; else r.close(); return r; },
      (e) => { entry.error = e.message; throw e; });
    if (background) entry.pending.catch(() => { /* shown on its page */ });
    else await entry.pending.catch((e) => { state.reviews.delete(id); throw e; });
    while (state.reviews.size > KEEP_REVIEWS) { const [k, v] = state.reviews.entries().next().value; v.r?.close(); state.reviews.delete(k); }
    return entry;
  }

  async function handle(req, res) {
    if (!hosts.has(req.headers.host || '')) return send(res, 421, 'wrong host', 'text/plain');
    const u = new URL(req.url, origin);
    if (u.pathname === '/favicon.ico') return send(res, 204, '');
    if (!u.pathname.startsWith(prefix)) return send(res, 403, 'MxReview: this address is not valid any more. Use the link the mxreview command printed.', 'text/plain');
    const post = req.method === 'POST';
    if (post && req.headers.origin && req.headers.origin !== origin && req.headers.origin !== `http://localhost:${port}`) return send(res, 403, 'cross-origin', 'text/plain');
    const route = u.pathname.slice(prefix.length);
    const q = (k) => u.searchParams.get(k);

    if (route === 'ping' && post) { state.lastPing = Date.now(); state.pinged = true; return send(res, 204, ''); }
    // ---- asked by a program (the Studio Pro extension, through mxreview serve): open a review or a
    // document's history, and answer its address
    if (route.startsWith('open/') && post) {
      const body = await readJson(req);
      try {
        if (route === 'open/history') return json(res, { url: await openHistoryUrl({ doc: body.doc, head: body.at || undefined, max: Number(body.max) || undefined }, { background: body.background === true }) });
        if (route === 'open/review') {
          const worktree = body.head === undefined || body.head === WORKTREE;
          return json(res, { url: await openReviewUrl({ base: body.base || 'HEAD', ...(worktree ? { worktree: true } : { head: body.head }), baseRef: body.base || 'HEAD', headRef: worktree ? undefined : body.head }, { background: body.background === true }) });
        }
        // the picker, on the app mxreview serve was started for
        if (route === 'open/picker') { if (!state.repo) throw new Error('no app chosen yet'); return json(res, { url: origin + prefix }); }
      } catch (e) { return json(res, { error: e.message }, 400); }
      return send(res, 404, 'not found', 'text/plain');
    }
    // ---- asked by a page, when a program (the Studio Pro extension) shows it: open something in a tab
    // of that program, or a document in its editor
    if (route === 'host' && post) {
      if (!opts.host) return json(res, { error: 'not opened from Studio Pro' }, 404);
      try { opts.host(await hostMessage(await readJson(req))); return json(res, { ok: true }); } catch (e) { return json(res, { error: e.message }, 400); }
    }
    if (route === '') return send(res, 200, await pickerPage(opts.host ? { host: 'host' } : {}), 'text/html');

    // ---- the picker
    if (route.startsWith('pick/')) {
      const what = route.slice(5);
      if (what === 'repo' && post) {
        const body = await readJson(req);
        const root = await repoRoot(path.resolve(String(body.path || '').replace(/^~(?=$|[\\/])/, process.env.HOME || process.env.USERPROFILE || '~')));
        if (!root) return json(res, { error: `${body.path} is not in a git repository` }, 400);
        state.repo = root;
        rememberRepo(root);
        return json(res, await repoState(root));
      }
      if (what === 'state') {
        const apps = { recent: recentRepos(), suggested: suggestedRepos() };
        return json(res, state.repo ? { ...(await repoState(state.repo)), apps } : { repo: null, apps });
      }
      if (!state.repo) return json(res, { error: 'no app chosen yet' }, 400);
      if (what === 'refs') return json(res, await listRefs(state.repo));
      if (what === 'commits') return json(res, await listCommits(state.repo, q('ref') || 'HEAD', { max: Number(q('max')) || 50, skip: Number(q('skip')) || 0 }));
      if (what === 'preview') {
        try { return json(res, await previewComparison(state.repo, q('base'), q('head'))); } catch (e) { return json(res, { error: e.message }, 400); }
      }
      if (what === 'fetch' && post) {
        try { await fetchRemotes(state.repo); return json(res, { ok: true }); } catch (e) { return json(res, { error: e.message.replace(/^git [^:]*: /, '') }, 400); }
      }
      if (what === 'compare' && post) {
        const body = await readJson(req);
        const spec = { repo: state.repo, base: body.base, ...(body.head === WORKTREE ? { worktree: true } : { head: body.head }), baseRef: body.base, headRef: body.head === WORKTREE ? undefined : body.head };
        try { const e = await addReview(spec); return json(res, { url: `r/${e.id}/` }); } catch (e) { return json(res, { error: e.message }, 400); }
      }
      return send(res, 404, 'not found', 'text/plain');
    }

    // ---- a review
    const m = /^r\/([0-9a-f]+)\/(.*)$/.exec(route);
    if (m) {
      const entry = state.reviews.get(m[1]);
      if (!entry) return send(res, 404, 'This review is closed: pick the versions again.', 'text/plain');
      const rest = m[2];
      if (rest === '') {
        const server = { back: '../../', host: opts.host ? '../../host' : null, id: entry.id, save: 'save', flag: 'flag', ping: '../../ping', refresh: entry.spec.worktree ? 'refresh' : null, progress: entry.r ? null : 'api/progress' };
        const title = entry.r?.review.title || (entry.spec.worktree ? 'Uncommitted changes' : 'Review');
        return send(res, 200, await reviewPage(title, `<script type="application/json" id="mxr-server">${inlineScript(JSON.stringify(server))}</script>`), 'text/html');
      }
      // how far the reading of a review opened in the background has come
      if (rest === 'api/progress') return json(res, entry.r ? { ready: true } : entry.error ? { error: entry.error } : { ...entry.progress });
      if (!entry.r) { try { await entry.pending; } catch (e) { return send(res, 400, e.message, 'text/plain'); } }
      if (rest.startsWith('api/')) {
        const v = await entry.r.answer('/' + rest + u.search);
        return v === undefined ? send(res, 404, 'not in this review', 'text/plain') : json(res, v);
      }
      if (rest === 'flag' && post) {
        try { return json(res, { id: flagFromReview(entry.r, await readJson(req, 5e5)).id }); } catch (e) { return json(res, { error: e.message }, e.status || 500); }
      }
      if (rest === 'save') {
        const { html } = await staticReview(entry.r, { maxMb: opts.reviewOptions?.maxMb || 50, log });
        const name = `mxreview-${entry.r.review.repo}-${entry.r.review.short}.html`.replace(/[^\w.-]+/g, '_');
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
        return send(res, 200, html, 'text/html');
      }
      if (rest === 'refresh' && post) {
        const fresh = await openReview({ ...opts.reviewOptions, ...entry.spec, log }).catch((e) => e);
        if (fresh instanceof Error) return send(res, 400, fresh.message, 'text/plain');
        entry.r.close();
        entry.r = fresh;
        return send(res, 204, '');
      }
    }
    // ---- a document's history
    const h = /^h\/([0-9a-f]+)\/(.*)$/.exec(route);
    if (h) {
      const entry = state.histories.get(h[1]);
      if (!entry) return send(res, 404, 'This history is closed: run mxreview history again.', 'text/plain');
      if (h[2] === '') {
        const server = { ping: '../../ping', host: opts.host ? '../../host' : null, id: entry.id, progress: entry.h ? null : 'api/progress' };
        return send(res, 200, await reviewPage(`${entry.h?.history.doc.qn || entry.doc} · history`, `<script type="application/json" id="mxr-server">${inlineScript(JSON.stringify(server))}</script>`, { script: 'dist/history.js', loading: 'Loading the history…' }), 'text/html');
      }
      // how far the reading of a history opened in the background has come
      if (h[2] === 'api/progress') return json(res, entry.h ? { ready: true } : entry.error ? { error: entry.error } : { ...entry.progress });
      if (h[2].startsWith('api/')) {
        if (!entry.h) { try { await entry.pending; } catch (e) { return send(res, 400, e.message, 'text/plain'); } }
        const v = await entry.h.answer('/' + h[2] + u.search);
        return v === undefined ? send(res, 404, 'not in this history', 'text/plain') : json(res, v);
      }
    }
    return send(res, 404, 'not found', 'text/plain');
  }

  // Stops by itself once no page has been open for a minute (a double-clicked MxReview leaves no
  // window to close otherwise).
  if (opts.exitWhenClosed) {
    const t = setInterval(() => {
      if (state.pinged && Date.now() - state.lastPing > 60000) { log('the last MxReview page was closed: stopping'); close(); }
    }, 5000);
    t.unref();
  }
  function close() {
    for (const e of state.reviews.values()) e.r?.close();
    for (const e of state.histories.values()) e.h?.close();
    server.close();
    server.closeAllConnections?.();
    opts.onClose?.();
  }

  // A page's request to the program showing it, as that program is told it. The addresses are made
  // here, so a page can only open this server's own pages; a document to edit goes by its unit id.
  async function hostMessage(b) {
    const theme = b.theme === 'dark' || b.theme === 'light' ? `?theme=${b.theme}` : '';
    const title = (t) => String(t || 'MxReview').slice(0, 100);
    const review = (id) => { const e = state.reviews.get(String(id)); if (!e) throw new Error('This review is closed: open it again.'); return e; };
    if (b.open === 'doc') return { open: { title: title(b.title), url: `${origin}${prefix}r/${review(b.review).id}/${theme}#doc=${encodeURIComponent(String(b.path))}` } };
    if (b.open === 'review') return { open: { title: title(b.title), url: `${origin}${prefix}r/${review(b.review).id}/${theme}` } };
    if (b.open === 'history') return { open: { title: `History: ${title(b.title)}`, url: (await openHistoryUrl({ doc: String(b.doc) }, { background: true })) + theme } };
    if (b.open === 'picker') return { open: { title: 'Compare commits', url: origin + prefix + theme } };
    if (b.edit) {
      // its unit id: the name of its .mxunit file, or looked up by qualified name in what this page read
      const file = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.mxunit$/i.exec(String(b.edit.path || ''));
      let id = file?.[1], name = b.edit.qn || b.edit.name;
      if (!id && b.edit.qn) {
        const models = b.edit.review ? Object.values(review(b.edit.review).r?.models || {}) : await Promise.all([...(state.histories.get(String(b.edit.history))?.h?.models?.values() || [])]);
        for (const m of models) { for (const u of m?.units?.values() || []) if (u.qn === b.edit.qn) { id = u.id; break; } if (id) break; }
        if (!id) throw new Error(`${b.edit.qn} is not a document of this app`);
      }
      if (!id) throw new Error('name the document');
      return { edit: { id, name: title(name) } };
    }
    throw new Error('nothing to open');
  }

  // a review (spec: openReview's options): its address; with background, at once (as for a history)
  async function openReviewUrl(spec, { background = false } = {}) {
    if (!state.repo) throw new Error('no app chosen yet');
    const e = await addReview({ repo: state.repo, ...spec }, { background });
    return `${origin}${prefix}r/${e.id}/`;
  }
  // a document's history (spec: openHistory's options): its address, once it is read; with
  // background, at once, its page showing how far the reading has come (and any error)
  async function openHistoryUrl(spec, { background = false } = {}) {
    if (!state.repo) throw new Error('no app chosen yet');
    if (!spec.doc) throw new Error('name the document');
    const id = crypto.randomBytes(6).toString('hex');
    const entry = { id, doc: spec.doc, h: null, progress: { step: 'start' }, error: null };
    state.histories.set(id, entry);
    entry.pending = openHistory({ ...opts.reviewOptions, repo: state.repo, ...spec, log, progress: (p) => { entry.progress = p; } }).then(
      (h) => { if (state.histories.get(id) === entry) entry.h = h; else h.close(); return h; },
      (e) => { entry.error = e.message; throw e; });
    if (background) entry.pending.catch(() => { /* shown on its page */ });
    else await entry.pending.catch((e) => { state.histories.delete(id); throw e; });
    while (state.histories.size > KEEP_REVIEWS) { const [k, v] = state.histories.entries().next().value; v.h?.close(); state.histories.delete(k); }
    return `${origin}${prefix}h/${id}/`;
  }

  return { url: origin + prefix, port, token, close, open: openReviewUrl, openHistory: openHistoryUrl };
}

async function pickerPage(server = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MxReview · pick two versions</title>
<style>${await asset('src/ui/picker.css')}
${await asset('src/ui/dark.css')}</style>
${await themeHead()}
</head>
<body>
<div id="app"><div class="loading">Loading…</div></div>
<script type="application/json" id="mxr-server">${inlineScript(JSON.stringify(server))}</script>
<script type="module">${inlineScript(await asset('dist/picker.js'))}</script>
</body>
</html>
`;
}

function send(res, code, body, type) {
  res.writeHead(code, { ...(type ? { 'Content-Type': `${type}; charset=utf-8` } : {}), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
  res.end(body);
}
const json = (res, v, code = 200) => send(res, code, JSON.stringify(v), 'application/json');
function readJson(req, max = 1e5) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { s += d; if (s.length > max) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

export { esc };
