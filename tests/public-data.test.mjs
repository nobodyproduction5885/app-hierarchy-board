import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exampleBoard} from '../packages/core/sample.mjs';
import {previewRepositoryCrosswalk,verifyExistingRepositoryBinding} from '../packages/core/repository-crosswalk.mjs';
test('demo board has no repository inventory',()=>{
  const sample=exampleBoard();
  assert.ok(sample.nodes.some(node=>node.label==='demo-calendar'));
  assert.doesNotMatch(JSON.stringify(sample),/\b(?:app|dev|mcp)-|nobodyworld/i);
});
test('private bindings cannot run',async()=>{
  await assert.rejects(previewRepositoryCrosswalk({}),/disabled/);
  await assert.rejects(verifyExistingRepositoryBinding({},''),/disabled/);
});
