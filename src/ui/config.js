// Overviews of the app's configuration documents, before and after: project security (which module
// roles each user role includes, as a grid), module security (its roles), navigation (each
// profile's menu as a tree, its home pages) and project settings (one table per settings tab).
// Each returns { el, counts } in the shape the other pictures (visual.js) do, with the same
// Before / Changes / After switch; Changes shows only what changed. Passwords are never shown.
import { shell, countLine, tapper } from './visual.js';
import { textOf } from './diagrams.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const OPC = { '+': 'c-add', '~': 'c-chg', '-': 'c-del' };
const OPWORD = { '+': 'added', '~': 'changed', '-': 'removed' };
const list = (x) => (Array.isArray(x) ? x.filter((y) => y && typeof y === 'object') : []);
const opOf = (b, a) => (b === undefined ? (a === undefined ? '' : '+') : a === undefined ? '-' : b === a ? '' : '~');
const SECRET = /password|secret|token/i;

// "EnableNewStringBehavior" → "Enable new string behavior"
const words = (k) => {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(k)) return String(k);
  const s = String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase();
  return s.replace(/\b(url|oql|ui|jvm|http|id|ssl|jar|pwa|mcp|ai|oidc|sso)\b/g, (w) => w.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
};
const VALUE_WORDS = { CheckNothing: 'Off', CheckFormsAndMicroflows: 'Prototype / demo', CheckEverything: 'Production' };
const show = (v, secret) => {
  if (v === undefined) return '';
  if (typeof v === 'string' && VALUE_WORDS[v]) return VALUE_WORDS[v];
  if (secret) return v === '' || v == null ? '(empty)' : '••••••';
  if (v === null || v === '') return '(empty)';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
};
const emptyNote = (what) => `<div class="cf-none">${esc(what)}</div>`;

// ---------------------------------------------------------------- a settings object as rows

// The name a list item is known by, so the same item matches before and after.
const itemKey = (o, i) => o.Name ?? o.UserName ?? o.Code ?? o.LanguageCode ?? o.ConstantId ?? o.Constant ?? o.Key ?? o.Path ?? (o.$ID ? `#${i + 1}` : `#${i + 1}`);

// Every leaf of a document part as [label path, value]: lists by their items' names, texts by their
// default translation, internal fields left out.
function flat(o, pre = '', out = new Map(), skip = new Set(), items = new Set()) {
  if (o === null || typeof o !== 'object') { if (pre) out.set(pre, o); return out; }
  if (o.$Type === 'Texts$Text') { out.set(pre, textOf(o)); return out; }
  const join = (a, b) => (a ? `${a} › ${b}` : b);
  if (Array.isArray(o)) {
    if (!o.length) return out;
    if (o.every((x) => x === null || typeof x !== 'object')) { out.set(pre, o.join(', ')); return out; }
    list(o).forEach((x, i) => { const at = join(pre, String(itemKey(x, i))); items.add(at); flat(x, at, out, skip, items); });
    return out;
  }
  for (const [k, v] of Object.entries(o)) {
    if (k === '$ID' || k === '$Type' || skip.has(k)) continue;
    if (Array.isArray(v) && !v.length) continue;
    flat(v, join(pre, words(k)), out, skip, items);
  }
  return out;
}

// Rows for two flattened parts: { label, b, a, op, secret }, in the after's order with removed
// rows where they were.
function rowsOf(bm, am) {
  const keys = [...am.keys()];
  [...bm.keys()].forEach((k, i, all) => {
    if (am.has(k)) return;
    const prev = all.slice(0, i).reverse().find((p) => keys.includes(p));
    keys.splice(prev ? keys.indexOf(prev) + 1 : 0, 0, k);
  });
  return keys.map((k) => ({ label: k, b: bm.get(k), a: am.get(k), op: bm && am ? opOf(bm.get(k), am.get(k)) : '', secret: SECRET.test(k.split(' › ').pop()) }));
}

// ---------------------------------------------------------------- building blocks

// A view made of sections. Each section: { title, op (the whole section added or removed), html(mode, ctx), changed }
function build(B, A, onTap, sections, noun) {
  const counts = { '+': 0, '~': 0, '-': 0 };
  const info = new Map();
  let seq = 0;
  // tap targets: a changed thing's details for the sheet
  const tap = (x) => { const id = 'c' + (++seq); info.set(id, x); return `data-vid="${id}"`; };
  const count = (op) => { if (B && A && op) counts[op]++; };
  const secs = sections({ tap, count });
  const draw = (mode) => {
    const el = document.createElement('div');
    el.className = 'cf';
    const parts = secs.map((s) => {
      if (mode === 'changes' && !s.changed && !s.op) return '';
      if ((mode === 'before' && s.op === '+') || (mode === 'after' && s.op === '-')) return '';
      const body = s.html(mode);
      if (!body) return '';
      const tag = s.op && mode === 'changes' ? ` <span class="cf-tag ${OPC[s.op]}">${OPWORD[s.op]}</span>` : '';
      return `<section class="cf-sec${s.op && mode === 'changes' ? ' ' + OPC[s.op] : ''}"><h4>${esc(s.title)}${tag}</h4>${body}</section>`;
    }).join('');
    el.innerHTML = parts || emptyNote(mode === 'changes' ? 'Nothing that this overview shows changed: the Text tab has the full difference.' : `No ${noun.toLowerCase()}.`);
    return { el };
  };
  const total = counts['+'] + counts['~'] + counts['-'];
  const root = shell({
    modes: [B && 'before', B && A && 'changes', A && 'after'].filter(Boolean), initial: B && A ? 'changes' : A ? 'after' : 'before', zoomable: false,
    counts: B && A ? (total ? countLine(counts) : '<span class="faint">Nothing this overview shows changed: the Text tab has the full difference.</span>') : `<span class="${A ? 'k-add' : 'k-del'}">${A ? 'New' : 'Deleted'} ${esc(noun.toLowerCase())}</span>`,
    draw,
  });
  tapper(root, (id) => info.get(id) || null, onTap);
  return { el: root, counts };
}

// A table of settings: in Changes the changed rows with before and after, else every row of that
// side, the changed ones marked.
function propSection(title, bObj, aObj, { tap, count }, skip = new Set(), op = '') {
  const items = new Set();
  let rows = rowsOf(bObj ? flat(bObj, '', new Map(), skip, items) : new Map(), aObj ? flat(aObj, '', new Map(), skip, items) : new Map());
  const both = !!(bObj && aObj);
  // a list item added or removed whole (a demo user, a configuration): one row, its fields in it
  if (both) for (const at of [...items].sort((x, y) => x.length - y.length)) {
    const mine = rows.filter((r) => r.label === at || r.label.startsWith(at + ' › '));
    if (mine.length < 2 || !['+', '-'].includes(mine[0].op) || mine.some((r) => r.op !== mine[0].op)) continue;
    const side = mine[0].op === '+' ? 'a' : 'b';
    const sum = mine.map((r) => `${r.label === at ? '' : r.label.slice(at.length + 3) + ': '}${show(r[side], r.secret)}`).join(' · ');
    const one = { label: at, b: side === 'b' ? sum : undefined, a: side === 'a' ? sum : undefined, op: mine[0].op, secret: false };
    rows = rows.flatMap((r) => (r === mine[0] ? [one] : mine.includes(r) ? [] : [r]));
  }
  for (const r of rows) { if (!both) r.op = ''; count(r.op); r.tap = r.op ? tap({ title: r.label.split(' › ').pop(), kind: title, op: r.op, rows: [[r.label, r.b === undefined ? undefined : show(r.b, r.secret), r.a === undefined ? undefined : show(r.a, r.secret)]] }) : ''; }
  return {
    title, op, changed: rows.some((r) => r.op),
    html(mode) {
      const ofSide = mode === 'before' ? rows.filter((r) => r.b !== undefined) : mode === 'after' ? rows.filter((r) => r.a !== undefined) : rows.filter((r) => r.op || op);
      if (!ofSide.length) return '';
      if (mode === 'changes' && both) {
        return `<table class="cf-t cf-t3"><tr><th></th><th>Before</th><th>After</th></tr>${ofSide.map((r) => `<tr class="${OPC[r.op] || ''}" ${r.tap}><td>${esc(r.label)}</td><td class="b">${r.b === undefined ? '<span class="faint">—</span>' : esc(show(r.b, r.secret))}</td><td class="a">${r.a === undefined ? '<span class="faint">—</span>' : esc(r.secret && r.op === '~' ? 'changed' : show(r.a, r.secret))}</td></tr>`).join('')}</table>`;
      }
      return `<table class="cf-t">${ofSide.map((r) => {
        const o = mode === 'before' ? (r.op === '-' || r.op === '~' ? r.op : '') : mode === 'after' ? (r.op === '+' || r.op === '~' ? r.op : '') : r.op;
        const v = mode === 'before' ? r.b : r.a ?? r.b;
        return `<tr class="${OPC[o] || ''}" ${o ? r.tap : ''}><td>${esc(r.label)}</td><td>${esc(show(v, r.secret))}</td></tr>`;
      }).join('')}</table>`;
    },
  };
}

// Items of a list matched by their internal id (so a rename is a change, not a remove and an add),
// in the after's order with removed items where they were: [{ b, a, op }]
function matchItems(bl, al, key = (x) => x.$ID) {
  const bm = new Map(bl.map((x) => [key(x), x])), am = new Map(al.map((x) => [key(x), x]));
  const out = al.map((a) => ({ b: bm.get(key(a)), a }));
  bl.forEach((b, i) => {
    if (am.has(key(b))) return;
    const prev = bl.slice(0, i).reverse().find((p) => am.has(key(p)));
    const at = prev ? out.findIndex((x) => x.a && key(x.a) === key(prev)) + 1 : 0;
    out.splice(at, 0, { b, a: undefined });
  });
  return out;
}

// ---------------------------------------------------------------- project settings

const SETTINGS_TAB = {
  'Settings$ModelSettings': 'Runtime', 'Settings$ConfigurationSettings': 'Configurations', 'Settings$LanguageSettings': 'Languages',
  'Settings$CertificateSettings': 'Certificates', 'Forms$WebUIProjectSettingsPart': 'Web client', 'Settings$ConventionSettings': 'Conventions',
  'Settings$WorkflowsProjectSettingsPart': 'Workflows', 'Settings$JarDeploymentSettings': 'Deployment', 'Settings$DistributionSettings': 'Distribution',
  'Settings$IntegrationProjectSettingsPart': 'Integration',
};

export function settingsVisual(B, A, onTap) {
  return build(B, A, onTap, (ctx) => {
    const parts = matchItems(list(B?.Settings), list(A?.Settings), (x) => x.$Type);
    return parts.flatMap(({ b, a }) => {
      const type = (a || b).$Type;
      const title = SETTINGS_TAB[type] || words(String(type).split('$').pop().replace(/(ProjectSettingsPart|SettingsPart|Settings)$/, ''));
      const op = B && A ? opOf(b ? 1 : undefined, a ? 1 : undefined) : '';
      if (type === 'Settings$ConfigurationSettings') {
        // one table per configuration (Default, Acceptance, …)
        return matchItems(list(b?.Configurations), list(a?.Configurations)).map((c) => propSection(`Configuration ${(c.a || c.b).Name}`, c.b, c.a, ctx, new Set(['Name']), B && A ? opOf(c.b ? 1 : undefined, c.a ? 1 : undefined) : ''));
      }
      return [propSection(title, b, a, ctx, new Set(), op)];
    });
  }, 'Project settings');
}

// ---------------------------------------------------------------- module security

export function moduleSecurityVisual(B, A, onTap) {
  return build(B, A, onTap, ({ tap, count }) => {
    const roles = matchItems(list(B?.ModuleRoles), list(A?.ModuleRoles));
    const both = !!(B && A);
    for (const r of roles) {
      r.op = both ? (r.b && r.a ? (r.b.Name !== r.a.Name || (r.b.Description || '') !== (r.a.Description || '') ? '~' : '') : r.a ? '+' : '-') : '';
      count(r.op);
      if (r.op) r.tap = tap({ title: (r.a || r.b).Name, kind: 'Module role', op: r.op, rows: [['Name', r.b?.Name, r.a?.Name], ['Description', r.b ? r.b.Description || '' : undefined, r.a ? r.a.Description || '' : undefined]].filter(([, x, y]) => r.op !== '~' || x !== y) });
    }
    return [{
      title: 'Module roles', changed: roles.some((r) => r.op),
      html(mode) {
        const shown = roles.filter((r) => (mode === 'before' ? r.b : mode === 'after' ? r.a : r.op));
        if (!shown.length) return emptyNote('No module roles.');
        return `<ul class="cf-roles">${shown.map((r) => {
          const o = mode === 'before' ? (r.op === '+' ? '' : r.op) : mode === 'after' ? (r.op === '-' ? '' : r.op) : r.op;
          const x = mode === 'before' ? r.b : r.a || r.b;
          const renamed = mode !== 'before' && r.op === '~' && r.b.Name !== r.a.Name ? `<span class="cf-was">${esc(r.b.Name)}</span> → ` : '';
          const descWas = mode !== 'before' && r.op === '~' && (r.b.Description || '') !== (r.a.Description || '') ? `<span class="cf-was">${esc(r.b.Description || '(no description)')}</span> → ` : '';
          return `<li class="${OPC[o] || ''}" ${o ? r.tap : ''}><b>${renamed}${esc(x.Name)}</b><span>${descWas}${esc(x.Description || '') || '<span class="faint">(no description)</span>'}</span>${o ? `<em class="cf-tag ${OPC[o]}">${renamed ? 'renamed' : OPWORD[o]}</em>` : ''}</li>`;
        }).join('')}</ul>`;
      },
    }];
  }, 'Module security');
}

// ---------------------------------------------------------------- project security

export function projectSecurityVisual(B, A, onTap) {
  return build(B, A, onTap, (ctx) => {
    const { tap, count } = ctx;
    const both = !!(B && A);
    const secs = [propSection('Security', B, A, ctx, new Set(['UserRoles', 'DemoUsers']))];

    // the grid: user roles down, modules across, the module roles each user role includes
    const roles = matchItems(list(B?.UserRoles), list(A?.UserRoles));
    const split = (qn) => { const i = String(qn).indexOf('.'); return i < 0 ? ['', qn] : [qn.slice(0, i), qn.slice(i + 1)]; };
    const modules = [...new Set(roles.flatMap((r) => [...(r.b?.ModuleRoles || []), ...(r.a?.ModuleRoles || [])].map((q) => split(q)[0])))];
    const cell = new Map(); // `${row}|${module}` → [{ name, op }]
    roles.forEach((r, i) => {
      const bs = new Set(r.b?.ModuleRoles || []), as = new Set(r.a?.ModuleRoles || []);
      r.op = both ? (r.b && r.a ? (r.b.Name !== r.a.Name ? '~' : '') : r.a ? '+' : '-') : '';
      r.changes = 0;
      for (const q of new Set([...bs, ...as])) {
        const op = both && r.b && r.a ? (bs.has(q) ? (as.has(q) ? '' : '-') : '+') : '';
        if (op) r.changes++;
        const [m, name] = split(q);
        const k = `${i}|${m}`;
        if (!cell.has(k)) cell.set(k, []);
        cell.get(k).push({ name, op, b: bs.has(q), a: as.has(q) });
      }
      if (r.op) count(r.op);
      else if (r.changes) count('~');
      const added = [...as].filter((q) => !bs.has(q)), removed = [...bs].filter((q) => !as.has(q));
      if (r.op || r.changes) r.tap = tap({ title: (r.a || r.b).Name, kind: 'User role', op: r.op || '~', rows: [
        ...(r.b && r.a && r.b.Name !== r.a.Name ? [['Name', r.b.Name, r.a.Name]] : []),
        ...(both && r.b && r.a ? [['Module roles added', undefined, added.join(', ') || undefined], ['Module roles removed', removed.join(', ') || undefined, undefined]].filter(([, x, y]) => x || y) : [['Module roles', r.b?.ModuleRoles.join(', '), r.a?.ModuleRoles.join(', ')]]),
      ] });
    });
    secs.push({
      title: 'User roles and the module roles they include', changed: roles.some((r) => r.op || r.changes),
      html(mode) {
        const rows = roles.map((r, i) => ({ r, i })).filter(({ r }) => (mode === 'before' ? r.b : mode === 'after' ? r.a : r.op || r.changes));
        if (!rows.length) return emptyNote('No user roles.');
        const cols = mode === 'changes' ? modules.filter((m) => rows.some(({ i }) => (cell.get(`${i}|${m}`) || []).some((x) => x.op))) : modules.filter((m) => rows.some(({ i }) => (cell.get(`${i}|${m}`) || []).some((x) => (mode === 'before' ? x.b : x.a))));
        const chips = (i, m) => (cell.get(`${i}|${m}`) || []).filter((x) => (mode === 'before' ? x.b : mode === 'after' ? x.a : true)).map((x) => {
          const o = mode === 'before' ? (x.op === '-' ? '-' : '') : mode === 'after' ? (x.op === '+' ? '+' : '') : x.op;
          return `<span class="cf-chip ${OPC[o] || ''}">${esc(x.name)}</span>`;
        }).join('');
        return `<div class="cf-gridwrap"><table class="cf-grid"><tr><th></th>${cols.map((m) => `<th>${esc(m || '(no module)')}</th>`).join('')}</tr>${rows.map(({ r, i }) => {
          const o = mode === 'before' ? (r.op === '-' ? '-' : '') : mode === 'after' ? (r.op === '+' ? '+' : '') : r.op || (r.changes ? '~' : '');
          const renamed = mode !== 'before' && r.b && r.a && r.b.Name !== r.a.Name ? `<span class="cf-was">${esc(r.b.Name)}</span> → ` : '';
          return `<tr class="${OPC[o] || ''}"><th ${r.tap || ''}>${renamed}${esc((mode === 'before' ? r.b : r.a || r.b).Name)}</th>${cols.map((m) => `<td>${chips(i, m)}</td>`).join('')}</tr>`;
        }).join('')}</table></div>${mode === 'changes' && cols.length < modules.length ? `<div class="cf-note">Only the modules where something changed; Before and After show them all.</div>` : ''}`;
      },
    });

    // each user role's own settings (description, which roles it may manage, …)
    // (by the after's name, so a renamed role's settings line up; the grid shows the rename)
    const settingsOf = (r, name) => ({ Name: name, ...Object.fromEntries(Object.entries(r).filter(([k]) => !['ModuleRoles', 'Name', 'GUID', '$ID'].includes(k))) });
    secs.push(propSection('User role settings', B && roles.filter((r) => r.b).map((r) => settingsOf(r.b, (r.a || r.b).Name)), A && roles.filter((r) => r.a).map((r) => settingsOf(r.a, r.a.Name)), ctx, new Set(['Name'])));

    // demo users, matched by id; passwords never shown
    const demo = (d) => list(d?.DemoUsers).map((u) => ({ UserName: u.UserName, Entity: u.Entity, UserRoles: (u.UserRoles || []).join(', '), Password: u.Password }));
    secs.push(propSection('Demo users', B && demo(B), A && demo(A), ctx, new Set(['UserName'])));
    return secs;
  }, 'Project security');
}

// ---------------------------------------------------------------- navigation

// What a menu item does, in a few words.
function target(action) {
  if (!action || typeof action !== 'object') return '';
  const t = String(action.$Type || '').split('$').pop();
  if (action.FormSettings?.Form) return `page ${action.FormSettings.Form}`;
  if (action.MicroflowSettings?.Microflow) return `microflow ${action.MicroflowSettings.Microflow}`;
  if (action.Nanoflow) return `nanoflow ${action.Nanoflow}`;
  if (action.Address) return `link ${typeof action.Address === 'string' ? action.Address : textOf(action.Address) || ''}`;
  if (t === 'NoAction') return 'no action';
  return words(t.replace(/Action$/, '')).toLowerCase();
}
const iconOf = (i) => (i && typeof i === 'object' ? String(i.Image || i.Character || '').split('.').pop() : '');

export function navigationVisual(B, A, onTap) {
  return build(B, A, onTap, (ctx) => {
    const { tap, count } = ctx;
    const both = !!(B && A);
    const profiles = matchItems(list(B?.Profiles), list(A?.Profiles));
    return profiles.flatMap(({ b, a }) => {
      const name = (a || b).Name || (a || b).Kind;
      const pop = both ? opOf(b ? 1 : undefined, a ? 1 : undefined) : '';
      if (pop) count(pop);
      const secs = [];

      // the menu, as a tree
      const flatMenu = (items, parent, depth, out) => { list(items).forEach((it, i) => { out.set(it.$ID, { it, parent, depth, i }); flatMenu(it.Items, it.$ID, depth + 1, out); }); return out; };
      const bm = flatMenu(b?.Menu?.Items, null, 0, new Map()), am = flatMenu(a?.Menu?.Items, null, 0, new Map());
      const desc = (it) => ({ Caption: textOf(it.Caption), Opens: target(it.Action), Icon: iconOf(it.Icon) });
      const info = new Map();
      for (const id of new Set([...bm.keys(), ...am.keys()])) {
        const x = bm.get(id), y = am.get(id);
        let op = '', rows = [];
        if (both && b && a) {
          if (!x) op = '+';
          else if (!y) op = '-';
          else {
            const dx = desc(x.it), dy = desc(y.it);
            rows = Object.keys(dy).filter((k) => dx[k] !== dy[k]).map((k) => [k, dx[k], dy[k]]);
            if (x.parent !== y.parent || x.i !== y.i) rows.push(['Position', x.parent === y.parent ? `${x.i + 1}` : 'elsewhere in the menu', `${y.i + 1}`]);
            if (rows.length) op = '~';
          }
        }
        count(op);
        const d = desc((y || x).it);
        info.set(id, { op, rows, moved: rows.length === 1 && rows[0][0] === 'Position', tap: op ? tap({ title: d.Caption || '(no caption)', kind: `Menu item · ${name}`, op, detail: op !== '~' ? `Opens ${d.Opens}` : '', rows }) : '' });
      }
      const tree = (items, mode, prevItems) => {
        // after's items, with removed ones (from before) where they were
        const merged = matchItems(list(prevItems), list(items));
        // an item moved under another parent shows there, not also as removed here
        const shown = merged.filter((m) => (mode === 'before' ? m.b : mode === 'after' ? m.a : m.a || !am.has(m.b.$ID)));
        if (!shown.length) return '';
        return `<ul class="cf-tree">${shown.map((m) => {
          const it = mode === 'before' ? m.b : m.a || m.b;
          const x = info.get(it.$ID) || { op: '' };
          const o = mode === 'before' ? (x.op === '+' ? '' : x.op) : mode === 'after' ? (x.op === '-' ? '' : x.op) : x.op;
          const d = desc(it);
          const was = mode !== 'before' && x.op === '~' && m.b ? desc(m.b) : null;
          const cap = was && was.Caption !== d.Caption ? `<span class="cf-was">${esc(was.Caption || '(no caption)')}</span> → ` : '';
          const opens = was && was.Opens !== d.Opens ? `<span class="cf-was">${esc(was.Opens)}</span> → ` : '';
          const kids = mode === 'before' ? tree(m.b?.Items, mode, []) : tree(m.a ? m.a.Items : [], mode, m.b?.Items);
          const icon = was && was.Icon !== d.Icon ? ` · icon <span class="cf-was">${esc(was.Icon || 'none')}</span> → ${esc(d.Icon || 'none')}` : d.Icon ? ` · icon ${esc(d.Icon)}` : '';
          return `<li><div class="cf-mi ${OPC[o] || ''}" ${o ? x.tap : ''}><b>${cap}${esc(d.Caption || '(no caption)')}</b><small>${opens}${esc(d.Opens)}${icon}</small>${o ? `<em class="cf-tag ${OPC[o]}">${x.moved && o === '~' ? 'moved' : OPWORD[o]}</em>` : ''}</div>${kids}</li>`;
        }).join('')}</ul>`;
      };
      const menuChanged = [...info.values()].some((x) => x.op);
      secs.push({
        title: `${name}: menu`, op: pop, changed: menuChanged,
        html(mode) {
          if (mode === 'changes' && !menuChanged && !pop) return '';
          const h = mode === 'before' ? tree(b?.Menu?.Items, mode, []) : tree(a ? a.Menu?.Items : [], mode, b?.Menu?.Items);
          return h || emptyNote('No menu items.');
        },
      });

      // home pages: the default and one per user role
      const homes = (p) => p && {
        'Default home page': target({ FormSettings: { Form: p.HomePage?.Page }, MicroflowSettings: { Microflow: p.HomePage?.Microflow } }) || '(none)',
        ...Object.fromEntries(list(p.HomeItems).map((h) => [`For ${h.UserRole}`, h.Page ? `page ${h.Page}` : h.Microflow ? `microflow ${h.Microflow}` : '(none)'])),
      };
      secs.push(propSection(`${name}: home pages`, homes(b), homes(a), ctx, new Set(), pop));
      // the rest of the profile: app title and icon, login and not-found pages, offline, PWA
      secs.push(propSection(`${name}: settings`, b, a, ctx, new Set(['Menu', 'HomePage', 'HomeItems', 'Name']), pop));
      return secs;
    });
  }, 'Navigation');
}
