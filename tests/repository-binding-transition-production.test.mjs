import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createService, dispatch } from '../packages/service/workspace.mjs';
import { previewRepositoryCrosswalk, sha256Text, TAG_TARGET_SOURCE_PIN,
    REFERENCE_METADATA_KEY } from '../packages/core/repository-crosswalk.mjs';
import { BINDING_TRANSITION_PLAN_FORMAT } from '../packages/core/repository-binding-transition.mjs';
import { fingerprintRepositoryTransitionIntent } from '../packages/core/repository-binding-saved-intent.mjs';

const read = name => readFile(new URL('./fixtures/repository-crosswalk/' + name, import.meta.url), 'utf8');
const [sourceBoard, planText, baseline, refresh, missing, definitionsText] = await Promise.all([
    read('pilot-board.json'), read('pilot-plan.json'), read('tag-target/baseline-query.json'),
    read('tag-target/rename-reuse-query.json'), read('tag-target/baseline-unknown.json'),
    read('org-variables.v1.json'),
]);
const board = (await previewRepositoryCrosswalk({
    boardText: sourceBoard, planText, sourceText: baseline, definitionsText,
})).candidateBoard;
const clone = x => structuredClone(x);
const ref = id => ({ kind: 'nw.repository', namespace: 'github.com/repository', id });
const node = b => b.nodes.find(x => x.id === 'repo-card');
function workspace() {
    return { version: 1, sequence: 0, boards: {
        [board.id]: { board: clone(board), undo: [], redo: [], history: [], agentAccess: true },
    }, proposals: [] };
}
class MemoryStore {
    constructor(value = workspace()) { this.value = clone(value); this.calls = 0; this.beforeWrite = null; }
    transact(fn) {
        this.calls++;
        if (this.beforeWrite) { const hook = this.beforeWrite; this.beforeWrite = null; hook(this.value); }
        const outcome = fn(this.value);
        if (outcome.mutated) this.value = outcome.workspace;
        return clone(outcome.result);
    }
}
async function payload(original = board, action = 'rebind', sourceText = refresh) {
    const current = node(original).data[REFERENCE_METADATA_KEY].entity_ref.id;
    const target = '1402281048';
    const source = JSON.parse(sourceText);
    const plan = {
        format: BINDING_TRANSITION_PLAN_FORMAT, action,
        board: { id: original.id, revision: original.revision, sha256: await sha256Text(JSON.stringify(original)) },
        nodeId: 'repo-card', previousRef: ref(current),
        confirmation: action === 'unlink' ? `UNLINK repo-card ${current}` :
            `REBIND repo-card ${current} TO ${target}`,
        ...(action === 'rebind' ? { nextRef: ref(target), source: {
            ...TAG_TARGET_SOURCE_PIN, sha256: await sha256Text(sourceText),
            workspaceId: source.workspaceId, workspaceRevision: source.workspaceRevision,
        } } : {}),
    };
    return {
        boardId: original.id, expectedRevision: original.revision,
        idempotencyKey: 'transition-' + action,
        planText: JSON.stringify(plan),
        sourceText: action === 'unlink' ? null : sourceText,
        definitionsText,
    };
}
const expectCode = (promise, code) => assert.rejects(promise, e => e.code === code, code);

test('proposing a transition persists exact intent but not a board mutation or owner approval', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const before = JSON.stringify(store.value);
    const pending = await owner.call('proposeBindingTransition', await payload());
    assert.equal(pending.status, 'pending');
    assert.equal(pending.actor, 'human');
    assert.equal(pending.bindingTransition.format,
        'nobodyworld.hierarchy-board.repository-binding-verified-proposal.v1');
    assert.equal(pending.bindingTransition.intent.action, 'rebind');
    assert.equal(pending.bindingTransition.intent.previousRef.id, '1402281047');
    assert.equal(pending.bindingTransition.intent.nextRef.id, '1402281048');
    assert.equal(pending.bindingTransition.evidence.sourceText, refresh);
    assert.equal(pending.bindingTransition.intent.previousObservation.workspaceRevision, 1);
    assert.equal(pending.bindingTransition.intent.nextObservation.workspaceRevision, 2);
    assert.deepEqual(store.value.boards[board.id].board, board);
    assert.notEqual(JSON.stringify(store.value), before);
    const fetched = await owner.call('getProposal', { proposalId: pending.id });
    assert.deepEqual(fetched, pending);
    const summaries = await owner.call('listProposals', { boardId: board.id });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].operation, undefined);
    assert.equal(summaries[0].bindingTransition, undefined);
});

test('rebind approval uses distinct owner method and records bounded metadata-only receipt', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const proposal = await owner.call('proposeBindingTransition', await payload());
    await expectCode(owner.call('accept', { proposalId: proposal.id }), 'TRANSITION_REVIEW_REQUIRED');
    const approved = await owner.call('acceptBindingTransition', { proposalId: proposal.id });
    assert.equal(approved.board.revision, board.revision + 1);
    assert.equal(node(approved.board).data[REFERENCE_METADATA_KEY].entity_ref.id, '1402281048');
    assert.deepEqual(approved.board.layout, board.layout);
    assert.equal(node(approved.board).label, node(board).label);
    assert.deepEqual(node(approved.board).tags, node(board).tags);
    assert.equal(store.value.bindingTransitionReceipts.length, 1);
    const receipt = store.value.bindingTransitionReceipts[0];
    assert.equal(receipt.action, 'rebind');
    assert.equal(receipt.proposalId, proposal.id);
    assert.equal(receipt.previousRef.id, '1402281047');
    assert.equal(receipt.nextRef.id, '1402281048');
    assert.match(receipt.priorObservationSha256, /^[a-f0-9]{64}$/);
    assert.match(receipt.nextObservationSha256, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(receipt).includes('sourceText'), false);
    assert.equal(store.value.proposals[0].status, 'committed');
    assert.equal(Object.hasOwn(store.value.proposals[0].bindingTransition, 'evidence'), false);
    const undo = await owner.call('undo', { boardId: board.id, expectedRevision: board.revision + 1 });
    assert.equal(node(undo.board).data[REFERENCE_METADATA_KEY].entity_ref.id, '1402281047');
    const redo = await owner.call('redo', { boardId: board.id, expectedRevision: board.revision + 2 });
    assert.equal(node(redo.board).data[REFERENCE_METADATA_KEY].entity_ref.id, '1402281048');
});

test('unlink requires separate saved proposal and preserves the local item after approval', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const pending = await owner.call('proposeBindingTransition', await payload(board, 'unlink'));
    assert.equal(pending.bindingTransition.intent.nextRef, null);
    assert.equal(Object.hasOwn(node(store.value.boards[board.id].board).data, REFERENCE_METADATA_KEY), true);
    await owner.call('acceptBindingTransition', { proposalId: pending.id });
    const after = store.value.boards[board.id].board;
    assert.equal(Object.hasOwn(node(after).data, REFERENCE_METADATA_KEY), false);
    assert.equal(node(after).id, 'repo-card');
    assert.deepEqual(node(after).data.localValue, node(board).data.localValue);
    assert.equal(store.value.bindingTransitionReceipts[0].nextRef, null);
    assert.equal(store.value.bindingTransitionReceipts[0].nextObservationSha256, null);
    const undone = await owner.call('undo', { boardId: board.id, expectedRevision: after.revision });
    assert.deepEqual(node(undone.board).data, node(board).data);
});

test('agent cannot propose, accept or retrieve private captured transition source', async () => {
    const store = new MemoryStore();
    const agent = createService(store, 'agent');
    const owner = createService(store, 'human');
    await expectCode(agent.call('proposeBindingTransition', await payload()), 'FORBIDDEN');
    const p = await owner.call('proposeBindingTransition', await payload());
    await expectCode(agent.call('acceptBindingTransition', { proposalId: p.id }), 'FORBIDDEN');
    await expectCode(agent.call('accept', { proposalId: p.id }), 'FORBIDDEN');
    const visible = await agent.call('getProposal', { proposalId: p.id });
    assert.equal(visible.bindingTransition, undefined);
    assert.equal(visible.operation, undefined);
    const listed = await agent.call('listProposals', { boardId: board.id });
    assert.equal(listed[0].bindingTransition, undefined);
});

test('generic owner edit, import, delete and generic accept cannot bypass saved unlink/rebind', async () => {
    for (const operation of [
        { type: 'edit', id: 'repo-card', changes: { data: { localValue: node(board).data.localValue } } },
        { type: 'edit', id: 'repo-card', changes: { data: { ...node(board).data,
            [REFERENCE_METADATA_KEY]: { ...node(board).data[REFERENCE_METADATA_KEY],
                entity_ref: ref('1402281048') } } } },
        { type: 'delete', ids: ['repo-card'] },
        { type: 'import', mode: 'replace', board: { ...board, nodes: board.nodes.filter(n => n.id !== 'repo-card'),
            layout: Object.fromEntries(Object.entries(board.layout).filter(([id]) => id !== 'repo-card')) } },
    ]) {
        const store = new MemoryStore();
        const owner = createService(store, 'human');
        await expectCode(owner.call('commit', {
            boardId: board.id, expectedRevision: board.revision, operation,
        }), 'REFERENCE_TRANSITION_REQUIRED');
        const proposed = await owner.call('propose', {
            boardId: board.id, expectedRevision: board.revision,
            idempotencyKey: 'generic-negative', operation,
        });
        await expectCode(owner.call('accept', { proposalId: proposed.id }), 'REFERENCE_TRANSITION_REQUIRED');
        assert.deepEqual(store.value.boards[board.id].board, board);
    }
});

test('unchanged metadata edits on bound items and unchanged service operations remain supported', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const after = await owner.call('commit', { boardId: board.id, expectedRevision: board.revision,
        operation: { type: 'edit', id: 'repo-card', changes: { label: 'My own label' } },
    });
    assert.equal(after.board.nodes.find(n => n.id === 'repo-card').label, 'My own label');
    assert.equal(node(after.board).data[REFERENCE_METADATA_KEY].entity_ref.id, '1402281047');
});

test('reject is inert and re-approval or generic re-accept cannot replay a closed proposal', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const p = await owner.call('proposeBindingTransition', await payload());
    const rejected = await owner.call('reject', { proposalId: p.id });
    assert.equal(rejected.status, 'rejected');
    assert.equal(Object.hasOwn(store.value.proposals[0].bindingTransition, 'evidence'), false);
    await expectCode(owner.call('acceptBindingTransition', { proposalId: p.id }),
        'TRANSITION_REVIEW_REQUIRED');
    assert.deepEqual(store.value.boards[board.id].board, board);
    assert.equal(store.value.bindingTransitionReceipts, undefined);
});

test('changed board revision and changed saved observation fail before mutation', async () => {
    {
        const store = new MemoryStore();
        const owner = createService(store, 'human');
        const p = await owner.call('proposeBindingTransition', await payload());
        await owner.call('commit', { boardId: board.id, expectedRevision: board.revision,
            operation: { type: 'renameBoard', name: 'New label' },
        });
        await expectCode(owner.call('acceptBindingTransition', { proposalId: p.id }),
            'TRANSITION_REVIEW_REQUIRED');
        assert.equal(Object.hasOwn(store.value.proposals[0].bindingTransition, 'evidence'), false);
        assert.equal(node(store.value.boards[board.id].board).data[REFERENCE_METADATA_KEY].entity_ref.id, '1402281047');
    }
    {
        const store = new MemoryStore();
        const owner = createService(store, 'human');
        const p = await owner.call('proposeBindingTransition', await payload());
        store.value.boards[board.id].board.nodes.find(n => n.id === 'repo-card')
            .data[REFERENCE_METADATA_KEY].observation.record.observedName = 'Modified without revision';
        await assert.rejects(owner.call('acceptBindingTransition', { proposalId: p.id }));
        assert.equal(store.value.proposals[0].status, 'pending');
    }
});

test('tampered intent, evidence or operation fails even with recalculated unkeyed fingerprint', async () => {
    for (const mutate of [
        p => { p.bindingTransition.intent.nextRef.id = '1402281049'; },
        p => { p.bindingTransition.intent.operation.changes.label = 'Forged'; },
        p => { p.bindingTransition.evidence.sourceText = missing; },
        p => { p.bindingTransition.intent.previousObservation.record.observedName = 'Forged'; },
        p => { p.operation.changes.data.localValue.preserve = [999]; },
    ]) {
        const store = new MemoryStore();
        const owner = createService(store, 'human');
        const p = await owner.call('proposeBindingTransition', await payload());
        const stored = store.value.proposals[0];
        mutate(stored);
        stored.bindingTransition.fingerprint = await fingerprintRepositoryTransitionIntent(
            stored.bindingTransition.intent, stored.bindingTransition.evidence);
        await assert.rejects(owner.call('acceptBindingTransition', { proposalId: p.id }));
        assert.equal(store.value.proposals[0].status, 'pending');
        assert.deepEqual(store.value.boards[board.id].board, board);
    }
});

test('source ID absent, stale or foreign source never saves a transition', async () => {
    {
        const store = new MemoryStore(); const owner = createService(store, 'human');
        await assert.rejects(owner.call('proposeBindingTransition',
            await payload(board, 'rebind', missing)));
        assert.equal(store.value.proposals.length, 0);
    }
    {
        const input = await payload();
        const plan = JSON.parse(input.planText);
        plan.source.workspaceId = '87654321-1234-4234-8234-123456789abc';
        input.planText = JSON.stringify(plan);
        const store = new MemoryStore();
        await assert.rejects(createService(store).call('proposeBindingTransition', input));
        assert.equal(store.value.proposals.length, 0);
    }
});

test('duplicate idempotency key cannot silently reuse a different source or operation', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const request = await payload();
    const original = await owner.call('proposeBindingTransition', request);
    const retry = await owner.call('proposeBindingTransition', request);
    assert.equal(retry.id, original.id);
    assert.equal(store.value.proposals.length, 1);
    const modified = { ...request, definitionsText: '{}' };
    await assert.rejects(owner.call('proposeBindingTransition', modified));
    assert.equal(store.value.proposals.length, 1);
});

test('eight pending transitions still permit exact idempotent replay but block new intents', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const request = await payload();
    const first = await owner.call('proposeBindingTransition', request);
    for (let n = 1; n < 8; n++) {
        const copy = structuredClone(first);
        copy.id = `synthetic-other-${n}`;
        copy.idempotencyKey = `synthetic-other-${n}`;
        store.value.proposals.push(copy);
    }
    assert.equal(store.value.proposals.filter(p => p.status === 'pending').length, 8);
    const again = await owner.call('proposeBindingTransition', request);
    assert.equal(again.id, first.id);
    assert.equal(store.value.proposals.length, 8);
    await expectCode(owner.call('proposeBindingTransition', {
        ...request, idempotencyKey: 'ninth-independent-transition',
    }), 'PROPOSAL_LIMIT');
    assert.equal(store.value.proposals.length, 8);
});

test('race after validation but before transaction cannot approve a stale board', async () => {
    const store = new MemoryStore();
    const owner = createService(store, 'human');
    const p = await owner.call('proposeBindingTransition', await payload());
    // Read phase already completed; simulate a concurrent mutation before commit.
    let writeCalls = 0;
    const normal = store.transact.bind(store);
    store.transact = fn => {
        writeCalls++;
        if (writeCalls === 2) {
            store.value.boards[board.id].board.name = 'Race after independent source check';
        }
        return normal(fn);
    };
    await expectCode(owner.call('acceptBindingTransition', { proposalId: p.id }),
        'STALE_REVISION');
    assert.equal(store.value.proposals[0].status, 'pending');
});

test('direct dispatcher cannot forge trusted transition capability by request fields', async () => {
    const original = workspace();
    const p = await payload();
    assert.throws(() => dispatch(original, 'proposeBindingTransition', p, 'human'),
        e => e.code === 'UNKNOWN_METHOD');
    assert.throws(() => dispatch(original, 'acceptBindingTransition', { proposalId: 'p' }, 'human'),
        e => e.code === 'UNKNOWN_METHOD');
});
