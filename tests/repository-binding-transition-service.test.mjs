import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dispatch } from '../packages/service/workspace.mjs';
import { sha256Text, previewRepositoryCrosswalk, TAG_TARGET_SOURCE_PIN } from '../packages/core/repository-crosswalk.mjs';
import {
    BINDING_TRANSITION_PLAN_FORMAT,
} from '../packages/core/repository-binding-transition.mjs';
import {
    createSyntheticTransitionServiceState, dispatchSyntheticTransitionService,
    SYNTHETIC_TRANSITION_SERVICE_FORMAT, SAVED_TRANSITION_INTENT_FORMAT,
    TRANSITION_RECEIPT_FORMAT,
} from '../packages/service/repository-binding-transition-synthetic.mjs';

const read = name => readFile(new URL('./fixtures/repository-crosswalk/' + name, import.meta.url), 'utf8');
const [boardText, crosswalkPlan, baseline, renamed, missing, definitionsText] = await Promise.all([
    read('pilot-board.json'), read('pilot-plan.json'), read('tag-target/baseline-query.json'),
    read('tag-target/rename-reuse-query.json'), read('tag-target/baseline-unknown.json'),
    read('org-variables.v1.json'),
]);
const original = (await previewRepositoryCrosswalk({
    boardText, planText: crosswalkPlan, sourceText: baseline, definitionsText,
})).candidateBoard;
const copy = value => structuredClone(value);
const node = b => b.nodes.find(n => n.id === 'repo-card');
const reference = id => ({ kind: 'nw.repository', namespace: 'github.com/repository', id });
const initialState = () => createSyntheticTransitionServiceState({
    version: 1, sequence: 0,
    boards: { [original.id]: { board: copy(original),
        undo: [], redo: [], history: [], agentAccess: true } },
    proposals: [],
});
const sourcePin = async s => {
    const parsed = JSON.parse(s);
    return { ...TAG_TARGET_SOURCE_PIN, sha256: await sha256Text(s),
        workspaceId: parsed.workspaceId, workspaceRevision: parsed.workspaceRevision };
};
async function request(state, action = 'rebind', { sourceText = renamed, oldId = '1402281047',
    newId = '1402281048', change } = {}) {
    const board = state.workspace.boards[original.id].board;
    const plan = {
        format: BINDING_TRANSITION_PLAN_FORMAT, action,
        board: { id: board.id, revision: board.revision, sha256: await sha256Text(JSON.stringify(board)) },
        nodeId: 'repo-card', previousRef: reference(oldId),
        confirmation: action === 'unlink' ? `UNLINK repo-card ${oldId}` :
            `REBIND repo-card ${oldId} TO ${newId}`,
        ...(action === 'rebind' ? { nextRef: reference(newId),
            source: await sourcePin(sourceText) } : {}),
    };
    change?.(plan);
    return { boardId: board.id, expectedRevision: board.revision,
        idempotencyKey: `synthetic-${action}-1`,
        planText: JSON.stringify(plan),
        sourceText: action === 'rebind' ? sourceText : null,
        definitionsText,
    };
}
async function propose(state, action = 'rebind', options) {
    return dispatchSyntheticTransitionService(state, 'propose',
        await request(state, action, options), 'human');
}
const resolve = (state, proposalId, method = 'accept', role = 'human') =>
    dispatchSyntheticTransitionService(state, method, { proposalId }, role);
async function fingerprint(item) {
    return sha256Text(JSON.stringify({ intent: item.intent, evidence: item.evidence }));
}
function expectRejection(promise, code) {
    return assert.rejects(promise, error => error.code === code, code);
}

test('synthetic state is a versioned copy; no production method or routing is enabled', async () => {
    const state = initialState();
    assert.equal(state.format, SYNTHETIC_TRANSITION_SERVICE_FORMAT);
    assert.equal(state.proposals.length, 0);
    assert.deepEqual(node(state.workspace.boards[original.id].board), node(original));
    assert.throws(() => dispatch(state.workspace, 'proposeRepositoryBindingTransition', {}, 'human'),
        error => error.code === 'UNKNOWN_METHOD');
    await expectRejection(
        dispatchSyntheticTransitionService(state, 'commit', {}, 'human'),
        'SYNTHETIC_TRANSITION_METHOD');
    assert.equal(state.sequence, 0);
});

test('saved rebind intent survives JSON roundtrip and leaves board, history and ordinary proposals inert', async () => {
    const state = initialState();
    const before = JSON.stringify(state);
    const { state: saved, result } = await propose(state);
    assert.equal(result.status, 'pending');
    assert.equal(result.actor, 'human');
    assert.equal(result.intent.format, SAVED_TRANSITION_INTENT_FORMAT);
    assert.equal(result.intent.action, 'rebind');
    assert.equal(result.intent.board.revision, original.revision);
    assert.equal(result.intent.confirmation, 'REBIND repo-card 1402281047 TO 1402281048');
    assert.deepEqual(result.intent.previousRef, reference('1402281047'));
    assert.deepEqual(result.intent.nextRef, reference('1402281048'));
    assert.equal(result.intent.previousObservation.workspaceRevision, 1);
    assert.equal(result.intent.nextObservation.workspaceRevision, 2);
    assert.equal(result.intent.source.workspaceId, '12345678-1234-4234-8234-123456789abc');
    assert.equal(result.evidence.sourceText, renamed);
    assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(state), before);
    assert.deepEqual(saved.workspace, state.workspace);
    assert.equal(saved.proposals.length, 1);
    assert.equal(saved.workspace.proposals.length, 0);
    assert.equal(saved.receipts.length, 0);
    const rehydrated = JSON.parse(JSON.stringify(saved));
    const fetched = await dispatchSyntheticTransitionService(rehydrated, 'getProposal',
        { proposalId: result.id }, 'human');
    assert.deepEqual(fetched.result, result);
    const listed = await dispatchSyntheticTransitionService(rehydrated, 'listProposals', {}, 'human');
    assert.equal(listed.result.length, 1);
    assert.equal(Object.hasOwn(listed.result[0], 'evidence'), false);
});

test('unlink captures prior observation and commits only the selected local metadata; Undo restores it', async () => {
    const initial = initialState();
    const { state: pending, result: p } = await propose(initial, 'unlink');
    const inputCopy = JSON.stringify(pending);
    assert.equal(p.intent.nextRef, null);
    assert.equal(p.intent.nextObservation, null);
    assert.equal(p.evidence.sourceText, null);
    const accepted = await resolve(JSON.parse(JSON.stringify(pending)), p.id);
    const changed = accepted.state.workspace.boards[original.id].board;
    assert.equal(changed.revision, original.revision + 1);
    assert.equal(Object.hasOwn(node(changed).data, 'nwRepositoryReference'), false);
    assert.deepEqual(node(changed).data.localValue, node(original).data.localValue);
    assert.deepEqual(changed.layout, original.layout);
    assert.deepEqual(changed.nodes.map(x => x.label), original.nodes.map(x => x.label));
    assert.equal(accepted.result.receipt.format, TRANSITION_RECEIPT_FORMAT);
    assert.equal(accepted.result.receipt.action, 'unlink');
    assert.equal(accepted.result.receipt.nextRef, null);
    assert.equal(accepted.result.receipt.nextObservationSha256, null);
    assert.equal(accepted.state.workspace.boards[original.id].history.length, 1);
    assert.equal(JSON.stringify(pending), inputCopy);
    const undone = dispatch(accepted.state.workspace, 'undo', {
        boardId: original.id, expectedRevision: original.revision + 1,
    }, 'human');
    const restored = copy(undone.workspace.boards[original.id].board);
    restored.revision = original.revision;
    assert.deepEqual(restored, original);
});

test('rebind uses exact source bytes and commits only the selected reference; receipt is bounded and inert', async () => {
    const input = initialState();
    const { state: pending, result: p } = await propose(input);
    const accepted = await resolve(pending, p.id);
    assert.equal(accepted.state.workspace.boards[original.id].board.revision, original.revision + 1);
    const changed = accepted.state.workspace.boards[original.id].board;
    assert.equal(node(changed).data.nwRepositoryReference.entity_ref.id, '1402281048');
    assert.equal(node(changed).data.nwRepositoryReference.observation.record.observedName,
        'Nobodyworld/shared-display-name');
    assert.equal(node(changed).label, node(original).label);
    assert.deepEqual(changed.layout, original.layout);
    assert.deepEqual(node(changed).data.localValue, node(original).data.localValue);
    assert.equal(accepted.state.proposals[0].status, 'committed');
    assert.equal(accepted.result.receipt.previousRef.id, '1402281047');
    assert.equal(accepted.result.receipt.nextRef.id, '1402281048');
    assert.match(accepted.result.receipt.priorObservationSha256, /^[a-f0-9]{64}$/);
    assert.match(accepted.result.receipt.nextObservationSha256, /^[a-f0-9]{64}$/);
    assert.equal(accepted.result.receipt.committedRevision, original.revision + 1);
    assert.equal(Object.hasOwn(accepted.result.receipt, 'sourceText'), false);
    assert.equal(JSON.stringify(accepted.result.receipt).includes('Synthetic'), false);
    const redo = dispatch(dispatch(accepted.state.workspace, 'undo', {
        boardId: original.id, expectedRevision: original.revision + 1,
    }, 'human').workspace, 'redo', { boardId: original.id,
        expectedRevision: original.revision + 2 }, 'human');
    assert.equal(node(redo.workspace.boards[original.id].board).data.nwRepositoryReference.entity_ref.id,
        '1402281048');
});

test('agents, role spoofing, unauthorized proposals and direct transition methods fail closed', async () => {
    const state = initialState();
    const payload = await request(state);
    await expectRejection(dispatchSyntheticTransitionService(state, 'propose', payload, 'agent'),
        'SYNTHETIC_TRANSITION_FORBIDDEN');
    await expectRejection(dispatchSyntheticTransitionService(state, 'propose',
        { ...payload, role: 'human' }, 'human'), 'SYNTHETIC_TRANSITION_SHAPE');
    await expectRejection(dispatchSyntheticTransitionService(state, 'propose',
        { ...payload, approved: true }, 'human'), 'SYNTHETIC_TRANSITION_SHAPE');
    await expectRejection(dispatchSyntheticTransitionService(state, 'propose', payload),
        'SYNTHETIC_TRANSITION_FORBIDDEN');
    const { state: pending, result: p } = await propose(state);
    await expectRejection(resolve(pending, p.id, 'accept', 'agent'), 'SYNTHETIC_TRANSITION_FORBIDDEN');
    await expectRejection(resolve(pending, p.id, 'reject', 'agent'), 'SYNTHETIC_TRANSITION_FORBIDDEN');
    const malicious = copy(pending);
    malicious.proposals[0].actor = 'agent';
    await expectRejection(resolve(malicious, p.id), 'SYNTHETIC_TRANSITION_SAVED_INTENT');
    assert.deepEqual(state.workspace.boards[original.id].board, original);
});

test('intervening board commit makes a saved transition stale without mutating source state', async () => {
    const { state: pending, result: p } = await propose(initialState());
    const changed = copy(pending);
    changed.workspace = dispatch(changed.workspace, 'commit', {
        boardId: original.id, expectedRevision: original.revision,
        operation: { type: 'renameBoard', name: 'New local label' },
    }, 'human').workspace;
    const unchanged = JSON.stringify(changed);
    await expectRejection(resolve(changed, p.id), 'SYNTHETIC_TRANSITION_STALE');
    assert.equal(JSON.stringify(changed), unchanged);
    assert.equal(changed.proposals[0].status, 'pending');
});

test('same revision but a changed saved board reference fails exact board/source revalidation', async () => {
    const { state: pending, result: p } = await propose(initialState());
    const changed = copy(pending);
    changed.workspace.boards[original.id].board.nodes.find(x => x.id === 'repo-card')
        .data.nwRepositoryReference.entity_ref.id = '1402281049';
    await expectRejection(resolve(changed, p.id), 'BINDING_TRANSITION_BOARD_PIN');
    assert.equal(pending.proposals[0].status, 'pending');
});

test('saved intent, operation, captured source and fingerprint tampering are detected before commit', async () => {
    const { state: pending, result: p } = await propose(initialState());
    const changes = [
        x => { x.intent.previousRef.id = '1402281049'; },
        x => { x.intent.nextRef.id = '1402281049'; },
        x => { x.intent.confirmation = 'REBIND other 1402281047 TO 1402281048'; },
        x => { x.intent.operation.id = 'generic-card'; },
        x => { x.intent.operation.changes.label = 'Data injection'; },
        x => { x.intent.previousObservation.record.observedName = 'Forged prior'; },
        x => { x.intent.nextObservation.record.observedName = 'Forged next'; },
        x => { x.intent.candidateBoardSha256 = '0'.repeat(64); },
        x => { x.evidence.sourceText = baseline; },
        x => { x.evidence.planText = 'not JSON'; },
        x => { x.evidence.definitionsText = '{}'; },
        x => { x.fingerprint = '0'.repeat(64); },
    ];
    for (const mutate of changes) {
        const changed = copy(pending);
        mutate(changed.proposals[0]);
        const unchanged = JSON.stringify(changed);
        await expectRejection(resolve(changed, p.id), 'SYNTHETIC_TRANSITION_SAVED_INTENT');
        assert.equal(JSON.stringify(changed), unchanged);
    }
});

test('rehashed forged operation still fails against independently recomputed validated candidate', async () => {
    const { state: pending, result: p } = await propose(initialState());
    for (const mutate of [
        item => { item.intent.operation.changes.label = 'Forged local title'; },
        item => { item.intent.previousRef.id = '1402281049'; },
        item => { item.intent.nextRef.id = '1402281049'; },
        item => { item.intent.nextObservation.record.observedName = 'Wrong observation'; },
    ]) {
        const changed = copy(pending);
        mutate(changed.proposals[0]);
        changed.proposals[0].fingerprint = await fingerprint(changed.proposals[0]);
        await expectRejection(resolve(changed, p.id), 'SYNTHETIC_TRANSITION_SAVED_INTENT');
        assert.deepEqual(changed.workspace.boards[original.id].board, original);
    }
});

test('forged source page even after recomputing saved fingerprint is refused by source pin', async () => {
    const { state: pending, result: p } = await propose(initialState());
    const changed = copy(pending);
    changed.proposals[0].evidence.sourceText = missing;
    changed.proposals[0].fingerprint = await fingerprint(changed.proposals[0]);
    await assert.rejects(resolve(changed, p.id),
        error => error.code === 'CROSSWALK_SOURCE_PIN', 'source byte digest must match saved source pin');
    assert.deepEqual(changed.workspace.boards[original.id].board, original);
});

test('unresolved target and invalid existing references cannot create saved intent', async () => {
    const state = initialState();
    await expectRejection(propose(state, 'rebind', { sourceText: missing }),
        'SYNTHETIC_TRANSITION_UNRESOLVED');
    const invalid = copy(state);
    node(invalid.workspace.boards[original.id].board).data.nwRepositoryReference.lifecycle = 'active';
    await assert.rejects(propose(invalid), error => error.code === 'CROSSWALK_EXISTING_BINDING');
    assert.equal(state.proposals.length, 0);
});

test('idempotency returns one original intent; replay after approval or rejection is rejected', async () => {
    const state = initialState();
    const args = await request(state);
    const first = await dispatchSyntheticTransitionService(state, 'propose', args, 'human');
    const retry = await dispatchSyntheticTransitionService(first.state, 'propose', args, 'human');
    assert.equal(retry.mutated, false);
    assert.deepEqual(retry.result, first.result);
    assert.equal(retry.state.sequence, first.state.sequence);
    await expectRejection(dispatchSyntheticTransitionService(first.state, 'propose',
        { ...args, planText: '{}' }, 'human'), 'SYNTHETIC_TRANSITION_IDEMPOTENCY');
    const accepted = await resolve(first.state, first.result.id);
    await expectRejection(resolve(accepted.state, first.result.id), 'SYNTHETIC_TRANSITION_CLOSED');
    const second = await propose(initialState(), 'unlink');
    const rejected = await resolve(second.state, second.result.id, 'reject');
    assert.equal(rejected.state.proposals[0].status, 'rejected');
    assert.deepEqual(rejected.state.workspace, second.state.workspace);
    await expectRejection(resolve(rejected.state, second.result.id), 'SYNTHETIC_TRANSITION_CLOSED');
});

test('unknown-format, missing saved input and duplicated proposal IDs cannot be approved', async () => {
    const { state: pending, result: p } = await propose(initialState());
    const corrupt = copy(pending);
    corrupt.format = 'nobodyworld.hierarchy-board.synthetic-transition-service.v2';
    await expectRejection(resolve(corrupt, p.id), 'SYNTHETIC_TRANSITION_STATE');
    const repeated = copy(pending);
    repeated.proposals.push(copy(repeated.proposals[0]));
    await expectRejection(resolve(repeated, p.id), 'SYNTHETIC_TRANSITION_NOT_FOUND');
    const unsupported = copy(pending);
    unsupported.proposals[0].intent.format = 'nobodyworld.hierarchy-board.repository-binding-saved-intent.v2';
    unsupported.proposals[0].fingerprint = await fingerprint(unsupported.proposals[0]);
    await expectRejection(resolve(unsupported, p.id), 'SYNTHETIC_TRANSITION_SAVED_INTENT');
    await expectRejection(resolve(pending, 'not-a-proposal'), 'SYNTHETIC_TRANSITION_NOT_FOUND');
});

test('unsupported saved approval flags and invalid pending-state fields are rejected', async () => {
    const { state: pending, result: p } = await propose(initialState());
    const forged = copy(pending);
    forged.proposals[0].approved = true;
    await expectRejection(resolve(forged, p.id), 'SYNTHETIC_TRANSITION_SHAPE');
    const invalid = copy(pending);
    invalid.proposals[0].status = 'globally-approved';
    await expectRejection(resolve(invalid, p.id), 'SYNTHETIC_TRANSITION_STATE');
    assert.deepEqual(pending.workspace.boards[original.id].board, original);
});

test('resolved proposal history is pruned without removing pending intents', async () => {
    const { state: first, result: proposal } = await propose(initialState(), 'unlink');
    const rejected = await resolve(first, proposal.id, 'reject');
    const historical = copy(rejected.state);
    for (let n = 1; n < 96; n++) {
        historical.proposals.push({ ...copy(rejected.result),
            id: `resolved-${n}`, idempotencyKey: `resolved-${n}` });
    }
    const input = await request(historical, 'unlink');
    input.idempotencyKey = 'new-pending-unique';
    const next = await dispatchSyntheticTransitionService(historical, 'propose', input, 'human');
    assert.equal(next.state.proposals.length, 96);
    assert.equal(next.state.proposals.some(item => item.id === proposal.id), false);
    assert.equal(next.state.proposals.at(-1).status, 'pending');
    assert.deepEqual(historical.workspace, rejected.state.workspace);
});

test('accepted transition receipts retain the latest 80 records without raw source payloads', async () => {
    const { state: first, result: p } = await propose(initialState(), 'rebind');
    const accepted = await resolve(first, p.id);
    const { state: pending, result: next } = await propose(initialState(), 'unlink');
    const withHistory = copy(pending);
    withHistory.receipts = Array.from({ length: 80 }, (_, n) => ({
        ...copy(accepted.result.receipt), proposalId: `historical-${n}`,
    }));
    const finished = await resolve(withHistory, next.id);
    assert.equal(finished.state.receipts.length, 80);
    assert.equal(finished.state.receipts[0].proposalId, 'historical-1');
    assert.equal(finished.state.receipts.at(-1).proposalId, next.id);
    assert.equal(JSON.stringify(finished.state.receipts).includes(renamed), false);
});

test('synthetic saved-intent approvals reuse production protection; generic dispatch refuses unlink', async () => {
    const initial = initialState();
    const old = initial.workspace;
    assert.throws(() => dispatch(old, 'acceptRepositoryBindingTransition', {
        boardId: original.id, expectedRevision: original.revision,
    }, 'human'), error => error.code === 'UNKNOWN_METHOD');
    const unbind = { type: 'edit', id: 'repo-card', changes: { data: { localOnly: true } } };
    assert.throws(() => dispatch(old, 'commit', {
        boardId: original.id, expectedRevision: original.revision, operation: unbind,
    }, 'human'), error => error.code === 'REFERENCE_TRANSITION_REQUIRED');
    const { state: pending, result: saved } = await propose(initial, 'unlink');
    const verified = await resolve(pending, saved.id, 'accept');
    assert.equal(Object.hasOwn(node(verified.state.workspace.boards[original.id].board).data,
        'nwRepositoryReference'), false);
    assert.equal(verified.state.workspace.bindingTransitionReceipts.length, 1);
    assert.deepEqual(old.boards[original.id].board, original);
});
