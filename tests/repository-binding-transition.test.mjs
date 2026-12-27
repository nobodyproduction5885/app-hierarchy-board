import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    CROSSWALK_PLAN_FORMAT, TAG_TARGET_SOURCE_PIN, previewRepositoryCrosswalk, sha256Text,
} from '../packages/core/repository-crosswalk.mjs';
import {
    BINDING_TRANSITION_PLAN_FORMAT, previewRepositoryBindingTransition,
} from '../packages/core/repository-binding-transition.mjs';
import { inspectRepositoryBindingProposal } from '../packages/core/repository-binding-review.mjs';
import { dispatch } from '../packages/service/workspace.mjs';

const root = new URL('./fixtures/repository-crosswalk/', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');
const [pilotBoardText, pilotPlanText, baselineSource, refreshedSource, missingSource, definitionsText] = await Promise.all([
    read('pilot-board.json'), read('pilot-plan.json'),
    read('tag-target/baseline-query.json'), read('tag-target/rename-reuse-query.json'),
    read('tag-target/baseline-unknown.json'), read('org-variables.v1.json'),
]);
const initial = (await previewRepositoryCrosswalk({
    boardText: pilotBoardText, planText: pilotPlanText,
    sourceText: baselineSource, definitionsText,
})).candidateBoard;
const clone = value => structuredClone(value);
const ref = id => ({ kind: 'nw.repository', namespace: 'github.com/repository', id });
const bound = () => clone(initial);
const selected = board => board.nodes.find(node => node.id === 'repo-card');
const binding = board => selected(board).data.nwRepositoryReference;
async function sourcePin(text) {
    const value = JSON.parse(text);
    return { ...TAG_TARGET_SOURCE_PIN, sha256: await sha256Text(text),
        workspaceId: value.workspaceId, workspaceRevision: value.workspaceRevision };
}
async function makePlan(board, action, { targetId = '1402281048', sourceText = refreshedSource } = {}) {
    const prior = binding(board).entity_ref;
    return {
        format: BINDING_TRANSITION_PLAN_FORMAT, action,
        board: { id: board.id, revision: board.revision, sha256: await sha256Text(JSON.stringify(board)) },
        nodeId: 'repo-card', previousRef: clone(prior),
        confirmation: action === 'unlink'
            ? `UNLINK repo-card ${prior.id}`
            : `REBIND repo-card ${prior.id} TO ${targetId}`,
        ...(action === 'rebind' ? { nextRef: ref(targetId), source: await sourcePin(sourceText) } : {}),
    };
}
async function preview(action, { board = bound(), targetId, sourceText = refreshedSource, changePlan } = {}) {
    const plan = await makePlan(board, action, { targetId, sourceText });
    changePlan?.(plan);
    return previewRepositoryBindingTransition({
        boardText: JSON.stringify(board), planText: JSON.stringify(plan),
        definitionsText, ...(action === 'rebind' ? { sourceText } : {}),
    });
}
const failWith = async (action, code, options) => assert.rejects(
    preview(action, options), error => error.code === code, code);

test('unlink preview removes exactly one local reference; old evidence and original board stay intact', async () => {
    const before = bound();
    const originalBytes = JSON.stringify(before);
    const result = await preview('unlink', { board: before });
    assert.equal(result.format, 'nobodyworld.hierarchy-board.repository-binding-transition-preview.v1');
    assert.equal(result.mode, 'preview-only');
    assert.equal(result.readOnly, true);
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.approvalGranted, false);
    assert.equal(result.status, 'ready');
    assert.equal(result.candidateAvailable, true);
    assert.deepEqual(result.previousRef, ref('1402281047'));
    assert.equal(result.nextRef, null);
    assert.equal(result.previousObservation.record.observedName, 'Nobodyworld/synthetic-repo');
    assert.equal(result.sourceStatus.lifecycle, 'unknown');
    assert.equal(result.proposedOperation.type, 'edit');
    assert.equal(result.proposedOperation.id, 'repo-card');
    assert.deepEqual(Object.keys(result.proposedOperation.changes), ['data']);
    assert.equal('nwRepositoryReference' in selected(result.candidateBoard).data, false);
    const expected = bound();
    delete selected(expected).data.nwRepositoryReference;
    assert.deepEqual(result.candidateBoard, expected);
    assert.equal(JSON.stringify(before), originalBytes);
    assert.equal(inspectRepositoryBindingProposal(before, result.proposedOperation).referenceOnly, false);
});

test('rebind requires an explicit new immutable ID from a newer pinned local source page', async () => {
    const before = bound();
    const result = await preview('rebind', { board: before });
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.previousRef, ref('1402281047'));
    assert.deepEqual(result.nextRef, ref('1402281048'));
    assert.equal(result.nextObservation.record.observedName, 'Nobodyworld/shared-display-name');
    assert.equal(result.nextObservation.workspaceRevision, 2);
    assert.equal(result.nextObservation.catalog.status, 'proposed');
    assert.equal(result.candidateBoard.nodes[2].label, 'Nobodyworld/synthetic-repo');
    assert.equal(selected(result.candidateBoard).label, 'My repository card');
    assert.equal(selected(result.candidateBoard).notes, 'Local note remains local');
    assert.deepEqual(selected(result.candidateBoard).tags, ['personal', 'NW-TAG-0002']);
    assert.deepEqual(result.candidateBoard.layout, before.layout);
    assert.deepEqual(selected(result.candidateBoard).data.localValue, selected(before).data.localValue);
    assert.equal(binding(result.candidateBoard).entity_ref.id, '1402281048');
    assert.equal(result.sourceStatus.upstreamProvenance, 'unverified');
    assert.equal(inspectRepositoryBindingProposal(before, result.proposedOperation).referenceOnly, false);
    assert.deepEqual(before, bound());
});

test('unresolved rebind returns no candidate or operation and never infers deletion', async () => {
    const result = await preview('rebind', { sourceText: missingSource });
    assert.equal(result.status, 'unresolved');
    assert.equal(result.reason, 'requested-id-not-in-bounded-source-page');
    assert.equal(result.candidateAvailable, false);
    assert.equal(result.candidateBoard, null);
    assert.equal(result.proposedOperation, null);
    assert.match(result.warnings.join(' '), /not evidence of GitHub deletion/);
});

test('generic proposals remain inert and may not approve unlink/rebind through the ordinary service', async () => {
    for (const action of ['unlink', 'rebind']) {
        const board = bound();
        const pilot = await preview(action, { board });
        const state = { version: 1, sequence: 0, boards: { [board.id]: {
            board, undo: [], redo: [], history: [], agentAccess: true,
        } }, proposals: [] };
        const proposed = dispatch(state, 'propose', {
            boardId: board.id, expectedRevision: board.revision,
            idempotencyKey: `synthetic-${action}`, operation: pilot.proposedOperation,
        }, 'human');
        assert.equal(proposed.result.status, 'pending');
        assert.deepEqual(proposed.workspace.boards[board.id].board, board);
        assert.equal(inspectRepositoryBindingProposal(board, proposed.result.operation).referenceOnly, false);
        assert.throws(() => dispatch(proposed.workspace, 'accept', { proposalId: proposed.result.id }, 'agent'),
            error => error.code === 'FORBIDDEN');
        assert.throws(() => dispatch(proposed.workspace, 'accept', {
            proposalId: proposed.result.id,
        }, 'human'), error => error.code === 'REFERENCE_TRANSITION_REQUIRED');
        assert.deepEqual(proposed.workspace.boards[board.id].board, board);
        assert.deepEqual(proposed.workspace.proposals[0].status, 'pending');
        const rejected = dispatch(proposed.workspace, 'reject', {
            proposalId: proposed.result.id,
        }, 'human');
        assert.equal(rejected.result.status, 'rejected');
        assert.deepEqual(rejected.workspace.boards[board.id].board, board);
        assert.deepEqual(state.boards[board.id].board, board);
    }
});

test('human rejection is inert; the preview never assumes service approval', async () => {
    const board = bound();
    const state = { version: 1, sequence: 0, boards: {
        [board.id]: { board, undo: [], redo: [], history: [], agentAccess: true },
    }, proposals: [] };
    const pilot = await preview('rebind', { board });
    const proposed = dispatch(state, 'propose', { boardId: board.id, expectedRevision: board.revision,
        idempotencyKey: 'reject-transition-synthetic', operation: pilot.proposedOperation }, 'human');
    const rejected = dispatch(proposed.workspace, 'reject', { proposalId: proposed.result.id }, 'human');
    assert.equal(rejected.result.status, 'rejected');
    assert.deepEqual(rejected.workspace.boards[board.id].board, board);
    assert.deepEqual(state.boards[board.id].board, board);
});

test('current local ID and confirmation are exact; labels never authorize retargets', async () => {
    await failWith('rebind', 'BINDING_TRANSITION_CURRENT_REFERENCE', {
        changePlan: plan => { plan.previousRef.id = '1402281048'; },
    });
    await failWith('unlink', 'BINDING_TRANSITION_CONFIRMATION', {
        changePlan: plan => { plan.confirmation = 'UNLINK repo-card 1402281048'; },
    });
    await failWith('rebind', 'BINDING_TRANSITION_CONFIRMATION', {
        changePlan: plan => { plan.confirmation = 'REBIND repo-card Nobodyworld/synthetic-repo'; },
    });
    await failWith('rebind', 'BINDING_TRANSITION_SAME_ID', {
        targetId: '1402281047',
    });
    await failWith('rebind', 'BINDING_TRANSITION_REFERENCE', {
        changePlan: plan => { plan.nextRef.id = 1402281048; },
    });
    await failWith('rebind', 'BINDING_TRANSITION_REFERENCE', {
        changePlan: plan => { plan.nextRef.namespace = 'unallocated.namespace'; },
    });
});

test('a changed board byte, revision, selected node or unsupported plan field fails closed', async () => {
    await failWith('unlink', 'BINDING_TRANSITION_BOARD_PIN', {
        changePlan: plan => { plan.board.sha256 = '0'.repeat(64); },
    });
    await failWith('unlink', 'BINDING_TRANSITION_BOARD_PIN', {
        changePlan: plan => { plan.board.revision++; },
    });
    await failWith('unlink', 'BINDING_TRANSITION_SELECTION', {
        changePlan: plan => { plan.nodeId = 'category'; },
    });
    await failWith('unlink', 'BINDING_TRANSITION_SELECTION', {
        changePlan: plan => { plan.nodeId = 'not-on-board'; },
    });
    await failWith('unlink', 'BINDING_TRANSITION_SHAPE', {
        changePlan: plan => { plan.ownerApproved = true; },
    });
    await failWith('rebind', 'BINDING_TRANSITION_SHAPE', {
        changePlan: plan => { plan.executionAuthorized = true; },
    });
    const unbound = bound();
    const intent = await makePlan(unbound, 'unlink');
    delete selected(unbound).data.nwRepositoryReference;
    intent.board.sha256 = await sha256Text(JSON.stringify(unbound));
    await assert.rejects(previewRepositoryBindingTransition({
        boardText: JSON.stringify(unbound), planText: JSON.stringify(intent), definitionsText,
    }), error => error.code === 'BINDING_TRANSITION_UNBOUND');
});

test('malformed existing binding, foreign source and stale source are refused', async () => {
    const bad = bound();
    binding(bad).lifecycle = 'active';
    await assert.rejects(preview('unlink', { board: bad }),
        error => error.code === 'CROSSWALK_EXISTING_BINDING');
    await failWith('rebind', 'BINDING_TRANSITION_SOURCE_WORKSPACE', {
        changePlan: plan => { plan.source.workspaceId = '87654321-1234-4234-8234-123456789abc'; },
    });
    await failWith('rebind', 'BINDING_TRANSITION_SOURCE_WORKSPACE', {
        changePlan: plan => { plan.source.repository = 'Nobodyworld/unreviewed'; },
    });
    const newer = bound();
    binding(newer).observation.workspaceRevision = 3;
    await assert.rejects(preview('rebind', { board: newer }),
        error => error.code === 'BINDING_TRANSITION_STALE_SOURCE');
    await failWith('rebind', 'CROSSWALK_SOURCE_PIN', {
        changePlan: plan => { plan.source.sha256 = '0'.repeat(64); },
    });
});

test('duplicate JSON keys, reserved keys, and oversized source inputs cannot create candidates', async () => {
    const board = bound();
    const p = await makePlan(board, 'unlink');
    await assert.rejects(previewRepositoryBindingTransition({
        boardText: JSON.stringify(board),
        planText: JSON.stringify(p).replace('"action":"unlink"', '"action":"unlink","action":"rebind"'),
        definitionsText,
    }), error => error.code === 'CROSSWALK_DUPLICATE_KEY');
    await assert.rejects(previewRepositoryBindingTransition({
        boardText: JSON.stringify(board), planText: JSON.stringify(p).replace(
            '"confirmation":', '"__proto__":{"unsafe":true},"confirmation":'),
        definitionsText,
    }), error => error.code === 'UNSAFE_KEY');
    const rebind = await makePlan(board, 'rebind');
    await assert.rejects(previewRepositoryBindingTransition({
        boardText: JSON.stringify(board), planText: JSON.stringify(rebind),
        sourceText: ' '.repeat(4 * 1024 * 1024 + 1), definitionsText,
    }), error => error.code === 'SIZE_LIMIT');
});

test('a local view already using the target ID is disclosed and never merged', async () => {
    const current = bound();
    const source = JSON.parse(refreshedSource);
    const plan = {
        format: CROSSWALK_PLAN_FORMAT,
        board: { id: current.id, revision: current.revision, sha256: await sha256Text(JSON.stringify(current)) },
        source: await sourcePin(refreshedSource),
        bindings: [{ nodeId: 'generic-card', entity_ref: ref('1402281048') }],
    };
    assert.equal(source.records.length, 2);
    const duplicate = (await previewRepositoryCrosswalk({
        boardText: JSON.stringify(current), planText: JSON.stringify(plan),
        sourceText: refreshedSource, definitionsText,
    })).candidateBoard;
    const result = await preview('rebind', { board: duplicate });
    assert.equal(result.candidateAvailable, true);
    assert.match(result.warnings.join(' '), /generic-card/);
    assert.deepEqual(result.candidateBoard.nodes[2], duplicate.nodes[2]);
    assert.equal(result.candidateBoard.nodes.length, duplicate.nodes.length);
    assert.equal(result.candidateBoard.nodes[0].id, 'category');
});

test('preview objects do not alias the original or subsequent preview results', async () => {
    const input = bound();
    const one = await preview('rebind', { board: input });
    one.candidateBoard.nodes[1].label = 'Mutated output only';
    one.proposedOperation.changes.data.nwRepositoryReference.entity_ref.id = '999999';
    const two = await preview('rebind', { board: input });
    assert.equal(selected(two.candidateBoard).label, 'My repository card');
    assert.equal(binding(two.candidateBoard).entity_ref.id, '1402281048');
    assert.equal(binding(input).entity_ref.id, '1402281047');
});
