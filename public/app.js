// The desktop page. Each part of it is a module in app/; this file starts them.
import './app/core.js';
import './app/explorer.js';
import './app/documents.js';
import './app/panels.js';
import './app/flags.js';
import './app/compare.js';
import './app/links.js';
import './app/problems.js';
import './app/daydiff.js';
import './app/running.js';
import './app/notify.js';
import './app/workspace.js';
import { esc } from '../shared/html.js';
import { $, ui, info } from './app/core.js';
import { loadTree } from './app/explorer.js';
import { loadTypes } from './app/panels.js';
import { pollFlags } from './app/flags.js';
import { loadProblems, loadRuntimeErrors } from './app/problems.js';
import { watchModel, restoreWorkspace } from './app/workspace.js';

// ------------------------------------------------------------ boot

(async () => {
  if (!info.project) { $('#tree').innerHTML = '<p class="muted" style="padding:0 12px">The IDE\'s server does not answer. Start it again and reload.</p>'; return; }
  $('#project').textContent = info.project;
  ui.projectName = info.project;
  ui.appName = info.name || info.project;
  if (info.appUrl) ui.defaultAppBase = info.appUrl.replace('127.0.0.1', 'localhost');
  loadTypes();
  pollFlags();
  loadProblems();
  setInterval(() => { pollFlags(); watchModel(); }, 4000);
  setInterval(() => loadRuntimeErrors(), 6000);
  watchModel();
  // a tab coming back to the front catches up at once
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { pollFlags(); watchModel(); } });
  try { await loadTree(); } catch (e) { $('#tree').innerHTML = `<p class="muted" style="padding:0 12px">${esc(e.message)}</p>`; return; }
  ui.booted = true;
  restoreWorkspace();
})();

// ------------------------------------------------------------ stale page
// The IDE's code changes while a tab stays open; unlike the phone (which reloads itself when idle),
// this page can hold unsaved edits, so it says so and lets you reload.
{
  let first = null;
  const check = async () => {
    try {
      const { ui } = await (await fetch('/api/m/me')).json();
      if (!ui) return;
      if (first === null) { first = ui; return; }
      if (ui !== first && !document.getElementById('stale-bar')) {
        const bar = Object.assign(document.createElement('div'), { id: 'stale-bar' });
        bar.innerHTML = 'The IDE has been updated since this page opened. <button>Reload</button> <button data-x>Later</button>';
        bar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;background:#111827;color:#fff;padding:8px 12px;border-radius:8px;font:13px system-ui;display:flex;gap:8px;align-items:center;box-shadow:0 6px 20px rgba(0,0,0,.25)';
        bar.querySelector('button').addEventListener('click', () => location.reload());
        bar.querySelector('[data-x]').addEventListener('click', () => { bar.remove(); first = ui; });
        document.body.appendChild(bar);
      }
    } catch { /* server restarting */ }
  };
  check();
  setInterval(() => { if (!document.hidden) check(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}
