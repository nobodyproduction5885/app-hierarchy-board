/** A retained obstruction for one real backup-error test in a new private profile. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { acceptanceIdentifier } from './native-live-config.mjs';

const pathKey = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
function ordinaryDirectory(info) {
  assert.ok(info.isDirectory() && !info.isSymbolicLink(), 'ordinary private profile directory required');
}
function sameFile(actual, expected) {
  assert.equal(actual.dev, expected.dev, 'private filesystem device changed');
  assert.equal(actual.ino, expected.ino, 'private filesystem identity changed');
}

export async function createNativeBackupErrorFixture(dataDir, nonce) {
  assert.ok(isAbsolute(dataDir));
  const logicalDir = resolve(dataDir);
  assert.equal(basename(logicalDir), acceptanceIdentifier(nonce), 'exact disposable native profile required');
  // Windows packaged processes can resolve APPDATA into a package namespace.
  // Pin the observed physical directory, preserving the exact random identity;
  // symlinks, different profiles and changed mappings still fail closed.
  const canonicalDir = await fs.realpath(logicalDir);
  assert.equal(basename(canonicalDir), acceptanceIdentifier(nonce), 'canonical disposable profile identity mismatch');
  const directoryIdentity = await fs.lstat(canonicalDir);
  ordinaryDirectory(directoryIdentity);
  const verifyProfile = async () => {
    assert.equal(pathKey(await fs.realpath(logicalDir)), pathKey(canonicalDir), 'private profile mapping changed');
    assert.equal(pathKey(await fs.realpath(canonicalDir)), pathKey(canonicalDir), 'canonical private profile changed');
    for (const directory of [logicalDir, canonicalDir]) {
      const info = await fs.lstat(directory);
      ordinaryDirectory(info);
      sameFile(info, directoryIdentity);
    }
  };
  await verifyProfile();
  const path = join(canonicalDir, 'backups');
  const retainedName = 'native-backup-error-' + nonce + '.private.txt';
  const retainedPath = join(canonicalDir, retainedName);
  assert.equal(relative(canonicalDir, path), 'backups');
  assert.equal(relative(canonicalDir, retainedPath), retainedName);
  const marker = 'Native acceptance backup failure fixture ' + nonce + '\n';
  // wx refuses existing files, symlinks and directories. Never overwrite backups.
  await fs.writeFile(path, marker, { encoding: 'utf8', flag: 'wx' });
  const original = await fs.lstat(path);
  return async () => {
    await verifyProfile();
    const current = await fs.lstat(path);
    assert.ok(current.isFile() && !current.isSymbolicLink());
    sameFile(current, original);
    assert.equal(await fs.readFile(path, 'utf8'), marker, 'obstruction identity changed; preserve it and stop');
    assert.equal(pathKey(await fs.realpath(path)), pathKey(path));
    await assert.rejects(fs.lstat(retainedPath), error => error.code === 'ENOENT', 'retained evidence must be new');
    await fs.rename(path, retainedPath);
    assert.equal(await fs.readFile(retainedPath, 'utf8'), marker);
    await assert.rejects(fs.lstat(path), error => error.code === 'ENOENT');
    return retainedPath;
  };
}
