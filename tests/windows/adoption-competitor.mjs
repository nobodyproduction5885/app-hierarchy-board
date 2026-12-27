import assert from 'node:assert/strict';
import { closeSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const [directory, scenario] = process.argv.slice(2);
const db = join(directory, 'workspace', 'workspace.sqlite');
writeFileSync(join(directory, 'child-ran'), scenario, { flag: 'wx' });
if (scenario === 'closed' || scenario === 'repeat') {
  const denied = [];
  for (const [name, attempt] of [
    ['write', () => closeSync(openSync(db, 'r+'))],
    ['rename', () => renameSync(db, db + '.moved')],
    ['delete', () => unlinkSync(db)],
  ]) {
    assert.throws(attempt, error => ['EACCES', 'EBUSY', 'EPERM'].includes(error.code));
    denied.push(name);
  }
  writeFileSync(join(directory, 'denied.json'), JSON.stringify(denied));
}
if (scenario === 'competing-sqlite') {
  assert.throws(() => {
    const writer = new DatabaseSync(db);
    try { writer.exec("UPDATE workspace SET payload='fixture write'"); } finally { writer.close(); }
  }, /readonly|read.only|open|locked|I\/O/i);
  writeFileSync(join(directory, 'denied.json'), JSON.stringify('sqlite-write-refused'));
}
if (scenario === 'late-journal') {
  writeFileSync(db + '-journal', 'transient closed fixture');
  unlinkSync(db + '-journal');
}
if (scenario === 'asset-mismatch') writeFileSync(join(directory, 'installed/resources/dist/index.html'), 'changed fixture');
if (scenario === 'unreviewed-extra') writeFileSync(join(directory, 'installed/unreviewed.txt'), 'extra fixture');
if (scenario === 'nonzero-exit') process.exitCode = 23;
