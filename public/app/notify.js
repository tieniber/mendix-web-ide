// Toasts and desktop notifications.
import { attention } from '../../shared/flag-state.js';
import { showPanel } from './panels.js';
import { openFlag, anchorLabel, renderFlags } from './flags.js';
import { ui } from './core.js';

// ------------------------------------------------------------ notifications





const notifyOn = () => localStorage.getItem('mxide.notify') === '1' && 'Notification' in window && Notification.permission === 'granted';
async function toggleNotify() {
  if (notifyOn()) localStorage.setItem('mxide.notify', '0');
  else if ('Notification' in window && (await Notification.requestPermission()) === 'granted') localStorage.setItem('mxide.notify', '1');
  else alert('This browser did not allow notifications. The tab title still shows how many flags wait on you.');
  renderFlags();
}

function notify(title, body, flagId = null) {
  toast(`${title}: ${body}`, flagId);
  if (!notifyOn() || !document.hidden) return;
  const n = new Notification(title, { body, tag: flagId || title });
  n.onclick = () => { window.focus(); showPanel('flags'); if (flagId) { openFlag.add(flagId); renderFlags(flagId); } };
}

function toast(text, flagId) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  t.addEventListener('click', () => { showPanel('flags'); if (flagId) { openFlag.add(flagId); ui.flagFilter = 'all'; renderFlags(flagId); } t.remove(); });
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 8000);
}

function notifyFlagChanges(before, after) {
  const was = new Map(before.map((f) => [f.id, f]));
  if (!before.length && flagsSeenOnce === false) { flagsSeenOnce = true; } else {
    for (const f of after) {
      const p = was.get(f.id);
      if (!p || p.status === f.status) continue;
      const last = f.thread.at(-1)?.text || f.note || '';
      if (f.status === 'needs-info') notify('The agent has a question', `${anchorLabel(f.anchor)}: ${last.slice(0, 160)}`, f.id);
      else if (f.status === 'done') notify('Flag done', `${anchorLabel(f.anchor)}: ${(f.resolution?.summary || '').slice(0, 160)}`, f.id);
      else if (f.status === 'in-progress') toast(`Agent started: ${anchorLabel(f.anchor)}`, f.id);
    }
  }
  const waiting = attention(after);
  document.title = (waiting ? `(${waiting}) ` : '') + 'Mendix Web IDE';
}
let flagsSeenOnce = false;

export { notifyOn, toggleNotify, toast, notifyFlagChanges };
