import assert from 'node:assert/strict';
import { access, mkdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [resources, dataDir] = process.argv.slice(2);
assert.equal(await realpath(resolve(resources)), resolve(resources));
assert.equal(await realpath(join(resources, '..', 'hierarchy-node.exe')), await realpath(process.execPath));
await mkdir(dataDir, { recursive: false });
const mod = path => import(pathToFileURL(join(resources, path)).href);
const { startRuntime } = await mod('runtime/server.mjs');
const sdk = 'node_modules/@modelcontextprotocol/sdk/dist/esm/';
const { Client } = await mod(sdk + 'client/index.js');
const { StreamableHTTPClientTransport } = await mod(sdk + 'client/streamableHttp.js');
const { StdioClientTransport } = await mod(sdk + 'client/stdio.js');
let assertions = 0;
function eq(a,b) { assert.deepStrictEqual(a,b); assertions++; }
let rt;
let client;
async function rpc(method,payload,agent=false,token) {
  const response = await fetch(rt.endpoint + (agent?'/agent/rpc':'/ui/rpc'), {
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+(token??(agent?rt.agentToken:rt.uiToken))},body:JSON.stringify({method,payload})
  });
  return {http:response.status,...await response.json()};
}
const owner=async (method,payload) => {const r=await rpc(method,payload);eq(r.http,200);return r.result;};
async function connect(mode) {
  client = new Client({name:'hierarchy-board-private-payload-check',version:'1.0.0'},{capabilities:{}});
  await client.connect(mode==='http'
    ? new StreamableHTTPClientTransport(new URL(rt.endpoint+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+rt.agentToken}}})
    : new StdioClientTransport({command:process.execPath,args:[join(resources,'runtime/mcp.mjs'),'--connection',rt.connectionFile],stderr:'pipe'}));
  eq((await client.listTools()).tools.length,8);
}
async function tool(name,args) {
  const result=await client.callTool({name:'hierarchy.'+name,arguments:args});
  eq(result.isError,false);return result.structuredContent.result;
}
try {
  rt=await startRuntime({port:0,dataDir});
  eq(new URL(rt.endpoint).hostname,'127.0.0.1');
  const id='board-example', read=()=>owner('getBoard',{boardId:id});
  await connect('http');
  eq(await tool('list_boards',{}),[]);
  await owner('setAgentAccess',{boardId:id,enabled:true});
  eq((await tool('list_boards',{})).map(b=>b.id),[id]);
  const input={boardId:id,expectedRevision:0,idempotencyKey:'checked-once',operation:{type:'edit',id:'development',changes:{notes:'Disposable payload verification'}}};
  const p=await tool('propose_changes',input);
  eq(p.status,'pending');eq((await read()).board.revision,0);
  eq((await rpc('accept',{proposalId:p.id},true)).error.code,'FORBIDDEN');
  eq((await rpc('commit',input,true)).error.code,'FORBIDDEN');
  await owner('accept',{proposalId:p.id});
  eq((await tool('propose_changes',input)).id,p.id);eq((await read()).board.revision,1);
  await client.close();client=undefined;
  await connect('stdio');
  eq((await tool('get_proposal',{proposalId:p.id})).status,'committed');
  await client.close();client=undefined;
  const previous=await read(), old=rt.agentToken, descriptor=rt.connectionFile,endpoint=rt.endpoint;
  await rt.close();rt=undefined;
  await assert.rejects(access(descriptor),{code:'ENOENT'});assertions++;
  await assert.rejects(fetch(endpoint));assertions++;
  rt=await startRuntime({port:0,dataDir});
  eq((await rpc('listBoards',{},true,old)).http,401);
  eq(await read(),previous);
} finally { if (client) await client.close(); if (rt) await rt.close(); }
// Exercise the actual desktop child command, including stdin EOF shutdown and
// a new OS process opening the first process's persisted SQLite workspace.
const { spawn } = await import('node:child_process');
const { once } = await import('node:events');
const { createInterface } = await import('node:readline');
const { readFile } = await import('node:fs/promises');
const legacyAssertions = assertions;
assert.equal(legacyAssertions, 27);
const control = [];
async function session(operation) {
  const child = spawn(process.execPath, [join(resources, 'runtime/server.mjs'), '--desktop',
    '--port', '0', '--data-dir', dataDir, '--web-root', join(resources, 'dist')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await Promise.race([once(lines, 'line', { signal: AbortSignal.timeout(10000) }),
      exited.then(() => { throw new Error('Sidecar exited before readiness'); })]);
    const ready = JSON.parse(line);
    eq(ready.ready, true);
    eq(ready.mcpCommand.command, process.execPath);
    eq(new URL(ready.endpoint).hostname, '127.0.0.1');
    const call = async (method, payload, token = ready.uiToken) => {
      const response = await fetch(ready.endpoint + '/ui/rpc', { method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify({ method, payload }) });
      return { status: response.status, body: await response.json() };
    };
    const ownerCall = async (method, payload) => {
      const { status, body } = await call(method, payload);
      eq(status, 200);
      return body.result;
    };
    control.push(child.pid);
    await operation(ownerCall, call, ready);
  } finally {
    lines.close();
    child.stdin.end();
    eq(await exited, [0, null]);
  }
  await assert.rejects(access(join(dataDir, 'mcp-connection.json')), { code: 'ENOENT' });
  assertions++;
}
let saved, priorOwnerToken;
await session(async (ownerCall, call, ready) => {
  priorOwnerToken = ready.uiToken;
  const board = await ownerCall('createBoard', { name: 'Disposable restart board' });
  const edit = (revision, operation) => ownerCall('commit', { boardId: board.id, expectedRevision: revision, operation });
  await edit(0, { type: 'create', node: { id: 'fixture-item', parentId: null, kind: 'item', label: 'Original' } });
  eq((await edit(1, { type: 'edit', id: 'fixture-item', changes: { label: 'Changed' } })).board.nodes[0].label, 'Changed');
  eq((await ownerCall('undo', { boardId: board.id, expectedRevision: 2 })).board.nodes[0].label, 'Original');
  saved = await ownerCall('getBoard', { boardId: board.id });
  eq(saved.board.revision, 3);
});
eq((await readFile(join(dataDir, 'workspace.sqlite'))).subarray(0, 16).toString('ascii'), 'SQLite format 3\u0000');
await session(async (ownerCall, call) => {
  eq((await call('listBoards', {}, priorOwnerToken)).status, 401);
  eq(await ownerCall('getBoard', { boardId: saved.board.id }), saved);
});
eq(new Set(control).size, 2);
console.log(JSON.stringify({status:'PASS',assertions,existingAssertions:legacyAssertions,
  processAssertions:assertions-legacyAssertions,protocols:['http','stdio'],processStarts:control.length,cleanShutdowns:2,
  authenticatedRestart:true,gui:false,installedProgramLaunched:false}));
