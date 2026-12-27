import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { backupWorkspace } from '../scripts/operator-core.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const harness = join(root, 'tests/windows/Invoke-AdoptionFixture.ps1');
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
function ledger(dir, output) {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(dir, path).replaceAll('\\', '/'), entry.isDirectory() ? 'directory' : sha(path)];
  });
  writeFileSync(output, JSON.stringify(Object.fromEntries(entries)));
}

function prepare(t, scenario) {
  const output = process.env.HIERARCHY_ADOPTION_FIXTURE_OUTPUT;
  const dir = mkdtempSync(join(output || tmpdir(), 'hb-adoption-' + scenario + '-'));
  if (!output) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = name => join(dir, name);
  for (const d of ['workspace', 'closed-copy', 'rollback', 'markers', 'evidence', 'installed/resources']) mkdirSync(path(d), { recursive: true });
  const store = new SQLiteStore(path('workspace'));
  try { store.transact(workspace => ({ workspace, mutated: true })); } finally { store.close(); }
  const workspace = path('workspace/workspace.sqlite');
  const offline = path('closed-copy/workspace.sqlite');
  cpSync(workspace, offline);
  const backup = backupWorkspace(offline, path('backup'), true);
  const dist = join(root, 'dist');
  cpSync(dist, path('installed/resources/dist'), { recursive: true });
  const installDir = path('installed'), builtExe = path('built.exe'), installer = path('candidate.fixture');
  const binary = path('installed/hierarchy-board.exe'), bundledNode = path('installed/hierarchy-node.exe');
  const license = path('installed/resources/NODE-LICENSE.txt'), previousExe = path('rollback/previous.exe');
  for (const file of [builtExe, installer, bundledNode, license, previousExe, path('prior-installer.fixture')]) writeFileSync(file, file);
  cpSync(builtExe, binary);
  const nodeSha256 = sha(bundledNode), nodeVersion = process.version, targetTriple = 'x86_64-pc-windows-msvc';
  writeFileSync(path('installed/resources/runtime-provenance.json'), JSON.stringify({ node: nodeVersion, target: targetTriple, nodeSha256 }));
  writeFileSync(path('installed/uninstall.exe'), 'reviewed generated fixture');
  writeFileSync(path('installed/legacy-retained.txt'), 'reviewed inherited fixture');
  const installedLedger = path('installed-ledger.json'), rollbackLedger = path('rollback-ledger.json');
  ledger(installDir, installedLedger);
  ledger(path('rollback'), rollbackLedger);
  const snapshot = path('backup/workspace-vacuum.sqlite'), manifest = join(dist, 'build-info.json');
  const plan = { schema: 'hierarchy-operator-install-v1', workspace, builtExe, installDir, installer, installerSha256: sha(installer),
    installedExeSha256: sha(binary), manifest, nodeVersion, targetTriple, nodeSha256, licenseSha256: sha(license),
    previousExe, previousExeSha256: sha(previousExe), snapshot, snapshotSha256: backup.snapshotSha256,
    workspaceSha256: backup.workspaceSha256, previousSnapshot: snapshot, previousSnapshotSha256: backup.snapshotSha256,
    protectedWindow: { node: process.execPath, nodeSha256: sha(process.execPath), evidenceDirectory: path('evidence'),
      markerDirectory: path('markers'), manifestSha256: sha(manifest), installedLedger, installedLedgerSha256: sha(installedLedger),
      rollbackDirectory: path('rollback'), rollbackLedger, rollbackLedgerSha256: sha(rollbackLedger),
      previousInstaller: path('prior-installer.fixture'), previousInstallerSha256: sha(path('prior-installer.fixture')) } };
  writeFileSync(path('fixture-plan.json'), JSON.stringify(plan));
  return { path, workspace, dir };
}

const refusals = ['running', 'ambiguous', 'existing-writer', 'journal', 'wal', 'shm', 'descriptor', 'baseline-changed', 'registry-ambiguous', 'unknown-provider'];
const outcomes = ['closed', 'competing-sqlite', 'late-journal', 'postflight-change', 'asset-mismatch', 'nonzero-exit', 'unknown-exit', 'repeat', 'unreviewed-extra'];
for (const scenario of [...refusals, ...outcomes]) {
  test('protected Windows adoption window / ' + scenario, { skip: process.platform !== 'win32' }, t => {
    const f = prepare(t, scenario);
    const run = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', harness, '-Directory', f.dir, '-Scenario', scenario],
      { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr + run.stdout);
    const observation = read(f.path('fixture-result.json'));
    const markers = readdirSync(f.path('markers'));
    if (refusals.includes(scenario)) {
      assert.equal(observation.refused, true);
      const reason = { running: /HOST_CHECK/, ambiguous: /HOST_CHECK/, 'unknown-provider': /HOST_CHECK/, 'existing-writer': /being used|another process|sharing/i,
        journal: /COMPANION/, wal: /COMPANION/, shm: /COMPANION/, descriptor: /COMPANION/, 'baseline-changed': /BASELINE_FILE_CHANGED/, 'registry-ambiguous': /HOST_CHECK/ };
      assert.match(observation.reason, reason[scenario]);
      assert.equal(markers.length, 0);
      assert.equal(existsSync(f.path('child-ran')), false);
      return;
    }
    const result = read(f.path('evidence/postflight.json'));
    assert.equal(markers.length, 1, markers.join(', '));
    assert.equal(result.attemptConsumed, true);
    assert.equal(result.gates.recovery.status, 'PASS');
    assert.equal(result.gates.rollback.status, 'PASS');
    assert.equal(result.gates.backup.status, 'PASS');
    assert.equal(result.gates.registration.status, 'PASS');
    assert.equal(result.gates.installedFiles.status, ['asset-mismatch', 'unreviewed-extra'].includes(scenario) ? 'FAIL' : 'PASS');
    if (scenario === 'unreviewed-extra') {
      assert.match(result.gates.installedFiles.reason, /INVENTORY_UNREVIEWED_EXTRA/);
      assert.equal(result.gates.installedBundle.status, 'PASS');
    }
    if (scenario === 'unknown-exit') {
      assert.equal(result.process.status, 'UNKNOWN');
      assert.equal(result.process.exitCode, null);
    } else {
      assert.equal(result.process.status, 'OBSERVED');
      assert.equal(result.process.exitCode, scenario === 'nonzero-exit' ? 23 : 0);
    }
    assert.deepEqual(read(f.path('evidence/process-return.json')), result.process);
    const sqliteRefusedWithActivity = scenario === 'competing-sqlite' && result.gates.immediate.status === 'FAIL';
    if (['late-journal', 'unknown-exit'].includes(scenario) || sqliteRefusedWithActivity) {
      assert.equal(result.gates.immediate.status, 'FAIL');
      assert.equal(result.gates.verifyInstall.status, 'UNKNOWN');
      assert.equal(result.gates.continuity.status, 'FAIL');
    } else {
      assert.equal(result.gates.immediate.status, 'PASS', JSON.stringify(result.gates.immediate));
      const before = read(f.path('evidence/pre.json')), after = read(f.path('evidence/immediate.json'));
      assert.equal(before.fileId, after.fileId);
      assert.equal(before.sha256, after.sha256);
      assert.equal(sha(f.path('evidence/immediate.sqlite')), sha(f.workspace));
      assert.ok(Date.parse(after.startedUtc) >= Date.parse(result.process.observedUtc));
      assert.equal(result.gates.continuity.status, scenario === 'postflight-change' ? 'FAIL' : 'PASS');
      if (scenario === 'asset-mismatch') {
        assert.match(result.gates.verifyInstall.reason, /INSTALLED_ASSET_CHANGED/);
        assert.equal(result.gates.installedBundle.status, 'FAIL');
      } else {
        assert.equal(result.gates.verifyInstall.status, 'PASS', JSON.stringify(result.gates.verifyInstall));
      }
    }
    const success = ['closed', 'repeat', 'competing-sqlite'].includes(scenario) && !sqliteRefusedWithActivity;
    assert.equal(result.status, success ? 'PASS' : 'FAIL', JSON.stringify(result));
    if (scenario === 'closed' || scenario === 'repeat') {
      assert.deepEqual(read(f.path('denied.json')), ['write', 'rename', 'delete']);
      assert.deepEqual(readdirSync(dirname(f.workspace)), ['workspace.sqlite']);
    }
    if (result.gates.verifyInstall.status !== 'UNKNOWN') {
      const proof = f.path('evidence/post-verify-install/return.json');
      assert.equal(read(proof).exitCode, scenario === 'asset-mismatch' ? 1 : 0);
      assert.ok(existsSync(f.path('evidence/post-verify-install/stdout.log')));
      assert.ok(existsSync(f.path('evidence/post-verify-install/stderr.log')));
    }
    if (scenario === 'closed') {
      const observed = sha(f.path('evidence/immediate.sqlite'));
      const later = new SQLiteStore(dirname(f.workspace));
      try { later.transact(workspace => { workspace.sequence++; return { workspace, mutated: true }; }); }
      finally { later.close(); }
      assert.notEqual(sha(f.workspace), observed);
      assert.equal(sha(f.path('evidence/immediate.sqlite')), observed);
    }
    if (scenario === 'competing-sqlite') assert.equal(read(f.path('denied.json')), 'sqlite-write-refused');
    if (scenario === 'repeat') assert.match(observation.repeatReason, /ATTEMPT_ALREADY_CONSUMED/);
  });
}

test('two concurrent Windows adoption windows consume one attempt', { skip: process.platform !== 'win32' }, async t => {
  const first = prepare(t, 'race-first'), second = prepare(t, 'race-second');
  const firstPlan = read(first.path('fixture-plan.json'));
  firstPlan.protectedWindow.evidenceDirectory = second.path('evidence');
  writeFileSync(second.path('fixture-plan.json'), JSON.stringify(firstPlan));
  const barrier = first.path('barrier');
  mkdirSync(barrier);
  async function controller(f) {
    const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-File', harness, '-Directory', f.dir, '-Scenario', 'race'],
      { cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HIERARCHY_ADOPTION_RACE_ROOT: barrier } });
    let diagnostic = '';
    child.stderr.on('data', data => { diagnostic += data; });
    const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(60000) });
    assert.equal(code, 0, diagnostic);
    return read(f.path('fixture-result.json'));
  }
  const results = await Promise.all([controller(first), controller(second)]);
  assert.equal(results.filter(r => r.refused).length, 1);
  assert.match(results.find(r => r.refused).reason, /exists|consumed/i);
  assert.equal(readdirSync(first.path('markers')).length, 1);
  const completed = [first, second].filter(f => existsSync(f.path('child-ran')));
  assert.equal(completed.length, 1);
  assert.equal(read(completed[0].path('evidence/postflight.json')).status, 'PASS');
});
