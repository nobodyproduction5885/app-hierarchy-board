import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, linkSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';
import { backupWorkspace, fileSha256, OperatorFailure, verifyPreservation } from '../scripts/operator-core.mjs';

const create = id => ({ type: 'create', node: { id, kind: 'item', label: id, parentId: null, data: {} } });
const denied = (fn, code) => assert.throws(fn, error => error instanceof OperatorFailure && error.code === code);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hb-preservation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'live'));
  const workspace = join(root, 'live', 'workspace.sqlite');
  const db = new DatabaseSync(workspace);
  db.exec('CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); PRAGMA user_version=1;');
  let original = createWorkspace();
  const originalBoard = Object.keys(original.boards)[0];
  for (let i = 0; i < 2; i++) {
    original = dispatch(original, 'propose', { boardId: originalBoard, expectedRevision: 0,
      idempotencyKey: `preserved-${i}`, operation: create(`original-proposed-${i}`) }).workspace;
  }
  db.prepare('INSERT INTO workspace (id,payload) VALUES (1,?)').run(JSON.stringify(original));
  db.close();
  const backup = join(root, 'baseline');
  backupWorkspace(workspace, backup, true);
  const snapshot = join(backup, 'workspace-vacuum.sqlite'), digest = fileSha256(snapshot);
  const write = data => {
    const live = new DatabaseSync(workspace);
    try { live.prepare('UPDATE workspace SET payload=? WHERE id=1').run(JSON.stringify(data)); }
    finally { live.close(); }
  };
  const verify = ids => verifyPreservation(workspace, snapshot, digest, ids);
  const addBoard = () => {
    const result = dispatch(original, 'createBoard', { name: 'Disposable acceptance fixture' });
    return { data: result.workspace, id: result.result.id };
  };
  return { root, workspace, snapshot, digest, original, originalBoard, write, verify, addBoard };
}

test('preservation verifies a fresh independent snapshot without altering database bytes', t => {
  const f = fixture(t), before = fileSha256(f.workspace);
  const result = f.verify();
  assert.equal(result.status, 'PASS');
  assert.equal(result.originalBoards, 1);
  assert.equal(result.originalProposals, 2);
  assert.equal(result.additionalBoards, 0);
  assert.equal(result.workspaceWritten, false);
  assert.equal(result.workspaceSha256, result.baselineWorkspaceSha256);
  assert.equal(fileSha256(f.workspace), before);
  assert.equal(fileSha256(f.snapshot), f.digest);
  assert.doesNotMatch(JSON.stringify(result), /Disposable|board-example|workspace\.sqlite/);
});

test('only explicit new board IDs and their appended proposals may differ', t => {
  const f = fixture(t), { data, id } = f.addBoard();
  const updated = dispatch(data, 'propose', { boardId: id, expectedRevision: 0,
    idempotencyKey: 'disposable-request', operation: create('disposable-item') }).workspace;
  f.write(updated);
  denied(() => f.verify(), 'PRESERVATION_BOARD_SCOPE_MISMATCH');
  const result = f.verify([id]);
  assert.equal(result.originalRecordsPreserved, true);
  assert.equal(result.additionalBoards, 1);
  assert.equal(result.additionalProposals, 1);
  assert.notEqual(result.workspaceSha256, result.baselineWorkspaceSha256);
  denied(() => f.verify([f.originalBoard]), 'PRESERVATION_BOARD_SCOPE_MISMATCH');
  denied(() => f.verify([id, id]), 'PRESERVATION_SCOPE_INVALID');
  denied(() => f.verify([id, 'missing-board']), 'PRESERVATION_BOARD_SCOPE_MISMATCH');
});

test('live WAL is read consistently while the independently pinned baseline stays closed', t => {
  const f = fixture(t), { data, id } = f.addBoard();
  const live = new DatabaseSync(f.workspace);
  try {
    live.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    live.prepare('UPDATE workspace SET payload=? WHERE id=1').run(JSON.stringify(data));
    assert.ok(statSync(f.workspace + '-wal').size > 0);
    const result = f.verify([id]);
    assert.equal(result.additionalBoards, 1);
    assert.equal(result.originalRecordsPreserved, true);
    assert.equal(fileSha256(f.snapshot), f.digest);
  } finally { live.close(); }
});

test('original content, layout, history, undo, redo, access and review policy are preserved in full', t => {
  const f = fixture(t);
  const changes = [
    record => { record.board.name = 'Changed original'; },
    record => { record.board.revision++; },
    record => { record.board.layout.development.x++; },
    record => { record.history.push({ id: 'unexpected-event' }); },
    record => { record.undo.push({ id: 'unexpected-undo' }); },
    record => { record.redo.push({ id: 'unexpected-redo' }); },
    record => { record.agentAccess = true; },
    record => { record.privateExtension = { changed: true }; },
  ];
  for (const change of changes) {
    const { data, id } = f.addBoard();
    change(data.boards[f.originalBoard]);
    f.write(data);
    denied(() => f.verify([id]), 'PRESERVATION_ORIGINAL_BOARD_CHANGED');
  }
  const { data, id } = f.addBoard();
  const updated = dispatch(data, 'setReviewPolicy', { boardId: f.originalBoard,
    expectedRevision: 0, expectedPolicyRevision: 0, mode: 'review' }).workspace;
  f.write(updated);
  denied(() => f.verify([id]), 'PRESERVATION_ORIGINAL_BOARD_CHANGED');
});

test('original board deletion cannot be hidden by an allowed disposable board', t => {
  const f = fixture(t), { data, id } = f.addBoard();
  delete data.boards[f.originalBoard];
  f.write(data);
  denied(() => f.verify([id]), 'PRESERVATION_ORIGINAL_BOARD_CHANGED');
});

test('original proposal removal, order, status and operation changes fail closed', t => {
  const f = fixture(t);
  for (const change of [
    proposals => proposals.shift(),
    proposals => proposals.reverse(),
    proposals => { proposals[0].status = 'rejected'; },
    proposals => { proposals[0].operation.node.label = 'changed'; },
  ]) {
    const { data, id } = f.addBoard();
    change(data.proposals); f.write(data);
    denied(() => f.verify([id]), 'PRESERVATION_ORIGINAL_PROPOSALS_CHANGED');
  }
});

test('new proposals cannot target an original board or reuse any existing proposal ID', t => {
  const f = fixture(t), { data, id } = f.addBoard();
  let updated = dispatch(data, 'propose', { boardId: f.originalBoard, expectedRevision: 0,
    idempotencyKey: 'unapproved-original-request', operation: create('unexpected-original-item') }).workspace;
  f.write(updated);
  denied(() => f.verify([id]), 'PRESERVATION_PROPOSAL_SCOPE_MISMATCH');
  updated = dispatch(data, 'propose', { boardId: id, expectedRevision: 0,
    idempotencyKey: 'disposable-request', operation: create('disposable-item') }).workspace;
  updated.proposals.at(-1).id = updated.proposals[0].id;
  f.write(updated);
  denied(() => f.verify([id]), 'PRESERVATION_PROPOSAL_ID_INVALID');
});

test('workspace metadata and transition receipts cannot change under disposable-board permission', t => {
  const f = fixture(t);
  for (const change of [
    data => { data.bindingTransitionReceipts = []; },
    data => { data.unknownAuthority = { enabled: true }; },
  ]) {
    const { data, id } = f.addBoard();
    change(data); f.write(data);
    denied(() => f.verify([id]), 'PRESERVATION_WORKSPACE_METADATA_CHANGED');
  }
});

test('sequence changes require explicitly scoped additions and cannot regress', t => {
  const f = fixture(t), changed = structuredClone(f.original);
  changed.sequence++; f.write(changed);
  denied(() => f.verify(), 'PRESERVATION_SEQUENCE_INVALID');
  const { data, id } = f.addBoard();
  data.sequence = f.original.sequence; f.write(data);
  denied(() => f.verify([id]), 'PRESERVATION_SEQUENCE_INVALID');
});

test('baseline digest, file independence and unpinned journals are checked before preservation claims', t => {
  const f = fixture(t);
  denied(() => verifyPreservation(f.workspace, f.snapshot, '0'.repeat(64)), 'PRESERVATION_BASELINE_CHANGED');
  denied(() => verifyPreservation(f.workspace, f.snapshot, 'bad'), 'SNAPSHOT_DIGEST_INVALID');
  denied(() => verifyPreservation(f.workspace, f.workspace, fileSha256(f.workspace)),
    'PRESERVATION_BASELINE_NOT_INDEPENDENT');
  const alias = join(f.root, 'hardlink.sqlite'); linkSync(f.workspace, alias);
  denied(() => verifyPreservation(f.workspace, alias, fileSha256(alias)),
    'PRESERVATION_BASELINE_NOT_INDEPENDENT');
  writeFileSync(f.snapshot + '-wal', 'unpinned WAL fixture');
  denied(() => f.verify(), 'PRESERVATION_BASELINE_HAS_JOURNAL');
});

test('actual CLI passes scoped preservation and redacts paths, board IDs and content on failure', t => {
  const f = fixture(t), { data, id } = f.addBoard(); f.write(data);
  const args = [join(import.meta.dirname, '../scripts/operator.mjs'), 'verify-preservation',
    '--workspace', f.workspace, '--snapshot', f.snapshot, '--snapshot-sha256', f.digest];
  const run = extra => spawnSync(process.execPath, [...args, ...extra], {
    encoding: 'utf8', timeout: 20000, windowsHide: true,
  });
  const good = run(['--allow-new-board', id]);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(JSON.parse(good.stdout).additionalBoards, 1);
  assert.ok(!good.stdout.includes(id));
  const bad = run([]);
  assert.equal(bad.status, 1); assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /HIERARCHY_OPERATOR_FAIL=PRESERVATION_BOARD_SCOPE_MISMATCH/);
  assert.ok(!bad.stderr.includes(f.root)); assert.ok(!bad.stderr.includes(id));
  const duplicate = run(['--allow-new-board', id, '--allow-new-board', id]);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /HIERARCHY_OPERATOR_FAIL=OPTION_DUPLICATE/);
  const apply = run(['--apply']);
  assert.equal(apply.status, 1);
  assert.match(apply.stderr, /HIERARCHY_OPERATOR_FAIL=OPTION_UNKNOWN/);
});
