import { clone, emptyBoard, validateBoard, fail, uid, LIMITS, counts, descendants, inspectJSON } from '../core/model.mjs';
import { applyOperation, makePatch, applyPatch } from '../core/operations.mjs';
import { exampleBoard } from '../core/sample.mjs';
import { inspectRepositoryBindingProposal } from '../core/repository-binding-review.mjs';
import { createRepositoryTransitionProtocol } from './repository-binding-transition-protocol.mjs';
import { REFERENCE_METADATA_KEY } from '../core/repository-crosswalk.mjs';
import { readReviewPolicy, validateReviewPolicy, requiresSavedReview,
    updateReviewPolicy, retireRemovedReviewScopes } from './review-policy.mjs';
const transitionAuthority = Symbol('verified repository transition');
export function createWorkspace() { const board = exampleBoard(); return { version: 1, sequence: 0, boards: { [board.id]: recordFor(board) }, proposals: [] }; }
function recordFor(board) { return { board, undo: [], redo: [], history: [], agentAccess: false }; }
export function validateWorkspace(workspace) { if (workspace?.version !== 1 || !Number.isSafeInteger(workspace.sequence) || !workspace.boards || !Array.isArray(workspace.proposals))
    fail('STORE_FORMAT', 'This workspace cannot be read. Restore a backup; it was not replaced.'); for (const r of Object.values(workspace.boards)) {
    validateBoard(r.board);
    validateReviewPolicy(r);
    if (!Array.isArray(r.undo) || !Array.isArray(r.redo) || !Array.isArray(r.history))
        fail('STORE_FORMAT', 'The stored history is invalid.');
} if (workspace.bindingTransitionReceipts !== undefined &&
    (!Array.isArray(workspace.bindingTransitionReceipts) || workspace.bindingTransitionReceipts.length > 80))
    fail('STORE_FORMAT', 'Repository transition receipts have an unsupported shape or count.');
return workspace; }
function getRecord(workspace, id, role) { const r = workspace.boards[id]; if (!r || (role === 'agent' && !r.agentAccess))
    fail('NOT_FOUND', 'This board does not exist or is not shared with agents.'); return r; }
const requireHuman = role => { if (role !== 'human')
    fail('FORBIDDEN', 'Agent connections can read and propose changes, but cannot approve or commit them.'); };
function expected(record, revision) { if (!Number.isSafeInteger(revision) || record.board.revision !== revision)
    fail('STALE_REVISION', `The board changed. Expected revision ${revision}; current revision is ${record.board.revision}. Refresh and review again.`); }
function archive(record, entry) { record.history.push(entry); if (record.history.length > 400)
    record.history.splice(0, record.history.length - 400); }
function prune(record) { while (record.undo.length > LIMITS.history || JSON.stringify(record.undo).length > LIMITS.historyBytes) {
    record.undo.shift();
} if (record.redo.length > LIMITS.history)
    record.redo.shift(); }
function discardCapturedTransitionSource(proposal) {
    if (proposal.bindingTransition) delete proposal.bindingTransition.evidence;
}
function markStale(workspace, id, except) { for (const p of workspace.proposals)
    if (p.boardId === id && p.status === 'pending' && p.id !== except) {
        p.status = 'stale';
        discardCapturedTransitionSource(p);
    } }
function assertBindingOperation(before, after, operation) {
    const oldNodes = new Map(before.nodes.map(node => [node.id, node]));
    let changed = false;
    for (const old of before.nodes) {
        if (!Object.hasOwn(old.data, REFERENCE_METADATA_KEY)) continue;
        const next = after.nodes.find(node => node.id === old.id);
        if (!next) fail('REFERENCE_TRANSITION_REQUIRED', 'Bound nodes cannot be silently deleted or merged.');
        if (JSON.stringify(old.data[REFERENCE_METADATA_KEY]) !==
            JSON.stringify(next.data[REFERENCE_METADATA_KEY])) changed = true;
    }
    for (const next of after.nodes) {
        const old = oldNodes.get(next.id);
        if (Object.hasOwn(next.data, REFERENCE_METADATA_KEY) &&
            (!old || !Object.hasOwn(old.data, REFERENCE_METADATA_KEY))) changed = true;
    }
    if (!changed) return;
    const impact = inspectRepositoryBindingProposal(before, operation);
    if (!impact?.referenceOnly)
        fail('REFERENCE_TRANSITION_REQUIRED',
            'Unlink/rebind or unsupported repository metadata requires a separate verified owner proposal.');
}
function commit(workspace, record, operation, actor, proposalId, verifiedTransition = false, prepared = null) {
    const before = record.board;
    const result = prepared ?? applyOperation(before, operation);
    if (!verifiedTransition) assertBindingOperation(before, result.board, operation);
    const patch = makePatch(before, result.board);
    if (!patch.nodes.length && !patch.layout.length && !patch.fields.length)
        return { board: before, summary: 'No changes', changed: false };
    record.board = result.board;
    const retiredReviewScopes = retireRemovedReviewScopes(record);
    const event = { id: uid('event'), at: new Date().toISOString(), kind: 'commit', summary: result.summary, actor, revision: result.board.revision, affected: result.affected, proposalId: proposalId || null };
    if (retiredReviewScopes.length) { event.retiredReviewScopes = retiredReviewScopes; event.reviewPolicyRevision = record.reviewPolicy.revision; }
    record.undo.push({ id: event.id, summary: event.summary, patch });
    record.redo = [];
    archive(record, event);
    prune(record);
    markStale(workspace, record.board.id, proposalId);
    return { ...result, changed: true, event };
}
/** Synchronous transaction reducer. Transport-supplied roles are never read from payload. */
export function dispatch(source, method, payload = {}, role = 'human', capability = undefined) {
    if (!['human', 'agent'].includes(role))
        fail('FORBIDDEN', 'Unknown connection role.');
    inspectJSON(payload);
    const workspace = clone(source);
    let result;
    let mutated = false;
    const id = payload.boardId;
    let r;
    switch (method) {
        case 'listBoards':
            result = Object.values(workspace.boards).filter(r => role === 'human' || r.agentAccess).map(r => ({ id: r.board.id, name: r.board.name, revision: r.board.revision, ...counts(r.board), agentAccess: r.agentAccess }));
            break;
        case 'getBoard':
            r = getRecord(workspace, id, role);
            result = role === 'human' ? { ...clone(r), reviewPolicy: clone(readReviewPolicy(r)) } : { board: clone(r.board) };
            break;
        case 'getSubtree': {
            r = getRecord(workspace, id, role);
            const nodeId = payload.nodeId;
            const ids = nodeId ? new Set([nodeId, ...descendants(r.board, nodeId)]) : null;
            const nodes = ids ? r.board.nodes.filter(n => ids.has(n.id)) : r.board.nodes;
            const offset = Math.max(0, Math.min(5000, Number(payload.offset) || 0));
            const limit = Math.max(1, Math.min(200, Number(payload.limit) || 100));
            result = { boardId: id, revision: r.board.revision, total: nodes.length, nodes: nodes.slice(offset, offset + limit), nextOffset: offset + limit < nodes.length ? offset + limit : null };
            break;
        }
        case 'search': {
            r = getRecord(workspace, id, role);
            const q = String(payload.query || '').toLowerCase().slice(0, 240);
            const nodes = r.board.nodes.filter(n => n.label.toLowerCase().includes(q) || (n.tags || []).some(t => t.toLowerCase().includes(q)));
            result = { revision: r.board.revision, total: nodes.length, nodes: nodes.slice(0, 100) };
            break;
        }
        case 'createBoard': {
            requireHuman(role);
            if (Object.keys(workspace.boards).length >= 50)
                fail('BOARD_LIMIT', 'This workspace is limited to 50 boards.');
            const board = emptyBoard(payload.name);
            workspace.boards[board.id] = recordFor(board);
            result = board;
            mutated = true;
            break;
        }
        case 'importNew': {
            requireHuman(role);
            if (Object.keys(workspace.boards).length >= 50)
                fail('BOARD_LIMIT', 'This workspace is limited to 50 boards.');
            validateBoard(payload.board);
            const board = emptyBoard(payload.name || 'Imported hierarchy');
            const rec = recordFor(board);
            workspace.boards[board.id] = rec;
            result = commit(workspace, rec, { type: 'import', board: payload.board, mode: 'replace' }, 'human');
            mutated = true;
            break;
        }
        case 'duplicateBoard': {
            requireHuman(role);
            r = getRecord(workspace, id, role);
            if (Object.keys(workspace.boards).length >= 50)
                fail('BOARD_LIMIT', 'This workspace is limited to 50 boards.');
            const board = clone(r.board);
            board.id = uid('board');
            board.name = (board.name + ' · copy').slice(0, 240);
            board.revision = 0;
            const copy = recordFor(board);
            // A local duplicate retains stricter review settings by stable node ID,
            // but never inherits agent sharing, history, or pending proposals.
            if (r.reviewPolicy) copy.reviewPolicy = clone(readReviewPolicy(r));
            workspace.boards[board.id] = copy;
            result = board;
            mutated = true;
            break;
        }
        case 'setAgentAccess': {
            requireHuman(role);
            r = getRecord(workspace, id, role);
            r.agentAccess = payload.enabled === true;
            if (!r.agentAccess)
                for (const p of workspace.proposals)
                    if (p.boardId === id && p.actor === 'agent' && p.status === 'pending')
                        p.status = 'rejected';
            result = { enabled: r.agentAccess };
            mutated = true;
            break;
        }
        case 'setReviewPolicy': {
            requireHuman(role);
            r = getRecord(workspace, id, role);
            expected(r, payload.expectedRevision);
            if (Object.keys(payload).some(key => !['boardId', 'expectedRevision',
                'expectedPolicyRevision', 'scopeNodeId', 'mode'].includes(key)))
                fail('INVALID_POLICY', 'Unexpected review-policy configuration field.');
            const update = updateReviewPolicy(r, payload);
            if (update.changed) {
                archive(r, { id: uid('event'), at: new Date().toISOString(), kind: 'policy',
                    actor: 'human', revision: r.board.revision,
                    policyRevision: update.policy.revision,
                    summary: payload.scopeNodeId === null || payload.scopeNodeId === undefined
                        ? 'Changed board review policy' : 'Changed category review policy',
                    scopeNodeId: payload.scopeNodeId ?? null });
                markStale(workspace, id);
                mutated = true;
            }
            result = update.policy;
            break;
        }
        case 'commit': {
            requireHuman(role);
            r = getRecord(workspace, id, role);
            expected(r, payload.expectedRevision);
            const preview = applyOperation(r.board, payload.operation);
            assertBindingOperation(r.board, preview.board, payload.operation);
            if (requiresSavedReview(r, payload.operation, preview.board))
                fail('REVIEW_REQUIRED', 'This change requires a saved proposal and separate owner approval.');
            result = commit(workspace, r, payload.operation, 'human', null, false, preview);
            mutated = result.changed;
            break;
        }
        case 'undo':
        case 'redo': {
            requireHuman(role);
            r = getRecord(workspace, id, role);
            expected(r, payload.expectedRevision);
            const from = method === 'undo' ? r.undo : r.redo;
            const to = method === 'undo' ? r.redo : r.undo;
            const entry = from.pop();
            if (!entry)
                fail('EMPTY_HISTORY', `There is nothing to ${method}.`);
            r.board = applyPatch(r.board, entry.patch, method === 'undo' ? 'before' : 'after');
            const retiredReviewScopes = retireRemovedReviewScopes(r);
            to.push(entry);
            const event = { id: uid('event'), at: new Date().toISOString(), kind: method, summary: `${method === 'undo' ? 'Undid' : 'Redid'}: ${entry.summary}`, actor: 'human', revision: r.board.revision, referenceId: entry.id };
            if (retiredReviewScopes.length) { event.retiredReviewScopes = retiredReviewScopes; event.reviewPolicyRevision = r.reviewPolicy.revision; }
            archive(r, event);
            markStale(workspace, id);
            prune(r);
            result = { board: r.board, summary: event.summary, event };
            mutated = true;
            break;
        }
        case 'propose': {
            r = getRecord(workspace, id, role);
            const key = payload.idempotencyKey;
            if (typeof key !== 'string' || !key.trim() || key.length > 180)
                fail('INVALID_IDEMPOTENCY', 'A nonempty idempotency key of at most 180 characters is required.');
            const prior = workspace.proposals.find(p => p.boardId === id && p.actor === role && p.idempotencyKey === key);
            if (prior) {
                if (JSON.stringify(prior.operation) !== JSON.stringify(payload.operation))
                    fail('IDEMPOTENCY_CONFLICT', 'That idempotency key was already used for a different operation.');
                result = prior;
                break;
            }
            expected(r, payload.expectedRevision);
            if (workspace.proposals.filter(p => p.status === 'pending').length >= 100)
                fail('PROPOSAL_LIMIT', 'Review pending proposals before submitting more.');
            const preview = payload.operation?.type === 'undo' ? (() => { if (!r.undo.length)
                fail('EMPTY_HISTORY', 'Nothing to undo.'); return { summary: `Undo: ${r.undo.at(-1).summary}`, affected: [] }; })() : applyOperation(r.board, payload.operation);
            const p = { id: uid('proposal'), boardId: id, baseRevision: r.board.revision,
                reviewPolicyRevision: readReviewPolicy(r).revision, actor: role,
                at: new Date().toISOString(), status: 'pending', idempotencyKey: key,
                operation: clone(payload.operation), summary: preview.summary, affected: preview.affected };
            workspace.proposals.push(p);
            while (workspace.proposals.length > 300) {
                const index = workspace.proposals.findIndex(x => x.status !== 'pending');
                if (index < 0)
                    break;
                workspace.proposals.splice(index, 1);
            }
            result = p;
            mutated = true;
            break;
        }
        case 'listProposals': {
            if (id)
                getRecord(workspace, id, role);
            result = workspace.proposals.filter(p => (!id || p.boardId === id) && (role === 'human' || workspace.boards[p.boardId]?.agentAccess)).map(p =>
                ({ ...p, operation: undefined, bindingTransition: undefined }));
            break;
        }
        case 'getProposal': {
            const p = workspace.proposals.find(p => p.id === payload.proposalId);
            if (!p)
                fail('NOT_FOUND', 'Proposal not found.');
            getRecord(workspace, p.boardId, role);
            result = p.bindingTransition && role === 'agent'
                ? { ...p, operation: undefined, bindingTransition: undefined } : p;
            break;
        }
        case 'accept':
        case 'reject': {
            requireHuman(role);
            const p = workspace.proposals.find(p => p.id === payload.proposalId);
            if (!p)
                fail('NOT_FOUND', 'Proposal not found.');
            r = getRecord(workspace, p.boardId, role);
            if (p.status !== 'pending')
                fail('PROPOSAL_CLOSED', `This proposal is ${p.status}; create a fresh proposal to proceed.`);
            if (method === 'reject') {
                p.status = 'rejected';
                discardCapturedTransitionSource(p);
                p.resolvedAt = new Date().toISOString();
                result = p;
                mutated = true;
                break;
            }
            expected(r, p.baseRevision);
            if ((p.reviewPolicyRevision ?? 0) !== readReviewPolicy(r).revision)
                fail('STALE_POLICY', 'The board review policy changed after this proposal was saved.');
            if (p.bindingTransition && capability !== transitionAuthority)
                fail('TRANSITION_REVIEW_REQUIRED', 'This saved unlink/rebind intent requires its verified owner approval path.');
            if (p.operation.type === 'undo') {
                const entry = r.undo.pop();
                if (!entry)
                    fail('EMPTY_HISTORY', 'Nothing to undo.');
                r.board = applyPatch(r.board, entry.patch, 'before');
                const retiredReviewScopes = retireRemovedReviewScopes(r);
                r.redo.push(entry);
                const event = { id: uid('event'), at: new Date().toISOString(), kind: 'undo', summary: `Undid: ${entry.summary}`, actor: 'human', revision: r.board.revision, proposalId: p.id, referenceId: entry.id };
                if (retiredReviewScopes.length) { event.retiredReviewScopes = retiredReviewScopes; event.reviewPolicyRevision = r.reviewPolicy.revision; }
                archive(r, event);
                markStale(workspace, p.boardId, p.id);
                result = { board: r.board, summary: event.summary };
            }
            else
                result = commit(workspace, r, p.operation, p.actor, p.id,
                    p.bindingTransition && capability === transitionAuthority);
            p.status = 'committed';
            p.resolvedAt = new Date().toISOString();
            p.committedRevision = r.board.revision;
            if (p.bindingTransition && capability === transitionAuthority) {
                const t = p.bindingTransition;
                const receipts = workspace.bindingTransitionReceipts ??= [];
                receipts.push({
                    format: 'nobodyworld.hierarchy-board.repository-binding-transition-receipt.v1',
                    proposalId: p.id, boardId: p.boardId, nodeId: t.intent.nodeId,
                    action: t.intent.action, baseRevision: p.baseRevision,
                    committedRevision: r.board.revision,
                    previousRef: clone(t.intent.previousRef), nextRef: clone(t.intent.nextRef),
                    source: clone(t.intent.source),
                    priorObservationSha256: t.previousObservationSha256,
                    nextObservationSha256: t.nextObservationSha256,
                    intentSha256: t.fingerprint,
                });
                if (receipts.length > 80) receipts.splice(0, receipts.length - 80);
                discardCapturedTransitionSource(p);
            }
            mutated = true;
            break;
        }
        case 'export':
            r = getRecord(workspace, id, role);
            result = clone(r.board);
            break;
        default: fail('UNKNOWN_METHOD', `Unsupported workspace method “${method}”.`);
    }
    if (mutated)
        workspace.sequence++;
    return { workspace, result: clone(result), mutated };
}
export function createService(store, role = 'human') {
    const protocol = createRepositoryTransitionProtocol(store, role, dispatch, transitionAuthority);
    return { async call(method, payload = {}) {
        if (method === 'proposeBindingTransition') return protocol.propose(payload);
        if (method === 'acceptBindingTransition') return protocol.accept(payload);
        return store.transact(workspace => dispatch(workspace, method, payload, role));
    } };
}
