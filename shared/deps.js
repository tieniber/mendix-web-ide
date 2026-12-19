// The layouts and snippets a page draws, followed through layouts and snippets of their own. Used
// by the page preview in the browser and by the generator, which captures the same documents into a
// review file. load(kind, qn) gives a document's model (or nothing); the result maps each
// qualified name to its model.
export async function previewDeps(doc, load) {
  const docs = new Map();
  const want = [];
  const scan = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(scan);
    if (o.$Type === 'Forms$SnippetCall' && o.Form) want.push(['snippet', o.Form]);
    if (o.$Type === 'Forms$LayoutCall' && o.Form) want.push(['layout', o.Form]);
    for (const k in o) if (k !== 'Type') scan(o[k]);
  };
  scan(doc);
  const seen = new Set();
  // level by level: everything a level names is asked for at once, in the order it was named
  while (want.length) {
    const level = want.splice(0).filter(([, qn]) => !seen.has(qn) && seen.add(qn));
    const got = await Promise.all(level.map(async ([kind, qn]) => [qn, await load(kind, qn)]));
    for (const [qn, d] of got) if (d) { docs.set(qn, d); scan(d); }
  }
  return docs;
}
