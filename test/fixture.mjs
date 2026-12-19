// A tiny Mendix project (MPR v2) written to a temp folder, for the tests: an .mpr index and a few
// units, encoded the way Studio Pro stores them (ids as little-endian GUID bytes, a marker before
// each array's items).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const guidLE = (g) => {
  const h = g.replace(/-/g, '');
  const b = Buffer.from(h, 'hex');
  return Buffer.concat([Buffer.from(b.subarray(0, 4)).reverse(), Buffer.from(b.subarray(4, 6)).reverse(), Buffer.from(b.subarray(6, 8)).reverse(), b.subarray(8)]);
};

const cstr = (s) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
function element(key, v) {
  const k = cstr(key);
  if (v === null || v === undefined) return Buffer.concat([Buffer.from([0x0a]), k]);
  if (typeof v === 'boolean') return Buffer.concat([Buffer.from([0x08]), k, Buffer.from([v ? 1 : 0])]);
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return Buffer.concat([Buffer.from([0x10]), k, i32(v)]);
    const d = Buffer.alloc(8); d.writeDoubleLE(v); return Buffer.concat([Buffer.from([0x01]), k, d]);
  }
  if (typeof v === 'string') {
    if (GUID.test(v)) return Buffer.concat([Buffer.from([0x05]), k, i32(16), Buffer.from([0]), guidLE(v)]);
    const s = cstr(v); return Buffer.concat([Buffer.from([0x02]), k, i32(s.length), s]);
  }
  if (Array.isArray(v)) return Buffer.concat([Buffer.from([0x04]), k, document([3, ...v], true)]);
  return Buffer.concat([Buffer.from([0x03]), k, document(v)]);
}
function document(o, isArray = false) {
  const body = Buffer.concat((isArray ? o.map((v, i) => [String(i), v]) : Object.entries(o)).map(([k, v]) => element(k, v)));
  return Buffer.concat([i32(body.length + 5), body, Buffer.from([0])]);
}
export const encodeUnit = (doc) => document(doc);

let n = 0;
export const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const text = (t) => ({ $ID: id(), $Type: 'Texts$Text', Items: [{ $ID: id(), $Type: 'Texts$Translation', LanguageCode: 'en_US', Text: t }] });

export function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mxide-test-'));
  const units = [];
  const add = (doc, container, containment) => { units.push({ doc, container, containment }); return doc.$ID; };
  const P = id();
  add({ $ID: P, $Type: 'Projects$Project' }, P, '');
  const M = add({ $ID: id(), $Type: 'Projects$ModuleImpl', Name: 'Shop', FromAppStore: false, NewSortIndex: 1.5 }, P, 'Modules');
  const customer = id(), order = id();
  add({ $ID: id(), $Type: 'DomainModels$DomainModel',
    Entities: [
      { $ID: customer, $Type: 'DomainModels$EntityImpl', Name: 'Customer', Location: '100;100', MaybeGeneralization: { $ID: id(), $Type: 'DomainModels$NoGeneralization', Persistable: true },
        Attributes: [{ $ID: id(), $Type: 'DomainModels$Attribute', Name: 'Name', NewType: { $ID: id(), $Type: 'DomainModels$StringAttributeType', Length: 200 } }], AccessRules: [] },
      { $ID: order, $Type: 'DomainModels$EntityImpl', Name: 'Order', Location: '400;100', MaybeGeneralization: { $ID: id(), $Type: 'DomainModels$NoGeneralization', Persistable: true },
        Attributes: [{ $ID: id(), $Type: 'DomainModels$Attribute', Name: 'Total', NewType: { $ID: id(), $Type: 'DomainModels$DecimalAttributeType' } }], AccessRules: [] },
    ],
    Associations: [{ $ID: id(), $Type: 'DomainModels$Association', Name: 'Order_Customer', ParentPointer: order, ChildPointer: customer, Type: 'Reference', Owner: 'Default' }],
    CrossAssociations: [] }, M, 'DomainModel');
  add({ $ID: id(), $Type: 'Security$ModuleSecurity', ModuleRoles: [{ $ID: id(), $Type: 'Security$ModuleRole', Name: 'User', Description: '' }] }, M, 'ModuleSecurity');
  const F = add({ $ID: id(), $Type: 'Projects$Folder', Name: 'Flows' }, M, 'Folders');
  const start = id(), act = id(), end = id();
  const flow = (from, to) => ({ $ID: id(), $Type: 'Microflows$SequenceFlow', OriginPointer: from, DestinationPointer: to, IsErrorHandler: false });
  const ids = { start, act, end };
  add({ $ID: id(), $Type: 'Microflows$Microflow', Name: 'ACT_Save', Documentation: 'Saves the order.', AllowedModuleRoles: ['Shop.User'],
    MicroflowReturnType: { $ID: id(), $Type: 'DataTypes$BooleanType' },
    ObjectCollection: { $ID: id(), $Type: 'Microflows$MicroflowObjectCollection', Objects: [
      { $ID: start, $Type: 'Microflows$StartEvent', RelativeMiddlePoint: '100;200', Size: '20;20' },
      { $ID: act, $Type: 'Microflows$ActionActivity', RelativeMiddlePoint: '300;200', Size: '120;60', Caption: 'Check the order',
        Action: { $ID: id(), $Type: 'Microflows$MicroflowCallAction', MicroflowCall: { $ID: id(), $Type: 'Microflows$MicroflowCall', Microflow: 'Shop.SUB_Check', ParameterMappings: [] }, ResultVariableName: 'Ok', UseReturnVariable: true } },
      { $ID: end, $Type: 'Microflows$EndEvent', RelativeMiddlePoint: '500;200', Size: '20;20', ReturnValue: '$Ok and $Order/Shop.Order_Customer != empty' },
      { $ID: id(), $Type: 'Microflows$MicroflowParameter', Name: 'Order', RelativeMiddlePoint: '100;80', Size: '30;30', VariableType: { $ID: id(), $Type: 'DataTypes$ObjectType', Entity: 'Shop.Order' } },
    ] },
    Flows: [flow(start, act), flow(act, end)] }, F, 'Documents');
  const s2 = id(), e2 = id();
  add({ $ID: id(), $Type: 'Microflows$Microflow', Name: 'SUB_Check', AllowedModuleRoles: [], MicroflowReturnType: { $ID: id(), $Type: 'DataTypes$BooleanType' },
    ObjectCollection: { $ID: id(), $Type: 'Microflows$MicroflowObjectCollection', Objects: [
      { $ID: s2, $Type: 'Microflows$StartEvent', RelativeMiddlePoint: '100;200', Size: '20;20' },
      { $ID: e2, $Type: 'Microflows$EndEvent', RelativeMiddlePoint: '300;200', Size: '20;20', ReturnValue: 'true' },
    ] },
    Flows: [flow(s2, e2)] }, F, 'Documents');
  add({ $ID: id(), $Type: 'Forms$Page', Name: 'Order_Edit', Url: 'orders/edit', Title: text('Edit the order'), AllowedModuleRoles: ['Shop.User'],
    FormCall: { $ID: id(), $Type: 'Forms$LayoutCall', Form: 'Shop.Main', Arguments: [{ $ID: id(), $Type: 'Forms$FormCallArgument', Parameter: 'Shop.Main.Content', Widgets: [
      { $ID: id(), $Type: 'Forms$ActionButton', Name: 'btnSave', CaptionTemplate: { $ID: id(), $Type: 'Forms$ClientTemplate', Template: text('Save the order') },
        Action: { $ID: id(), $Type: 'Forms$MicroflowAction', MicroflowSettings: { $ID: id(), $Type: 'Forms$MicroflowSettings', Microflow: 'Shop.ACT_Save' } } },
    ] }] } }, M, 'Documents');
  // how Order_Edit is reached by tapping: straight from Home (btnOpen), through a flow that calls
  // the flow that shows it (btnGo), and Home itself from a snippet (btnHome)
  const shows = (name, page) => ({ $ID: id(), $Type: 'Microflows$Microflow', Name: name, AllowedModuleRoles: [], MicroflowReturnType: { $ID: id(), $Type: 'DataTypes$VoidType' },
    ObjectCollection: { $ID: id(), $Type: 'Microflows$MicroflowObjectCollection', Objects: [
      { $ID: id(), $Type: 'Microflows$ActionActivity', RelativeMiddlePoint: '300;200', Size: '120;60', Caption: '',
        Action: page.includes('SUB_') ? { $ID: id(), $Type: 'Microflows$MicroflowCallAction', MicroflowCall: { $ID: id(), $Type: 'Microflows$MicroflowCall', Microflow: page, ParameterMappings: [] } }
          : { $ID: id(), $Type: 'Microflows$ShowFormAction', FormSettings: { $ID: id(), $Type: 'Forms$FormSettings', Form: page } } },
    ] }, Flows: [] });
  add(shows('SUB_Show', 'Shop.Order_Edit'), M, 'Documents');
  add(shows('ACT_Go', 'Shop.SUB_Show'), M, 'Documents');
  const button = (name, action) => ({ $ID: id(), $Type: 'Forms$ActionButton', Name: name, CaptionTemplate: { $ID: id(), $Type: 'Forms$ClientTemplate', Template: text(name) }, Action: { $ID: id(), ...action } });
  const opens = (page) => ({ $Type: 'Forms$FormAction', FormSettings: { $ID: id(), $Type: 'Forms$FormSettings', Form: page } });
  add({ $ID: id(), $Type: 'Forms$Page', Name: 'Home', Url: 'home', Title: text('Home'), AllowedModuleRoles: ['Shop.User'],
    FormCall: { $ID: id(), $Type: 'Forms$LayoutCall', Form: 'Shop.Main', Arguments: [{ $ID: id(), $Type: 'Forms$FormCallArgument', Parameter: 'Shop.Main.Content', Widgets: [
      { $ID: id(), $Type: 'Forms$DivContainer', Name: 'boxNav', Widgets: [
        button('btnOpen', opens('Shop.Order_Edit')),
        button('btnGo', { $Type: 'Forms$MicroflowAction', MicroflowSettings: { $ID: id(), $Type: 'Forms$MicroflowSettings', Microflow: 'Shop.ACT_Go' } }),
      ] },
    ] }] } }, M, 'Documents');
  add({ $ID: id(), $Type: 'Forms$Snippet', Name: 'Menu', Widgets: [button('btnHome', opens('Shop.Home'))] }, M, 'Documents');
  add({ $ID: id(), $Type: 'Security$ProjectSecurity', EnableDemoUsers: true, AdminPassword: 'adminsecret', SecurityLevel: 'CheckEverything',
    UserRoles: [{ $ID: id(), $Type: 'Security$UserRole', Name: 'Clerk', ModuleRoles: ['Shop.User'] }],
    DemoUsers: [{ $ID: id(), $Type: 'Security$DemoUserImpl', UserName: 'demo_clerk', Password: 'demosecret', UserRoles: ['Clerk'] }] }, P, 'ProjectDocuments');
  add({ $ID: id(), $Type: 'Navigation$NavigationDocument', Profiles: [{ $ID: id(), $Type: 'Navigation$NavigationProfile', Name: 'Responsive', Kind: 'Responsive',
    HomePage: { $ID: id(), $Type: 'Navigation$HomePage', Page: 'Shop.Order_Edit', Microflow: '' }, Menu: { $ID: id(), $Type: 'Menus$MenuItemCollection', Items: [] } }] }, P, 'ProjectDocuments');

  const mpr = path.join(root, 'Shop.mpr');
  const db = new DatabaseSync(mpr);
  db.exec('CREATE TABLE Unit (UnitID BLOB PRIMARY KEY NOT NULL, ContainerID BLOB, ContainmentName TEXT, TreeConflict LONG, ContentsHash TEXT, ContentsConflicts TEXT)');
  const ins = db.prepare('insert into Unit (UnitID, ContainerID, ContainmentName) values (?, ?, ?)');
  const files = {};
  for (const u of units) {
    const g = u.doc.$ID;
    const file = path.join(root, 'mprcontents', g.slice(0, 2), g.slice(2, 4), g + '.mxunit');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, encodeUnit(u.doc));
    ins.run(guidLE(g), guidLE(u.container), u.containment);
    files[u.doc.Name || u.doc.$Type] = file;
  }
  db.close();
  return { root, mpr, files, ids, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
