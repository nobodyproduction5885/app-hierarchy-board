/** Synthetic-only the project candidate: explicit, in-memory unlink/rebind planning.
 * No filesystem, transport, store, owner action, service authority or live source fetch.
 * Producing an edit operation is not the same as proposing or approving it.
 */
import { clone, fail, isRecord, own, validateBoard, validateId, safeJSON } from './model.mjs';
import {
    CROSSWALK_PLAN_FORMAT, REFERENCE_METADATA_KEY, TAG_TARGET_SOURCE_PIN,
    parseRepositoryIdentityDocument, previewRepositoryCrosswalk, sha256Text,
    verifyExistingRepositoryBinding,
} from './repository-crosswalk.mjs';

export const BINDING_TRANSITION_PLAN_FORMAT = 'nobodyworld.hierarchy-board.repository-binding-transition-plan.v1';
export const BINDING_TRANSITION_PREVIEW_FORMAT = 'nobodyworld.hierarchy-board.repository-binding-transition-preview.v1';

const refuse = (code, message) => fail(`BINDING_TRANSITION_${code}`, message);
function requireValue(ok, code, message) { if (!ok) refuse(code, message); }
function exact(value, fields, where) {
    requireValue(isRecord(value) && fields.every(key => own(value, key)) &&
        Object.keys(value).every(key => fields.includes(key)),
    'SHAPE', `${where} has missing or unexpected fields.`);
}
function sameRef(a, b) {
    return a?.kind === b?.kind && a?.namespace === b?.namespace && a?.id === b?.id;
}
function verifyPlanRef(ref, where) {
    exact(ref, ['kind', 'namespace', 'id'], where);
    requireValue(['kind', 'namespace', 'id'].every(key =>
        typeof ref[key] === 'string' && ref[key].length > 0),
    'REFERENCE', 'A full immutable reference must use string-valued kind, namespace and ID.');
}
function stripSelectedReference(board, nodeId) {
    const copy = clone(board);
    const selected = copy.nodes.find(node => node.id === nodeId);
    delete selected.data[REFERENCE_METADATA_KEY];
    return copy;
}

/** Accepts exact captured UTF-8 JSON texts, not a user-role or approval assertion.
 * An explicit exact-id confirmation is an input-consistency assertion only.
 * This pilot deliberately is not registered in React, the service, CLI, or MCP.
 */
export async function previewRepositoryBindingTransition({ boardText, planText, sourceText, definitionsText }) {
    const plan = parseRepositoryIdentityDocument(planText);
    requireValue(isRecord(plan) && ['unlink', 'rebind'].includes(plan.action),
        'ACTION', 'Choose an explicit unlink or rebind intent.');
    exact(plan, plan.action === 'unlink'
        ? ['format', 'action', 'board', 'nodeId', 'previousRef', 'confirmation']
        : ['format', 'action', 'board', 'nodeId', 'previousRef', 'confirmation', 'nextRef', 'source'],
    'Transition plan');
    requireValue(plan.format === BINDING_TRANSITION_PLAN_FORMAT,
        'VERSION', 'This transition plan version is unsupported.');
    exact(plan.board, ['id', 'revision', 'sha256'], 'Board pin');
    validateId(plan.board.id);
    validateId(plan.nodeId);
    requireValue(Number.isSafeInteger(plan.board.revision) && plan.board.revision >= 0 &&
        typeof plan.board.sha256 === 'string' && /^[a-f0-9]{64}$/.test(plan.board.sha256),
    'BOARD_PIN', 'The board revision and digest must be explicit.');
    verifyPlanRef(plan.previousRef, 'Expected current reference');
    const board = parseRepositoryIdentityDocument(boardText);
    validateBoard(board);
    requireValue(board.id === plan.board.id && board.revision === plan.board.revision &&
        await sha256Text(boardText) === plan.board.sha256,
    'BOARD_PIN', 'Board bytes, ID or revision changed; recreate an explicit plan.');
    const selected = board.nodes.find(node => node.id === plan.nodeId);
    requireValue(selected?.kind === 'item', 'SELECTION', 'Select one existing local item by its stable ID.');
    requireValue(own(selected.data, REFERENCE_METADATA_KEY), 'UNBOUND', 'The selected item has no existing binding.');
    const previous = await verifyExistingRepositoryBinding(selected.data[REFERENCE_METADATA_KEY], definitionsText);
    requireValue(sameRef(plan.previousRef, previous.entity_ref),
        'CURRENT_REFERENCE', 'The exact currently bound repository ID changed; refuse the transition.');

    const phrase = plan.action === 'unlink'
        ? `UNLINK ${plan.nodeId} ${previous.entity_ref.id}`
        : `REBIND ${plan.nodeId} ${previous.entity_ref.id} TO ${plan.nextRef?.id ?? ''}`;
    requireValue(typeof plan.confirmation === 'string' && plan.confirmation === phrase,
        'CONFIRMATION', 'Explicit confirmation of the node and exact current/target IDs is required.');

    const neutral = stripSelectedReference(board, plan.nodeId);
    let candidate = neutral;
    let nextRef = null;
    let nextObservation = null;
    let status = 'ready';
    let reason = null;
    const warnings = [];
    if (plan.action === 'unlink') {
        requireValue(sourceText === undefined, 'SOURCE', 'Unlink does not use source records or infer deletion.');
        warnings.push('Only this local association is removed; GitHub existence and lifecycle remain unknown.');
    } else {
        verifyPlanRef(plan.nextRef, 'Requested new reference');
        requireValue(plan.nextRef.kind === previous.entity_ref.kind &&
            plan.nextRef.namespace === previous.entity_ref.namespace,
        'REFERENCE', 'The target must use the exact already-reviewed reference namespace.');
        requireValue(!sameRef(plan.nextRef, previous.entity_ref),
            'SAME_ID', 'Use the existing same-ID refresh workflow rather than rebind.');
        requireValue(typeof sourceText === 'string', 'SOURCE', 'Rebind requires a captured read-only source response.');
        exact(plan.source, ['repository', 'commit', 'sha256', 'workspaceId', 'workspaceRevision'], 'Source pin');
        requireValue(plan.source.repository === TAG_TARGET_SOURCE_PIN.repository &&
            plan.source.commit === TAG_TARGET_SOURCE_PIN.commit &&
            plan.source.workspaceId === previous.observation.workspaceId,
        'SOURCE_WORKSPACE', 'Rebind cannot silently switch source producer or workspace.');
        requireValue(Number.isSafeInteger(plan.source.workspaceRevision) &&
            plan.source.workspaceRevision >= previous.observation.workspaceRevision,
        'STALE_SOURCE', 'Rebind cannot rely on an older source-workspace revision.');
        const neutralText = JSON.stringify(neutral);
        const childPlan = {
            format: CROSSWALK_PLAN_FORMAT,
            board: { id: neutral.id, revision: neutral.revision, sha256: await sha256Text(neutralText) },
            source: plan.source,
            bindings: [{ nodeId: plan.nodeId, entity_ref: plan.nextRef }],
        };
        const projection = await previewRepositoryCrosswalk({
            boardText: neutralText, planText: JSON.stringify(childPlan), sourceText, definitionsText,
        });
        if (!projection.candidateAvailable || !projection.candidateBoard) {
            status = 'unresolved';
            reason = 'requested-id-not-in-bounded-source-page';
            candidate = null;
            warnings.push('An absent source-page ID has unknown lifecycle; this is not evidence of GitHub deletion.');
        } else {
            candidate = projection.candidateBoard;
            const metadata = candidate.nodes.find(node => node.id === plan.nodeId)?.data?.[REFERENCE_METADATA_KEY];
            requireValue(metadata && sameRef(metadata.entity_ref, plan.nextRef),
                'CANDIDATE', 'The verified candidate did not retain the selected immutable ID.');
            nextRef = clone(metadata.entity_ref);
            nextObservation = clone(metadata.observation);
            const otherNodes = board.nodes.filter(node =>
                node.id !== plan.nodeId &&
                sameRef(node.data?.[REFERENCE_METADATA_KEY]?.entity_ref, nextRef))
                .map(node => node.id);
            if (otherNodes.length) warnings.push(
                `Other local views reference the requested ID: ${otherNodes.join(', ')}. No nodes are merged.`);
        }
    }
    if (candidate) {
        validateBoard(candidate);
        safeJSON(JSON.stringify(candidate));
        const strippedCandidate = stripSelectedReference(candidate, plan.nodeId);
        requireValue(JSON.stringify(strippedCandidate) === JSON.stringify(neutral),
            'OTHER_DATA', 'The candidate changed unrelated board or item data.');
    }
    const operation = candidate ? {
        type: 'edit', id: plan.nodeId,
        changes: { data: clone(candidate.nodes.find(node => node.id === plan.nodeId).data) },
    } : null;
    return {
        format: BINDING_TRANSITION_PREVIEW_FORMAT,
        mode: 'preview-only', readOnly: true, executionAuthorized: false,
        approvalGranted: false, status, reason,
        board: clone(plan.board), nodeId: plan.nodeId, localLabel: selected.label,
        action: plan.action, previousRef: clone(previous.entity_ref), nextRef,
        previousObservation: clone(previous.observation), nextObservation,
        sourceStatus: { definitionEncoding: 'candidate', tags: 'proposed',
            upstreamProvenance: 'unverified', lifecycle: 'unknown', coverage: 'local-workspace-only' },
        warnings, candidateAvailable: !!candidate, candidateBoard: candidate,
        proposedOperation: operation,
    };
}
