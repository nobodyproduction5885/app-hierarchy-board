import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { acceptanceIdentifier, PRODUCTION_ID } from './native-live-config.mjs';
import { createNativeBackupErrorFixture } from './native-live-backup-fixture.mjs';

async function profile(t) {
  const root = await mkdtemp(join(tmpdir(), 'hierarchy-native-backup-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nonce = '0123456789abcdef';
  const dataDir = join(root, acceptanceIdentifier(nonce));
  await mkdir(dataDir);
  return { dataDir, nonce };
}

test('backup error fixture blocks directory creation and retains its exact marker before real backup', async t => {
  const { dataDir, nonce } = await profile(t);
  const retain = await createNativeBackupErrorFixture(dataDir, nonce);
  await assert.rejects(mkdir(join(dataDir, 'backups'), { recursive: true }), error => error.code === 'EEXIST');
  const retained = await retain();
  assert.match(await readFile(retained, 'utf8'), /Native acceptance backup failure fixture/);
  await mkdir(join(dataDir, 'backups'));
});

test('backup error fixture refuses an existing backup directory without altering it', async t => {
  const { dataDir, nonce } = await profile(t);
  await mkdir(join(dataDir, 'backups'));
  await writeFile(join(dataDir, 'backups', 'preserved.sqlite'), 'retained evidence');
  await assert.rejects(createNativeBackupErrorFixture(dataDir, nonce), error => error.code === 'EEXIST');
  assert.equal(await readFile(join(dataDir, 'backups', 'preserved.sqlite'), 'utf8'), 'retained evidence');
});

test('backup error fixture refuses changed markers and destinations without overwriting either', async t => {
  const { dataDir, nonce } = await profile(t);
  const retain = await createNativeBackupErrorFixture(dataDir, nonce);
  const path = join(dataDir, 'backups');
  const original = await readFile(path, 'utf8');
  await writeFile(path, 'changed');
  await assert.rejects(retain(), /obstruction identity changed/);
  await writeFile(path, original);
  const destination = join(dataDir, 'native-backup-error-' + nonce + '.private.txt');
  await writeFile(destination, 'earlier evidence');
  await assert.rejects(retain());
  assert.equal(await readFile(destination, 'utf8'), 'earlier evidence');
  assert.equal(await readFile(path, 'utf8'), original);
});

async function redirectedProfile(t) {
  const fixture = await profile(t);
  const canonical = join(dirname(fixture.dataDir), 'package-namespace', acceptanceIdentifier(fixture.nonce));
  await mkdir(canonical, { recursive: true });
  const originalRealpath = fs.realpath.bind(fs);
  const originalLstat = fs.lstat.bind(fs);
  let mapping = canonical;
  // Model the OS name-resolution boundary; actual native execution separately
  // verifies this against Windows' packaged APPDATA view.
  t.mock.method(fs, 'realpath', path => path === fixture.dataDir ? Promise.resolve(mapping) : originalRealpath(path));
  t.mock.method(fs, 'lstat', path => originalLstat(path === fixture.dataDir ? mapping : path));
  return { ...fixture, canonical, changeMapping: path => { mapping = path; } };
}

test('backup fixture supports a pinned package namespace with the same exact private profile identity', async t => {
  const { dataDir, canonical, nonce } = await redirectedProfile(t);
  const retain = await createNativeBackupErrorFixture(dataDir, nonce);
  const marker = await readFile(join(canonical, 'backups'), 'utf8');
  const retained = await retain();
  assert.equal(dirname(retained), canonical);
  assert.equal(await readFile(retained, 'utf8'), marker);
});

test('backup fixture rejects a changed private mapping and preserves the original marker', async t => {
  const { dataDir, canonical, nonce, changeMapping } = await redirectedProfile(t);
  const retain = await createNativeBackupErrorFixture(dataDir, nonce);
  const original = await readFile(join(canonical, 'backups'), 'utf8');
  changeMapping(join(dirname(canonical), 'other', acceptanceIdentifier(nonce)));
  await assert.rejects(retain(), /private profile mapping changed/);
  assert.equal(await readFile(join(canonical, 'backups'), 'utf8'), original);
});

test('backup fixture rejects a redirect to the production identity before any fixture write', async t => {
  const { dataDir, canonical, nonce, changeMapping } = await redirectedProfile(t);
  changeMapping(join(dirname(canonical), PRODUCTION_ID));
  await assert.rejects(createNativeBackupErrorFixture(dataDir, nonce), /canonical disposable profile identity mismatch/);
  await assert.rejects(readFile(join(canonical, 'backups')), error => error.code === 'ENOENT');
});
