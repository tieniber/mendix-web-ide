// A page opened in the background (the Studio Pro extension: a history, a review of the uncommitted
// changes): it opens at once and shows how far the server has come reading it, until it is read (or
// the error that stopped it). url: the server's progress answer, { step, done, total } | { ready } |
// { error }. steps: what each step is called, and the span of the bar it takes ([from, to] in %).
import { esc } from '../../../shared/util.js';

export async function showProgress($app, url, { title, what, steps }) {
  $app.innerHTML = `<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="pg-l">${esc(title)}</div><div class="pg-bar"><i></i></div><div class="pg-s small muted"></div></div>`;
  const bar = $app.querySelector('.progress'), fill = bar.querySelector('i'), say = bar.querySelector('.pg-s');
  // a step with no count (listing the files: seconds in a big working tree) creeps on toward its end
  let pct = 0;
  for (;;) {
    let p;
    try { p = await (await fetch(url, { cache: 'no-store' })).json(); } catch { p = { error: 'MxReview is no longer running: start it again' }; }
    if (p.ready) return;
    if (p.error) {
      $app.innerHTML = `<div class="empty">MxReview could not read ${esc(what)}: ${esc(p.error)}</div>`;
      throw new Error(p.error);
    }
    const step = p.step === 'model' && !p.total ? 'listing' : p.step;
    const [label, [a, b]] = steps[step] || ['Working', [0, 3]];
    const want = p.total ? a + (b - a) * Math.min(1, (p.done || 0) / p.total) : Math.max(a, pct + (b - pct) * 0.08);
    pct = Math.max(pct, Math.min(b, want));
    fill.style.width = pct.toFixed(1) + '%';
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    say.textContent = label + (p.total ? ` · ${p.done || 0} of ${p.total}` : '') + '…';
    await new Promise((r) => setTimeout(r, 250));
  }
}
