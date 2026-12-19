#!/usr/bin/env node
// The "after" screenshot for a flag raised from the running app: sign in as a demo user, open the
// same address the tester was on, and photograph it at the tester's screen size, with the
// on-screen boxes of the widgets the fix changed.
//
// Spawned by server.mjs (POST /api/flags/<id>/capture). It reads one JSON job on stdin, so the
// password never appears in a process list:
//   { app, urls:[…], user, pass, width, height, scale, mobile, names:[…], anchor, view, out }
// and prints one JSON line: { ok, url, found:[names], rects:[{name, x,y,w,h (0..1 of the view)}], replayed, note }
// `view` is where the tester was (tabs open, scroll offsets, the flagged widget's box); it is
// replayed so the picture shows the same part of the screen they flagged.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright is not a dependency of the IDE: use whichever copy this machine already has.
function loadPlaywright() {
  // In this order, and nowhere else: PW_DIR, the project's tests/e2e, the project (the server runs
  // this with the project folder as cwd), the IDE's own folder.
  const tries = [process.env.PW_DIR, path.resolve(process.cwd(), 'tests', 'e2e'), process.cwd(), path.dirname(fileURLToPath(import.meta.url))].filter(Boolean);
  for (const dir of tries) {
    try { return createRequire(path.join(dir, 'noop.js'))('playwright'); } catch { /* next */ }
  }
  throw new Error('No picture: Playwright was not found. Set PW_DIR to a folder that has node_modules/playwright (or install it in the project\'s tests/e2e) and start the IDE again.');
}

const job = JSON.parse(fs.readFileSync(0, 'utf8'));
const out = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); };

(async () => {
  const { chromium, devices } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const base = job.mobile ? devices['iPhone 13'] : {};
    const ctx = await browser.newContext({ ...base, viewport: { width: job.width, height: job.height }, deviceScaleFactor: Math.min(3, job.scale || 2) });
    const page = await ctx.newPage();
    // sign in
    await page.goto(job.app + '/login.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('#usernameInput').waitFor({ timeout: 20000 });
    await page.fill('#usernameInput', job.user);
    await page.fill('#passwordInput', job.pass);
    await page.click('#loginButton');
    await page.waitForFunction(() => !/login\.html/.test(location.href) && !!document.querySelector('.mx-page'), null, { timeout: 30000 });

    const present = async (names) => page.evaluate((ns) => ns.filter((n) => [...document.querySelectorAll('.mx-name-' + CSS.escape(n))].some((e) => e.getClientRects().length)), names);
    const settle = async () => {
      await page.waitForSelector('.mx-page', { timeout: 20000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(1200);
    };
    // put the screen where the tester had it: open their tabs, scroll each area as far, then nudge
    // so the flagged widget sits at the same height it did on their screen
    const replay = async () => {
      const v = job.view;
      if (!v) return false;
      for (const t of v.tabs || []) {
        const a = page.locator(`.mx-tabcontainer-tabs > li.mx-name-${t}:not(.active) > a`).first();
        if (await a.count()) { await a.click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(600); }
      }
      await page.evaluate((scroll) => {
        for (const s of scroll || []) {
          if (!s.sel) { window.scrollTo(0, s.top); continue; }
          let e = null; try { e = document.querySelector(s.sel); } catch { /* stale path */ }
          if (e) e.scrollTop = s.top;
        }
      }, v.scroll);
      await page.waitForTimeout(300);
      if (v.rect && job.anchor) {
        await page.evaluate(({ y, n }) => {
          const e = [...document.querySelectorAll('.mx-name-' + CSS.escape(n))].find((x) => x.getClientRects().length);
          if (!e) return;
          const d = e.getBoundingClientRect().top - y;
          if (Math.abs(d) < 4) return;
          let s = e.parentElement;
          while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
          (s || document.scrollingElement).scrollTop += d;
        }, { y: v.rect.y, n: job.anchor });
      }
      await page.waitForTimeout(400);
      return true;
    };
    const want = [...new Set([job.anchor, ...job.names].filter(Boolean))];
    let url = null, found = [], first = null, note = '', trail = null, reachedBy = null;
    for (const u of job.urls) {
      await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await settle();
      if (!first && await page.$('.mx-page')) first = u;
      found = want.length ? await present(want) : [];
      if (!want.length || found.length) { url = u; break; }
      // a tab the tester had open may hold them
      if (job.view?.tabs?.length) { await replay(); found = await present(want); if (found.length) { url = u; break; } }
    }
    // the model says which widgets open the page (job.routes, outermost first): tap them from the
    // first screen. This reaches what has no address, and a page the phone layout will not open by URL
    if (!url && want.length && first) {
      for (const route of job.routes || []) {
        await page.goto(first, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await settle();
        let ok = true;
        for (const n of route) {
          const w = page.locator('.mx-name-' + n).filter({ visible: true }).first();
          if (!(await w.count())) { ok = false; break; }
          await w.click({ timeout: 4000 }).catch(() => { ok = false; });
          if (!ok) break;
          await settle();
        }
        if (!ok) continue;
        found = await present(want);
        if (found.length) { url = page.url(); reachedBy = route; break; }
      }
    }
    // the page may only be reachable by clicking (it takes a match, a session, a row...): feel the way
    // there from the first screen, a couple of taps deep, until the flagged widget shows up
    if (!url && want.length && first) {
      const DANGER = /delete|remove|sign ?out|log ?out|finali[sz]e|reset|archive|clear|discard|revert|submit|publish|end session|unlock/i;
      const sig = (c) => `${c.tag}|${c.text}|${c.n}`;
      const base = async (path) => {
        await page.goto(first, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await settle();
        for (const c of path) {
          const hit = await page.evaluate((c) => {
            const els = [...document.querySelectorAll('a, button, [role=button], [role=tab], .mx-listview-item, .mx-link')].filter((e) => e.getClientRects().length);
            const same = els.filter((e) => e.tagName.toLowerCase() === c.tag && (e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40) === c.text);
            const e = same[c.n]; if (!e) return false; e.setAttribute('data-cap-hit', '1'); return true;
          }, c);
          if (!hit) return false;
          await page.locator('[data-cap-hit="1"]').first().click({ timeout: 4000 }).catch(() => {});
          await page.evaluate(() => document.querySelectorAll('[data-cap-hit]').forEach((e) => e.removeAttribute('data-cap-hit')));
          await settle();
        }
        return true;
      };
      const children = async () => page.evaluate((danger) => {
        const rx = new RegExp(danger, 'i');
        const els = [...document.querySelectorAll('a, button, [role=button], [role=tab], .mx-listview-item, .mx-link')].filter((e) => e.getClientRects().length);
        const seen = new Map(), out = [];
        for (const e of els) {
          const text = (e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
          const tag = e.tagName.toLowerCase();
          if (!text || rx.test(text) || e.closest('#mxfb-host')) continue;
          const k = tag + '|' + text, n = seen.get(k) || 0;
          seen.set(k, n + 1);
          if (n > 1) continue; // two of a kind is plenty
          const nav = e.closest('nav, footer, [class*=tabbar], [class*=navigation], .mx-navbar, .mx-tabcontainer-tabs') ? 0 : e.closest('.mx-listview-item, [class*=card]') ? 1 : 2;
          out.push({ tag, text, n, rank: nav });
        }
        return out.sort((a, b) => a.rank - b.rank).slice(0, 14);
      }, DANGER.source);
      let tries = 0, frontier = [[]];
      const t0 = Date.now();
      search: for (let depth = 0; depth < 3 && frontier.length; depth++) {
        const next = [];
        for (const path of frontier) {
          if (Date.now() - t0 > 110000) break search;
          if (!(await base(path))) continue;
          for (const c of await children()) {
            if (++tries > 40 || Date.now() - t0 > 110000) break search;
            const np = [...path, c];
            if (!(await base(path))) break;
            const hit = await page.evaluate((c) => {
              const els = [...document.querySelectorAll('a, button, [role=button], [role=tab], .mx-listview-item, .mx-link')].filter((e) => e.getClientRects().length);
              const same = els.filter((e) => e.tagName.toLowerCase() === c.tag && (e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40) === c.text);
              const e = same[c.n]; if (!e) return false; e.setAttribute('data-cap-hit', '1'); return true;
            }, c);
            if (!hit) continue;
            await page.locator('[data-cap-hit="1"]').first().click({ timeout: 4000 }).catch(() => {});
            await page.evaluate(() => document.querySelectorAll('[data-cap-hit]').forEach((e) => e.removeAttribute('data-cap-hit')));
            await settle();
            found = await present(want);
            if (found.length) { url = page.url(); trail = np.map((x) => x.text); break search; }
            next.push(np);
          }
        }
        frontier = next;
      }
      if (url) { reachedBy = trail; }
    }
    if (!url) {
      // a picture of where they were beats no picture: the widgets may show only in some states
      if (!first) { out({ ok: false, note: 'No page opened at this address for the demo user.' }); return; }
      if (page.url() !== first) { await page.goto(first, { waitUntil: 'domcontentloaded', timeout: 30000 }); await settle(); }
      url = first; found = [];
      note = 'The changed widgets are not on this screen as it opens (they may show only in some states, or on a page reached by clicking), so nothing is boxed.';
    }
    const replayed = await replay();
    found = want.length ? await present(want) : [];
    const rects = await page.evaluate((ns) => {
      const W = window.innerWidth, H = window.innerHeight, r = [];
      for (const n of ns) for (const e of document.querySelectorAll('.mx-name-' + CSS.escape(n))) {
        const b = e.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        r.push({ name: n, x: b.left / W, y: b.top / H, w: b.width / W, h: b.height / H, below: b.top >= H });
      }
      return r;
    }, found);
    await page.addStyleTag({ content: '#mxfb-host{display:none!important}' }).catch(() => {}); // the ⚑ button is not part of the app
    await page.screenshot({ path: job.out, type: 'jpeg', quality: 72 });
    out({ ok: true, url, found, rects, replayed, note: note || (reachedBy ? `Reached by tapping ${reachedBy.map((t) => '“' + t + '”').join(' then ')}.` : ''), reachedBy });
  } catch (e) {
    out({ ok: false, note: String(e.message || e).split('\n')[0].slice(0, 300) });
  } finally {
    await browser.close();
  }
})();
