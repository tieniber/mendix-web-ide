#!/usr/bin/env python3
"""Build a small git repository with a Mendix MPR v2 model and a feature branch, for MxReview tests.

    python3 -I build-testapp.py <toolkit>/project-bin <toolkit>/tests/wave2/fixtures/mxpatch/model <out-dir>

The model is the mxcli-project-toolkit's captured fixture (27 units, Mendix 11). The branch
`feature` changes it the way a developer would, using the toolkit's order-preserving BSON codec:
a microflow annotation and an end-event position, a renamed attribute and a moved entity, a page
text, a deleted microflow, a copied microflow, and two non-model files.
"""
import os, shutil, sqlite3, subprocess, sys, uuid, hashlib, base64

codec_dir, model_dir, out = sys.argv[1:4]
sys.path.insert(0, codec_dir)
import mxunit_bson as B  # noqa: E402

def sh(*a): subprocess.run(a, cwd=out, check=True, stdout=subprocess.DEVNULL)
def git_commit(msg):
    sh('git', 'add', '-A')
    sh('git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', msg)

if os.path.exists(out): shutil.rmtree(out)
os.makedirs(out)
shutil.copytree(os.path.join(model_dir, 'mprcontents'), os.path.join(out, 'mprcontents'))
db = sqlite3.connect(os.path.join(out, 'TestApp.mpr'))
db.executescript(open(os.path.join(model_dir, 'TestApp.mpr.sql')).read())
db.commit(); db.close()
with open(os.path.join(out, 'README.md'), 'w') as f: f.write('# TestApp\n\nA test app.\n')
with open(os.path.join(out, '.gitignore'), 'w') as f: f.write('deployment/\n')
sh('git', 'init', '-q', '-b', 'main')
git_commit('Base model')
sh('git', 'checkout', '-q', '-b', 'feature')

def units():
    for root, _, fs in os.walk(os.path.join(out, 'mprcontents')):
        for n in fs:
            if not n.endswith('.mxunit'): continue
            p = os.path.join(root, n); d = B.load(p)
            yield p, d, {k: v for t, k, v in d}
def unit(type_, name=None):
    for p, d, m in units():
        if m.get('$Type') == type_ and (name is None or m.get('Name') == name): return p, d
    raise SystemExit(f'no {type_} {name}')
def walk(items, fn):
    for i, (t, k, v) in enumerate(items):
        r = fn(items, i, t, k, v)
        if t in (3, 4) and isinstance(v, list): walk(v, fn)
def get(items, key): return next(v for t, k, v in items if k == key)
def put(items, key, val):
    for i, (t, k, v) in enumerate(items):
        if k == key: items[i] = (t, k, val); return
    raise KeyError(key)
def rehash(p):
    uid = uuid.UUID(os.path.basename(p)[:-7])
    h = base64.b64encode(hashlib.sha256(open(p, 'rb').read()).digest()).decode()
    db = sqlite3.connect(os.path.join(out, 'TestApp.mpr'))
    db.execute('update Unit set ContentsHash=? where UnitID=?', (h, uid.bytes_le)); db.commit(); db.close()

# 1. microflow: a new annotation text, and the end event moved (layout only)
p, d = unit('Microflows$Microflow', 'MyFirstLogic')
def mf(items, i, t, k, v):
    if t == 3 and isinstance(v, list):
        typ = next((vv for tt, kk, vv in v if kk == '$Type'), None)
        if typ == 'Microflows$Annotation': put(v, 'Caption', 'Logs who opened the app. Reviewed in the MxReview test branch.')
        if typ == 'Microflows$EndEvent': put(v, 'RelativeMiddlePoint', '317;199')
walk(d, mf); B.dump(d, p); rehash(p)

# 2. domain model: rename Car.Model to ModelName, move VCar
p, d = unit('DomainModels$DomainModel')
def dm(items, i, t, k, v):
    if t == 3 and isinstance(v, list):
        names = {kk: vv for tt, kk, vv in v if tt == 2}
        if names.get('$Type') == 'DomainModels$Attribute' and names.get('Name') == 'Model': put(v, 'Name', 'ModelName')
        if names.get('$Type') == 'DomainModels$EntityImpl' and names.get('Name') == 'VCar': put(v, 'Location', '400;330')
walk(d, dm); B.dump(d, p); rehash(p)

# 3. page: the English text of the first dynamic text
p, d = unit('Forms$Page', 'Home_Web')
done = []
def pg(items, i, t, k, v):
    if done or not (t == 3 and isinstance(v, list)): return
    names = {kk: vv for tt, kk, vv in v if tt == 2}
    if names.get('$Type') == 'Texts$Translation' and names.get('LanguageCode') == 'en_US':
        put(v, 'Text', 'Welcome to the review test'); done.append(1)
walk(d, pg); B.dump(d, p); rehash(p)

# 4. delete a microflow
p, d = unit('Microflows$Microflow', 'ZzMxcliProbe_Trivial')
uid = uuid.UUID(os.path.basename(p)[:-7])
os.remove(p)
db = sqlite3.connect(os.path.join(out, 'TestApp.mpr')); db.execute('delete from Unit where UnitID=?', (uid.bytes_le,)); db.commit(); db.close()

# 5. add a microflow: a copy of ZzMxcliProbe_LoopSplit under a new id and name
p, d = unit('Microflows$Microflow', 'ZzMxcliProbe_LoopSplit')
src = uuid.UUID(os.path.basename(p)[:-7])
db = sqlite3.connect(os.path.join(out, 'TestApp.mpr'))
container, containment = db.execute('select ContainerID, ContainmentName from Unit where UnitID=?', (src.bytes_le,)).fetchone()
new = uuid.UUID('0badc0de-1234-4567-89ab-0123456789ab')
put(d, '$ID', B.Bin(get(d, '$ID').sub, new.bytes_le)); put(d, 'Name', 'ACT_LoopCopy')
np = os.path.join(out, 'mprcontents', str(new)[:2], str(new)[2:4], f'{new}.mxunit')
os.makedirs(os.path.dirname(np), exist_ok=True); B.dump(d, np)
db.execute('insert into Unit (UnitID, ContainerID, ContainmentName, TreeConflict, ContentsHash, ContentsConflicts) values (?,?,?,0,?,?)',
           (new.bytes_le, container, containment, base64.b64encode(hashlib.sha256(open(np, 'rb').read()).digest()).decode(), ''))
db.commit(); db.close()

# 6. other files
with open(os.path.join(out, 'README.md'), 'a') as f: f.write('\nChanged on the feature branch.\n')
os.makedirs(os.path.join(out, 'javasource', 'myfirstmodule', 'actions'), exist_ok=True)
with open(os.path.join(out, 'javasource', 'myfirstmodule', 'actions', 'Hello.java'), 'w') as f: f.write('package myfirstmodule.actions;\n\npublic class Hello {}\n')
# 7. re-save a microflow without changing it: the same fields in another order, as a newer Studio Pro
# or mxcli may write them. MxReview must leave it out of the changed list.
p, d = unit('Microflows$Microflow', 'RetrieveExamples')
d[:] = d[:2] + list(reversed(d[2:])); B.dump(d, p); rehash(p)
git_commit('Feature: review test changes')

# The branch `upgrade` stands in for a Mendix version upgrade: the version goes up and the converter
# adds the same new field to every microflow. One microflow also gets a real edit on top, which must
# stay in the list; the rest are grouped as converted by the upgrade.
sh('git', 'checkout', '-q', '-b', 'upgrade', 'main')
db = sqlite3.connect(os.path.join(out, 'TestApp.mpr'))
old_version = db.execute('select _ProductVersion from _MetaData').fetchone()[0]
db.execute('update _MetaData set _ProductVersion=?', ('11.99.0',)); db.commit(); db.close()
for p, d, m in list(units()):
    if m.get('$Type') != 'Microflows$Microflow': continue
    d.append((0x08, 'UseNewConverterField', False))
    if m.get('Name') == 'MyFirstLogic': walk(d, mf)
    B.dump(d, p); rehash(p)
git_commit(f'Upgrade from Mendix {old_version} to 11.99.0')
sh('git', 'checkout', '-q', 'main')
print(out)
