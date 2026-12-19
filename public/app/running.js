// Links to the running app, and pairing a phone.
import { esc } from '../../shared/html.js';
import { api, ui, store, info } from './core.js';

// ------------------------------------------------------------ the running app
//
// Open a page in the app (a page with a URL opens at /p/<url>; one without opens the app's home,
// since Mendix pages without a URL can only be reached by navigating), and flag from the app with
// a bookmarklet that loads /inapp.js from this IDE into the app's page.

const appBase = () => (store.get('appBase') || ui.defaultAppBase).replace(/\/+$/, '');

async function openInApp(d) {
  let doc = d.finalDoc || d.unit?.doc;
  if (!doc) { try { doc = (await api(`/api/unit?kind=page&qn=${encodeURIComponent(d.node.qualifiedName)}`)).doc; } catch { /* below */ } }
  const url = doc?.Url || '';
  if (!url) {
    if (!confirm(`${d.node.qualifiedName} has no URL, so the app cannot open it directly: it is reached by navigating (a button, a menu item, a microflow).\n\nOpen the app's home page instead?`)) return;
    return window.open(appBase() + '/', 'mxapp');
  }
  if (/\{/.test(url)) alert(`This page's URL takes parameters (${url}); the app will need them filled in.`);
  window.open(`${appBase()}/p/${url.replace(/^\/+/, '')}`, 'mxapp');
}

function openAppDialog() {
  const dlg = document.createElement('dialog');
  dlg.className = 'appdlg';
  const bm = `javascript:(()=>{const s=document.createElement('script');s.src='${location.origin}/inapp.js?${info.feedbackToken ? `t=${info.feedbackToken}&` : ''}'+Date.now();document.body.appendChild(s)})()`;
  dlg.innerHTML = `<form method="dialog">
    <h3>Running app</h3>
    <label>App address <input name="base" value="${esc(appBase())}" size="34"></label>
    <div class="muted">Where pages open from ↗ In app. Kept in this browser.</div>
    <p><button type="button" data-a="open">Open the app</button></p>
    <h4>Flag from the app</h4>
    <p>Drag this to your bookmarks bar: <a class="bmk" href="${esc(bm)}">⚑ Flag in ${esc(ui.appName)}</a></p>
    <div class="muted">In the app (in a browser on this machine), click the bookmark, then click a button, a field, a list: anything named on the page. A short form sends the note here as a flag on that widget, on the page or snippet that defines it. Esc cancels.</div>
    <div class="muted">The IDE answers only on this machine (127.0.0.1), so this works in the app opened here, at localhost or at its LAN address; not from a phone.</div>
    <p class="r"><button value="ok" class="primary">Done</button></p></form>`;
  document.body.appendChild(dlg);
  const inp = dlg.querySelector('[name=base]');
  const save = () => { const v = inp.value.trim(); if (/^https?:\/\//.test(v)) store.set('appBase', v); };
  inp.addEventListener('change', save);
  dlg.querySelector('[data-a=open]').addEventListener('click', () => { save(); window.open(appBase() + '/', 'mxapp'); });
  dlg.querySelector('.bmk').addEventListener('click', (e) => { e.preventDefault(); alert('Drag it to the bookmarks bar, then click it while the app is open.'); });
  dlg.addEventListener('close', () => { save(); dlg.remove(); });
  dlg.showModal();
}

async function openPhoneDialog() {
  let r;
  try { r = await api('/api/m/code', {}); } catch (e) { return alert(e.message); }
  const dlg = document.createElement('dialog');
  dlg.className = 'appdlg';
  const phones = r.phones.length ? r.phones.map((p) => `<li>${esc(p.name)} · paired ${esc(p.created.slice(0, 10))} · last seen ${esc((p.lastSeen || '').replace('T', ' ').slice(0, 16))}</li>`).join('') : '<li class="muted">none</li>';
  dlg.innerHTML = `<form method="dialog">
    <h3>Use the IDE from a phone</h3>
    ${(() => {
      const pub = r.urls.filter((u) => u.startsWith('https:')), lan = r.urls.filter((u) => !u.startsWith('https:'));
      const list = (us) => us.map((u) => `<p><code style="font-size:15px">${esc(u)}</code></p>`).join('');
      return (pub.length ? `<p>From anywhere (ngrok tunnel):</p>${list(pub)}` : '')
        + (r.lan ? `<p>On the same Wi-Fi:</p>${list(lan) || '<p class="muted">This machine has no network address right now.</p>'}`
          : pub.length ? '' : `<p>The IDE answers only on this machine. Restart it with <code>--lan</code> to reach it from a phone on the same Wi-Fi:</p><p><code>npx github:tieniber/mendix-web-ide . --lan</code></p>`);
    })()}
    <p>Then type this pairing code:</p>
    <p style="font:600 34px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.25em">${esc(r.code)}</p>
    <div class="muted">It works once, until ${esc(new Date(r.expiresAt).toLocaleTimeString())}. A paired phone can read the model, raise and answer flags, review changes and send flags to the agent; it cannot hand out pairing codes, sign phones out or delete a flag.</div>
    <h4>Paired phones</h4><ul>${phones}</ul>
    <p class="r">${r.phones.length ? '<button type="button" data-a="out">Sign all phones out</button> ' : ''}<button value="ok" class="primary">Done</button></p></form>`;
  document.body.appendChild(dlg);
  dlg.querySelector('[data-a=out]')?.addEventListener('click', async () => { if (!confirm('Sign every paired phone out? Each will need a new code.')) return; await api('/api/m/signout-all', {}); dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

export { openInApp, openAppDialog, openPhoneDialog };
