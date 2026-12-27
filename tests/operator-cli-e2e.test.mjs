import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = join(root, 'scripts', 'operator.mjs');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fileSha = path => sha256(readFileSync(path));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hb-cli-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ownerDir = join(dir, 'workspace');
  mkdirSync(ownerDir);
  const workspace = join(ownerDir, 'workspace.sqlite');
  const db = new DatabaseSync(workspace);
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); PRAGMA user_version=1;');
    db.prepare('INSERT INTO workspace (id,payload) VALUES (1,?)')
      .run(JSON.stringify(createWorkspace()));
  } finally { db.close(); }
  return { dir, workspace, backupDir: join(dir, 'backup'), exportDir: join(dir, 'exports') };
}
function payloadDigest(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const raw = db.prepare('SELECT payload FROM workspace WHERE id=1').get()?.payload;
    assert.equal(typeof raw, 'string');
    return sha256(raw);
  } finally { db.close(); }
}
function invoke(...args) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  });
  assert.equal(result.error, undefined, 'subprocess did not start correctly');
  return result;
}
function ok(...args) {
  const result = invoke(...args);
  assert.equal(result.status, 0,
    'Expected CLI success (bounded stdout): ' + result.stdout.slice(0, 250) +
    '; stderr status prefix: ' + result.stderr.slice(0, 100));
  return JSON.parse(result.stdout);
}
function denied(code, ...args) {
  const result = invoke(...args);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp('HIERARCHY_OPERATOR_FAIL=' + code + '(?:\\r?\\n|$)'));
  assert.doesNotMatch(result.stderr, /Bearer |authorization:|super-secret/i);
}
function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { flag: 'wx' });
}

test('CLI end-to-end: inspect, dry-run, VACUUM snapshot, exports, and historical recovery', t => {
  const f = fixture(t), baseline = payloadDigest(f.workspace);
  const inspected = ok('inspect', '--workspace', f.workspace);
  assert.equal(inspected.status, 'PASS');
  assert.equal(inspected.boards, 1);
  assert.equal(inspected.workspaceSha256, baseline);
  const preview = ok('backup', '--workspace', f.workspace, '--out-dir', f.backupDir);
  assert.equal(preview.mode, 'DRY_RUN');
  assert.equal(preview.writes, 0);
  assert.equal(existsSync(f.backupDir), false);
  const stored = ok('backup', '--workspace', f.workspace, '--out-dir', f.backupDir, '--apply');
  assert.equal(stored.mode, 'APPLY');
  assert.equal(stored.boards, 1);
  assert.equal(stored.workspaceSha256, baseline);
  assert.equal(ok('verify-backup', '--out-dir', f.backupDir).liveMatch, false);
  assert.equal(ok('verify-backup', '--out-dir', f.backupDir, '--workspace', f.workspace).liveMatch, true);
  const exportPreview = ok('export', '--workspace', f.workspace, '--out-dir', f.exportDir);
  assert.equal(exportPreview.mode, 'DRY_RUN');
  assert.equal(existsSync(f.exportDir), false);
  const exported = ok('export', '--workspace', f.workspace, '--out-dir', f.exportDir, '--apply');
  assert.equal(exported.exports, 1);
  assert.equal(exported.historyIncluded, false);
  assert.equal(ok('verify-export', '--out-dir', f.exportDir, '--workspace', f.workspace).liveMatch, true);
  const oldExe = join(f.dir, 'prior.exe');
  write(oldExe, 'disposable-original-EXE-bytes');
  const snapshot = join(f.backupDir, 'workspace-vacuum.sqlite');
  const recovery = ok('verify-recovery', '--exe', oldExe, '--exe-sha256', fileSha(oldExe),
    '--snapshot', snapshot, '--snapshot-sha256', fileSha(snapshot));
  assert.equal(recovery.restored, false);
  assert.equal(recovery.boards, 1);
  assert.equal(payloadDigest(f.workspace), baseline);
});

test('CLI end-to-end: an existing output remains untouched and tampering blocks recovery proof', t => {
  const f = fixture(t);
  const baseline = payloadDigest(f.workspace);
  ok('backup', '--workspace', f.workspace, '--out-dir', f.backupDir, '--apply');
  const snap = join(f.backupDir, 'workspace-vacuum.sqlite');
  const shaBefore = fileSha(snap);
  denied('OUTPUT_ALREADY_EXISTS', 'backup', '--workspace', f.workspace,
    '--out-dir', f.backupDir, '--apply');
  assert.equal(fileSha(snap), shaBefore);
  writeFileSync(join(f.backupDir, 'boards', 'board-001.hierarchy.json'), '{"altered":true}');
  denied('EXPORTED_BOARD_CHANGED', 'verify-backup', '--out-dir', f.backupDir);
  denied('SNAPSHOT_DIGEST_INVALID', 'verify-recovery', '--exe', snap,
    '--exe-sha256', shaBefore, '--snapshot', snap, '--snapshot-sha256', 'malformed');
  assert.equal(payloadDigest(f.workspace), baseline);
});

test('CLI end-to-end: reviewed installed-file plan verifies all six assets and rejects changed bytes', t => {
  const f = fixture(t);
  const install = join(f.dir, 'installed');
  const built = join(f.dir, 'built.exe');
  const marker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
  const compiled = Buffer.concat([Buffer.from('MZ scripted fixture '), marker, Buffer.from(' app suffix')]);
  write(built, compiled);
  const native = Buffer.from(compiled);
  Buffer.from('NSS').copy(native, native.indexOf(marker) + marker.length - 3);
  write(join(install, 'hierarchy-board.exe'), native);
  const setup = join(f.dir, 'candidate-setup.exe');
  write(setup, 'mock installer bytes (never executed)');
  const node = join(install, 'hierarchy-node.exe');
  write(node, 'fixture Node sidecar bytes');
  const license = join(install, 'resources', 'NODE-LICENSE.txt');
  write(license, 'fixture Node license');
  write(join(install, 'resources', 'runtime-provenance.json'), JSON.stringify({
    node: 'v24.18.0', target: 'x86_64-pc-windows-msvc', nodeSha256: fileSha(node),
  }));
  const dist = join(f.dir, 'dist');
  const installedDist = join(install, 'resources', 'dist');
  const files = {};
  for (const name of [
    '.vite/manifest.json', 'assets/icon-foo.svg', 'assets/import-worker-foo.js',
    'assets/index-foo.css', 'assets/index-foo.js', 'index.html',
  ]) {
    const body = 'disposable:' + name;
    files[name] = sha256(body);
    write(join(dist, name), body);
    write(join(installedDist, name), body);
  }
  const manifest = join(dist, 'build-info.json');
  const body = JSON.stringify({ name:'Hierarchy Board', version:'0.1.0', formatVersion:1, renderer:'react', files }, null, 2);
  write(manifest, body);
  write(join(installedDist, 'build-info.json'), body);

  ok('backup', '--workspace', f.workspace, '--out-dir', f.backupDir, '--apply');
  const snapshot = join(f.backupDir, 'workspace-vacuum.sqlite');
  const previous = join(f.dir, 'previous.exe');
  write(previous, 'prior EXE');
  const plan = {
    schema: 'hierarchy-operator-install-v1', installDir: install,
    builtExe: built, installedExeSha256: fileSha(join(install, 'hierarchy-board.exe')),
    installer: setup, installerSha256: fileSha(setup), manifest,
    nodeVersion: 'v24.18.0', targetTriple: 'x86_64-pc-windows-msvc',
    nodeSha256: fileSha(node), licenseSha256: fileSha(license),
    workspace: f.workspace, snapshot, snapshotSha256: fileSha(snapshot),
    workspaceSha256: payloadDigest(f.workspace),
    previousExe: previous, previousExeSha256: fileSha(previous),
    previousSnapshot: snapshot, previousSnapshotSha256: fileSha(snapshot),
  };
  const planPath = join(f.dir, 'reviewed-plan.json');
  write(planPath, JSON.stringify(plan, null, 2));
  const workspaceBefore = payloadDigest(f.workspace);
  const audit = ok('inspect-installed', '--install-dir', install,
    '--exe-sha256', fileSha(join(install, 'hierarchy-board.exe')),
    '--manifest-sha256', fileSha(join(installedDist, 'build-info.json')));
  assert.equal(audit.status, 'PASS');
  assert.equal(audit.installedWebAssets, 6);
  assert.equal(audit.workspaceRead, false);
  assert.equal(audit.installerExecuted, false);
  assert.equal(payloadDigest(f.workspace), workspaceBefore);
  const proof = ok('verify-install', '--plan', planPath);
  assert.equal(proof.installerExecuted, false);
  assert.equal(proof.installedWebAssets, 6);
  assert.equal(proof.boards, 1);
  assert.deepEqual(ok('verify-install', '--plan', planPath, '--explain'), proof);
  const db = new DatabaseSync(f.workspace);
  try {
    const original = JSON.parse(db.prepare('SELECT payload FROM workspace WHERE id=1').get().payload);
    const id = Object.keys(original.boards)[0];
    const updated = dispatch(original, 'setAgentAccess', { boardId: id, enabled: true }, 'human');
    db.prepare('UPDATE workspace SET payload=? WHERE id=1').run(JSON.stringify(updated.workspace));
  } finally { db.close(); }
  const changedDigest = payloadDigest(f.workspace);
  assert.notEqual(changedDigest, workspaceBefore);
  const legacy = invoke('verify-install', '--plan', planPath);
  assert.equal(legacy.status, 1);
  assert.equal(legacy.stderr.trim(), 'HIERARCHY_OPERATOR_FAIL=INSTALL_LIVE_WORKSPACE_CHANGED');
  const diagnostic = invoke('verify-install', '--plan', planPath, '--explain');
  assert.equal(diagnostic.status, 1);
  assert.equal(diagnostic.stdout, '');
  const [code, observation] = diagnostic.stderr.trim().split(/\r?\n/);
  assert.equal(code, legacy.stderr.trim());
  assert.ok(observation.startsWith('HIERARCHY_OPERATOR_OBSERVATION='));
  assert.deepEqual(JSON.parse(observation.slice('HIERARCHY_OPERATOR_OBSERVATION='.length)), {
    schema: 'hierarchy-operator-install-mismatch-v1',
    snapshotPayloadSha256: workspaceBefore, observedPayloadSha256: changedDigest,
    installedWebAssets: 6, previousExeSha256: plan.previousExeSha256,
    baselineBoards: 1, observedBoards: 1, originalBoardIdsPresent: 1, originalBoardRecordsEqual: 0,
    baselineProposals: 0, observedProposals: 0, originalProposalPrefixEqual: true,
  });
  assert.equal(payloadDigest(f.workspace), changedDigest);
  writeFileSync(join(installedDist, 'assets', 'index-foo.js'), 'tampered');
  const badAsset = invoke('verify-install', '--plan', planPath, '--explain');
  assert.equal(badAsset.status, 1);
  assert.equal(badAsset.stderr.trim(), 'HIERARCHY_OPERATOR_FAIL=INSTALLED_ASSET_CHANGED');
  denied('INSTALLED_ASSET_CHANGED', 'verify-install', '--plan', planPath);
  denied('INSTALLED_ASSET_CHANGED', 'inspect-installed', '--install-dir', install,
    '--exe-sha256', fileSha(join(install, 'hierarchy-board.exe')),
    '--manifest-sha256', fileSha(join(installedDist, 'build-info.json')));
});

test('CLI end-to-end: unknown flags and missing inputs are rejected without side effects', t => {
  const f = fixture(t);
  const before = payloadDigest(f.workspace);
  denied('OPTION_UNKNOWN', 'inspect', '--workspace', f.workspace, '--apply');
  denied('OPTION_REQUIRED', 'backup', '--workspace', f.workspace);
  denied('OPTION_VALUE_MISSING', 'verify-install', '--plan');
  denied('OPTION_REQUIRED', 'inspect-installed', '--install-dir', f.dir);
  denied('OPTION_UNKNOWN', 'inspect-installed', '--install-dir', f.dir, '--apply');
  denied('ABSOLUTE_PATH_REQUIRED', 'inspect', '--workspace', 'relative.sqlite');
  assert.equal(payloadDigest(f.workspace), before);
  assert.equal(existsSync(f.backupDir), false);
});


test('CLI preview-import-new uses real read-only SQLite and returns only bounded review facts',t=>{
  const f=fixture(t), board=structuredClone(createWorkspace().boards['board-example'].board);
  board.name='super-secret fixture name';
  board.nodes[0].label='super-secret category';
  const input=join(f.dir,'input.hierarchy.json');
  write(input,JSON.stringify(board,null,2));
  const hash=fileSha(input), before=fileSha(f.workspace), payload=payloadDigest(f.workspace);
  const args=['preview-import-new','--workspace',f.workspace,'--input',input,'--input-sha256',hash];
  const r=invoke(...args);
  assert.equal(r.status,0);
  assert.doesNotMatch(r.stdout+r.stderr,/super-secret/);
  const p=JSON.parse(r.stdout);
  assert.equal(p.disposition,'REVIEW_REQUIRED');
  assert.equal(p.inputSha256,hash);
  assert.equal(p.workspaceSha256,payload);
  assert.equal(p.executionAuthorized,false);
  assert.equal(p.workspaceWrites,0);
  assert.equal(fileSha(f.workspace),before);
  assert.equal(payloadDigest(f.workspace),payload);
  denied('OPTION_UNKNOWN',...args,'--apply');
  denied('IMPORT_DIGEST_MISMATCH',...args.slice(0,-1),'0'.repeat(64));
});

function reviewedImport(t, changeWorkspace = state => state) {
  const f = fixture(t);
  const store = new SQLiteStore(dirname(f.workspace));
  let original;
  try {
    store.transact(state => {
      const boardId = Object.keys(state.boards)[0];
      const operation = { type: 'create', node: { id: 'other', kind: 'item', label: 'Other', parentId: null, data: {} } };
      let next = dispatch(state, 'commit', { boardId, expectedRevision: 0, operation }).workspace;
      next = dispatch(next, 'undo', { boardId, expectedRevision: 1 }).workspace;
      original = dispatch(next, 'propose', { boardId, expectedRevision: 2,
        idempotencyKey: 'retained-proposal', operation }).workspace;
      original.privateFixture = { preserved: true };
      original = changeWorkspace(original);
      return { mutated: true, workspace: original };
    });
  } finally { store.close(); }
  const board = structuredClone(Object.values(original.boards)[0].board);
  board.name = 'Imported board';
  board.nodes[0].label = 'Private synthetic intake';
  board.schema = { type: 'object' };
  const input = join(f.dir, 'input.json');
  writeFileSync(input, JSON.stringify(board));
  const hash = fileSha(input);
  const previewArgs = ['--workspace', f.workspace, '--input', input, '--input-sha256', hash];
  const preview = ok('preview-import-new', ...previewArgs);
  const backup = ok('backup', '--workspace', f.workspace, '--out-dir', f.backupDir, '--apply');
  const pins = [...previewArgs, '--target-sha256', preview.targetSha256,
    '--workspace-sha256', preview.workspaceSha256, '--backup-dir', f.backupDir, '--snapshot-sha256', backup.snapshotSha256];
  const confirm = ['--confirm', 'IMPORT-ONE-NEW-BOARD'];
  const marker = join(dirname(f.workspace), '.owner-import-' + hash + '.json');
  return { ...f, pins, confirm, marker, preview, board, original };
}

function currentWorkspace(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return JSON.parse(db.prepare('SELECT payload FROM workspace WHERE id=1').get().payload); }
  finally { db.close(); }
}

test('owner CLI commits one service board, retains private intent, verifies outcome and refuses replay', t => {
  const f = reviewedImport(t);
  assert.equal(f.preview.exactContentCount, 0);
  const result = ok('import-new', ...f.pins, ...f.confirm);
  assert.equal(result.disposition, 'COMMITTED');
  assert.equal(result.workspaceSha256, payloadDigest(f.workspace));
  const after = currentWorkspace(f.workspace);
  const intent = JSON.parse(readFileSync(f.marker, 'utf8'));
  const added = after.boards[intent.boardId];
  assert.ok(added && !f.original.boards[intent.boardId]);
  assert.equal(added.agentAccess, false);
  assert.equal(added.history[0].actor, 'human');
  assert.equal(added.undo.length, 1);
  assert.deepEqual(added.redo, []);
  assert.deepEqual(added.board, { ...f.board, id: intent.boardId, revision: 1 });
  assert.deepEqual(after, { ...f.original, sequence: f.original.sequence + 1,
    boards: { ...f.original.boards, [intent.boardId]: added } });
  assert.equal(ok('reconcile-import-new', ...f.pins).disposition, 'VERIFIED_COMMIT');
  denied('IMPORT_INTENT_ALREADY_EXISTS', 'import-new', ...f.pins, ...f.confirm);
  assert.equal(result.workspaceSha256, payloadDigest(f.workspace));
  for (const text of [JSON.stringify(result), readFileSync(f.marker, 'utf8')]) {
    assert.ok(!text.includes(f.workspace) && !text.includes(f.board.nodes[0].label));
  }
  assert.throws(() => dispatch(after, 'importNew', { board: f.board }, 'agent'), { code: 'FORBIDDEN' });
});

test('CLI refuses alternate identities, stale pins, unverified backups and caller-selected authority', t => {
  const f = reviewedImport(t);
  for (const [flag, code] of [['--input-sha256','IMPORT_DIGEST_MISMATCH'], ['--target-sha256','WORKSPACE_IDENTITY_MISMATCH'],
    ['--workspace-sha256','IMPORT_BACKUP_MISMATCH'], ['--snapshot-sha256','IMPORT_BACKUP_MISMATCH']]) {
    const other = [...f.pins]; other[other.indexOf(flag) + 1] = '0'.repeat(64);
    denied(code, 'import-new', ...other, ...f.confirm);
  }
  const otherDir = join(f.dir, 'copy'); mkdirSync(otherDir);
  const copy = join(otherDir, 'workspace.sqlite'); writeFileSync(copy, readFileSync(f.workspace));
  const other = [...f.pins]; other[1] = copy;
  denied('WORKSPACE_IDENTITY_MISMATCH', 'import-new', ...other, ...f.confirm);
  for (const flag of ['--role', '--method', '--agent-token', '--apply'])
    denied('OPTION_UNKNOWN', 'import-new', ...f.pins, ...f.confirm, flag, 'ignored');
  denied('OPTION_REQUIRED', 'import-new', ...f.pins);
  denied('OWNER_CONFIRMATION_REQUIRED', 'import-new', ...f.pins, '--confirm', 'agent');
  writeFileSync(join(f.backupDir, 'boards', 'board-001.hierarchy.json'), 'modified');
  denied('EXPORTED_BOARD_CHANGED', 'import-new', ...f.pins, ...f.confirm);
  assert.equal(existsSync(f.marker), false);
});

test('existing-only SQLite refuses missing, unsupported, empty or extended schemas without initialization', t => {
  const f = reviewedImport(t);
  const absent = join(f.dir, 'absent.sqlite');
  assert.throws(() => SQLiteStore.openExisting(absent));
  assert.equal(existsSync(absent), false);
  for (const sql of ['PRAGMA user_version=0', 'PRAGMA user_version=2', 'DELETE FROM workspace',
    'CREATE TABLE unrelated (value TEXT)']) {
    const path = join(f.dir, 'case-' + sha256(sql) + '.sqlite');
    writeFileSync(path, readFileSync(f.workspace));
    const db = new DatabaseSync(path); db.exec(sql); db.close();
    const before = fileSha(path), store = SQLiteStore.openExisting(path);
    try { assert.throws(() => store.transact(() => assert.fail('reducer entered')), /existing workspace/i); }
    finally { store.close(); }
    assert.equal(fileSha(path), before);
  }
});

test('a legacy idle SQLite handle, competing writer and stale descriptor each prevent submission', t => {
  const f = reviewedImport(t);
  const legacy = new SQLiteStore(dirname(f.workspace));
  try {
    denied('WORKSPACE_BUSY', 'import-new', ...f.pins, ...f.confirm);
    legacy.database.exec('BEGIN IMMEDIATE');
    denied('WORKSPACE_BUSY', 'import-new', ...f.pins, ...f.confirm);
    legacy.database.exec('ROLLBACK');
  } finally { legacy.close(); }
  writeFileSync(join(dirname(f.workspace), 'mcp-connection.json'), 'private placeholder');
  denied('RUNTIME_DESCRIPTOR_PRESENT', 'import-new', ...f.pins, ...f.confirm);
  assert.equal(existsSync(f.marker), false);
  assert.deepEqual(currentWorkspace(f.workspace), f.original);
});

function faultProcess(f, hook) {
  const preload = join(f.dir, 'fixture-hook.mjs');
  writeFileSync(preload, "import { DatabaseSync } from 'node:sqlite';\n" + hook);
  return spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, entry, 'import-new', ...f.pins, ...f.confirm],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
}

test('an intervening committed revision is seen under the import transaction lock', t => {
  const f = reviewedImport(t);
  const storageUrl = new URL('../packages/storage/sqlite.mjs', import.meta.url).href;
  const result = faultProcess(f, `
    import { SQLiteStore } from ${JSON.stringify(storageUrl)};
    const openExisting = SQLiteStore.openExisting;
    SQLiteStore.openExisting = function(path) {
      const writer = new DatabaseSync(path);
      try { writer.exec("UPDATE workspace SET payload = payload || ' '"); }
      finally { writer.close(); }
      return openExisting.call(this, path);
    };
  `);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /HIERARCHY_OPERATOR_FAIL=IMPORT_PRESTATE_CHANGED/);
  assert.equal(existsSync(f.marker), false);
  assert.deepEqual(currentWorkspace(f.workspace), f.original);
});

for (const didCommit of [false, true]) {
  test('interruption ' + (didCommit ? 'after' : 'before') + ' durable commit requires read-only reconciliation', t => {
    const f = reviewedImport(t);
    const result = faultProcess(f, `
      const exec = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function(sql) {
        if (sql === 'COMMIT') {
          ${didCommit ? 'exec.call(this, sql);' : ''}
          process.exit(86);
        }
        return exec.call(this, sql);
      };
    `);
    assert.equal(result.status, 86);
    assert.equal(existsSync(f.marker), true);
    const observed = invoke('reconcile-import-new', ...f.pins);
    assert.equal(observed.status, didCommit ? 0 : 2);
    assert.equal(JSON.parse(observed.stdout).disposition, didCommit ? 'VERIFIED_COMMIT' : 'REVIEWED_PRESTATE_PRESENT');
    denied('IMPORT_INTENT_ALREADY_EXISTS', 'import-new', ...f.pins, ...f.confirm);
  });
}

test('a full workspace refuses a reviewed import before reserving intent', t => {
  const f = reviewedImport(t, state => {
    while (Object.keys(state.boards).length < 50) state = dispatch(state, 'createBoard', { name: 'Unrelated' }).workspace;
    return state;
  });
  denied('BOARD_LIMIT', 'import-new', ...f.pins, ...f.confirm);
  assert.equal(existsSync(f.marker), false);
});

test('existing matching content from independent service imports never establishes operator provenance', t => {
  for (const count of [1, 2]) {
    const f = reviewedImport(t);
    const store = new SQLiteStore(dirname(f.workspace));
    try {
      for (let i = 0; i < count; i++) {
        store.transact(state => dispatch(state, 'importNew', { board: f.board, name: 'Different title' }, 'human'));
      }
    } finally { store.close(); }
    const pins = [...f.pins], preview = ok('preview-import-new', ...pins.slice(0, 6));
    const backupDir = join(f.dir, 'fresh-backup');
    const backup = ok('backup', '--workspace', f.workspace, '--out-dir', backupDir, '--apply');
    pins[pins.indexOf('--workspace-sha256') + 1] = preview.workspaceSha256;
    pins[pins.indexOf('--snapshot-sha256') + 1] = backup.snapshotSha256;
    pins[pins.indexOf('--backup-dir') + 1] = backupDir;
    assert.equal(preview.exactContentCount, count);
    denied('IMPORT_CONTENT_ALREADY_PRESENT', 'import-new', ...pins, ...f.confirm);
    denied('FILE_MISSING', 'reconcile-import-new', ...pins);
    assert.equal(existsSync(f.marker), false);
  }
});

test('build inspection verifies six actual assets, separate About/manifest identity and named artifacts', t => {
  const f = fixture(t), dist = join(f.dir, 'dist'); mkdirSync(dist);
  const manifest = { name: 'Hierarchy Board', renderer: 'react', formatVersion: 1, version: '0.1.0', files: {} };
  for (const name of ['index.html','ui.js','theme.css','worker.js','icon.svg','asset.json']) {
    write(join(dist, name), name); manifest.files[name] = sha256(name);
  }
  const file = join(dist, 'build-info.json'); write(file, JSON.stringify(manifest));
  const exe = join(f.dir, 'native.exe'), installer = join(f.dir, 'setup.exe');
  write(exe, 'binary'); write(installer, 'package');
  const result = ok('inspect-build', '--dist', dist, '--exe', exe, '--installer', installer);
  assert.equal(result.verifiedAssets, 6);
  assert.equal(result.manifestSha256, fileSha(file));
  assert.equal(result.executableSha256, fileSha(exe));
  assert.equal(result.installerSha256, fileSha(installer));
  assert.notEqual(result.fingerprint, result.manifestSha256);
  writeFileSync(join(dist, 'ui.js'), 'changed');
  denied('INSTALLED_ASSET_CHANGED', 'inspect-build', '--dist', dist);
});

test('later edits leave an exact intent uncertain and keep replay refused', t => {
  const f = reviewedImport(t);
  ok('import-new', ...f.pins, ...f.confirm);
  const store = new SQLiteStore(dirname(f.workspace));
  try { store.transact(state => dispatch(state, 'createBoard', { name: 'Later edit' })); }
  finally { store.close(); }
  const before = payloadDigest(f.workspace), result = invoke('reconcile-import-new', ...f.pins);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).disposition, 'UNCERTAIN');
  assert.equal(payloadDigest(f.workspace), before);
  denied('IMPORT_INTENT_ALREADY_EXISTS', 'import-new', ...f.pins, ...f.confirm);
});

test('an admitted maintenance connection also excludes newly arriving legacy store processes', t => {
  const f = fixture(t), dir = dirname(f.workspace);
  const store = SQLiteStore.openExisting(f.workspace);
  try {
    store.transact(workspace => {
      const moduleUrl = new URL('../packages/storage/sqlite.mjs', import.meta.url).href;
      const script = `import { SQLiteStore } from ${JSON.stringify(moduleUrl)};
        try { const other = new SQLiteStore(process.argv[1]); other.close(); }
        catch (error) { process.exitCode = error.errcode === 5 ? 45 : 1; }`;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, dir],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 45);
      return { workspace, mutated: false };
    });
  } finally { store.close(); }
  const reopened = new SQLiteStore(dir);
  reopened.close();
});

test('command help and invalid argument diagnostics describe only the selected public flags', () => {
  const overview = invoke('--help');
  assert.match(overview.stdout, /\n reconcile-import-new /);
  assert.doesNotMatch(overview.stdout, /undefined/);
  const help = invoke('reconcile-import-new', '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /reconcile-import-new .*--backup-dir .*--snapshot-sha256/);
  assert.doesNotMatch(help.stdout, /--confirm|undefined/);
  const invalid = invoke('import-new', '--workspace', 'private-path', '--private-unknown');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /HIERARCHY_OPERATOR_FAIL=OPTION_UNKNOWN/);
  assert.match(invalid.stderr, /--confirm IMPORT-ONE-NEW-BOARD/);
  assert.doesNotMatch(invalid.stderr, /private-path|private-unknown/);
});
