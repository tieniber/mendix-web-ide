// Every kind of model document the IDE and MxReview know, in one table, read by their servers and
// their pages: adding a kind is one line here. A type that is not in it goes by the last part of its
// name in lower case, and has no picture.
//
//   type      the model $Type its units have (when it is not just the lowercased last part)
//   badge     [text, colour] for lists
//   view      what its picture tab draws: 'flow' (Picture + Steps), 'preview' (Preview + Structure),
//             'domain', 'enum', 'overview' (settings, navigation, security tables); none: Text only
//   page      drawn inside its layout, like a page
//   doc       a document with neither (the rest without type or view are badges only)
//   label     a project-level document's name in lists
//
// The order is what a reviewer looks at first: a review that hits its size limit keeps the earlier
// kinds. The badge-only kinds at the end are the parts the configuration overviews list.
const TABLE = [
  ['domainmodel', { type: 'DomainModels$DomainModel', badge: ['DM', '#16a34a'], view: 'domain' }],
  ['page', { type: 'Forms$Page', badge: ['PG', '#7c3aed'], view: 'preview', page: true }],
  ['microflow', { type: 'Microflows$Microflow', badge: ['MF', '#0ea5e9'], view: 'flow' }],
  ['nanoflow', { type: 'Microflows$Nanoflow', badge: ['NF', '#06b6d4'], view: 'flow' }],
  ['rule', { type: 'Microflows$Rule', badge: ['RU', '#0891b2'], view: 'flow' }],
  ['snippet', { type: 'Forms$Snippet', badge: ['SN', '#a855f7'], view: 'preview' }],
  ['layout', { type: 'Forms$Layout', badge: ['LY', '#8b5cf6'], view: 'preview' }],
  ['pagetemplate', { type: 'Forms$PageTemplate', badge: ['PT', '#7c3aed'], view: 'preview', page: true }],
  ['buildingblock', { type: 'Forms$BuildingBlock', badge: ['BB', '#a855f7'], view: 'preview' }],
  ['workflow', { badge: ['WF', '#0d9488'], doc: true }],
  ['settings', { type: 'Settings$ProjectSettings', badge: ['ST', '#344054'], view: 'overview', label: 'Project settings' }],
  ['navigation', { type: 'Navigation$NavigationDocument', badge: ['NV', '#344054'], view: 'overview', label: 'Navigation' }],
  ['projectsecurity', { type: 'Security$ProjectSecurity', badge: ['SE', '#b42318'], view: 'overview', label: 'Project security' }],
  ['modulesecurity', { type: 'Security$ModuleSecurity', badge: ['MS', '#b42318'], view: 'overview' }],
  ['enumeration', { type: 'Enumerations$Enumeration', badge: ['EU', '#ca8a04'], view: 'enum' }],
  ['constant', { type: 'Constants$Constant', badge: ['CO', '#64748b'] }],
  ['javaaction', { badge: ['JA', '#b45309'], doc: true }],
  ['javascriptaction', { badge: ['JV', '#a16207'], doc: true }],
  ['importmapping', { badge: ['IM', '#475467'], doc: true }],
  ['exportmapping', { badge: ['EM', '#475467'], doc: true }],
  ['jsonstructure', { badge: ['JS', '#475467'], doc: true }],
  ['publishedrestservice', { badge: ['RS', '#475467'], doc: true }],
  ['scheduledevent', { badge: ['SC', '#475467'], doc: true }],
  ['regularexpression', { badge: ['RX', '#475467'], doc: true }],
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
export const PROJECT_LABEL = Object.fromEntries(TABLE.filter(([, k]) => k.label).map(([n, k]) => [n, k.label]));
export const KIND_RANK = TABLE.filter(([, k]) => k.type || k.view || k.doc).map(([n]) => n);
export const badgeOf = (kind) => DOC_KINDS.get(kind)?.badge || [String(kind || '?').slice(0, 2).toUpperCase(), '#64748b'];
