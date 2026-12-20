import fs from 'node:fs';
import { decodeUnit } from '../core/bson.mjs';
import { loadIndex, unitFile, unitFor } from '../model.mjs';

// ---------- who can access ----------

function userRolesByModuleRole() {
  const ix = loadIndex();
  const map = new Map();
  for (const u of ix.units.values()) {
    if (u.type !== 'Security$ProjectSecurity') continue;
    const doc = decodeUnit(fs.readFileSync(unitFile(u.id)));
    for (const ur of doc.UserRoles || []) for (const mr of ur.ModuleRoles || []) (map.get(mr) || map.set(mr, []).get(mr)).push(ur.Name);
    return { map, level: doc.SecurityLevel || '' };
  }
  return { map, level: '' };
}

function access(kind, qn, entity) {
  const { map, level } = userRolesByModuleRole();
  const roles = (list) => (list || []).map((r) => ({ role: r, userRoles: map.get(r) || [] }));
  if (kind === 'domainmodel' && entity) {
    const dm = unitFor('domainmodel', qn);
    const e = (dm?.doc.Entities || []).find((x) => x.Name === entity);
    if (!e) return { error: 'no such entity' };
    const gen = (e.MaybeGeneralization || e.Generalization)?.Generalization;
    if (gen && !(e.AccessRules || []).length) return { level, inherits: gen, rules: [] };
    return {
      level, persistable: e.MaybeGeneralization?.Persistable ?? e.Generalization?.Persistable ?? null,
      rules: (e.AccessRules || []).map((a) => ({
        roles: roles(a.AllowedModuleRoles), create: !!a.AllowCreate, delete: !!a.AllowDelete, defaultRights: a.DefaultMemberAccessRights || '',
        xpath: a.XPathConstraint || '', members: (a.MemberAccesses || []).map((m) => ({ name: String(m.Attribute || m.Association).split('.').pop(), rights: m.AccessRights })),
      })),
    };
  }
  const u = unitFor(kind, qn);
  if (!u) return { error: 'no such document' };
  if (!('AllowedModuleRoles' in u.doc)) return { level, none: true };
  return { level, roles: roles(u.doc.AllowedModuleRoles) };
}

export { access };
