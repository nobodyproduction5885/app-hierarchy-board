import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';
import { parseCommand } from '../scripts/operator.mjs';
import {
  OperatorFailure, sha256, fileSha256, backupWorkspace, exportWorkspace,
  inspectWorkspace, verifyBackup, verifyExport, verifyRecovery, verifyInstallation, inspectInstalledBundle,
  prepareNewBoardImport, previewNewBoardImport,
} from '../scripts/operator-core.mjs';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'hb-operator-tests-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const live=join(root,'owner');mkdirSync(live);
  const workspace=join(live,'workspace.sqlite');
  const db = new DatabaseSync(workspace);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); PRAGMA user_version=1;');
  db.prepare('INSERT INTO workspace (id,payload) VALUES (1,?)').run(JSON.stringify(createWorkspace()));
  db.close();
  return {root,workspace,backup:join(root,'backup'),exports:join(root,'exports')};
}
function editWorkspace(path,fn) {
  const db=new DatabaseSync(path);
  const old=JSON.parse(db.prepare('SELECT payload FROM workspace WHERE id=1').get().payload);
  fn(old);
  db.prepare('UPDATE workspace SET payload=? WHERE id=1').run(JSON.stringify(old));
  db.close();
}
function failCode(fn,code){assert.throws(fn,e=>e instanceof OperatorFailure&&e.code===code);}

// Tests exercise real SQLite VACUUM INTO, product-owned workspace validation,
// file I/O and fake installer bytes. They never access an owner workspace.
test('inspect reads existing workspace without changing records or main database bytes',t=>{
  const f=fixture(t);const before=fileSha256(f.workspace);
  const result=inspectWorkspace(f.workspace);
  assert.equal(result.status,'PASS');assert.equal(result.boards,1);
  assert.equal(fileSha256(f.workspace),before);
  // SQLite WAL mode can create its -shm/-wal coordination files during a
  // read-only open; these are not application workspace payload mutations.
});
test('backup default is a pure dry run, applies exactly once, then verifies complete snapshot and board JSON',t=>{
  const f=fixture(t);const dry=backupWorkspace(f.workspace,f.backup);
  assert.equal(dry.mode,'DRY_RUN');assert.equal(dry.writes,0);assert.equal(existsSync(f.backup),false);
  const done=backupWorkspace(f.workspace,f.backup,true);
  assert.equal(done.status,'PASS');assert.equal(done.exports,1);
  const receipt=JSON.parse(readFileSync(join(f.backup,'receipt.json')));
  assert.equal(receipt.schema,'hierarchy-operator-backup-v1');
  assert.equal(verifyBackup(f.backup,f.workspace).liveMatch,true);
  assert.ok(statSync(join(f.backup,'workspace-vacuum.sqlite')).size>=4096);
  failCode(()=>backupWorkspace(f.workspace,f.backup,true),'OUTPUT_ALREADY_EXISTS');
});
test('export creates only portable boards (not a history/database backup) and can verify against live workspace',t=>{
  const f=fixture(t);
  assert.equal(exportWorkspace(f.workspace,f.exports).mode,'DRY_RUN');
  assert.equal(existsSync(f.exports),false);
  const done=exportWorkspace(f.workspace,f.exports,true);
  assert.equal(done.historyIncluded,false);
  assert.equal(verifyExport(f.exports,f.workspace).liveMatch,true);
  assert.equal(existsSync(join(f.exports,'workspace-vacuum.sqlite')),false);
});
test('backup and export refuse output inside live data directory and do not overwrite',t=>{
  const f=fixture(t);
  failCode(()=>backupWorkspace(f.workspace,join(f.root,'owner','nested'),true),'OUTPUT_OVERLAPS_WORKSPACE');
  failCode(()=>exportWorkspace(f.workspace,join(f.root,'owner'),true),'OUTPUT_ALREADY_EXISTS');
  mkdirSync(f.backup);
  failCode(()=>backupWorkspace(f.workspace,f.backup,true),'OUTPUT_ALREADY_EXISTS');
});
test('private exports cannot be written under the repository checkout',t=>{
  const f=fixture(t);
  const repoOutput=join(import.meta.dirname,'..','accidental-private-export');
  failCode(()=>backupWorkspace(f.workspace,repoOutput,true),'OUTPUT_INSIDE_SOURCE_REPOSITORY');
  assert.equal(existsSync(repoOutput),false);
});
test('paths must be absolute and missing workspace never causes initialization',t=>{
  const f=fixture(t);
  failCode(()=>inspectWorkspace('workspace.sqlite'),'ABSOLUTE_PATH_REQUIRED');
  failCode(()=>inspectWorkspace(join(f.root,'missing.sqlite')),'FILE_MISSING');
  assert.equal(existsSync(join(f.root,'missing.sqlite')),false);
});
test('unsupported SQLite version fails before creating an output',t=>{
  const f=fixture(t);
  const db=new DatabaseSync(f.workspace);db.exec('PRAGMA user_version=2');db.close();
  failCode(()=>backupWorkspace(f.workspace,f.backup,true),'SQLITE_VERSION_UNSUPPORTED');
  assert.equal(existsSync(f.backup),false);
});
test('workspace validator rejects bad persisted document without replacing it',t=>{
  const f=fixture(t);
  editWorkspace(f.workspace,w=>{w.version=999});
  const initial=fileSha256(f.workspace);
  failCode(()=>inspectWorkspace(f.workspace),'WORKSPACE_INVALID');
  assert.equal(fileSha256(f.workspace),initial);
});
test('backup receipt verification detects modified exported bytes',t=>{
  const f=fixture(t);backupWorkspace(f.workspace,f.backup,true);
  const file=join(f.backup,'boards','board-001.hierarchy.json');
  writeFileSync(file,readFileSync(file,'utf8')+' ');
  failCode(()=>verifyBackup(f.backup),'EXPORTED_BOARD_CHANGED');
});
test('backup verification detects snapshot changes via bytes, not historical workspace equality assumptions',t=>{
  const f=fixture(t);backupWorkspace(f.workspace,f.backup,true);
  const snapshot=join(f.backup,'workspace-vacuum.sqlite');
  const db=new DatabaseSync(snapshot);db.exec('PRAGMA user_version=2');db.close();
  failCode(()=>verifyBackup(f.backup),'SNAPSHOT_HASH_MISMATCH');
});
test('complete backup remains valid historical evidence even when live workspace later changes',t=>{
  const f=fixture(t);backupWorkspace(f.workspace,f.backup,true);
  editWorkspace(f.workspace,w=>{w.sequence=7});
  assert.equal(verifyBackup(f.backup).status,'PASS');
  failCode(()=>verifyBackup(f.backup,f.workspace),'LIVE_WORKSPACE_NOT_EQUAL_SNAPSHOT');
});
test('export verification detects change and stale source separately',t=>{
  const f=fixture(t);exportWorkspace(f.workspace,f.exports,true);
  editWorkspace(f.workspace,w=>{w.sequence=9});
  assert.equal(verifyExport(f.exports).status,'PASS');
  failCode(()=>verifyExport(f.exports,f.workspace),'EXPORT_SOURCE_WORKSPACE_CHANGED');
  writeFileSync(join(f.exports,'boards','board-001.hierarchy.json'),'{bad');
  failCode(()=>verifyExport(f.exports),'EXPORTED_BOARD_CHANGED');
});
test('extra file in exported directory blocks claim of verified bundle',t=>{
  const f=fixture(t);exportWorkspace(f.workspace,f.exports,true);
  writeFileSync(join(f.exports,'boards','unexpected.txt'),'extra');
  failCode(()=>verifyExport(f.exports),'EXPORT_DIRECTORY_CONTENTS_CHANGED');
});
test('receipt schema tampering is fail-closed',t=>{
  const f=fixture(t);backupWorkspace(f.workspace,f.backup,true);
  const path=join(f.backup,'receipt.json');const receipt=JSON.parse(readFileSync(path));receipt.schema='evil';writeFileSync(path,JSON.stringify(receipt));
  failCode(()=>verifyBackup(f.backup),'RECEIPT_SCHEMA_INVALID');
});
test('recovery verification keeps old EXE and snapshot independent, without restoring',t=>{
  const f=fixture(t);const exe=join(f.root,'old.exe');writeFileSync(exe,'old-exe-byte-fixture');
  const valid=verifyRecovery(exe,fileSha256(exe),f.workspace,fileSha256(f.workspace));
  assert.equal(valid.restored,false);assert.equal(valid.boards,1);
  failCode(()=>verifyRecovery(exe,'0'.repeat(64),f.workspace,fileSha256(f.workspace)),'RECOVERY_EXE_CHANGED');
  failCode(()=>verifyRecovery(exe,fileSha256(exe),f.workspace,'0'.repeat(64)),'RECOVERY_SNAPSHOT_CHANGED');
});

function installation(t) {
  const f=fixture(t);const install=join(f.root,'installed');mkdirSync(install);
  const resources=join(install,'resources');mkdirSync(resources);
  const installedDist=join(resources,'dist');mkdirSync(installedDist);
  const dist=join(f.root,'dist');mkdirSync(dist);
  const assets={};
  for(const name of ['index.html','.vite-manifest.json','index-alpha.js','index-alpha.css','worker.js','icon.svg']){
    const data='asset:'+name;
    writeFileSync(join(dist,name),data);writeFileSync(join(installedDist,name),data);
    assets[name]=sha256(data);
  }
  const manifest=join(dist,'build-info.json');const data=JSON.stringify({name:'Hierarchy Board',version:'0.1.0',formatVersion:1,renderer:'react',files:assets});
  writeFileSync(manifest,data);writeFileSync(join(installedDist,'build-info.json'),data);
  const buildExe=join(f.root,'built.exe');const oldMarker=Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
  const built=Buffer.concat([Buffer.from('MZ fake built '),oldMarker,Buffer.from(' postamble')]);
  writeFileSync(buildExe,built);
  const patched=Buffer.from(built);Buffer.from('NSS').copy(patched,built.indexOf(oldMarker)+oldMarker.length-3);
  const exe=join(install,'hierarchy-board.exe');writeFileSync(exe,patched);
  const installer=join(f.root,'setup.exe');writeFileSync(installer,'fake nsis');
  const node=join(install,'hierarchy-node.exe');writeFileSync(node,'node binary');
  const license=join(resources,'NODE-LICENSE.txt');writeFileSync(license,'official license');
  writeFileSync(join(resources,'runtime-provenance.json'),JSON.stringify({
    node:'v24.18.0',target:'x86_64-pc-windows-msvc',nodeSha256:fileSha256(node),
  }));
  backupWorkspace(f.workspace,f.backup,true);
  const snapshot=join(f.backup,'workspace-vacuum.sqlite');
  const previousExe=join(f.root,'previous.exe');writeFileSync(previousExe,'old executable');
  const previousSnapshot=join(f.root,'previous.sqlite');
  const db=new DatabaseSync(previousSnapshot);
  db.exec('CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); PRAGMA user_version=1');
  db.prepare('INSERT INTO workspace (id,payload) VALUES (1,?)').run(JSON.stringify(createWorkspace()));db.close();
  const plan={schema:'hierarchy-operator-install-v1',installDir:install,builtExe:buildExe,
    installer,installerSha256:fileSha256(installer),manifest,
    nodeVersion:'v24.18.0',targetTriple:'x86_64-pc-windows-msvc',
    nodeSha256:fileSha256(node),licenseSha256:fileSha256(license),
    workspace:f.workspace,snapshot,snapshotSha256:fileSha256(snapshot),
    workspaceSha256:inspectWorkspace(f.workspace).workspaceSha256,
    previousExe,previousExeSha256:fileSha256(previousExe),
    previousSnapshot,previousSnapshotSha256:fileSha256(previousSnapshot),
    installedExeSha256:fileSha256(exe)};
  const planPath=join(f.root,'install-plan.json');
  const writePlan=()=>writeFileSync(planPath,JSON.stringify(plan));writePlan();
  return {...f,plan,planPath,writePlan,install,exe,dist,installedDist,installer,buildExe};
}
test('inspect-installed verifies approved EXE and frontend without accessing owner SQLite',t=>{
  const f=installation(t);
  const manifest = join(f.install,'resources','dist','build-info.json');
  const approvedExe = fileSha256(f.exe);
  const approvedManifest = fileSha256(manifest);
  // Intentionally invalidate disposable SQLite to prove the operator is only
  // inspecting installed files, never loading live owner-workspace records.
  writeFileSync(f.workspace, 'not a database');
  const workspaceBytes = fileSha256(f.workspace);
  const result = inspectInstalledBundle(f.install, approvedExe, approvedManifest);
  assert.equal(result.status,'PASS');
  assert.equal(result.operation,'inspect-installed');
  assert.equal(result.installedWebAssets,6);
  assert.equal(result.installedExeSha256, approvedExe);
  assert.equal(result.manifestSha256, approvedManifest);
  assert.equal(result.productVersion,'0.1.0');
  assert.equal(result.nodeVersion,'v24.18.0');
  assert.equal(result.workspaceRead,false);
  assert.equal(result.installerExecuted,false);
  assert.equal(fileSha256(f.workspace), workspaceBytes);
});

test('inspect-installed fails closed on mismatched independent pins, assets and runtime provenance',t=>{
  const f=installation(t);
  const manifest = join(f.install,'resources','dist','build-info.json');
  const exeSha = fileSha256(f.exe), manifestSha = fileSha256(manifest);
  failCode(()=>inspectInstalledBundle(f.install,'0'.repeat(64),manifestSha),
    'INSTALLED_EXE_CHANGED');
  failCode(()=>inspectInstalledBundle(f.install,exeSha,'0'.repeat(64)),
    'INSTALLED_MANIFEST_CHANGED');
  failCode(()=>inspectInstalledBundle(f.install,exeSha,'bad'),'MANIFEST_DIGEST_INVALID');
  failCode(()=>inspectInstalledBundle('relative-install',exeSha,manifestSha),
    'ABSOLUTE_PATH_REQUIRED');
  writeFileSync(join(f.install,'resources','dist','index-alpha.js'),'tampered installed JS');
  failCode(()=>inspectInstalledBundle(f.install,exeSha,manifestSha),'INSTALLED_ASSET_CHANGED');
  writeFileSync(join(f.install,'resources','dist','index-alpha.js'),'asset:index-alpha.js');
  const provenance = join(f.install,'resources','runtime-provenance.json');
  const old = JSON.parse(readFileSync(provenance,'utf8'));
  writeFileSync(provenance,JSON.stringify({...old,nodeSha256:'0'.repeat(64)}));
  failCode(()=>inspectInstalledBundle(f.install,exeSha,manifestSha),
    'INSTALLED_RUNTIME_PROVENANCE_CHANGED');
});

test('inspect-installed refuses a repinned malformed React manifest',t=>{
  const f=installation(t);
  const file=join(f.install,'resources','dist','build-info.json');
  const manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.renderer='legacy';
  writeFileSync(file,JSON.stringify(manifest));
  failCode(()=>inspectInstalledBundle(f.install,fileSha256(f.exe),fileSha256(file)),
    'INSTALLED_MANIFEST_SCHEMA_INVALID');
});

test('verify-install confirms exact signed-off candidate, single Tauri marker, six files, rollback and owner data',t=>{
  const f=installation(t);const r=verifyInstallation(f.planPath);
  assert.equal(r.status,'PASS');assert.equal(r.installedWebAssets,6);
  assert.equal(r.installerExecuted,false);assert.equal(r.boards,1);
});
test('verify-install detects tampered installed EXE even with correct installer hash',t=>{
  const f=installation(t);writeFileSync(f.exe,Buffer.concat([readFileSync(f.exe),Buffer.from('extra')]));
  failCode(()=>verifyInstallation(f.planPath),'INSTALLED_EXE_NOT_APPROVED_BUILD');
});
test('verify-install refuses an unauthorized installer replacement',t=>{
  const f=installation(t);writeFileSync(f.installer,'tampered');
  failCode(()=>verifyInstallation(f.planPath),'APPROVED_INSTALLER_CHANGED');
});
test('verify-install refuses changed installed web assets',t=>{
  const f=installation(t);writeFileSync(join(f.installedDist,'index-alpha.js'),'tampered');
  failCode(()=>verifyInstallation(f.planPath),'INSTALLED_ASSET_CHANGED');
});
test('verify-install distinguishes earlier historical recovery backup from matching immediate preinstall snapshot',t=>{
  const f=installation(t);editWorkspace(f.workspace,w=>{w.sequence=7});
  failCode(()=>verifyInstallation(f.planPath),'INSTALL_LIVE_WORKSPACE_CHANGED');
});
test('verify-install rejects changed previous recovery bytes',t=>{
  const f=installation(t);writeFileSync(f.plan.previousExe,'tampered previous');
  failCode(()=>verifyInstallation(f.planPath),'RECOVERY_EXE_CHANGED');
});
test('verify-install refuses unknown or incomplete plan schema',t=>{
  const f=installation(t);f.plan.schema='v2';f.writePlan();
  failCode(()=>verifyInstallation(f.planPath),'INSTALL_PLAN_SCHEMA_INVALID');
  f.plan.schema='hierarchy-operator-install-v1';delete f.plan.nodeSha256;f.writePlan();
  failCode(()=>verifyInstallation(f.planPath),'INSTALL_PLAN_FIELD_MISSING');
});
test('verify-install requires independent exact installed EXE SHA-256',t=>{
  const f=installation(t);delete f.plan.installedExeSha256;f.writePlan();
  failCode(()=>verifyInstallation(f.planPath),'INSTALL_PLAN_FIELD_MISSING');
});
test('verify-install rejects provenance version and target disagreement',t=>{
  const f=installation(t);f.plan.nodeVersion='v25.0.0';f.writePlan();
  failCode(()=>verifyInstallation(f.planPath),'INSTALLED_RUNTIME_PROVENANCE_CHANGED');
});
test('CLI arguments fail closed for missing, duplicate and unknown flags',()=>{
  failCode(()=>parseCommand(['backup','--workspace','/tmp/a']),'OPTION_REQUIRED');
  failCode(()=>parseCommand(['inspect','--workspace','/tmp/a','--workspace','/tmp/b']),'OPTION_DUPLICATE');
  failCode(()=>parseCommand(['backup','--workspace','/tmp/a','--oops','/tmp/a']),'OPTION_UNKNOWN');
  failCode(()=>parseCommand(['verify-install','--plan']),'OPTION_VALUE_MISSING');
  failCode(()=>parseCommand(['inspect-installed','--install-dir','/tmp/x','--apply']),'OPTION_UNKNOWN');
  failCode(()=>parseCommand(['inspect-installed','--install-dir','/tmp/x','--exe-sha256','0'.repeat(64)]),'OPTION_REQUIRED');
  assert.equal(parseCommand([]).command,'help');
});
test('CLI stderr does not expose input paths on a denied request',t=>{
  const f=fixture(t);const forbidden=join(f.root,'super-secret-name-do-not-leak.sqlite');
  const result=spawnSync(process.execPath,[join(import.meta.dirname,'../scripts/operator.mjs'),'inspect','--workspace',forbidden],{encoding:'utf8'});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/HIERARCHY_OPERATOR_FAIL=FILE_MISSING/);
  assert.doesNotMatch(result.stderr,/super-secret/);
});


function nativeImportFixture(f,change=()=>{}) {
  const board=structuredClone(createWorkspace().boards['board-example'].board);
  board.name='Operator fixture';
  // Intentionally reuse sample node IDs across independent boards.
  board.nodes[0].label='Operator test category';
  change(board);
  const input=join(f.root,'import.hierarchy.json');
  writeFileSync(input,JSON.stringify(board,null,2));
  return {input,hash:fileSha256(input),board};
}
test('new-board preview pins exact input and workspace without treating shared node IDs as duplicates',t=>{
  const f=fixture(t), {input,hash,board}=nativeImportFixture(f);
  const baseline=fileSha256(f.workspace), before=inspectWorkspace(f.workspace);
  const result=previewNewBoardImport(f.workspace,input,hash);
  assert.equal(result.disposition,'REVIEW_REQUIRED');
  assert.equal(result.workspaceSha256,before.workspaceSha256);
  assert.equal(result.inputSha256,hash);
  assert.equal(result.nodes,board.nodes.length);
  assert.equal(result.items+result.categories,result.nodes);
  assert.equal(result.exactContentCount,0);
  assert.equal(result.executionAuthorized,false);
  assert.equal(result.workspaceWrites,0);
  assert.deepEqual(previewNewBoardImport(f.workspace,input,hash),result);
  assert.equal(fileSha256(f.workspace),baseline);
  const plan=prepareNewBoardImport(input,hash);
  const original=createWorkspace();
  const applied=dispatch(original,'importNew',{board:plan.board,name:plan.name},'human');
  assert.equal(applied.mutated,true);
  assert.equal(Object.keys(applied.workspace.boards).length,2);
  assert.deepEqual(applied.workspace.boards['board-example'],original.boards['board-example']);
  assert.deepEqual(applied.workspace.proposals,original.proposals);
  assert.deepEqual(applied.result.board.nodes,plan.board.nodes);
  assert.deepEqual(applied.result.board.layout,plan.board.layout);
  assert.equal(applied.result.board.name,plan.name);
  assert.throws(()=>dispatch(original,'importNew',{board:plan.board,name:plan.name},'agent'),e=>e.code==='FORBIDDEN');
});
test('new-board preview reports exact or ambiguous content without attributing a prior import',t=>{
  const f=fixture(t), {input,hash}=nativeImportFixture(f);
  const prepared=prepareNewBoardImport(input,hash);
  editWorkspace(f.workspace,w=>{
    const result=dispatch(w,'importNew',{board:prepared.board,name:prepared.name},'human');
    Object.assign(w,result.workspace);
  });
  assert.equal(previewNewBoardImport(f.workspace,input,hash).disposition,'EXACT_CONTENT_PRESENT');
  editWorkspace(f.workspace,w=>{
    const result=dispatch(w,'importNew',{board:prepared.board,name:prepared.name},'human');
    Object.assign(w,result.workspace);
  });
  assert.equal(previewNewBoardImport(f.workspace,input,hash).disposition,'AMBIGUOUS_CONTENT_PRESENT');
});
test('new-board preview refuses drift, unsupported or bound input, and unknown root fields',t=>{
  const f=fixture(t), {input,hash,board}=nativeImportFixture(f);
  const initial=fileSha256(f.workspace);
  failCode(()=>previewNewBoardImport(f.workspace,input,'0'.repeat(64)),'IMPORT_DIGEST_MISMATCH');
  const check=(value,code)=>{
    writeFileSync(input,value);
    failCode(()=>previewNewBoardImport(f.workspace,input,fileSha256(input)),code);
  };
  check(JSON.stringify([{id:'x',name:'X'}]),'IMPORT_NATIVE_V1_REQUIRED');
  check(JSON.stringify({...board,ownerToken:'private-test-value'}),'IMPORT_UNKNOWN_ENVELOPE_FIELD');
  const bound=structuredClone(board);
  bound.nodes[0].data.nwRepositoryReference={kind:'nw.repository'};
  check(JSON.stringify(bound),'IMPORT_BOUND_REFERENCE_REFUSED');
  check('{not valid JSON','IMPORT_DOCUMENT_INVALID');
  check(Buffer.from([0xff,0xfe]),'IMPORT_DOCUMENT_INVALID');
  const empty={...board,nodes:[],layout:{}};
  check(JSON.stringify(empty),'IMPORT_EMPTY_BOARD');
  check(Buffer.alloc(4*1024*1024+1,32),'IMPORT_SIZE_LIMIT');
  assert.equal(fileSha256(f.workspace),initial);
});
test('new-board preview reports full workspace; apply is not a CLI option',t=>{
  const f=fixture(t), {input,hash}=nativeImportFixture(f);
  editWorkspace(f.workspace,w=>{
    const exemplar=w.boards['board-example'];
    for(let i=0;i<49;i++) {
      const rec=structuredClone(exemplar);
      rec.board.id='operator-limit-'+i;
      w.boards[rec.board.id]=rec;
    }
  });
  assert.equal(previewNewBoardImport(f.workspace,input,hash).disposition,'BOARD_LIMIT');
  failCode(()=>parseCommand(['preview-import-new','--workspace',f.workspace,'--input',input,'--input-sha256',hash,'--apply']),'OPTION_UNKNOWN');
});
