// Every kind of model document MxReview knows, in one table: the generator (node) and the review
// page (browser) both read it, so adding a kind is one line here.
//
//   type      the model $Type its units have (when it is not just the lowercased last part)
//   badge     [text, colour] for lists
//   view      what its picture tab draws: 'flow' (Picture + Steps), 'preview' (Preview + Structure),
//             'domain', 'enum', 'overview' (settings, navigation, security tables); none: Text only
//   page      drawn inside its layout, like a page
//   describe  mxcli DESCRIBE keyword for the Text tab; true: mxcli has one, but our text reads better
//   label     a project-level document's name in lists
//
// The order is what a reviewer looks at first: a review that hits its size limit keeps the earlier
// kinds. Kinds without `type` or `view` that are listed after the documents are badges only (the
// parts the configuration overviews list).
const TABLE = [
  ['domainmodel', { type: 'DomainModels$DomainModel', badge: ['DM', '#16a34a'], view: 'domain' }],
  ['page', { type: 'Forms$Page', badge: ['PG', '#7c3aed'], view: 'preview', page: true, describe: 'PAGE' }],
  ['microflow', { type: 'Microflows$Microflow', badge: ['MF', '#0ea5e9'], view: 'flow', describe: 'MICROFLOW' }],
  ['nanoflow', { type: 'Microflows$Nanoflow', badge: ['NF', '#06b6d4'], view: 'flow', describe: 'NANOFLOW' }],
  ['rule', { type: 'Microflows$Rule', badge: ['RU', '#0891b2'], view: 'flow', describe: 'RULE' }],
  ['snippet', { type: 'Forms$Snippet', badge: ['SN', '#a855f7'], view: 'preview', describe: 'SNIPPET' }],
  ['layout', { type: 'Forms$Layout', badge: ['LY', '#8b5cf6'], view: 'preview', describe: 'LAYOUT' }],
  ['pagetemplate', { type: 'Forms$PageTemplate', badge: ['PT', '#7c3aed'], view: 'preview', page: true }],
  ['buildingblock', { type: 'Forms$BuildingBlock', badge: ['BB', '#a855f7'], view: 'preview', describe: 'BUILDING BLOCK' }],
  ['workflow', { badge: ['WF', '#0d9488'], describe: 'WORKFLOW' }],
  ['settings', { type: 'Settings$ProjectSettings', badge: ['ST', '#344054'], view: 'overview', describe: true, label: 'Project settings' }],
  ['navigation', { type: 'Navigation$NavigationDocument', badge: ['NV', '#344054'], view: 'overview', describe: true, label: 'Navigation' }],
  ['projectsecurity', { type: 'Security$ProjectSecurity', badge: ['SE', '#b42318'], view: 'overview', describe: true, label: 'Project security' }],
  ['modulesecurity', { type: 'Security$ModuleSecurity', badge: ['MS', '#b42318'], view: 'overview' }],
  ['enumeration', { type: 'Enumerations$Enumeration', badge: ['EU', '#ca8a04'], view: 'enum', describe: 'ENUMERATION' }],
  ['constant', { type: 'Constants$Constant', badge: ['CO', '#64748b'], describe: 'CONSTANT' }],
  ['javaaction', { badge: ['JA', '#b45309'], describe: 'JAVA ACTION' }],
  ['javascriptaction', { badge: ['JV', '#a16207'], describe: 'JAVASCRIPT ACTION' }],
  ['importmapping', { badge: ['IM', '#475467'], describe: 'IMPORT MAPPING' }],
  ['exportmapping', { badge: ['EM', '#475467'], describe: 'EXPORT MAPPING' }],
  ['jsonstructure', { badge: ['JS', '#475467'], describe: 'JSON STRUCTURE' }],
  ['publishedrestservice', { badge: ['RS', '#475467'], describe: 'PUBLISHED REST SERVICE' }],
  ['scheduledevent', { badge: ['SC', '#475467'], describe: 'SCHEDULED EVENT' }],
  ['regularexpression', { badge: ['RX', '#475467'], describe: 'REGULAR EXPRESSION' }],
  ['systemtexts', { type: 'Texts$SystemTextCollection', badge: ['TX', '#475467'], label: 'System texts' }],
  // parts of documents, for the configuration overviews' badges
  ['entity', { badge: ['EN', '#16a34a'] }],
  ['association', { badge: ['AS', '#16a34a'] }],
  ['navprofile', { badge: ['NV', '#475467'] }],
  ['userrole', { badge: ['UR', '#d92d20'] }],
  ['demouser', { badge: ['DU', '#f04438'] }],
];

export const DOC_KINDS = new Map(TABLE);
const kindsWhere = (f) => new Set(TABLE.filter(([, k]) => f(k)).map(([n]) => n));

const BY_TYPE = new Map(TABLE.filter(([, k]) => k.type).map(([n, k]) => [k.type, n]));
export const kindOfType = (t) => BY_TYPE.get(t) || String(t || '?').split('$').pop().toLowerCase();

export const FLOW_KINDS = kindsWhere((k) => k.view === 'flow');
export const PREVIEW_KINDS = kindsWhere((k) => k.view === 'preview');
export const PAGE_KINDS = kindsWhere((k) => k.page);
export const PICTURE_KINDS = kindsWhere((k) => !!k.view);
export const viewOf = (kind) => DOC_KINDS.get(kind)?.view || null;
export const DESCRIBE = Object.fromEntries(TABLE.filter(([, k]) => k.describe).map(([n, k]) => [n, k.describe]));
export const PROJECT_LABEL = Object.fromEntries(TABLE.filter(([, k]) => k.label).map(([n, k]) => [n, k.label]));
export const KIND_RANK = TABLE.filter(([, k]) => k.type || k.view || k.describe).map(([n]) => n);
export const badgeOf = (kind) => DOC_KINDS.get(kind)?.badge || [String(kind || '?').slice(0, 2).toUpperCase(), '#64748b'];
