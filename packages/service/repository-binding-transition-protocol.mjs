/** Authenticated role is supplied by the owning service, never by JSON.
 * Cryptographic/source preview can await outside the storage transaction;
 * inside the synchronous IndexedDB/SQLite transaction both board and saved
 * proposal are compared exactly before the established reducer approves.
 */
import { clone, fail, inspectJSON, LIMITS } from '../core/model.mjs';
import {
    computeRepositoryTransitionIntent, fingerprintRepositoryTransitionIntent,
} from '../core/repository-binding-saved-intent.mjs';
import { sha256Text } from '../core/repository-crosswalk.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const requireValue = (ok, code, message) => { if (!ok) fail(code, message); };
const size = value => new TextEncoder().encode(JSON.stringify(value)).length;
const requireHuman = role => requireValue(role === 'human', 'FORBIDDEN',
    'Only the trusted human service may propose or approve a binding transition.');
function exact(value, keys) {
    requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
        keys.every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => keys.includes(key)),
    'TRANSITION_SHAPE', 'Unexpected or missing transition request fields.');
}
function requireBoard(workspace, boardId) {
    const board = workspace.boards[boardId]?.board;
    requireValue(board, 'NOT_FOUND', 'The selected board is unavailable.');
    return board;
}
function find(workspace, proposalId) {
    const item = workspace.proposals.find(p => p.id === proposalId);
    requireValue(item, 'NOT_FOUND', 'No saved transition proposal matches this ID.');
    return item;
}
function receiptHashes(intent) {
    return Promise.all([
        sha256Text(JSON.stringify(intent.previousObservation)),
        intent.nextObservation === null ? Promise.resolve(null) :
            sha256Text(JSON.stringify(intent.nextObservation)),
    ]);
}
/** Not a second approval reducer: persisted service dispatch remains the authority.
 * Both browser and connected runtime call this wrapper, which has the trusted
 * authenticated role and store. No shell, network, catalog or source fetch.
 */
export function createRepositoryTransitionProtocol(store, role, dispatch, transitionAuthority) {
    return {
        async propose(payload) {
            requireHuman(role);
            inspectJSON(payload);
            exact(payload, ['boardId', 'expectedRevision', 'idempotencyKey',
                'planText', 'sourceText', 'definitionsText']);
            requireValue(typeof payload.boardId === 'string' &&
                typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.length > 0 &&
                payload.idempotencyKey.length <= 180 &&
                Number.isSafeInteger(payload.expectedRevision) && payload.expectedRevision >= 0,
            'TRANSITION_IDENTITY', 'Exact board ID, revision and bounded idempotency key are required.');
            const original = await store.transact(workspace => ({
                workspace, result: clone(requireBoard(workspace, payload.boardId)), mutated: false,
            }));
            requireValue(original.revision === payload.expectedRevision,
                'STALE_REVISION', 'Refresh the selected board before proposing a transition.');
            const evidence = { planText: payload.planText, sourceText: payload.sourceText,
                definitionsText: payload.definitionsText };
            const { intent } = await computeRepositoryTransitionIntent(original, evidence);
            requireValue(intent.board.id === payload.boardId &&
                intent.board.revision === payload.expectedRevision,
            'TRANSITION_BOARD', 'The exact saved plan does not match this board.');
            const fingerprint = await fingerprintRepositoryTransitionIntent(intent, evidence);
            const [previousObservationSha256, nextObservationSha256] = await receiptHashes(intent);
            const savedTransition = {
                format: 'nobodyworld.hierarchy-board.repository-binding-verified-proposal.v1',
                intent, evidence, fingerprint, previousObservationSha256, nextObservationSha256,
            };
            requireValue(size(savedTransition) <= LIMITS.bytes, 'SIZE_LIMIT',
                'Captured transition evidence exceeds the bounded four MiB proposal limit.');
            return store.transact(workspace => {
                const board = requireBoard(workspace, payload.boardId);
                requireValue(board.revision === original.revision && same(board, original),
                    'STALE_REVISION', 'The board changed during source verification.');
                const retry = workspace.proposals.some(p => p.boardId === payload.boardId &&
                    p.actor === role && p.idempotencyKey === payload.idempotencyKey);
                if (!retry) requireValue(workspace.proposals.filter(p =>
                    p.status === 'pending' && p.bindingTransition).length < 8,
                'PROPOSAL_LIMIT', 'Resolve pending repository transitions before adding more.');
                const next = dispatch(workspace, 'propose', {
                    boardId: payload.boardId, expectedRevision: payload.expectedRevision,
                    idempotencyKey: payload.idempotencyKey, operation: intent.operation,
                }, role);
                const proposal = find(next.workspace, next.result.id);
                if (next.mutated) {
                    requireValue(proposal.actor === 'human' && proposal.status === 'pending',
                        'TRANSITION_STATE', 'The newly persisted proposal is not owner-pending.');
                    proposal.bindingTransition = clone(savedTransition);
                } else {
                    requireValue(same(proposal.bindingTransition, savedTransition),
                        'IDEMPOTENCY_CONFLICT', 'The existing proposal contains different transition evidence.');
                }
                requireValue(next.workspace.proposals.reduce((total, p) =>
                    total + (p.bindingTransition?.evidence ? size(p.bindingTransition) : 0), 0) <= LIMITS.historyBytes,
                'SIZE_LIMIT', 'Pending transition evidence exceeds the bounded workspace budget.');
                return { workspace: next.workspace, result: clone(proposal), mutated: next.mutated };
            });
        },
        async accept(payload) {
            requireHuman(role);
            inspectJSON(payload);
            exact(payload, ['proposalId']);
            requireValue(typeof payload.proposalId === 'string' && payload.proposalId.length > 0,
                'TRANSITION_IDENTITY', 'The saved proposal ID must be explicit.');
            const snapshot = await store.transact(workspace => {
                const proposal = find(workspace, payload.proposalId);
                requireValue(proposal.status === 'pending' && proposal.actor === 'human' &&
                    proposal.bindingTransition,
                    'TRANSITION_REVIEW_REQUIRED', 'This is not a pending owner transition.');
                return { workspace, result: {
                    proposal: clone(proposal), board: clone(requireBoard(workspace, proposal.boardId)),
                }, mutated: false };
            });
            const saved = snapshot.proposal.bindingTransition;
            requireValue(saved?.format ===
                'nobodyworld.hierarchy-board.repository-binding-verified-proposal.v1',
            'TRANSITION_SAVED_INTENT', 'Saved transition version is unsupported.');
            const fingerprint = await fingerprintRepositoryTransitionIntent(saved.intent, saved.evidence);
            requireValue(saved.fingerprint === fingerprint,
                'TRANSITION_SAVED_INTENT', 'Saved transition intent or evidence has changed.');
            const [previousObservationSha256, nextObservationSha256] = await receiptHashes(saved.intent);
            requireValue(saved.previousObservationSha256 === previousObservationSha256 &&
                saved.nextObservationSha256 === nextObservationSha256,
            'TRANSITION_SAVED_INTENT', 'Saved observation provenance is inconsistent.');
            requireValue(snapshot.board.revision === snapshot.proposal.baseRevision,
                'STALE_REVISION', 'The board changed while this intent was pending.');
            const calculated = await computeRepositoryTransitionIntent(snapshot.board, saved.evidence);
            requireValue(same(calculated.intent, saved.intent) &&
                same(calculated.intent.operation, snapshot.proposal.operation),
            'TRANSITION_SAVED_INTENT', 'The exact saved operation no longer matches its verified source.');
            return store.transact(workspace => {
                const proposal = find(workspace, payload.proposalId);
                const board = requireBoard(workspace, proposal.boardId);
                requireValue(same(proposal, snapshot.proposal) &&
                    board.revision === snapshot.board.revision && same(board, snapshot.board),
                'STALE_REVISION', 'The proposal or board changed during owner approval.');
                return dispatch(workspace, 'accept', { proposalId: payload.proposalId },
                    role, transitionAuthority);
            });
        },
    };
}
