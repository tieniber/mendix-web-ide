// Page preview: Studio Pro's design mode for the web IDE. A page, snippet or layout's widget tree is
// turned into the DOM the Mendix client renders for it (the same element shapes and class names:
// mx-layoutgrid rows and columns, mx-dataview-content, widget-gallery-item, scroll-container
// regions …), with the page's layout around it and snippets expanded, and styled by the app's own
// built theme (deployment/web/theme.compiled.css, served by the IDE at /appasset/). Data is
// shown the way Studio Pro shows it: an attribute as [Name], one row of a list.
//
// It draws nothing live: no data, no conditional visibility (every widget shows), no pluggable
// widget's own rendering (a few common ones are drawn in their usual shape, the rest as a labelled
// box with their content slots inside).

import { pageDiff } from './pagetree.js';
import { previewDeps } from './deps.js';
import { DEVICES, savedDevice, saveDevice, deviceButtons } from './device.js';
import { PAGE_KINDS } from './kinds.js';
import { textOf } from './language.js';
import { esc, short } from './util.js';
import { panZoom } from './panzoom.js';


let assetsP = null;
const assets = (api) => (assetsP ||= api('/api/preview-assets').catch(() => ({ props: {}, images: {}, cssText: '' })));


// a client template: literal text with {1}, {2} … replaced by [Attribute] the way Studio Pro shows them
function template(ct) {
  if (!ct) return '';
  const params = ct.Parameters || [];
  return textOf(ct.Template).replace(/\{(\d+)\}/g, (m, n) => {
    const p = params[+n - 1];
    if (!p) return m;
    const a = p.AttributeRef?.Attribute;
    if (a) return `[${short(a)}]`;
    // a plain path ($obj/Mod.Assoc/Attr) shows its attribute; any other expression shows as […]
    const e = String(p.Expression || '').trim();
    const path = /^\$\w+(?:\/[\w.]+)+$/.test(e) ? short(e.split('/').pop()) : '';
    return path ? `[${path}]` : e ? '[…]' : m;
  });
}

// Atlas design properties → classes, from every module's design-properties.json
function dpClasses(app, A) {
  const out = [];
  for (const v of app?.DesignProperties || []) {
    const defs = A.props[v.Key];
    if (!defs) continue;
    const def = Object.values(defs)[0];
    const val = v.Value || {};
    if (val.$Type === 'Forms$ToggleDesignPropertyValue') out.push(def.class);
    else if (val.$Type === 'Forms$OptionDesignPropertyValue') out.push(def.options.find((o) => o.name === val.Option)?.class);
    else if (val.$Type === 'Forms$CompoundDesignPropertyValue') {
      for (const sub of val.Properties || []) {
        const [box, edge] = String(sub.Key).split('-');
        const o = (def[box] || []).find((x) => x.name === sub.Value?.Option);
        if (o) out.push(o[edge]);
      }
    }
  }
  return out.filter(Boolean);
}

function icon(ic, A) {
  if (!ic) return '';
  if (ic.$Type === 'Forms$IconCollectionIcon') {
    const [mod, coll, name] = String(ic.Image || '').split('.');
    const kind = /Filled/i.test(coll || '') ? 'filled' : 'lined';
    return mod === 'Atlas_Core' ? `<span class="mx-icon-${kind} mx-icon-${esc(name)}"></span>` : `<span class="glyphicon glyphicon-asterisk"></span>`;
  }
  if (ic.$Type === 'Forms$GlyphIcon') return `<span class="glyphicon" aria-hidden="true">&#${Number(ic.Code) || 0xe001};</span>`;
  if (ic.$Type === 'Forms$ImageIcon') { const src = A.images[ic.Image]; return src ? `<img class="mx-icon" src="${esc(src)}" alt="">` : ''; }
  return '';
}

const WIDGET_KEYS = ['Widgets', 'FooterWidgets'];
const REV_OK = /^([0-9a-f]{7,40}\^?|worktree)$/;

// Everything the renderer needs to fetch: the layout and each snippet, cached per preview
// the layout and snippets as they were at `rev` (a commit), else as they are now
const loadDeps = (doc, kind, api, rev = null) => previewDeps(doc, async (k, qn) => {
  const url = `/api/unit?kind=${k}&qn=${encodeURIComponent(qn)}`;
  let u = null;
  if (rev && REV_OK.test(rev)) u = await api(`${url}&rev=${encodeURIComponent(rev)}`).catch(() => null);
  if (!u) u = await api(url).catch(() => null);
  return u?.doc;
});

function makeRenderer(A, deps, pageDoc, marks = null) {
  // owner: inside an expanded snippet or the layout every element answers to the call or
  // placeholder that brought it in, so a click selects something that is on this page
  const r = (w, owner) => {
    if (!w || typeof w !== 'object') return '';
    const t = String(w.$Type || '').split('$')[1] || '';
    const id = owner || w.$ID;
    const app = w.Appearance || {};
    const mk = marks?.get(w.$ID);
    const cls = (...extra) => [...extra, w.Name ? `mx-name-${w.Name}` : '', app.Class || '', ...dpClasses(app, A), mk ? `pv-mark pv-${mk}` : ''].filter(Boolean).join(' ');
    const at = (...extra) => `class="${esc(cls(...extra))}"${app.Style ? ` style="${esc(app.Style)}"` : ''} data-pv="${esc(id)}"`;
    const kids = (list) => (list || []).map((x) => r(x, owner)).join('');
    const label = (w) => template(w.LabelTemplate) || (w.AttributeRef?.Attribute ? short(w.AttributeRef.Attribute) : '');
    const attr = (w) => (w.AttributeRef?.Attribute ? `[${short(w.AttributeRef.Attribute)}]` : '');
    const formGroup = (control, extra = '') => {
      const l = label(w);
      return `<div ${at('form-group', extra)}>${l ? `<label class="control-label">${esc(l)}</label>` : ''}<div>${control}</div></div>`;
    };
    switch (t) {
      case 'DivContainer': {
        const tag = /^(Section|Article|Header|Footer|Main|Nav|Aside)$/.test(w.RenderMode) ? w.RenderMode.toLowerCase() : 'div';
        const inner = kids(w.Widgets);
        return `<${tag} ${at(inner ? '' : 'pv-empty')}>${inner}</${tag}>`;
      }
      case 'LayoutGrid':
        return `<div ${at('mx-layoutgrid', 'mx-layoutgrid-fluid', 'container-fluid')}>${(w.Rows || []).map((row) => {
          const ra = row.Appearance || {};
          return `<div class="${esc(['row', ra.Class, ...dpClasses(ra, A)].filter(Boolean).join(' '))}"${ra.Style ? ` style="${esc(ra.Style)}"` : ''}>${(row.Columns || []).map((c) => {
            const ca = c.Appearance || {};
            const wc = (n, p) => (n === -1 ? `col${p}` : n === -2 ? `col${p}-auto` : `col${p}-${n}`);
            const va = { Top: 'align-self-start', Center: 'align-self-center', Bottom: 'align-self-end' }[c.VerticalAlignment] || '';
            return `<div class="${esc([wc(c.Weight, '-lg'), wc(c.TabletWeight, '-md'), wc(c.PhoneWeight, ''), va, ca.Class, ...dpClasses(ca, A)].filter(Boolean).join(' '))}"${ca.Style ? ` style="${esc(ca.Style)}"` : ''} data-pv="${esc(owner || c.$ID)}">${(c.Widgets || []).map((x) => r(x, owner)).join('')}</div>`;
          }).join('')}</div>`;
        }).join('')}</div>`;
      case 'DataView':
        return `<div ${at('mx-dataview', 'form-horizontal')}><div class="mx-dataview-content">${kids(w.Widgets)}</div>${w.ShowFooter !== false && (w.FooterWidgets || []).length ? `<div class="mx-dataview-controls">${kids(w.FooterWidgets)}</div>` : ''}</div>`;
      case 'ListView':
        return `<div ${at('mx-listview')}><ul><li class="mx-listview-item">${kids(w.Widgets)}</li></ul></div>`;
      case 'DynamicText': {
        const tag = { H1: 'h1', H2: 'h2', H3: 'h3', H4: 'h4', H5: 'h5', H6: 'h6', Paragraph: 'p' }[w.RenderMode] || 'span';
        return `<${tag} ${at('mx-text')}>${esc(template(w.Content)) || '&nbsp;'}</${tag}>`;
      }
      case 'Text': return `<span ${at('mx-text')}>${esc(textOf(w.Caption) || template(w.Content))}</span>`;
      case 'Label': return `<span ${at('mx-text', 'pv-label')}>${esc(textOf(w.Caption))}</span>`;
      case 'Title': return `<h1 ${at('mx-title')}>${esc(textOf(pageDoc?.Title) || 'Title')}</h1>`;
      case 'ActionButton': case 'LinkButton': case 'SidebarToggleButton': {
        const cap = esc(template(w.CaptionTemplate) || textOf(w.Caption));
        const ic = icon(w.Icon, A);
        if (w.RenderType === 'Link' || t === 'LinkButton') return `<a href="#" ${at('mx-link')}>${ic}${ic && cap ? ' ' : ''}${cap}</a>`;
        const style = String(w.ButtonStyle || 'Default').toLowerCase();
        return `<button type="button" ${at('btn', 'mx-button', `btn-${style}`)}>${ic}${ic && cap ? ' ' : ''}${cap}</button>`;
      }
      case 'TextBox': return formGroup(`<input class="form-control" ${w.IsPasswordBox ? 'type="password"' : ''} placeholder="${esc(attr(w))}">`);
      case 'TextArea': return formGroup(`<textarea class="form-control mx-textarea-input" rows="3" placeholder="${esc(attr(w))}"></textarea>`);
      case 'DatePicker': return formGroup(`<div class="mx-compound-control"><input class="form-control" placeholder="${esc(attr(w))}"><button type="button" class="btn mx-button btn-default"><span class="glyphicon glyphicon-calendar"></span></button></div>`);
      case 'DropDown': case 'ReferenceSelector': case 'InputReferenceSetSelector': case 'ReferenceSetSelector':
        return formGroup(`<select class="form-control"><option>${esc(attr(w) || '[Value]')}</option></select>`);
      case 'CheckBox': return formGroup(`<div class="mx-checkbox"><input type="checkbox"></div>`);
      case 'RadioButtonGroup': return formGroup(`<div class="mx-radiobuttons ${w.RenderHorizontal ? 'inline' : ''}"><label class="radio"><input type="radio" name="${esc(w.$ID)}" checked> Option 1</label> <label class="radio"><input type="radio" name="${esc(w.$ID)}"> Option 2</label></div>`);
      case 'FileManager': case 'ImageUploader': return formGroup(`<div class="mx-fileinput"><input type="file" class="form-control" disabled></div>`);
      case 'StaticImageViewer': case 'DynamicImageViewer': case 'StaticImage': case 'DynamicImage': {
        const src = A.images[w.Image];
        return src ? `<img ${at('mx-image', 'img-responsive')} src="${esc(src)}" alt="">` : `<div ${at('mx-image', 'pv-img')}>image</div>`;
      }
      case 'SnippetCallWidget': {
        const sn = deps.get(w.FormCall?.Form);
        if (!sn) return `<div ${at('pv-missing')}>Snippet ${esc(short(w.FormCall?.Form))}</div>`;
        // the client draws a snippet's widgets in place, with no element of its own (a marked call
        // gets a box around them, so the mark shows)
        const inner = (sn.Widgets || []).map((x) => r(x, owner || w.$ID)).join('');
        return mk ? `<div class="pv-mark pv-${mk}" data-pv="${esc(owner || w.$ID)}">${inner}</div>` : inner;
      }
      case 'ScrollContainer': return scrollContainer(w, owner, at, r);
      case 'Placeholder': return placeholder(w, owner);
      case 'NavigationTree': case 'MenuBar': case 'SimpleMenuBar': {
        const items = ['Home', 'Menu item', 'Menu item'].map((n, i) => `<li><a href="#">${i === 0 ? '<span class="mx-icon-lined mx-icon-home"></span> ' : '<span class="mx-icon-lined mx-icon-list-bullets"></span> '}${n}</a></li>`).join('');
        return t === 'NavigationTree' ? `<div ${at('mx-navigationtree')}><div class="navbar-inner"><ul>${items}</ul></div></div>` : `<div ${at('mx-menubar')}><ul class="mx-menubar-list">${items}</ul></div>`;
      }
      case 'TabControl': {
        const pages = w.TabPages || [];
        return `<div ${at('mx-tabcontainer')}><ul class="mx-tabcontainer-tabs nav nav-tabs">${pages.map((p, i) => `<li class="${i === 0 ? 'active' : ''} mx-name-${esc(p.Name)}" data-pv="${esc(owner || p.$ID)}"><a href="#">${esc(textOf(p.Caption))}</a></li>`).join('')}</ul><div class="mx-tabcontainer-content tab-content">${pages[0] ? `<div class="mx-tabcontainer-pane tab-pane active">${kids(pages[0].Widgets)}</div>` : ''}</div></div>`;
      }
      case 'GroupBox':
        return `<div ${at('mx-groupbox')}><h2 class="mx-groupbox-header">${esc(template(w.CaptionTemplate) || textOf(w.Caption))}</h2><div class="mx-groupbox-body">${kids(w.Widgets)}</div></div>`;
      case 'Table': {
        const rows = (w.Rows || []).length, cols = (w.ColumnWidths || []).length;
        const cells = w.Cells || [];
        let h = `<table ${at('mx-table')}><tbody>`;
        for (let y = 0; y < rows; y++) {
          h += '<tr>';
          for (const c of cells.filter((c) => c.TopRowIndex === y).sort((a, b) => a.LeftColumnIndex - b.LeftColumnIndex)) h += `<${c.IsHeader ? 'th' : 'td'} colspan="${c.Width || 1}" rowspan="${c.Height || 1}">${kids(c.Widgets)}</${c.IsHeader ? 'th' : 'td'}>`;
          h += '</tr>';
        }
        return h + `</tbody></table>${cols ? '' : ''}`;
      }
      case 'CustomWidget': return customWidget(w, owner, at, r, A);
      default: {
        const inner = WIDGET_KEYS.map((k) => kids(w[k])).join('');
        return `<div ${at('pv-cw')}><span class="pv-tag">${esc(t || 'Widget')}</span>${inner}</div>`;
      }
    }
  };

  function scrollContainer(w, owner, at, r) {
    const region = (reg, cls, extra = '') => {
      if (!reg) return '';
      const ra = reg.Appearance || {};
      return `<div class="${esc([cls, ra.Class, ...dpClasses(ra, A), extra].filter(Boolean).join(' '))}"${ra.Style ? ` style="${esc(ra.Style)}"` : ''}><div class="mx-scrollcontainer-wrapper">${(reg.Widgets || []).map((x) => r(x, owner)).join('')}</div></div>`;
    };
    const horizontal = `<div class="mx-scrollcontainer mx-scrollcontainer-horizontal mx-scrollcontainer-fixed mx-scrollcontainer-slide">${region(w.Left, 'mx-scrollcontainer-left', w.Left?.ToggleMode && w.Left.ToggleMode !== 'None' ? 'mx-scrollcontainer-toggleable' : '')}${region(w.CenterRegion, 'mx-scrollcontainer-center')}${region(w.Right, 'mx-scrollcontainer-right')}</div>`;
    if (!w.Top && !w.Bottom) return `<div ${at('mx-scrollcontainer', 'mx-scrollcontainer-horizontal', 'mx-scrollcontainer-fixed')}>${region(w.Left, 'mx-scrollcontainer-left')}${region(w.CenterRegion, 'mx-scrollcontainer-center')}${region(w.Right, 'mx-scrollcontainer-right')}</div>`;
    return `<div ${at('mx-scrollcontainer', 'mx-scrollcontainer-vertical', 'mx-scrollcontainer-fixed')}>${region(w.Top, 'mx-scrollcontainer-top')}<div class="mx-scrollcontainer-middle"><div class="mx-scrollcontainer-wrapper mx-scrollcontainer-nested">${horizontal}</div></div>${region(w.Bottom, 'mx-scrollcontainer-bottom')}</div>`;
  }

  // the page's content for this placeholder, or (previewing a layout alone) a marked empty slot
  let slots = null;
  function placeholder(w, owner) {
    const mine = slots?.get(w.Name);
    if (mine) return `<div class="mx-placeholder">${mine.map((x) => r(x, null)).join('')}</div>`;
    return `<div class="mx-placeholder pv-ph" data-pv="${esc(owner || w.$ID)}">${esc(w.Name)}</div>`;
  }

  function customWidget(w, owner, at, r, A) {
    const type = w.Type || {};
    const keyOf = new Map();
    const walkTypes = (ot) => { for (const pt of ot?.PropertyTypes || []) { keyOf.set(pt.$ID, pt.PropertyKey); walkTypes(pt.ValueType?.ObjectType); } };
    walkTypes(type.ObjectType);
    const props = (obj) => {
      const m = new Map();
      for (const p of obj?.Properties || []) m.set(keyOf.get(p.TypePointer) || p.TypePointer, p.Value || {});
      return m;
    };
    const P = props(w.Object);
    const widgets = (v) => (v?.Widgets || []).map((x) => r(x, owner)).join('');
    const text = (v) => template(v?.TextTemplate) || textOf(v?.TranslatableValue) || v?.PrimitiveValue || '';
    const name = type.WidgetName || short(type.WidgetId);
    const id = String(type.WidgetId || '');
    if (/\.gallery\.Gallery$/.test(id)) {
      return `<div ${at('widget-gallery')}><div class="widget-gallery-content"><div class="widget-gallery-items widget-gallery-lg-1 widget-gallery-md-1 widget-gallery-sm-1"><div class="widget-gallery-item">${widgets(P.get('content'))}</div></div></div></div>`;
    }
    if (/\.datagrid\.Datagrid$/.test(id)) {
      const cols = (P.get('columns')?.Objects || []).map((o) => props(o));
      return `<div ${at('widget-datagrid')}><div class="widget-datagrid-grid table" role="grid" style="display:grid;grid-template-columns:repeat(${cols.length || 1},minmax(0,1fr))">${cols.map((c) => `<div class="th" role="columnheader"><div class="column-container"><div class="column-header"><span>${esc(text(c.get('header')) || '[Column]')}</span></div></div></div>`).join('')}${cols.map((c) => `<div class="td" role="gridcell">${c.get('showContentAs')?.PrimitiveValue === 'customContent' ? widgets(c.get('content')) : esc(c.get('attribute')?.AttributeRef?.Attribute ? `[${short(c.get('attribute').AttributeRef.Attribute)}]` : '')}</div>`).join('')}</div></div>`;
    }
    if (/\.combobox\.Combobox$/.test(id)) {
      const l = template(w.LabelTemplate);
      return `<div ${at('form-group')}>${l ? `<label class="control-label">${esc(l)}</label>` : ''}<div class="widget-combobox"><div class="widget-combobox-input-container"><input class="widget-combobox-input" placeholder="Select"><span class="widget-combobox-down-arrow">▾</span></div></div></div>`;
    }
    if (/\.image\.Image$/.test(id)) {
      const src = A.images[P.get('imageObject')?.Image || P.get('defaultImageDynamic')?.Image];
      return src ? `<img ${at('mx-image')} src="${esc(src)}" alt="">` : `<div ${at('pv-img')}>image</div>`;
    }
    if (/\.events\.Events$/.test(id)) return `<div ${at('pv-invisible')} title="Events (not visible in the app)"></div>`;
    if (/switch\.Switch$/.test(id)) return `<div ${at('widget-switch')}><div class="widget-switch-btn-wrapper widget-switch-btn-wrapper-default"><div class="widget-switch-btn"></div></div></div>`;
    if (/badge/i.test(id)) return `<span ${at('widget-badge', 'badge')}>${esc(text(P.get('value')) || name)}</span>`;
    if (/htmlelement/i.test(id)) {
      const tag = String(P.get('tagName')?.PrimitiveValue || 'div').replace(/[^a-z0-9]/gi, '') || 'div';
      return `<${tag} ${at()}>${widgets(P.get('tagContentRepeatContainer')) || widgets(P.get('tagContentContainer')) || esc(text(P.get('tagContentText')))}</${tag}>`;
    }
    // any other pluggable widget: a labelled box with whatever content slots it has
    const slotHtml = [...P.values()].map(widgets).join('') + [...P.values()].flatMap((v) => (v.Objects || []).map((o) => [...props(o).values()].map(widgets).join(''))).join('');
    return `<div ${at('pv-cw')}><span class="pv-tag">${esc(name)}</span>${slotHtml}</div>`;
  }

  return {
    render: r,
    setSlots: (m) => { slots = m; },
  };
}

const PV_CSS = `
html, body { height: 100%; margin: 0; }
body > .pv-root, .pv-root > .mx-page { height: 100%; }
/* a Label widget is a label element in the app, which the theme makes an inline block: given a box
   (an alert class, a width) it takes its own room instead of lying over what follows */
.pv-label { display: inline-block; max-width: 100%; }
[data-pv] { cursor: default; }
.pv-hover { outline: 1px solid rgba(37, 99, 235, .55) !important; outline-offset: -1px; }
.pv-sel { outline: 2px solid #2563eb !important; outline-offset: -2px; }
.pv-empty { min-height: 24px; outline: 1px dashed rgba(100, 116, 139, .45); outline-offset: -1px; }
.pv-ph { min-height: 80px; display: flex; align-items: center; justify-content: center; color: #64748b; font: 12px system-ui; border: 1px dashed #94a3b8; margin: 8px; }
.pv-cw { border: 1px dashed #a78bfa; padding: 4px; min-height: 28px; position: relative; }
.pv-tag { display: inline-block; font: 600 10px/1.6 system-ui; color: #6d28d9; background: #ede9fe; border-radius: 4px; padding: 0 5px; margin-bottom: 2px; }
.pv-img { min-height: 48px; min-width: 48px; background: repeating-linear-gradient(45deg, #e5e7eb 0 6px, #f3f4f6 6px 12px); display: flex; align-items: center; justify-content: center; font: 11px system-ui; color: #6b7280; }
.pv-invisible { display: none; }
.pv-mark { position: relative; }
.pv-new { outline: 2px solid #16a34a !important; outline-offset: -2px; background-color: rgba(22, 163, 74, .06); }
.pv-chg { outline: 2px solid #d97706 !important; outline-offset: -2px; background-color: rgba(217, 119, 6, .06); }
.pv-del { outline: 2px dashed #dc2626 !important; outline-offset: -2px; background-color: rgba(220, 38, 38, .06); }
.pv-missing { border: 1px dashed #f97316; padding: 6px; font: 12px system-ui; color: #9a3412; }
a[href="#"] { pointer-events: auto; }
`;

// The document for the iframe: page (with its layout), snippet, or layout alone.
export async function previewHtml(doc, kind, { api, device = 'phone', rev = null, marks = null }) {
  const A = await assets(api);
  const deps = await loadDeps(doc, kind, api, rev);
  const pageLike = PAGE_KINDS.has(kind);
  const R = makeRenderer(A, deps, pageLike ? doc : null, marks);
  let body = '';
  let rootCls = '';
  if (pageLike) {
    const call = doc.FormCall || doc.LayoutCall || {};
    const layout = deps.get(call.Form);
    const slots = new Map((call.Arguments || []).map((a) => [short(a.Parameter), a.Widgets || []]));
    R.setSlots(slots);
    const pa = doc.Appearance || {};
    if (layout) {
      rootCls = [layout.Appearance?.Class, pa.Class, ...dpClasses(pa, A)].filter(Boolean).join(' ');
      body = (layout.Content?.Widgets || layout.Widgets || []).map((x) => R.render(x, 'layout')).join('');
    } else body = [...slots.values()].flat().map((x) => R.render(x, null)).join('');
  } else if (kind === 'layout') {
    rootCls = doc.Appearance?.Class || '';
    body = (doc.Content?.Widgets || doc.Widgets || []).map((x) => R.render(x, null)).join('');
  } else {
    body = `<div class="mx-scrollcontainer-wrapper" style="padding:16px">${(doc.Widgets || []).map((x) => R.render(x, null)).join('')}</div>`;
  }
  // The app's theme. MxReview captures it into the review file (A.cssText, images as data: URLs), so
  // the frame needs no server; a </style> inside the theme text is neutralised. The web IDE serves
  // the theme, and gives the tags that load it (A.head: server/assets.mjs).
  const theme = A.head ?? `<style>${String(A.cssText || '').replace(/<\/style/gi, '<\\/style')}</style>`;
  // No script runs in the frame, whatever the model holds. Not the sandbox attribute: in WebKit
  // (Safari, iPhones, Studio Pro on macOS) that also silences this page's own listeners in the frame,
  // so a tap on a widget did nothing.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'">
${theme}
<style>${PV_CSS}</style></head>
<body><div class="pv-root profile-${esc(device)} role-user"><div class="mx-page ${esc(rootCls)}">${body}</div></div></body></html>`;
}

// The frame's height for its page: the whole page, so that it does not scroll inside the review's
// own scrolling (two scrollbars, one in the other), and no taller than four screens (a page that
// grows with its frame stops there, and scrolls inside). Measured at the device's own height.
function pageHeight(iframe, h) {
  const d = iframe.contentDocument?.documentElement;
  if (!d) return h;
  const full = Math.ceil(d.scrollHeight), cap = h * 4;
  d.style.overflow = full <= cap ? 'hidden' : '';
  return Math.min(cap, Math.max(h, full));
}

// The preview pane: device switch, a scaled iframe, click to select. onSelect(id) gets the $ID of
// the widget clicked (the snippet call for anything inside a snippet; 'layout' for the layout's own).
export function mountPreview(host, { getDoc, kind, api, onSelect, device = savedDevice() }) {
  host.innerHTML = `<div class="pv-pane">
    <div class="pv-bar"><span class="seg">${deviceButtons()}</span>
      <span class="hint">Design view: the app's theme, placeholder data, every widget shown. Click a widget to select it; Cmd/Ctrl+click follows its link.</span></div>
    <div class="pv-stage"><div class="pv-frame"><iframe title="Page preview"></iframe></div></div></div>`;
  const stage = host.querySelector('.pv-stage'), frameBox = host.querySelector('.pv-frame'), iframe = host.querySelector('iframe');
  let sel = null, cur = device, tall = null;
  const fit = () => {
    const [w, dh] = DEVICES[cur], h = tall || dh;
    const k = Math.min(1, (stage.clientWidth - 32) / w);
    iframe.style.width = w + 'px'; iframe.style.height = h + 'px';
    iframe.style.transform = `scale(${k})`;
    frameBox.style.width = w * k + 'px'; frameBox.style.height = h * k + 'px';
  };
  const mark = () => {
    const d = iframe.contentDocument;
    if (!d) return;
    d.querySelectorAll('.pv-sel').forEach((e) => e.classList.remove('pv-sel'));
    if (sel) d.querySelectorAll(`[data-pv="${CSS.escape(sel)}"]`).forEach((e) => e.classList.add('pv-sel'));
  };
  const load = async () => {
    host.querySelectorAll('[data-dev]').forEach((b) => b.classList.toggle('on', b.dataset.dev === cur));
    fit();
    iframe.srcdoc = await previewHtml(getDoc(), kind, { api, device: cur });
  };
  // on load from the device's height; later (images, fonts) only ever taller
  const grow = (first) => { if (first) { tall = null; fit(); } tall = Math.max(tall || 0, pageHeight(iframe, DEVICES[cur][1])); fit(); };
  iframe.addEventListener('load', () => {
    const d = iframe.contentDocument;
    grow(true);
    setTimeout(() => grow(false), 400);
    let hov = null;
    d.addEventListener('mouseover', (e) => { const el = e.target.closest?.('[data-pv]'); if (hov) hov.classList.remove('pv-hover'); hov = el; el?.classList.add('pv-hover'); });
    d.addEventListener('click', (e) => {
      e.preventDefault();
      const el = e.target.closest?.('[data-pv]');
      const id = el?.dataset.pv;
      if (id === 'layout') return;
      if ((e.metaKey || e.ctrlKey) && id) { onSelect(id, e); return; }
      sel = id || null; mark(); onSelect(sel, e);
    }, true);
    mark();
  });
  host.querySelector('.pv-bar .seg').addEventListener('click', (e) => {
    const k = e.target.dataset.dev;
    if (!k) return;
    cur = k; saveDevice(k); load();
  });
  new ResizeObserver(fit).observe(stage);
  load();
  return { reload: load, select: (id) => { sel = id; mark(); } };
}

// ---------------------------------------------------------------- before / after

// Which widgets a change added, changed or removed: the page diff every page view shares
// (pagetree.js), as outlines by $ID and counts.
export function widgetChanges(B, A) {
  const { marks, counts } = pageDiff(B, A);
  return { marks, counts: { added: counts['+'], changed: counts['~'], removed: counts['-'] } };
}

// avail(): the width a frame has at zoom 1; zoom(): the zoom on top (panzoom.js); onLoad(iframe, frame)
function frameIn(box, device, onPick = null, { avail = () => box.clientWidth, zoom = () => 1, onLoad = null } = {}) {
  box.innerHTML = '<div class="pv-frame"><iframe title="Page preview"></iframe></div><div class="pv-wait" role="status" hidden><i></i><span>Drawing the page…</span></div>';
  const frameBox = box.firstElementChild, iframe = box.querySelector('iframe'), wait = box.querySelector('.pv-wait');
  let tall = null;
  // a large page takes a while: its theme and snippets read, then laid out in the frame. The message
  // shows from the start until the frame has loaded what it was given (the latest, when redrawn).
  let drawing = 0, given = 0;
  const show = async (html) => {
    const n = ++drawing;
    wait.hidden = false;
    wait.querySelector('span').textContent = 'Drawing the page…';
    let text;
    try { text = await html; } catch (e) {
      if (n === drawing) { wait.querySelector('span').textContent = `Could not draw the page: ${e.message}`; wait.classList.add('err'); }
      return;
    }
    if (n !== drawing) return; // drawn again since (another device, the other side)
    wait.classList.remove('err');
    given = n;
    iframe.srcdoc = text;
  };
  const fit = () => {
    const [w, dh] = DEVICES[device()], h = tall || dh;
    const k = Math.min(1, Math.max(0.2, (avail() - 8) / w)) * zoom();
    iframe.style.width = w + 'px'; iframe.style.height = h + 'px';
    iframe.style.transform = `scale(${k})`;
    frameBox.style.width = w * k + 'px'; frameBox.style.height = h * k + 'px';
  };
  // bring the first marked widget into view, scrolling only inside the preview (scrollIntoView
  // would also scroll the dialog or page around it)
  let revealed = false;
  const reveal = () => {
    const doc = iframe.contentDocument, el = doc?.querySelector('.pv-mark');
    if (!el || revealed || !box.clientWidth) return;
    revealed = true;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const sc = p === doc.body || p === doc.documentElement ? doc.scrollingElement : p;
      if (sc.scrollHeight > sc.clientHeight + 4 && (sc === doc.scrollingElement || /auto|scroll/.test(doc.defaultView.getComputedStyle(p).overflowY))) {
        const top = el.getBoundingClientRect().top - (sc === doc.scrollingElement ? 0 : sc.getBoundingClientRect().top);
        sc.scrollTop += top - sc.clientHeight / 3;
        return;
      }
    }
  };
  new ResizeObserver(() => { fit(); reveal(); }).observe(box);
  // on load from the device's height; later (images, fonts) only ever taller
  const grow = (first) => { if (first) { tall = null; fit(); } tall = Math.max(tall || 0, pageHeight(iframe, DEVICES[device()][1])); fit(); };
  iframe.addEventListener('load', () => {
    if (given === drawing && given) wait.hidden = true;
    revealed = false;
    grow(true);
    setTimeout(() => grow(false), 400);
    iframe.contentDocument?.addEventListener('click', (e) => {
      e.preventDefault();
      const id = e.target.closest?.('[data-pv]')?.dataset.pv;
      if (onPick && id && id !== 'layout') onPick(id, new Set([...iframe.contentDocument.querySelectorAll('[data-pv]')].map((x) => x.dataset.pv)));
    }, true);
    onLoad?.(iframe, frameBox);
    reveal();
  });
  return { iframe, fit, show };
}

// Before and after as previews with the changes outlined: side by side ('side', the desktop) or
// one at a time with a Before / After switch ('toggle', the phone). Either side may be null (added
// or deleted). revBefore / revAfter: the commits whose layout and snippets to draw with.
// styles for the compare, in the host page (desktop and phone alike)
const CMP_CSS = `
.pv-cmp { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.pv-cmp .pv-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 6px 8px; font-size: 12px; }
.pv-cmp .pv-seg { display: inline-flex; }
.pv-cmp .pv-seg button { font: inherit; padding: 4px 10px; border: 1px solid #d0d5dd; background: #fff; color: #344054; margin-left: -1px; border-radius: 0; cursor: pointer; }
.pv-cmp .pv-seg button:first-child { border-radius: 6px 0 0 6px; margin-left: 0; }
.pv-cmp .pv-seg button:last-child { border-radius: 0 6px 6px 0; }
.pv-cmp .pv-seg button.on { background: #eef4ff; border-color: #2563eb; color: #1d4ed8; position: relative; z-index: 1; }
.pv-cmp .pv-key i { display: inline-block; width: 10px; height: 10px; margin: 0 3px -1px 6px; border: 2px solid; border-radius: 2px; }
.pv-cmp .pv-key .k-new { border-color: #16a34a; } .pv-cmp .pv-key .k-chg { border-color: #d97706; } .pv-cmp .pv-key .k-del { border-color: #dc2626; border-style: dashed; }
.pv-cmp .hint { color: #6b7280; flex-basis: 100%; }
.pv-cmp .pv-sides { display: flex; gap: 12px; flex: 1; min-height: 0; overflow: auto; padding: 8px; background: #f2f4f7; }
.pv-cmp .pv-col { flex: 1; min-width: min-content; display: flex; flex-direction: column; gap: 6px; }
.pv-cmp .pv-t { font-weight: 600; font-size: 12px; color: #475467; }
.pv-cmp .pv-box { min-width: 0; position: relative; }
.pv-cmp .pv-wait { position: absolute; top: 24px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 999px; background: rgba(16, 24, 40, .82); color: #fff; font: 13px system-ui, sans-serif; box-shadow: 0 4px 14px rgba(16, 24, 40, .25); pointer-events: none; white-space: nowrap; }
.pv-cmp .pv-wait[hidden] { display: none; }
.pv-cmp .pv-wait i { width: 14px; height: 14px; border: 2px solid rgba(255, 255, 255, .35); border-top-color: #fff; border-radius: 50%; animation: pv-spin .8s linear infinite; }
.pv-cmp .pv-wait.err { background: #b42318; white-space: normal; max-width: 90%; }
.pv-cmp .pv-wait.err i { display: none; }
@keyframes pv-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .pv-cmp .pv-wait i { animation-duration: 2.4s; } }
.pv-cmp .pv-frame { margin: 0 auto; box-shadow: 0 4px 18px rgba(16, 24, 40, .18); border-radius: 6px; overflow: hidden; background: #fff; }
.pv-cmp .pv-frame iframe { border: 0; display: block; transform-origin: 0 0; background: #fff; }
.pv-cmp-toggle .pv-sides { padding: 6px; }
`;

export function mountCompare(host, { before, after, kind, api, revBefore = null, revAfter = null, layout = 'side', onPick = null, device = savedDevice() }) {
  if (!document.getElementById('pv-cmp-css')) document.head.appendChild(Object.assign(document.createElement('style'), { id: 'pv-cmp-css', textContent: CMP_CSS }));
  const { marks, counts } = before && after ? widgetChanges(before, after) : { marks: { before: new Map(), after: new Map() }, counts: null };
  let cur = device, which = after ? 'after' : 'before';
  const sum = counts ? `${counts.added} added, ${counts.changed} changed, ${counts.removed} removed` : before ? 'Deleted: there is no after' : 'New: there is no before';
  host.innerHTML = `<div class="pv-cmp pv-cmp-${layout}">
    <div class="pv-bar"><span class="pv-seg pv-dev">${deviceButtons()}</span>
      ${layout === 'toggle' && before && after ? '<span class="pv-seg pv-side"><button data-side="before">Before</button><button data-side="after">After</button></span>' : ''}
      <span class="pv-key"><i class="k-new"></i>added <i class="k-chg"></i>changed <i class="k-del"></i>removed</span><span class="hint">${esc(sum)}. Placeholder data; every widget shown.</span></div>
    <div class="pv-sides">${layout === 'side' ? '<div class="pv-col"><div class="pv-t">Before</div><div class="pv-box" data-s="before"></div></div><div class="pv-col"><div class="pv-t">After</div><div class="pv-box" data-s="after"></div></div>' : '<div class="pv-col"><div class="pv-box" data-s="one"></div></div>'}</div></div>`;
  // drag to pan, pinch to zoom (panzoom.js): both sides alike, on top of their fit
  const sides = host.querySelector('.pv-sides');
  let zoom = 1;
  const avail = () => {
    const cs = getComputedStyle(sides), n = host.querySelectorAll('.pv-box').length;
    return (sides.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (n - 1) * (parseFloat(cs.columnGap) || 0)) / n;
  };
  const pz = panZoom(sides, { get: () => zoom, set: (z) => { zoom = z; for (const f of frames) f.fit(); }, target: (el) => el || sides.querySelector('.pv-frame'), min: 0.5, max: 4 });
  const frames = [...host.querySelectorAll('.pv-box')].map((b) => ({ s: b.dataset.s, ...frameIn(b, () => cur, onPick && ((id, ids) => onPick(id, b.dataset.s === 'one' ? which : b.dataset.s, ids)), { avail, zoom: () => zoom, onLoad: (iframe, frame) => pz.frame(iframe, frame) }) }));
  const draw = async () => {
    host.querySelectorAll('[data-dev]').forEach((b) => b.classList.toggle('on', b.dataset.dev === cur));
    host.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === which));
    for (const f of frames) {
      const side = f.s === 'one' ? which : f.s;
      const doc = side === 'before' ? before : after;
      f.fit();
      if (!doc) { f.show(`<p style="font:13px system-ui;color:#6b7280;padding:16px">${side === 'before' ? 'Did not exist before.' : 'Deleted.'}</p>`); continue; }
      await f.show(previewHtml(doc, kind, { api, device: cur, rev: side === 'before' ? revBefore : revAfter, marks: marks[side] }));
    }
  };
  host.querySelector('.pv-dev').addEventListener('click', (e) => { if (e.target.dataset.dev) { cur = e.target.dataset.dev; saveDevice(cur); draw(); } });
  host.querySelector('.pv-side')?.addEventListener('click', (e) => { if (e.target.dataset.side) { which = e.target.dataset.side; draw(); } });
  draw();
  return { counts };
}
