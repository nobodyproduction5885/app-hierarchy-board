/** Pure shared verifier for a versioned saved unlink/rebind intent.
 * Does not authorize users or write storage. Preview and approval recompute
 * the same candidate from captured exact source texts and current board.
 */
import { clone, fail, isRecord } from './model.mjs';
import { applyOperation } from './operations.mjs';
import { parseRepositoryIdentityDocument, sha256Text } from './repository-crosswalk.mjs';
import { previewRepositoryBindingTransition } from './repository-binding-transition.mjs';

export const SAVED_TRANSITION_INTENT_FORMAT = 'nobodyworld.hierarchy-board.repository-binding-saved-intent.v1';
const refuse = (code, message) => fail(`SYNTHETIC_TRANSITION_${code}`, message);
function requireValue(condition, code, message) { if (!condition) refuse(code, message); }
function exact(value, fields, where) {
    requireValue(isRecord(value) && fields.every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => fields.includes(key)),
    'SHAPE', `${where} has unsupported or missing fields.`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export async function computeRepositoryTransitionIntent(board, evidence) {
    exact(evidence, ['planText', 'sourceText', 'definitionsText'], 'Exact source evidence');
    requireValue(typeof evidence.planText === 'string' &&
        typeof evidence.definitionsText === 'string' &&
        (evidence.sourceText === null || typeof evidence.sourceText === 'string'),
    'EVIDENCE', 'Captured exact source/plan/definition texts are required.');
    const preview = await previewRepositoryBindingTransition({
        boardText: JSON.stringify(board), planText: evidence.planText,
        definitionsText: evidence.definitionsText,
        ...(evidence.sourceText === null ? {} : { sourceText: evidence.sourceText }),
    });
    requireValue(preview.status === 'ready' && preview.candidateAvailable &&
        preview.proposedOperation && preview.candidateBoard,
    'UNRESOLVED', 'A transition cannot be proposed or accepted without a complete candidate.');
    const plan = parseRepositoryIdentityDocument(evidence.planText);
    const operation = clone(preview.proposedOperation);
    requireValue(operation.type === 'edit' && operation.id === plan.nodeId &&
        Object.keys(operation.changes).length === 1 &&
        Object.hasOwn(operation.changes, 'data'),
    'SCOPE', 'Only one selected-node metadata edit may be proposed.');
    const applied = applyOperation(board, operation);
    const expected = clone(preview.candidateBoard);
    expected.revision = applied.board.revision;
    requireValue(same(applied.board, expected),
        'CANDIDATE', 'The exact service operation differs from the validated transition candidate.');
    const intent = {
        format: SAVED_TRANSITION_INTENT_FORMAT,
        action: preview.action,
        board: clone(plan.board),
        nodeId: plan.nodeId,
        confirmation: plan.confirmation,
        previousRef: clone(preview.previousRef),
        nextRef: clone(preview.nextRef),
        previousObservation: clone(preview.previousObservation),
        nextObservation: clone(preview.nextObservation),
        source: plan.action === 'rebind' ? clone(plan.source) : null,
        candidateBoardSha256: await sha256Text(JSON.stringify(preview.candidateBoard)),
        operation,
    };
    return { intent, preview };
}
export async function fingerprintRepositoryTransitionIntent(intent, evidence) {
    return sha256Text(JSON.stringify({ intent, evidence }));
}
