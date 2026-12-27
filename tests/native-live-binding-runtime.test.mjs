/** Real service/loopback/SQLite negative qualification for the native GUI fixture.
 * Uses a new disposable data directory; no installed app, Tauri or owner token.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRuntime } from '../runtime/server.mjs';
import { previewRepositoryCrosswalk } from '../packages/core/repository-crosswalk.mjs';
import { firstBindingFixtureOperation } from './native-live-binding-fixture.mjs';

const read = file => readFile(new URL('./fixtures/repository-crosswalk/' + file, import.meta.url), 'utf8');

async function call(runtime, method, payload = {}) {
  const response = await fetch(runtime.endpoint + '/ui/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + runtime.uiToken },
    body: JSON.stringify({ method, payload }),
  });
  return { status: response.status, body: await response.json() };
}

test('real owner loopback and SQLite distinguish forbidden bound import from direct first-binding review', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hierarchy64-owner-fixture-'));
  let runtime, succeeded = false;
  try {
    const [boardText, planText, sourceText, definitionsText] = await Promise.all([
      read('pilot-board.json'), read('pilot-plan.json'),
      read('tag-target/baseline-query.json'), read('org-variables.v1.json'),
    ]);
    const candidate = (await previewRepositoryCrosswalk({
      boardText, planText, sourceText, definitionsText,
    })).candidateBoard;
    assert.ok(candidate);
    runtime = await startRuntime({ port: 0, dataDir });
    const original = await call(runtime, 'listBoards');
    assert.equal(original.status, 200);

    const forbidden = await call(runtime, 'importNew', {
      board: candidate, name: 'Denied bound import',
    });
    assert.equal(forbidden.status, 400, 'direct import must be rejected');
    assert.equal(forbidden.body?.error?.code, 'REFERENCE_TRANSITION_REQUIRED',
      'reference boundary must refuse an unreviewed bound import');
    assert.deepEqual((await call(runtime, 'listBoards')).body, original.body,
      'denied import must leave workspace board inventory unchanged');

    const imported = await call(runtime, 'importNew', {
      board: JSON.parse(boardText), name: 'Unbound fixture',
    });
    assert.equal(imported.status, 200, JSON.stringify(imported.body.error));
    const initial = imported.body.result.board;
    assert.ok(initial?.id);
    const operation = firstBindingFixtureOperation(initial, candidate);
    const request = { boardId: initial.id, expectedRevision: initial.revision, operation };

    const direct = await call(runtime, 'commit', request);
    assert.equal(direct.status, 400, 'direct first-binding write must be rejected');
    assert.equal(direct.body?.error?.code, 'REVIEW_REQUIRED',
      'a source-valid first binding requires explicit saved owner review');
    assert.equal((await call(runtime, 'getBoard', { boardId: initial.id })).body.result.board.revision,
      initial.revision, 'denied direct commit may not advance revision');

    const proposal = await call(runtime, 'propose', {
      ...request, idempotencyKey: 'runtime-fixture-initial-binding',
    });
    assert.equal(proposal.status, 200, JSON.stringify(proposal.body.error));
    assert.equal(proposal.body.result.status, 'pending');
    const proposalId = proposal.body.result.id;
    assert.equal((await call(runtime, 'getBoard', { boardId: initial.id })).body.result.board.revision,
      initial.revision, 'unapproved proposal may not advance revision');

    const accepted = await call(runtime, 'accept', { proposalId });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body.error));
    assert.equal(accepted.body.result.board.revision, initial.revision + 1);
    assert.equal(accepted.body.result.board.nodes.find(n => n.id === 'repo-card')
      .data.nwRepositoryReference.entity_ref.id, '1402281047');
    succeeded = true;
  } finally {
    if (runtime) await runtime.close();
    if (succeeded) await rm(dataDir, { recursive: true, force: true });
    else console.error('FAILED_DISPOSABLE_LOOPBACK_EVIDENCE=' + dataDir);
  }
});
