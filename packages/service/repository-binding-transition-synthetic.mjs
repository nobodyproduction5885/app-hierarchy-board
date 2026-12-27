/** the project synthetic-only service proof: saved transition intent and verified approval.
 * Deliberately NOT registered in workspace.dispatch, createService, RPC, MCP or React.
 * Returns cloned in-memory state; there is no persistence adapter or owner-data access.
 */
import { clone, fail, inspectJSON, isRecord, LIMITS, uid, validateBoard } from '../core/model.mjs';
import { sha256Text } from '../core/repository-crosswalk.mjs';
import {
    SAVED_TRANSITION_INTENT_FORMAT,
    computeRepositoryTransitionIntent as compute,
    fingerprintRepositoryTransitionIntent as fingerprint,
} from '../core/repository-binding-saved-intent.mjs';
import { createService, validateWorkspace } from './workspace.mjs';

export const SYNTHETIC_TRANSITION_SERVICE_FORMAT = 'nobodyworld.hierarchy-board.synthetic-transition-service.v1';
export { SAVED_TRANSITION_INTENT_FORMAT };
export const TRANSITION_RECEIPT_FORMAT = 'nobodyworld.hierarchy-board.repository-binding-transition-receipt.v1';

const MAX_PENDING = 32;
const MAX_PROPOSALS = 96;
const MAX_RECEIPTS = 80;
const MAX_SAVED_BYTES = LIMITS.historyBytes;
const refuse = (code, message) => fail(`SYNTHETIC_TRANSITION_${code}`, message);
function requireValue(condition, code, message) { if (!condition) refuse(code, message); }
function exact(value, fields, where) {
    requireValue(isRecord(value) && fields.every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => fields.includes(key)),
    'SHAPE', `${where} has unsupported or missing fields.`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

/** Explicitly wrap an existing, disposable workspace. No live store migration. */
export function createSyntheticTransitionServiceState(workspace) {
    validateWorkspace(workspace);
    return { format: SYNTHETIC_TRANSITION_SERVICE_FORMAT,
        sequence: 0, workspace: clone(workspace), proposals: [], receipts: [] };
}
function assertState(source) {
    exact(source, ['format', 'sequence', 'workspace', 'proposals', 'receipts'], 'Synthetic service state');
    requireValue(source.format === SYNTHETIC_TRANSITION_SERVICE_FORMAT &&
        Number.isSafeInteger(source.sequence) && source.sequence >= 0 &&
        Array.isArray(source.proposals) && source.proposals.length <= MAX_PROPOSALS &&
        Array.isArray(source.receipts) && source.receipts.length <= MAX_RECEIPTS,
    'STATE', 'Unsupported synthetic service state or retention bounds.');
    requireValue(bytes(source) <= MAX_SAVED_BYTES, 'BUDGET', 'Synthetic captured evidence exceeds 16 MiB.');
    validateWorkspace(source.workspace);
    for (const proposal of source.proposals) {
        const fields = ['id', 'boardId', 'baseRevision', 'status', 'actor',
            'idempotencyKey', 'intent', 'evidence', 'fingerprint'];
        if (proposal?.status === 'committed') fields.push('committedRevision');
        exact(proposal, fields, 'Saved synthetic transition proposal');
        requireValue(typeof proposal.id === 'string' && proposal.id.length > 0 &&
            typeof proposal.boardId === 'string' &&
            Number.isSafeInteger(proposal.baseRevision) && proposal.baseRevision >= 0 &&
            ['pending', 'rejected', 'committed'].includes(proposal.status) &&
            typeof proposal.fingerprint === 'string' &&
            /^[a-f0-9]{64}$/.test(proposal.fingerprint),
        'STATE', 'Saved synthetic transition proposal has invalid identity or state.');
    }
}
function findProposal(state, id) {
    const matching = state.proposals.filter(item => item?.id === id);
    requireValue(typeof id === 'string' && matching.length === 1,
        'NOT_FOUND', 'Exactly one saved transition proposal must match.');
    return matching[0];
}

/** Trusted role is supplied separately by caller and never read from payload.
 * Synthetic-only reducer; do NOT expose as a production service method.
 *
 * Propose saves the entire versioned intent and exact captured texts (bounded).
 * Accept recomputes from current board and saved evidence before calling the
 * established human-only workspace reducer. No nested or implicit approval.
 */
export async function dispatchSyntheticTransitionService(source, method, payload = {}, role) {
    requireValue(role === 'human', 'FORBIDDEN', 'Only the human synthetic-owner role can review transitions.');
    inspectJSON(payload);
    requireValue(['propose', 'getProposal', 'listProposals', 'accept', 'reject', 'listReceipts'].includes(method),
        'METHOD', 'Unsupported synthetic transition method.');
    assertState(source);
    const state = clone(source);

    if (method === 'listReceipts') {
        exact(payload, [], 'List receipts request');
        return { state, result: clone(state.receipts), mutated: false };
    }
    if (method === 'listProposals') {
        exact(payload, [], 'List proposal request');
        return { state, result: state.proposals.map(({ evidence, ...row }) => clone(row)), mutated: false };
    }
    if (method === 'getProposal') {
        exact(payload, ['proposalId'], 'Get proposal request');
        const p = findProposal(state, payload.proposalId);
        return { state, result: clone(p), mutated: false };
    }
    if (method === 'propose') {
        exact(payload, ['boardId', 'expectedRevision', 'idempotencyKey', 'planText', 'sourceText', 'definitionsText'], 'Transition proposal request');
        requireValue(typeof payload.boardId === 'string' && typeof payload.idempotencyKey === 'string' &&
            payload.idempotencyKey.length > 0 && payload.idempotencyKey.length <= 180,
        'IDENTITY', 'Board identity and bounded idempotency key must be explicit.');
        const existing = state.proposals.find(item => item.boardId === payload.boardId &&
            item.idempotencyKey === payload.idempotencyKey);
        const evidence = { planText: payload.planText, sourceText: payload.sourceText, definitionsText: payload.definitionsText };
        if (existing) {
            requireValue(same(existing.evidence, evidence),
                'IDEMPOTENCY', 'A duplicate idempotency key cannot change captured transition inputs.');
            return { state, result: clone(existing), mutated: false };
        }
        requireValue(state.proposals.filter(item => item.status === 'pending').length < MAX_PENDING,
            'LIMIT', 'Review synthetic pending transition intents before adding more.');
        const record = state.workspace.boards[payload.boardId];
        requireValue(record && Number.isSafeInteger(payload.expectedRevision) &&
            record.board.revision === payload.expectedRevision,
        'STALE', 'The selected synthetic board revision changed.');
        const { intent } = await compute(record.board, evidence);
        requireValue(intent.board.id === payload.boardId &&
            intent.board.revision === payload.expectedRevision,
        'BOARD', 'The saved transition targets a different board or revision.');
        const proposal = {
            id: uid('transition'), boardId: payload.boardId, baseRevision: record.board.revision,
            status: 'pending', actor: 'human', idempotencyKey: payload.idempotencyKey,
            intent, evidence: clone(evidence),
            fingerprint: await fingerprint(intent, evidence),
        };
        state.proposals.push(proposal);
        // Bounded synthetic history: retire oldest resolved intents, never pending.
        while (state.proposals.length > MAX_PROPOSALS) {
            const index = state.proposals.findIndex(item => item.status !== 'pending');
            requireValue(index >= 0, 'LIMIT', 'No resolved synthetic intent is available for retention pruning.');
            state.proposals.splice(index, 1);
        }
        requireValue(bytes(state) <= MAX_SAVED_BYTES, 'BUDGET', 'Retained evidence is over the synthetic state budget.');
        state.sequence++;
        return { state, result: clone(proposal), mutated: true };
    }

    exact(payload, ['proposalId'], 'Resolve transition request');
    const proposal = findProposal(state, payload.proposalId);
    requireValue(proposal.status === 'pending', 'CLOSED',
        'Saved transition is not pending; repeat approvals are refused.');
    requireValue(proposal.actor === 'human' && proposal.boardId === proposal.intent?.board?.id &&
        proposal.baseRevision === proposal.intent.board.revision,
    'SAVED_INTENT', 'The saved intent changed its owner, board, or base revision.');
    const expectedFingerprint = await fingerprint(proposal.intent, proposal.evidence);
    requireValue(proposal.fingerprint === expectedFingerprint,
        'SAVED_INTENT', 'Saved transition intent or captured evidence has changed.');

    if (method === 'reject') {
        proposal.status = 'rejected';
        state.sequence++;
        return { state, result: clone(proposal), mutated: true };
    }

    const record = state.workspace.boards[proposal.boardId];
    requireValue(record && record.board.revision === proposal.baseRevision,
        'STALE', 'The synthetic board changed while the request was pending.');
    const { intent } = await compute(record.board, proposal.evidence);
    requireValue(same(intent, proposal.intent), 'SAVED_INTENT',
        'The saved transition intent no longer matches the validated source or current board.');
    // Keep the synthetic acceptance a faithful consumer of the now-protected
    // production authority: never bypass its generic commit guard or reproduce
    // a second approval engine. This is disposable, in-memory state only.
    const memory = {
        value: clone(state.workspace),
        transact(fn) {
            const updated = fn(this.value);
            if (updated.mutated) this.value = updated.workspace;
            return clone(updated.result);
        },
    };
    const human = createService(memory, 'human');
    const persisted = await human.call('proposeBindingTransition', {
        boardId: proposal.boardId, expectedRevision: proposal.baseRevision,
        idempotencyKey: proposal.id, ...clone(proposal.evidence),
    });
    const committed = await human.call('acceptBindingTransition', { proposalId: persisted.id });
    requireValue(committed.changed === true,
        'NO_CHANGE', 'An approved transition must change exactly one selected binding.');
    validateBoard(memory.value.boards[proposal.boardId].board);
    state.workspace = memory.value;
    proposal.status = 'committed';
    proposal.committedRevision = committed.board.revision;
    state.sequence++;
    const receipt = {
        format: TRANSITION_RECEIPT_FORMAT,
        proposalId: proposal.id, boardId: proposal.boardId, nodeId: intent.nodeId,
        action: intent.action, baseRevision: proposal.baseRevision,
        committedRevision: proposal.committedRevision,
        previousRef: clone(intent.previousRef), nextRef: clone(intent.nextRef),
        source: clone(intent.source),
        priorObservationSha256: await sha256Text(JSON.stringify(intent.previousObservation)),
        nextObservationSha256: intent.nextObservation === null ? null :
            await sha256Text(JSON.stringify(intent.nextObservation)),
        intentSha256: proposal.fingerprint,
    };
    state.receipts.push(receipt);
    if (state.receipts.length > MAX_RECEIPTS) state.receipts.splice(0, state.receipts.length - MAX_RECEIPTS);
    return { state, result: { proposal: clone(proposal), receipt: clone(receipt),
        board: clone(state.workspace.boards[proposal.boardId].board) }, mutated: true };
}
