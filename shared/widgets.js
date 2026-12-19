// What a page's widgets are, read from the stored unit: which objects are widgets, their text and
// kind, and a data type's name. No DOM here: the server and both pages use it.

const short = (qn) => String(qn || '').split('.').pop();
const humanize = (t) => short(String(t).split('$').pop()).replace(/Action$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

export function textOf(t) {
  // Texts$Text → first translation
  if (!t || typeof t !== 'object') return '';
  if (t.$Type === 'Texts$Text') return t.Items?.[0]?.Text ?? '';
  if (t.Template) return textOf(t.Template);
  if (t.Caption) return textOf(t.Caption);
  return '';
}

const STRUCTURAL = new Set(['Forms$LayoutGridRow', 'Forms$LayoutGridColumn', 'Forms$FormCallArgument']);
const SKIP_KEYS = new Set(['Appearance', 'Type', 'ConditionalVisibilitySettings', 'ConditionalEditabilitySettings']);

const isWidget = (o) => o && typeof o === 'object' && typeof o.$Type === 'string' &&
  ((/^(Forms|CustomWidgets|Pages|Pending)\$/.test(o.$Type) && typeof o.Name === 'string' && o.$Type !== 'Forms$LayoutCall' && !/(Parameter|LocalVariable|Variable)$/.test(o.$Type)) || STRUCTURAL.has(o.$Type));

export function childWidgets(o) {
  const out = [];
  const visit = (v, key) => {
    if (SKIP_KEYS.has(key)) return;
    if (Array.isArray(v)) v.forEach((x) => visit(x));
    else if (v && typeof v === 'object') {
      if (isWidget(v)) out.push(v);
      else for (const [k, x] of Object.entries(v)) visit(x, k);
    }
  };
  // a data view's footer shows below its body, as in Studio Pro
  const keys = Object.keys(o).filter((k) => k !== '$ID' && k !== '$Type').sort((a, b) => (a === 'FooterWidgets') - (b === 'FooterWidgets'));
  for (const k of keys) visit(o[k], k);
  return out;
}

export function widgetText(o) {
  if (o.__text != null) return o.__text;
  for (const k of ['Caption', 'Content', 'Label', 'ButtonCaption', 'LabelTemplate']) {
    const t = textOf(o[k]);
    if (t) return t;
  }
  if (o.$Type === 'Forms$FormCallArgument') return short(o.Parameter);
  if (o.Weight != null && o.$Type === 'Forms$LayoutGridColumn') return o.Weight > 0 ? `col ${o.Weight}` : 'col auto';
  return '';
}

export function widgetKind(o) {
  if (o.__kind) return o.__kind;
  if (o.$Type === 'CustomWidgets$CustomWidget') return short(o.Type?.WidgetId || 'Pluggable widget');
  return humanize(o.$Type);
}

// The type of a DataTypes$… value as Studio Pro prints it.
export function dataTypeName(t) {
  const k = String(t?.$Type || '').split('$').pop();
  return ({ BooleanType: 'Boolean', IntegerType: 'Integer/Long', LongType: 'Integer/Long', DecimalType: 'Decimal', FloatType: 'Decimal', StringType: 'String', DateTimeType: 'Date and time', BinaryType: 'Binary' })[k]
    ?? (k === 'ObjectType' ? t.Entity : k === 'ListType' ? `List of ${t.Entity}` : k === 'EnumerationType' ? t.Enumeration : '');
}

export { short, humanize, STRUCTURAL };
