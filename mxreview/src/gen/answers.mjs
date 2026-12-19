// The answers the review UI's views ask for, by /api/... URL, for any version of the app: a
// document's model at a commit (or the working tree), a layout or snippet by name at a commit, an
// other file's text, the app's theme for previews. A review (two
// versions, src/gen/review.mjs) and a document's history (many, src/gen/history.mjs) both answer
// with these; each adds its own (the review itself, the list of versions).
import path from 'node:path';
import { decodeUnit } from '../../../bson.mjs';
import { compileTheme, designProperties } from './theme.mjs';

const TEXT_LIMIT = 1e6;

// ctx:
//   sideOf(rev)    the side (src/gen/source.mjs) a version is read from, or nothing: not in this view
//   modelOf(rev)   its model (src/gen/model.mjs), or a promise of it
//   current        the side page previews take the theme from (the newest version shown)
//   mprPath        the app's .mpr in the repository
//   theme          false: previews without the app's theme
//   onTheme(info)  told how compiling the theme went
//   docAt(rev, p)  optional: a document's model, when the caller already keeps them
//   extra(path, q) optional: the caller's own answers (undefined: not one of them)
export function makeAnswers(ctx) {
  const log = ctx.log || (() => {});
  const appDir = path.posix.dirname(ctx.mprPath);
  const decoded = new Map();
  const docAt = ctx.docAt || (async (rev, p) => {
    const key = `${rev}:${p}`;
    if (!decoded.has(key)) decoded.set(key, ctx.sideOf(rev).read(p).then((b) => (b ? decodeUnit(b) : null)));
    return decoded.get(key);
  });

  const compute = async (url) => {
    const u = new URL(url, 'http://x');
    const q = (k) => u.searchParams.get(k);
    const own = ctx.extra ? await ctx.extra(u.pathname, q) : undefined;
    if (own !== undefined) return own;
    switch (u.pathname) {
      case '/api/unitat': {
        if (!ctx.sideOf(q('side'))) return undefined;
        return { doc: await docAt(q('side'), q('path')) };
      }
      case '/api/unit': {
        const rev = q('rev') || ctx.current.id;
        if (!ctx.sideOf(rev)) return undefined;
        const m = await ctx.modelOf(rev);
        const unit = m.find(q('kind'), q('qn'));
        if (!unit) return { $error: `${q('qn')} is not in the model` };
        return { id: unit.id, rev, doc: await m.doc(unit) };
      }
      case '/api/fileat': {
        const side = ctx.sideOf(q('side'));
        if (!side) return undefined;
        const buf = await side.read(q('path')).catch(() => null);
        if (!buf) return { text: null };
        if (buf.length > TEXT_LIMIT || buf.subarray(0, 8000).includes(0)) return { binary: true, size: buf.length };
        // line endings as git stores them: a Windows checkout's CRLF is not a change on every line
        return { text: buf.toString('utf8').replace(/\r\n/g, '\n') };
      }
      case '/api/preview-assets': {
        let cssText = '';
        if (ctx.theme !== false) {
          const t1 = Date.now();
          const res = await compileTheme(ctx.current, appDir).catch((e) => ({ css: '', error: e.message }));
          cssText = res.css;
          log(res.error ? `theme not compiled: ${res.error}` : `theme compiled (${Math.round(cssText.length / 1024)} KB) in ${Date.now() - t1} ms${res.warnings ? `, ${res.warnings}` : ''}`);
          ctx.onTheme?.(res.error ? { error: res.error } : { ok: true, skipped: res.skipped || [] });
        }
        return { props: await designProperties(ctx.current, appDir), images: {}, cssText };
      }
      default: return undefined;
    }
  };
  const answers = new Map();
  return {
    answer(url) {
      if (!answers.has(url)) answers.set(url, compute(url).catch((e) => ({ $error: e.message })));
      return answers.get(url);
    },
  };
}
