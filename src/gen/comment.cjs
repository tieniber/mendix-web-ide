// The pull request comment: one per PR, updated on every run (found by its marker).
const fs = require('node:fs');
const MARKER = '<!-- mxreview -->';
const WORD = { A: 'added', M: 'changed', D: 'deleted' };
const KIND = { microflow: 'Microflow', nanoflow: 'Nanoflow', page: 'Page', snippet: 'Snippet', layout: 'Layout', domainmodel: 'Domain model', enumeration: 'Enumeration', constant: 'Constant', settings: 'Settings', navigation: 'Navigation', projectsecurity: 'Security', modulesecurity: 'Module security', importmapping: 'Import mapping', exportmapping: 'Export mapping', jsonstructure: 'JSON structure', javaaction: 'Java action', javascriptaction: 'JavaScript action', buildingblock: 'Building block', pagetemplate: 'Page template', workflow: 'Workflow', scheduledevent: 'Scheduled event', regularexpression: 'Regular expression', menudocument: 'Menu', setupsettings: 'Setup settings', publishedrestservice: 'Published REST service', consumedrestservice: 'Consumed REST service', imagecollection: 'Image collection' };

function body(s, artifactUrl, runUrl) {
  const docs = s.documents || [];
  const lines = [MARKER, '### Mendix model changes', ''];
  if (!docs.length) lines.push('No model documents changed.');
  else {
    lines.push(`**${docs.length} document${docs.length === 1 ? '' : 's'}** changed${s.files?.length ? `, plus ${s.files.length} other file${s.files.length === 1 ? '' : 's'}` : ''}. Mendix ${s.mendix || '?'}.`, '');
    lines.push('| Module | Document | Kind | |', '|---|---|---|---|');
    for (const d of docs.slice(0, 60)) lines.push(`| ${d.module} | \`${d.qn.split('.').pop()}\` | ${KIND[d.kind] || d.kind} | ${WORD[d.status] || d.status} |`);
    if (docs.length > 60) lines.push(`| | … and ${docs.length - 60} more | | |`);
  }
  const aside = [];
  if (s.converted?.length) aside.push(`${s.converted.length} converted by the upgrade${s.upgrade ? ` from Mendix ${s.upgrade.from} to ${s.upgrade.to}` : ''} (the same automatic change in each)`);
  if (s.resaved?.length) aside.push(`${s.resaved.length} re-saved with no change to the model`);
  const nc = (s.documents || []).filter((d) => d.notCaptured).length + (s.files || []).filter((f) => f.notCaptured).length;
  const pp = (s.documents || []).filter((d) => d.previewPartial).length;
  const what = [nc && `${nc} ${nc === 1 ? 'is' : 'are'} listed in the review without contents`, pp && `${pp} page preview${pp === 1 ? '' : 's'} miss${pp === 1 ? 'es' : ''} some layouts or snippets`].filter(Boolean).join(', and ');
  if (what) lines.push('', `⚠️ Size limit: ${what}. The review stays under ${s.budget?.maxMb ?? '?'} MB (input \`max-size-mb\`), and the domain model, pages and flows come first.`);
  if (aside.length) lines.push('', `Not listed: ${aside.join('; ')}. The review names ${(s.converted?.length || 0) + (s.resaved?.length || 0) === 1 ? 'it' : 'them'}.`);
  lines.push('', artifactUrl
    ? `**[Download the visual review](${artifactUrl})**: unzip it and open \`mxreview.html\` in a browser (desktop or phone). Diagrams, page previews and step lists of every change.`
    : `The visual review is attached to [this workflow run](${runUrl}).`);
  lines.push('', `<sub>MxReview · ${String(s.base).slice(0, 7)} → ${String(s.head).slice(0, 7)}</sub>`);
  return lines.join('\n');
}

async function comment({ github, context, summaryFile, artifactUrl, runUrl }) {
  const s = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
  const { owner, repo } = context.repo;
  const issue_number = context.payload.pull_request.number;
  const text = body(s, artifactUrl, runUrl);
  const all = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number, per_page: 100 });
  const mine = all.find((c) => c.body?.startsWith(MARKER));
  if (mine) await github.rest.issues.updateComment({ owner, repo, comment_id: mine.id, body: text });
  else await github.rest.issues.createComment({ owner, repo, issue_number, body: text });
}

module.exports = { comment, body };
