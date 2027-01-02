import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { connect } from '../src/client.mjs';
import { BoardError } from '../packages/core/model.mjs';

const read = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const names = ['runtime_info', 'runtime_request', 'save_document'];
const ownerMethods = [
  'listBoards', 'getBoard', 'getSubtree', 'search', 'createBoard', 'importNew',
  'duplicateBoard', 'setAgentAccess', 'setReviewPolicy', 'commit', 'undo', 'redo',
  'propose', 'proposeBindingTransition', 'listProposals', 'getProposal',
  'accept', 'acceptBindingTransition', 'reject', 'export', 'backup',
];

test('native owner commands are explicitly enrolled and granted only to local main window', async () => {
  const build = await read('src-tauri/build.rs');
  const rust = await read('src-tauri/src/lib.rs');
  const capability = JSON.parse(await read('src-tauri/capabilities/default.json'));
  const config = JSON.parse(await read('src-tauri/tauri.conf.json'));

  const appManifest = build.match(/AppManifest::new\(\)\.commands\(&\[([\s\S]*?)\]\)/);
  assert.ok(appManifest, 'Tauri build must generate explicit application command permissions');
  const enrolled = [...appManifest[1].matchAll(/"([a-z_]+)"/g)].map(match => match[1]);
  assert.deepEqual(enrolled, names, 'native enrollment must match the exact trusted command inventory');

  const handler = rust.match(/tauri::generate_handler!\[([^\]]+)\]/);
  assert.ok(handler, 'Tauri invoke handler must be identified');
  const registered = handler[1].split(',').map(name => name.trim()).filter(Boolean);
  assert.deepEqual(registered, names, 'no implicit or unregistered owner-bridge command');

  assert.equal(capability.identifier, 'main-capability');
  assert.deepEqual(capability.windows, ['main']);
  assert.equal(Object.hasOwn(capability, 'remote'), false, 'do not allow remote origins');
  assert.equal(Object.hasOwn(capability, 'webviews'), false, 'window list is the single current scope');
  assert.deepEqual(capability.permissions,
    ['core:default', 'allow-runtime-info', 'allow-runtime-request', 'allow-save-document']);
  assert.deepEqual(config.app.security.capabilities, ['main-capability']);
  assert.deepEqual(config.app.windows.map(window => window.label), ['main']);
});

test('native owner bridge still applies the existing method, request and credential boundaries', async () => {
  const rust = await read('src-tauri/src/lib.rs');
  const match = rust.match(/const METHODS: &\[&str\] = &\[([\s\S]*?)\];/);
  assert.ok(match, 'explicit and bounded service method allowlist');
  const allowed = [...match[1].matchAll(/"([a-zA-Z]+)"/g)].map(item => item[1]);
  assert.deepEqual(allowed, ownerMethods, 'native methods must match reviewed owner service contract');
  assert.equal(new Set(allowed).size, allowed.length, 'no duplicate allowed methods');
  // The React owner contract must never silently grow a method unsupported
  // by the fixed native bridge. The two backend-only read methods remain
  // explicitly enumerated above; this is not an automatic runtime grant.
  const contract = await read('react/client.ts');
  const frontend = [...contract.matchAll(/\bcall\(method:\s*((?:'[^']+'\s*\|\s*)*'[^']+')/g)]
    .flatMap(match => [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]));
  assert.ok(frontend.length >= 15, 'owner contract extraction unexpectedly shrank');
  for (const method of new Set(frontend))
    assert.ok(allowed.includes(method), 'frontend owner RPC absent from native allowlist: ' + method);
  for (const method of ['runtimeInfo', 'saveDocument', 'setAgentRole', 'execute', 'fetchUrl', 'restore'])
    assert.ok(!allowed.includes(method), method + ' must not be routed by the native owner bridge');
  assert.match(rust, /if !METHODS\.contains\(&method\.as_str\(\)\)/, 'unsupported method refusal');
  assert.match(rust, /if payload\.to_string\(\)\.len\(\) > 5 \* 1024 \* 1024/, 'request size guard');
  assert.match(rust, /\.bearer_auth\(&state\.owner_token\)/, 'Rust-held owner credential');
  assert.match(rust, /\.redirect\(reqwest::redirect::Policy::none\(\)\)\s*\.no_proxy\(\)/,
    'no proxy or cross-target redirects');
  assert.match(rust, /\.blocking_save_file\(\)/, 'native Save dialog owns output path');
});

test('desktop client sends scoped policy and binding transitions only through the existing owner bridge', async () => {
  const previous = globalThis.window;
  const received = [];
  globalThis.window = { __TAURI__: { core: { invoke: async (command, args) => {
    if (command === 'runtime_info') return { mode: 'desktop' };
    assert.equal(command, 'runtime_request');
    received.push(args);
    if (args.method === 'commit')
      return { error: { code: 'REVIEW_REQUIRED', message: 'Human review required' } };
    return { result: { method: args.method } };
  } } } };
  try {
    const owner = await connect();
    assert.equal(owner.mode, 'desktop');
    const requests = [
      ['setReviewPolicy', { boardId: 'board-example', expectedRevision: 2,
        expectedPolicyRevision: 1, scopeNodeId: 'development', mode: 'review' }],
      ['proposeBindingTransition', { boardId: 'board-example', expectedRevision: 2,
        idempotencyKey: 'native-transition', planText: '{}', sourceText: null, definitionsText: '{}' }],
      ['acceptBindingTransition', { proposalId: 'saved-transition-id' }],
    ];
    for (const [method, payload] of requests) {
      assert.deepEqual(await owner.call(method, payload), { method });
    }
    assert.deepEqual(received, requests.map(([method, payload]) => ({ method, payload })));
    await assert.rejects(owner.call('commit', { boardId: 'board-example' }),
      error => error instanceof BoardError && error.code === 'REVIEW_REQUIRED');
    assert.equal(received.at(-1).method, 'commit');
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
