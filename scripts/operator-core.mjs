/**
 * Hierarchy Board local operator primitives. Owner-invoked, offline, no installer,
 * updater, restore, agent credentials or remote network calls.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, realpathSync, statSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { dispatch, validateWorkspace } from '../packages/service/workspace.mjs';
import { validateBuildManifest } from '../react/build-identity.mjs';
import { LIMITS, validateBoard } from '../packages/core/model.mjs';
import { previewImport } from '../packages/core/import.mjs';
import { REFERENCE_METADATA_KEY } from '../packages/core/repository-crosswalk.mjs';

const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
const MAX_WORKSPACE_BYTES = 256 * 1024 * 1024;
const SHA = /^[a-f0-9]{64}$/i;
const BACKUP_SCHEMA = 'hierarchy-operator-backup-v1';
const EXPORT_SCHEMA = 'hierarchy-operator-export-v1';
const INSTALL_SCHEMA = 'hierarchy-operator-install-v1';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export class OperatorFailure extends Error {
  constructor(code) { super(code); this.name = 'OperatorFailure'; this.code = code; }
}
const requireValue = (yes, code) => { if (!yes) throw new OperatorFailure(code); };
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const fileSha256 = path => sha256(readFileSync(path));
const shaMatch = (value, code) => { requireValue(typeof value === 'string' && SHA.test(value), code); return value.toLowerCase(); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function absolutePath(value) {
  requireValue(typeof value === 'string' && value.length > 0 && isAbsolute(value), 'ABSOLUTE_PATH_REQUIRED');
  return resolve(value);
}
function regularFile(value) {
  const path = absolutePath(value);
  requireValue(existsSync(path), 'FILE_MISSING');
  const s = lstatSync(path);
  requireValue(s.isFile() && !s.isSymbolicLink(), 'UNSAFE_FILE_TYPE');
  return path;
}
function directory(value) {
  const path = absolutePath(value);
  requireValue(existsSync(path), 'DIRECTORY_MISSING');
  const s = lstatSync(path);
  requireValue(s.isDirectory() && !s.isSymbolicLink(), 'UNSAFE_DIRECTORY_TYPE');
  return path;
}
function boundedJson(path) {
  regularFile(path);
  requireValue(statSync(path).size <= MAX_RECEIPT_BYTES, 'JSON_TOO_LARGE');
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new OperatorFailure('JSON_INVALID'); }
}
function inside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}
function freshOutputDirectory(target, workspace) {
  const path = absolutePath(target);
  const parent = directory(dirname(path));
  requireValue(!existsSync(path), 'OUTPUT_ALREADY_EXISTS');
  const realParent = realpathSync(parent);
  const sourceParent = dirname(realpathSync(regularFile(workspace)));
  const canonicalTarget = join(realParent, basename(path));
  requireValue(!inside(sourceParent, canonicalTarget) && !inside(canonicalTarget, sourceParent),
    'OUTPUT_OVERLAPS_WORKSPACE');
  requireValue(!inside(realpathSync(REPO_ROOT), canonicalTarget), 'OUTPUT_INSIDE_SOURCE_REPOSITORY');
  // Refuse an output destination in the same directory as the workspace,
  // or a parent that also contains it. The record must remain independently retained.
  return path;
}
function safeWrite(path, body) { writeFileSync(path, body, { flag: 'wx', mode: 0o600 }); }

function parseWorkspace(path) {
  const source = regularFile(path);
  let db;
  try {
    db = new DatabaseSync(source, { readOnly: true });
    db.exec('PRAGMA query_only=ON');
    requireValue(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok', 'SQLITE_INTEGRITY_FAILED');
    requireValue(db.prepare('PRAGMA user_version').get()?.user_version === 1, 'SQLITE_VERSION_UNSUPPORTED');
    const payload = db.prepare('SELECT payload FROM workspace WHERE id=1').get()?.payload;
    requireValue(typeof payload === 'string' && Buffer.byteLength(payload) <= MAX_WORKSPACE_BYTES,
      'WORKSPACE_ROW_MISSING_OR_LARGE');
    let data;
    try { data = validateWorkspace(JSON.parse(payload)); }
    catch { throw new OperatorFailure('WORKSPACE_INVALID'); }
    return { sha256: sha256(payload), data,
      boards: Object.keys(data.boards).length, proposals: data.proposals.length };
  } catch (error) {
    if (error instanceof OperatorFailure) throw error;
    throw new OperatorFailure('SQLITE_READ_FAILED');
  } finally { if (db) db.close(); }
}
export function inspectWorkspace(workspace) {
  const result = parseWorkspace(workspace);
  return { status: 'PASS', operation: 'inspect', workspaceSha256: result.sha256,
    boards: result.boards, proposals: result.proposals, sqliteVersion: 1 };
}
/** Read exactly one bounded native input and use the production validator.
 * Input SHA pins bytes, not authority. No mutable workspace is opened here. */
export function prepareNewBoardImport(input, expectedInputSha256) {
  const expected=shaMatch(expectedInputSha256,'IMPORT_DIGEST_INVALID');
  const path=regularFile(input);
  let fd, bytes;
  try {
    const flags=process.platform==='win32'?constants.O_RDONLY:
      constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW;
    fd=openSync(path,flags);
    const stat=fstatSync(fd);
    requireValue(stat.isFile(),'UNSAFE_FILE_TYPE');
    requireValue(stat.size>0&&stat.size<=LIMITS.bytes,'IMPORT_SIZE_LIMIT');
    const buffer=Buffer.alloc(LIMITS.bytes+1);
    let length=0;
    while(length<buffer.length) {
      const n=readSync(fd,buffer,length,buffer.length-length,null);
      if(!n) break;
      length+=n;
    }
    requireValue(length>0&&length<=LIMITS.bytes,'IMPORT_SIZE_LIMIT');
    bytes=buffer.subarray(0,length);
  } catch(error) {
    if(error instanceof OperatorFailure) throw error;
    throw new OperatorFailure('IMPORT_READ_FAILED');
  } finally { if(fd!==undefined) closeSync(fd); }
  requireValue(sha256(bytes)===expected,'IMPORT_DIGEST_MISMATCH');
  let raw, board;
  try {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    raw=JSON.parse(text);
    requireValue(plain(raw)&&raw.formatVersion===1,'IMPORT_NATIVE_V1_REQUIRED');
    // Do not silently discard unsupported document-envelope fields.
    const supported=new Set(['formatVersion','id','boardId','name','revision','nodes','layout','profile','schema']);
    requireValue(Object.keys(raw).every(k=>supported.has(k)),'IMPORT_UNKNOWN_ENVELOPE_FIELD');
    requireValue(raw.id === undefined || raw.boardId === undefined || raw.id === raw.boardId,
      'IMPORT_CONFLICTING_BOARD_ID');
    const preview=previewImport(text);
    requireValue(preview.kind==='board','IMPORT_BOARD_REQUIRED');
    board=preview.board;
  } catch(error) {
    if(error instanceof OperatorFailure) throw error;
    // Do not echo private labels, JSON parser excerpts or filesystem paths.
    throw new OperatorFailure('IMPORT_DOCUMENT_INVALID');
  }
  requireValue(board.nodes.length>0,'IMPORT_EMPTY_BOARD');
  requireValue(!board.nodes.some(n=>Object.hasOwn(n.data,REFERENCE_METADATA_KEY)),'IMPORT_BOUND_REFERENCE_REFUSED');
  const name=raw.name === undefined ? 'Imported hierarchy' : board.name;
  return {board,name,inputSha256:expected,inputBytes:bytes.length};
}

const importContent=board=>({nodes:board.nodes,layout:board.layout,profile:board.profile,schema:board.schema});
const contentDigest = board => sha256(JSON.stringify(importContent(board), (_key, value) =>
  plain(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value));

function countImportMatches(workspace, prepared) {
  const boards = Object.values(workspace.boards).map(record => record.board);
  const content = importContent(prepared.board);
  return {
    exactContentCount: boards.filter(board => isDeepStrictEqual(importContent(board), content)).length,
    sameNameCount: boards.filter(board => board.name === prepared.name).length,
  };
}
/** Read-only review data; neither a transaction nor execution permission.
 * A repeated node ID/name in another board is not proof of a prior import.
 * Equal content is reported as present, without attributing its provenance. */
export function previewNewBoardImport(workspace,input,expectedInputSha256) {
  const prepared=prepareNewBoardImport(input,expectedInputSha256);
  const before=parseWorkspace(workspace);
  const { exactContentCount, sameNameCount } = countImportMatches(before.data, prepared);
  const disposition=exactContentCount>1?'AMBIGUOUS_CONTENT_PRESENT':
    exactContentCount===1?'EXACT_CONTENT_PRESENT':
    before.boards>=50?'BOARD_LIMIT':'REVIEW_REQUIRED';
  const nodes=prepared.board.nodes.length;
  const categories=prepared.board.nodes.filter(n=>n.kind==='container').length;
  return {status:'PASS',operation:'preview-import-new',mode:'READ_ONLY',disposition,
    inputSha256:prepared.inputSha256,inputBytes:prepared.inputBytes,
    workspaceSha256:before.sha256,targetSha256:workspaceIdentity(workspace),
    normalizedContentSha256:contentDigest(prepared.board),
    boards:before.boards,proposals:before.proposals,nodes,categories,items:nodes-categories,
    exactContentCount,sameNameCount,workspaceWrites:0,executionAuthorized:false};
}

const intentSchema = 'hierarchy-owner-import-intent-v1';
const intentPath = (workspace, digest) => join(dirname(workspace), '.owner-import-' + digest + '.json');

// Bind a review to the existing local file as well as its payload. Identical
// copies of a workspace are different targets. Paths stay on the owner host.
function workspaceIdentity(workspace) {
  const path = regularFile(workspace);
  const real = realpathSync.native(path);
  const stat = statSync(real, { bigint: true });
  requireValue(stat.ino !== 0n && stat.nlink === 1n && relative(real, path) === '' &&
    (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(real)), 'WORKSPACE_IDENTITY_UNSUPPORTED');
  const canonical = process.platform === 'win32' ? real.toLowerCase() : real;
  return sha256(JSON.stringify([canonical, String(stat.dev), String(stat.ino)]));
}

function importBackup(values) {
  const target = regularFile(values.workspace);
  const root = directory(values['backup-dir']);
  const snapshot = regularFile(join(root, 'workspace-vacuum.sqlite'));
  requireValue(!inside(dirname(realpathSync(target)), realpathSync(root)) &&
    !inside(realpathSync(root), realpathSync(target)), 'BACKUP_NOT_INDEPENDENT');
  requireValue(workspaceIdentity(target) === shaMatch(values['target-sha256'], 'TARGET_DIGEST_INVALID'),
    'WORKSPACE_IDENTITY_MISMATCH');
  const backup = verifyBackup(root);
  requireValue(backup.snapshotSha256 === shaMatch(values['snapshot-sha256'], 'SNAPSHOT_DIGEST_INVALID') &&
    backup.workspaceSha256 === shaMatch(values['workspace-sha256'], 'WORKSPACE_DIGEST_INVALID'), 'IMPORT_BACKUP_MISMATCH');
  return { target, snapshot, backup };
}

export function importNewBoard(values) {
  requireValue(values.confirm === 'IMPORT-ONE-NEW-BOARD', 'OWNER_CONFIRMATION_REQUIRED');
  const prepared = prepareNewBoardImport(values.input, values['input-sha256']);
  const { target, snapshot, backup } = importBackup(values);
  requireValue(basename(target) === 'workspace.sqlite', 'EXISTING_WORKSPACE_REQUIRED');
  const marker = intentPath(target, prepared.inputSha256);
  requireValue(!lstatSync(marker, { throwIfNoEntry: false }), 'IMPORT_INTENT_ALREADY_EXISTS');
  const descriptor = join(dirname(target), 'mcp-connection.json');
  requireValue(!lstatSync(descriptor, { throwIfNoEntry: false }), 'RUNTIME_DESCRIPTOR_PRESENT');
  const preservation = verifyPreservation(target, snapshot, backup.snapshotSha256);
  requireValue(preservation.workspaceSha256 === backup.workspaceSha256, 'IMPORT_PRESTATE_CHANGED');
  let store;
  try {
    store = SQLiteStore.openExisting(target);
    return store.transact((current, rawPayload) => {
      requireValue(workspaceIdentity(target) === values['target-sha256'].toLowerCase(), 'WORKSPACE_IDENTITY_MISMATCH');
      requireValue(!lstatSync(descriptor, { throwIfNoEntry: false }), 'RUNTIME_DESCRIPTOR_PRESENT');
      requireValue(sha256(rawPayload) === backup.workspaceSha256, 'IMPORT_PRESTATE_CHANGED');
      const matches = countImportMatches(current, prepared);
      requireValue(matches.exactContentCount === 0, 'IMPORT_CONTENT_ALREADY_PRESENT');
      requireValue(Object.keys(current.boards).length < 50, 'BOARD_LIMIT');
      const next = dispatch(current, 'importNew', { board: prepared.board, name: prepared.name }, 'human');
      const id = next.result.board.id;
      const record = next.workspace.boards[id];
      requireValue(!Object.hasOwn(current.boards, id) && next.mutated && next.result.changed &&
        record.board.name === prepared.name && record.agentAccess === false &&
        isDeepStrictEqual(importContent(record.board), importContent(prepared.board)) &&
        isDeepStrictEqual(next.workspace, { ...current, sequence: current.sequence + 1,
          boards: { ...current.boards, [id]: record } }), 'IMPORT_PRESERVATION_FAILED');
      // Persist the exact service-generated result before crossing COMMIT. An
      // interrupted intent (even a partial file) cannot be submitted again.
      const afterSha256 = sha256(JSON.stringify(next.workspace));
      const intent = { schema: intentSchema, operation: 'import-new', boardId: id,
        targetSha256: values['target-sha256'].toLowerCase(), inputSha256: prepared.inputSha256,
        workspaceSha256: backup.workspaceSha256, snapshotSha256: backup.snapshotSha256,
        normalizedContentSha256: contentDigest(prepared.board), afterSha256 };
      try {
        writeFileSync(marker, JSON.stringify(intent) + '\n', { flag: 'wx', mode: 0o600, flush: true });
        if (process.platform !== 'win32') {
          const directoryFd = openSync(dirname(marker), constants.O_RDONLY);
          try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
        }
      } catch { throw new OperatorFailure('IMPORT_INTENT_WRITE_REFUSED'); }
      return { ...next, result: { status: 'PASS', operation: 'import-new',
        disposition: 'COMMITTED', workspaceSha256: afterSha256, addedBoards: 1 } };
    });
  } catch (error) {
    if (error instanceof OperatorFailure) throw error;
    if (error?.errcode === 5 || error?.errcode === 6) throw new OperatorFailure('WORKSPACE_BUSY');
    throw new OperatorFailure('EXISTING_WORKSPACE_TRANSACTION_REFUSED');
  } finally { store?.close(); }
}

export function reconcileNewBoard(values) {
  const prepared = prepareNewBoardImport(values.input, values['input-sha256']);
  const { target, snapshot, backup } = importBackup(values);
  const intent = boundedJson(intentPath(target, prepared.inputSha256));
  requireValue(intent?.schema === intentSchema && intent.operation === 'import-new' &&
    intent.inputSha256 === prepared.inputSha256 && intent.targetSha256 === values['target-sha256'].toLowerCase() &&
    intent.workspaceSha256 === backup.workspaceSha256 && intent.snapshotSha256 === backup.snapshotSha256 &&
    intent.normalizedContentSha256 === contentDigest(prepared.board) && SHA.test(intent.afterSha256) &&
    typeof intent.boardId === 'string', 'IMPORT_INTENT_MISMATCH');
  const live = parseWorkspace(target);
  let disposition = 'UNCERTAIN';
  if (live.sha256 === intent.afterSha256) {
    const board = live.data.boards[intent.boardId]?.board;
    requireValue(board?.name === prepared.name && contentDigest(board) === intent.normalizedContentSha256,
      'IMPORT_OUTCOME_MISMATCH');
    const proof = verifyPreservation(target, snapshot, backup.snapshotSha256, [intent.boardId]);
    requireValue(proof.workspaceSha256 === intent.afterSha256, 'IMPORT_OUTCOME_CHANGED');
    disposition = 'VERIFIED_COMMIT';
  } else if (live.sha256 === intent.workspaceSha256) {
    const proof = verifyPreservation(target, snapshot, backup.snapshotSha256);
    requireValue(proof.workspaceSha256 === intent.workspaceSha256, 'IMPORT_OUTCOME_CHANGED');
    disposition = 'REVIEWED_PRESTATE_PRESENT';
  }
  requireValue(workspaceIdentity(target) === intent.targetSha256, 'WORKSPACE_IDENTITY_MISMATCH');
  return { status: disposition === 'VERIFIED_COMMIT' ? 'PASS' : 'REVIEW_REQUIRED',
    operation: 'reconcile-import-new', mode: 'READ_ONLY', disposition,
    workspaceSha256: live.sha256, executionAuthorized: false, workspaceWrites: 0 };
}

function portableRows(workspace) {
  const records = Object.entries(workspace.data.boards).sort(([a], [b]) => a.localeCompare(b, 'en'));
  return records.map(([id, record], i) => {
    requireValue(id === record.board.id, 'BOARD_ID_MISMATCH');
    return { relative: `boards/board-${String(i + 1).padStart(3, '0')}.hierarchy.json`,
      body: JSON.stringify(record.board, null, 2) + '\n' };
  });
}
function writeExports(dest, workspace) {
  const path = join(dest, 'boards');
  mkdirSync(path, { mode: 0o700 });
  return portableRows(workspace).map(row => {
    safeWrite(join(dest, row.relative), row.body);
    return { file: row.relative, sha256: sha256(row.body) };
  });
}
function receiptFor(mode, workspace, exports, extras = {}) {
  return { schema: mode === 'backup' ? BACKUP_SCHEMA : EXPORT_SCHEMA, version: 1,
    createdUtc: new Date().toISOString(), workspaceSha256: workspace.sha256,
    boards: workspace.boards, proposals: workspace.proposals, exports, ...extras };
}
function emitReceipt(dir, receipt) {
  safeWrite(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
}
function assertOutputTarget(target, workspace) {
  // Follow symlinks nowhere in the source path or chosen output basename.
  const db = regularFile(workspace);
  const output = freshOutputDirectory(target, db);
  return { db, output };
}
export function backupWorkspace(workspace, target, apply = false) {
  const { db, output } = assertOutputTarget(target, workspace);
  const before = parseWorkspace(db);
  if (!apply) return { status: 'PASS', operation: 'backup', mode: 'DRY_RUN',
    boards: before.boards, proposals: before.proposals, output, writes: 0 };
  // The output directory is the only write target. A failed attempt is retained
  // for review; no overwrite, rollback, cleanup or best-effort silent retry.
  mkdirSync(output, { mode: 0o700 });
  const snapshot = join(output, 'workspace-vacuum.sqlite');
  let source;
  try {
    source = new DatabaseSync(db, { readOnly: true });
    source.prepare('VACUUM INTO ?').run(snapshot);
  } catch { throw new OperatorFailure('VACUUM_INTO_FAILED'); }
  finally { if (source) source.close(); }
  requireValue(statSync(snapshot).size >= 4096, 'SNAPSHOT_TOO_SMALL');
  const saved = parseWorkspace(snapshot);
  requireValue(saved.sha256 === before.sha256, 'SNAPSHOT_PAYLOAD_MISMATCH');
  requireValue(parseWorkspace(db).sha256 === before.sha256, 'LIVE_WORKSPACE_CHANGED');
  const exports = writeExports(output, saved);
  const receipt = receiptFor('backup', saved, exports, {
    snapshotFile: 'workspace-vacuum.sqlite', snapshotSha256: fileSha256(snapshot),
  });
  emitReceipt(output, receipt);
  const checked = verifyBackup(output, db);
  requireValue(checked.status === 'PASS', 'BACKUP_VERIFICATION_FAILED');
  return { status: 'PASS', operation: 'backup', mode: 'APPLY', output,
    snapshotSha256: receipt.snapshotSha256, workspaceSha256: receipt.workspaceSha256,
    boards: checked.boards, exports: checked.exports };
}
export function exportWorkspace(workspace, target, apply = false) {
  const { db, output } = assertOutputTarget(target, workspace);
  const before = parseWorkspace(db);
  if (!apply) return { status: 'PASS', operation: 'export', mode: 'DRY_RUN',
    boards: before.boards, output, writes: 0 };
  mkdirSync(output, { mode: 0o700 });
  const exports = writeExports(output, before);
  requireValue(parseWorkspace(db).sha256 === before.sha256, 'LIVE_WORKSPACE_CHANGED');
  const receipt = receiptFor('export', before, exports);
  emitReceipt(output, receipt);
  const checked = verifyExport(output);
  requireValue(checked.status === 'PASS', 'EXPORT_VERIFICATION_FAILED');
  return { status: 'PASS', operation: 'export', mode: 'APPLY', output,
    workspaceSha256: before.sha256, boards: before.boards, exports: exports.length,
    historyIncluded: false };
}
function readReceipt(dir, schema) {
  const root = directory(dir);
  const receipt = boundedJson(join(root, 'receipt.json'));
  requireValue(plain(receipt) && receipt.schema === schema && receipt.version === 1,
    'RECEIPT_SCHEMA_INVALID');
  requireValue(Number.isSafeInteger(receipt.boards) && receipt.boards >= 0 &&
    Number.isSafeInteger(receipt.proposals) && receipt.proposals >= 0 &&
    Array.isArray(receipt.exports) && receipt.exports.length === receipt.boards,
    'RECEIPT_COUNTS_INVALID');
  shaMatch(receipt.workspaceSha256, 'RECEIPT_HASH_INVALID');
  return { root, receipt };
}
function verifyExports(root, receipt, originalWorkspace) {
  const exportsDir = directory(join(root, 'boards'));
  const entries = readdirSync(exportsDir).sort();
  const expected = receipt.exports.map(x => basename(x.file)).sort();
  requireValue(JSON.stringify(entries) === JSON.stringify(expected), 'EXPORT_DIRECTORY_CONTENTS_CHANGED');
  const rows = portableRows(originalWorkspace);
  for (let i = 0; i < rows.length; i++) {
    const item = receipt.exports[i], row = rows[i];
    requireValue(plain(item) && item.file === row.relative, 'EXPORT_INDEX_INVALID');
    requireValue(shaMatch(item.sha256, 'EXPORT_DIGEST_INVALID') === sha256(row.body),
      'EXPORT_RECEIPT_MISMATCH');
    requireValue(fileSha256(regularFile(join(root, row.relative))) === item.sha256,
      'EXPORTED_BOARD_CHANGED');
  }
}
export function verifyBackup(target, liveWorkspace) {
  const { root, receipt } = readReceipt(target, BACKUP_SCHEMA);
  requireValue(receipt.snapshotFile === 'workspace-vacuum.sqlite', 'BACKUP_FILENAME_INVALID');
  requireValue(fileSha256(regularFile(join(root, receipt.snapshotFile))) ===
    shaMatch(receipt.snapshotSha256, 'SNAPSHOT_DIGEST_INVALID'), 'SNAPSHOT_HASH_MISMATCH');
  const snapshot = parseWorkspace(join(root, receipt.snapshotFile));
  requireValue(snapshot.sha256 === receipt.workspaceSha256 &&
    snapshot.boards === receipt.boards && snapshot.proposals === receipt.proposals,
    'SNAPSHOT_RECEIPT_MISMATCH');
  verifyExports(root, receipt, snapshot);
  if (liveWorkspace) requireValue(parseWorkspace(liveWorkspace).sha256 === snapshot.sha256,
    'LIVE_WORKSPACE_NOT_EQUAL_SNAPSHOT');
  return { status: 'PASS', operation: 'verify-backup', snapshotSha256: receipt.snapshotSha256,
    workspaceSha256: receipt.workspaceSha256, boards: receipt.boards,
    proposals: receipt.proposals, exports: receipt.exports.length, liveMatch: !!liveWorkspace };
}
export function verifyExport(target, liveWorkspace) {
  const { root, receipt } = readReceipt(target, EXPORT_SCHEMA);
  const exportDir = directory(join(root, 'boards'));
  const entries = readdirSync(exportDir).sort();
  const expected = receipt.exports.map(x => basename(x.file)).sort();
  requireValue(JSON.stringify(entries) === JSON.stringify(expected), 'EXPORT_DIRECTORY_CONTENTS_CHANGED');
  requireValue(entries.length === receipt.boards, 'EXPORT_COUNT_CHANGED');
  for (const item of receipt.exports) {
    requireValue(plain(item) && /^boards\/board-[0-9]{3}\.hierarchy\.json$/.test(item.file),
      'EXPORT_FILENAME_INVALID');
    const file = regularFile(join(root, item.file));
    requireValue(fileSha256(file) === shaMatch(item.sha256, 'EXPORT_DIGEST_INVALID'),
      'EXPORTED_BOARD_CHANGED');
    try {
      const board = JSON.parse(readFileSync(file, 'utf8'));
      validateBoard(board);
    } catch { throw new OperatorFailure('EXPORTED_BOARD_INVALID'); }
  }
  if (liveWorkspace) {
    const live = parseWorkspace(liveWorkspace);
    requireValue(live.sha256 === receipt.workspaceSha256 && live.boards === receipt.boards &&
      live.proposals === receipt.proposals, 'EXPORT_SOURCE_WORKSPACE_CHANGED');
    const expectedRows = portableRows(live);
    for (let i = 0; i < expectedRows.length; i++) {
      requireValue(receipt.exports[i]?.file === expectedRows[i].relative &&
        receipt.exports[i].sha256 === sha256(expectedRows[i].body),
        'EXPORT_SOURCE_CONTENT_CHANGED');
    }
  }
  return { status: 'PASS', operation: 'verify-export', boards: receipt.boards,
    proposals: receipt.proposals, exports: receipt.exports.length,
    liveMatch: !!liveWorkspace, historyIncluded: false };
}
export function verifyRecovery(exe, expectedExeSha, snapshot, expectedSnapshotSha) {
  requireValue(fileSha256(regularFile(exe)) === shaMatch(expectedExeSha, 'EXE_DIGEST_INVALID'),
    'RECOVERY_EXE_CHANGED');
  requireValue(fileSha256(regularFile(snapshot)) === shaMatch(expectedSnapshotSha, 'SNAPSHOT_DIGEST_INVALID'),
    'RECOVERY_SNAPSHOT_CHANGED');
  const workspace = parseWorkspace(snapshot);
  return { status: 'PASS', operation: 'verify-recovery', previousExeSha256: expectedExeSha.toLowerCase(),
    snapshotSha256: expectedSnapshotSha.toLowerCase(), workspaceSha256: workspace.sha256,
    boards: workspace.boards, proposals: workspace.proposals, restored: false };
}

/** Read-only comparison with an independently pinned, closed SQLite snapshot.
 * The optional new-board IDs are explicit test scope, never inferred from names.
 * No original board record, proposal or workspace-level authority may change. */
export function verifyPreservation(workspace, snapshot, expectedSnapshotSha, allowedNewBoardIds = []) {
  const livePath = regularFile(workspace), savedPath = regularFile(snapshot);
  const expectedHash = shaMatch(expectedSnapshotSha, 'SNAPSHOT_DIGEST_INVALID');
  const liveStat = statSync(livePath), savedStat = statSync(savedPath);
  requireValue(realpathSync(livePath) !== realpathSync(savedPath) &&
    !(liveStat.ino !== 0 && liveStat.dev === savedStat.dev && liveStat.ino === savedStat.ino),
    'PRESERVATION_BASELINE_NOT_INDEPENDENT');
  requireValue(Array.isArray(allowedNewBoardIds) && allowedNewBoardIds.length <= 50 &&
    allowedNewBoardIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 240) &&
    new Set(allowedNewBoardIds).size === allowedNewBoardIds.length,
    'PRESERVATION_SCOPE_INVALID');
  const checkSnapshot = () => {
    // A hash of the main file cannot pin a payload supplied by an unpinned WAL.
    for (const suffix of ['-wal', '-journal']) {
      const sidecar = savedPath + suffix;
      requireValue(!existsSync(sidecar) || statSync(regularFile(sidecar)).size === 0,
        'PRESERVATION_BASELINE_HAS_JOURNAL');
    }
    requireValue(fileSha256(savedPath) === expectedHash, 'PRESERVATION_BASELINE_CHANGED');
  };
  checkSnapshot();
  const saved = parseWorkspace(savedPath), live = parseWorkspace(livePath);
  checkSnapshot();
  const original = saved.data, current = live.data;
  const originalIds = Object.keys(original.boards);
  const additionalIds = Object.keys(current.boards).filter(id => !Object.hasOwn(original.boards, id));
  const allowed = new Set(allowedNewBoardIds);
  requireValue(allowedNewBoardIds.every(id => !Object.hasOwn(original.boards, id)) &&
    additionalIds.length === allowed.size && additionalIds.every(id => allowed.has(id)),
    'PRESERVATION_BOARD_SCOPE_MISMATCH');
  for (const [id, record] of Object.entries(current.boards)) {
    requireValue(record.board.id === id, 'BOARD_ID_MISMATCH');
  }
  for (const id of originalIds) {
    requireValue(Object.hasOwn(current.boards, id) &&
      isDeepStrictEqual(current.boards[id], original.boards[id]),
      'PRESERVATION_ORIGINAL_BOARD_CHANGED');
  }
  requireValue(current.proposals.length >= original.proposals.length &&
    isDeepStrictEqual(current.proposals.slice(0, original.proposals.length), original.proposals),
    'PRESERVATION_ORIGINAL_PROPOSALS_CHANGED');
  const proposalIds = new Set();
  for (const proposal of current.proposals) {
    requireValue(plain(proposal) && typeof proposal.id === 'string' && proposal.id.length > 0 &&
      !proposalIds.has(proposal.id), 'PRESERVATION_PROPOSAL_ID_INVALID');
    proposalIds.add(proposal.id);
  }
  const addedProposals = current.proposals.slice(original.proposals.length);
  requireValue(addedProposals.every(proposal => allowed.has(proposal.boardId)),
    'PRESERVATION_PROPOSAL_SCOPE_MISMATCH');
  const metadata = value => Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['boards', 'proposals', 'sequence'].includes(key)));
  requireValue(isDeepStrictEqual(metadata(current), metadata(original)),
    'PRESERVATION_WORKSPACE_METADATA_CHANGED');
  requireValue(additionalIds.length === 0 ? current.sequence === original.sequence :
    current.sequence > original.sequence, 'PRESERVATION_SEQUENCE_INVALID');
  // Ensure the result is not based on a live payload that changed during comparison.
  requireValue(parseWorkspace(livePath).sha256 === live.sha256, 'LIVE_WORKSPACE_CHANGED');
  checkSnapshot();
  return { status: 'PASS', operation: 'verify-preservation', snapshotSha256: expectedHash,
    baselineWorkspaceSha256: saved.sha256, workspaceSha256: live.sha256,
    originalBoards: originalIds.length, originalProposals: original.proposals.length,
    additionalBoards: additionalIds.length, additionalProposals: addedProposals.length,
    originalRecordsPreserved: true, workspaceWritten: false };
}
function exeEquivalent(buildFile, installedFile) {
  const built = readFileSync(regularFile(buildFile));
  const installed = readFileSync(regularFile(installedFile));
  if (built.equals(installed)) return true;
  if (built.length !== installed.length) return false;
  const marker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
  const at = built.indexOf(marker);
  if (at < 0 || built.indexOf(marker, at + 1) >= 0) return false;
  const patched = Buffer.from(built);
  Buffer.from('NSS').copy(patched, at + marker.length - 3);
  return patched.equals(installed);
}
/** Audit only the deployed frontend files against an independently selected
 * build-info manifest. Shared with verify-install; no workspace/NSIS access. */
function verifyInstalledWebAssets(install, manifest, roots) {
  requireValue(plain(manifest) && plain(manifest.files), 'INSTALLED_MANIFEST_SCHEMA_INVALID');
  const files = Object.entries(manifest.files);
  requireValue(files.length === 6, 'INSTALLED_MANIFEST_COUNT');
  for (const [name, expected] of files) {
    requireValue(/^[a-zA-Z0-9._/-]+$/.test(name) &&
      name.split('/').every(part => part && part !== '.' && part !== '..'),
      'INSTALLED_ASSET_PATH_INVALID');
    const digest = shaMatch(expected, 'INSTALLED_ASSET_DIGEST_INVALID');
    for (const root of roots) {
      const path = regularFile(join(root, name));
      requireValue(inside(realpathSync(root), realpathSync(path)),
        'INSTALLED_ASSET_PATH_INVALID');
      requireValue(fileSha256(path) === digest, 'INSTALLED_ASSET_CHANGED');
    }
  }
  return files.length;
}

export function inspectBuild(distDirectory, executable, installer) {
  const dist = directory(distDirectory);
  const manifestPath = regularFile(join(dist, 'build-info.json'));
  const manifest = boundedJson(manifestPath);
  const identity = validateBuildManifest(manifest);
  requireValue(identity, 'BUILD_MANIFEST_INVALID');
  const files = verifyInstalledWebAssets(dist, manifest, [dist]);
  return { status: 'PASS', operation: 'inspect-build', manifestSha256: fileSha256(manifestPath),
    fingerprint: sha256(JSON.stringify([identity.version, identity.entries])), verifiedAssets: files,
    executableSha256: executable ? fileSha256(regularFile(executable)) : null,
    installerSha256: installer ? fileSha256(regularFile(installer)) : null };
}

/** Read-only identity/contents audit for the currently installed bundle.
 * Requires independently approved EXE and manifest SHA-256 pins. No registry,
 * owner workspace, NSIS execution, process manipulation or writable SQLite. */
export function inspectInstalledBundle(installDir, expectedExeSha, expectedManifestSha) {
  const install = directory(installDir);
  const exe = regularFile(join(install, 'hierarchy-board.exe'));
  const exeHash = fileSha256(exe);
  requireValue(exeHash === shaMatch(expectedExeSha, 'EXE_DIGEST_INVALID'),
    'INSTALLED_EXE_CHANGED');

  const dist = directory(join(install, 'resources', 'dist'));
  const manifestPath = regularFile(join(dist, 'build-info.json'));
  const manifestHash = fileSha256(manifestPath);
  requireValue(manifestHash === shaMatch(expectedManifestSha, 'MANIFEST_DIGEST_INVALID'),
    'INSTALLED_MANIFEST_CHANGED');
  const manifest = boundedJson(manifestPath);
  requireValue(plain(manifest) && manifest.name === 'Hierarchy Board' &&
    manifest.renderer === 'react' && manifest.formatVersion === 1 &&
    typeof manifest.version === 'string' && /^\d+\.\d+\.\d+$/.test(manifest.version),
    'INSTALLED_MANIFEST_SCHEMA_INVALID');
  const assets = verifyInstalledWebAssets(install, manifest, [dist]);

  const nodeHash = fileSha256(regularFile(join(install, 'hierarchy-node.exe')));
  const provenance = boundedJson(join(install, 'resources', 'runtime-provenance.json'));
  requireValue(plain(provenance) &&
    /^v\d+\.\d+\.\d+$/.test(provenance.node ?? '') &&
    /^(x86_64|aarch64)-pc-windows-msvc$/.test(provenance.target ?? '') &&
    shaMatch(provenance.nodeSha256, 'INSTALLED_NODE_DIGEST_INVALID') === nodeHash,
    'INSTALLED_RUNTIME_PROVENANCE_CHANGED');
  const licenseHash = fileSha256(regularFile(join(install, 'resources', 'NODE-LICENSE.txt')));
  return { status: 'PASS', operation: 'inspect-installed',
    installedExeSha256: exeHash, manifestSha256: manifestHash,
    installedWebAssets: assets, productVersion: manifest.version,
    nodeVersion: provenance.node, nodeSha256: nodeHash, licenseSha256: licenseHash,
    workspaceRead: false, installerExecuted: false };
}

export function verifyInstallation(planPath, { explain = false } = {}) {
  const plan = boundedJson(planPath);
  requireValue(plain(plan) && plan.schema === INSTALL_SCHEMA, 'INSTALL_PLAN_SCHEMA_INVALID');
  const keys = ['installDir','builtExe','installedExeSha256','installer','installerSha256','manifest',
    'nodeVersion','targetTriple','nodeSha256','licenseSha256','workspace','snapshot','snapshotSha256','workspaceSha256',
    'previousExe','previousExeSha256','previousSnapshot','previousSnapshotSha256'];
  for (const key of keys) requireValue(typeof plan[key] === 'string' && plan[key],
    'INSTALL_PLAN_FIELD_MISSING');
  const install = directory(plan.installDir);
  const exe = join(install, 'hierarchy-board.exe');
  requireValue(exeEquivalent(plan.builtExe, exe), 'INSTALLED_EXE_NOT_APPROVED_BUILD');
  requireValue(fileSha256(regularFile(plan.installer)) ===
    shaMatch(plan.installerSha256, 'INSTALLER_DIGEST_INVALID'), 'APPROVED_INSTALLER_CHANGED');
  requireValue(
    fileSha256(regularFile(exe)) === shaMatch(plan.installedExeSha256, 'EXE_DIGEST_INVALID'),
    'INSTALLED_EXE_CHANGED');
  const manifest = boundedJson(plan.manifest);
  const assets = verifyInstalledWebAssets(install, manifest,
    [dirname(plan.manifest), join(install, 'resources', 'dist')]);
  requireValue(fileSha256(regularFile(join(install,'resources','dist','build-info.json'))) ===
    fileSha256(regularFile(plan.manifest)), 'INSTALLED_MANIFEST_CHANGED');
  requireValue(fileSha256(regularFile(join(install, 'hierarchy-node.exe'))) ===
    shaMatch(plan.nodeSha256, 'NODE_DIGEST_INVALID'), 'INSTALLED_NODE_CHANGED');
  requireValue(fileSha256(regularFile(join(install, 'resources','NODE-LICENSE.txt'))) ===
    shaMatch(plan.licenseSha256, 'LICENSE_DIGEST_INVALID'), 'INSTALLED_LICENSE_CHANGED');
  const provenance = boundedJson(join(install,'resources','runtime-provenance.json'));
  requireValue(/^v\d+\.\d+\.\d+$/.test(plan.nodeVersion) &&
    /^(x86_64|aarch64)-pc-windows-msvc$/.test(plan.targetTriple),
    'INSTALL_PLAN_RUNTIME_INVALID');
  requireValue(provenance.nodeSha256 === plan.nodeSha256.toLowerCase() &&
    provenance.node === plan.nodeVersion && provenance.target === plan.targetTriple,
    'INSTALLED_RUNTIME_PROVENANCE_CHANGED');
  const old = verifyRecovery(plan.previousExe, plan.previousExeSha256,
    plan.previousSnapshot, plan.previousSnapshotSha256);
  requireValue(fileSha256(regularFile(plan.snapshot)) ===
    shaMatch(plan.snapshotSha256, 'SNAPSHOT_DIGEST_INVALID'), 'INSTALL_SNAPSHOT_CHANGED');
  const saved = parseWorkspace(plan.snapshot);
  requireValue(saved.sha256 === shaMatch(plan.workspaceSha256, 'WORKSPACE_DIGEST_INVALID'),
    'INSTALL_SNAPSHOT_PAYLOAD_CHANGED');
  const live = parseWorkspace(plan.workspace);
  if (live.sha256 !== saved.sha256) {
    const failure = new OperatorFailure('INSTALL_LIVE_WORKSPACE_CHANGED');
    if (explain) {
      const originals = Object.entries(saved.data.boards);
      failure.observation = {
        schema: 'hierarchy-operator-install-mismatch-v1',
        snapshotPayloadSha256: saved.sha256,
        observedPayloadSha256: live.sha256,
        installedWebAssets: assets,
        previousExeSha256: old.previousExeSha256,
        baselineBoards: originals.length,
        observedBoards: live.boards,
        originalBoardIdsPresent: originals.filter(([id]) => Object.hasOwn(live.data.boards, id)).length,
        originalBoardRecordsEqual: originals.filter(([id, record]) =>
          isDeepStrictEqual(live.data.boards[id], record)).length,
        baselineProposals: saved.proposals,
        observedProposals: live.proposals,
        originalProposalPrefixEqual: isDeepStrictEqual(
          live.data.proposals.slice(0, saved.proposals), saved.data.proposals),
      };
    }
    throw failure;
  }
  return { status: 'PASS', operation: 'verify-install', installedExeSha256: fileSha256(exe),
    approvedInstallerSha256: plan.installerSha256.toLowerCase(), installedWebAssets: assets,
    workspaceSha256: saved.sha256, boards: live.boards,
    rollbackExeSha256: old.previousExeSha256, installerExecuted: false };
}
