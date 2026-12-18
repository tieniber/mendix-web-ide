// Dependency-free MDL code editor: a transparent <textarea> over a highlighted <pre>, with a gutter.

const KW = new Set(`mdl create modify or replace alter drop describe show microflow nanoflow page snippet layout entity
persistent non-persistent association enumeration constant module role folder begin end if then else elsif return
call retrieve from where commit delete rollback change set declare loop for each in while break continue log show
message validation feedback close open with as and or not empty true false null of list count sum avg min max
grant revoke to on access read write create_ delete_ java javascript action rule workflow layoutgrid row column
container datagrid dataview listview textbox textarea button actionbutton dynamictext title param params join merge
by asc desc limit offset is new view select order group having distinct`.split(/\s+/));

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function highlight(src) {
  const re = /(\/\*[\s\S]*?(?:\*\/|$)|--[^\n]*|\/\/[^\n]*)|('(?:[^'\\]|\\.|'')*'?|"(?:[^"\\]|\\.)*"?)|(\$[A-Za-z_][\w/]*)|(@[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w-]*)/g;
  let out = '', last = 0, m;
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index));
    const [t] = m;
    if (m[1]) out += `<span class="tk-com">${esc(t)}</span>`;
    else if (m[2]) out += `<span class="tk-str">${esc(t)}</span>`;
    else if (m[3]) out += `<span class="tk-var">${esc(t)}</span>`;
    else if (m[4]) out += `<span class="tk-ann">${esc(t)}</span>`;
    else if (m[5]) out += `<span class="tk-num">${esc(t)}</span>`;
    else if (KW.has(t.toLowerCase())) out += `<span class="tk-kw">${esc(t)}</span>`;
    else out += esc(t);
    last = re.lastIndex;
  }
  return out + esc(src.slice(last));
}

export function createEditor(text, onChange, { readOnly = false } = {}) {
  const root = document.createElement('div');
  root.className = 'code';
  root.innerHTML = `<div class="gutter"></div><div class="ed"><pre aria-hidden="true"></pre><textarea spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="MDL source"></textarea></div>`;
  const gutter = root.querySelector('.gutter');
  const pre = root.querySelector('pre');
  const ta = root.querySelector('textarea');
  let errorLines = new Set();

  const paint = () => {
    const v = ta.value;
    const n = v.split('\n').length;
    let g = '';
    for (let i = 1; i <= n; i++) g += (errorLines.has(i) ? `<span class="e">${i}</span>` : i) + '\n';
    gutter.innerHTML = g;
    pre.innerHTML = highlight(v) + '\n';
    sync();
  };
  const sync = () => {
    pre.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
    gutter.scrollTop = ta.scrollTop;
  };
  ta.value = text;
  ta.readOnly = readOnly;
  ta.addEventListener('input', () => { paint(); onChange?.(ta.value); });
  ta.addEventListener('scroll', sync);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart, en = ta.selectionEnd;
      ta.setRangeText('  ', s, en, 'end');
      ta.dispatchEvent(new Event('input'));
    }
  });
  paint();

  return {
    el: root,
    get value() { return ta.value; },
    set value(v) { ta.value = v; paint(); },
    setErrors(lines) { errorLines = new Set(lines); paint(); },
    goto(line) {
      const lines = ta.value.split('\n');
      const pos = lines.slice(0, line - 1).reduce((a, l) => a + l.length + 1, 0);
      ta.focus();
      ta.setSelectionRange(pos, pos + (lines[line - 1]?.length || 0));
      ta.scrollTop = Math.max(0, (line - 6) * 18);
    },
  };
}
