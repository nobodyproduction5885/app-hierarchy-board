import { fail, isRecord, requireNode } from '../core/model.mjs';
import { REFERENCE_METADATA_KEY } from '../core/repository-crosswalk.mjs';

export const REVIEW_POLICY_FORMAT = 'nobodyworld.hierarchy-board.review-policy.v1';
const modes = new Set(['standard', 'review']);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

/** Trusted workspace-record setting. Never part of portable board JSON. */
export function defaultReviewPolicy() {
    return { format: REVIEW_POLICY_FORMAT, revision: 0, defaultMode: 'standard', overrides: {} };
}

export function validateReviewPolicy(record) {
    const policy = record.reviewPolicy;
    if (policy === undefined) return;
    if (!isRecord(policy) || policy.format !== REVIEW_POLICY_FORMAT ||
        !Number.isSafeInteger(policy.revision) || policy.revision < 1 ||
        !modes.has(policy.defaultMode) || !isRecord(policy.overrides) ||
        Object.keys(policy).some(key => !['format', 'revision', 'defaultMode', 'overrides'].includes(key)))
        fail('STORE_FORMAT', 'The stored review policy is invalid.');
    const nodes = new Map(record.board.nodes.map(node => [node.id, node]));
    for (const [id, mode] of Object.entries(policy.overrides)) {
        if (!nodes.has(id) || nodes.get(id).kind !== 'container' || !modes.has(mode) ||
            ['__proto__', 'constructor', 'prototype'].includes(id))
            fail('STORE_FORMAT', 'The stored review policy references an invalid category.');
    }
}

export function readReviewPolicy(record) {
    validateReviewPolicy(record);
    return record.reviewPolicy ?? defaultReviewPolicy();
}

/** Nearest explicitly configured category overrides the board default. */
export function effectiveReviewMode(board, policy, id) {
    const nodes = new Map(board.nodes.map(node => [node.id, node]));
    let current = id;
    while (current !== null && current !== undefined) {
        if (own(policy.overrides, current)) return policy.overrides[current];
        current = nodes.get(current)?.parentId;
    }
    return policy.defaultMode;
}

function referenceMap(board) {
    return new Map(board.nodes.filter(n => own(n.data, REFERENCE_METADATA_KEY))
        .map(n => [n.id, JSON.stringify(n.data[REFERENCE_METADATA_KEY])]));
}
function changesRepositoryBinding(before, after) {
    const original = referenceMap(before);
    const next = referenceMap(after);
    if (original.size !== next.size) return true;
    for (const [id, value] of original)
        if (next.get(id) !== value) return true;
    return false;
}

/** Fail-closed direct-owner classification; all agents still use saved proposals. */
export function requiresSavedReview(record, operation, nextBoard) {
    const before = record.board;
    const policy = readReviewPolicy(record);
    if (changesRepositoryBinding(before, nextBoard)) return true;
    switch (operation.type) {
        case 'position':
        case 'resize':
        case 'collapse':
        case 'tidy':
        case 'renameBoard':
            return false;
        case 'create':
            return effectiveReviewMode(nextBoard, policy, operation.node.id) === 'review';
        case 'edit':
            return effectiveReviewMode(before, policy, operation.id) === 'review';
        case 'move': {
            for (const id of operation.ids) {
                const old = requireNode(before, id);
                const next = requireNode(nextBoard, id);
                if (old.parentId !== next.parentId) return true;
                if (effectiveReviewMode(before, policy, id) === 'review' ||
                    effectiveReviewMode(nextBoard, policy, id) === 'review') return true;
            }
            return false;
        }
        case 'merge':
        case 'delete':
        case 'profile':
        case 'import':
        default:
            return true;
    }
}

/** Human-only caller is checked by dispatch; this pure function validates all inputs. */
export function updateReviewPolicy(record, { expectedPolicyRevision, scopeNodeId = null, mode }) {
    const current = readReviewPolicy(record);
    if (!Number.isSafeInteger(expectedPolicyRevision) ||
        expectedPolicyRevision !== current.revision)
        fail('STALE_POLICY', 'The review policy changed. Refresh and review it again.');
    if (scopeNodeId !== null) {
        if (typeof scopeNodeId !== 'string' ||
            ['__proto__', 'constructor', 'prototype'].includes(scopeNodeId) ||
            requireNode(record.board, scopeNodeId).kind !== 'container')
            fail('INVALID_POLICY_SCOPE', 'Select an existing category for its review policy.');
    }
    if (!modes.has(mode) && !(mode === 'inherit' && scopeNodeId !== null))
        fail('INVALID_POLICY', 'Choose standard, review, or inherit for a category.');
    const next = structuredClone(current);
    if (scopeNodeId === null) next.defaultMode = mode;
    else if (mode === 'inherit') delete next.overrides[scopeNodeId];
    else Object.defineProperty(next.overrides, scopeNodeId,
        { value: mode, enumerable: true, configurable: true, writable: true });
    if (JSON.stringify(current.defaultMode) === JSON.stringify(next.defaultMode) &&
        JSON.stringify(current.overrides) === JSON.stringify(next.overrides))
        return { policy: current, changed: false };
    next.revision++;
    record.reviewPolicy = next;
    validateReviewPolicy(record);
    return { policy: next, changed: true };
}

/** Never retarget a policy to a similarly named category or imported replacement. */
export function retireRemovedReviewScopes(record) {
    if (!record.reviewPolicy) return [];
    const active = new Set(record.board.nodes.filter(n => n.kind === 'container').map(n => n.id));
    const removed = Object.keys(record.reviewPolicy.overrides).filter(id => !active.has(id));
    if (removed.length) {
        for (const id of removed) delete record.reviewPolicy.overrides[id];
        record.reviewPolicy.revision++;
    }
    return removed;
}
