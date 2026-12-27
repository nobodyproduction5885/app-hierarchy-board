import { dispatch } from '../../packages/service/workspace.mjs';
import { parityWorkspace } from './parity-workspace.mjs';

// Synthetic setup only. Actual service operations supply retained history,
// proposal statuses, and merge origins; the renderer never performs these calls.
/** @returns {{version:number, sequence:number, boards:Record<string, import('../../react/client').HumanBoardRecord>, proposals:import('../../packages/contracts/index').Proposal[]}} */
export function readWorkspace() {
  let workspace = parityWorkspace();
  const boardId = 'board-parity';
  const second = structuredClone(workspace.boards[boardId]);
  second.board.id = 'board-second';
  const origin = second.board.nodes.find(node => node.id === 'planning');
  origin.notes = 'Origin notes <b>inert</b>';
  origin.tags = ['original'];
  workspace.boards['board-second'] = second;
  workspace.boards['board-empty'] = {
    board: { ...structuredClone(second.board), id: 'board-empty', name: 'Empty board', nodes: [], layout: {} },
    undo: [], redo: [], history: [], agentAccess: false,
  };
  function call(method, payload, role = 'human') {
    const next = dispatch(workspace, method, payload, role);
    workspace = next.workspace;
    return next.result;
  }
  function propose(key, role = 'human') {
    return call('propose', {
      boardId, expectedRevision: workspace.boards[boardId].board.revision,
      idempotencyKey: 'HIDDEN_IDEMPOTENCY_' + key,
      operation: { type: 'edit', id: 'beta', changes: { notes: 'HIDDEN_OPERATION_' + key } },
    }, role);
  }
  call('setAgentAccess', { boardId, enabled: true });
  const rejected = propose('rejected');
  call('reject', { proposalId: rejected.id });
  propose('stale');
  // Accepted notes are legitimate board content, unlike pending operation bodies.
  const committed = call('propose', {
    boardId, expectedRevision: 0, idempotencyKey: 'HIDDEN_IDEMPOTENCY_committed',
    operation: { type: 'edit', id: 'beta', changes: { notes: 'Reviewed note' } },
  });
  call('accept', { proposalId: committed.id });
  call('commit', { boardId, expectedRevision: 1,
    operation: { type: 'edit', id: 'beta', changes: { data: { source: 'beta', temporary: 'HIDDEN_PATCH' } } } });
  call('undo', { boardId, expectedRevision: 2 });
  propose('pending', 'agent');
  const secondMerge = call('propose', { boardId: 'board-second', expectedRevision: 0,
    idempotencyKey: 'fixture-second-merge',
    operation: { type: 'merge', sourceId: 'planning', targetId: 'delivery' } });
  call('accept', { proposalId: secondMerge.id });
  // Extra transport fields must not accidentally appear through object spreading.
  for (const entry of workspace.boards[boardId].history) entry.transportDetails = 'HIDDEN_TRANSPORT';
  for (const proposal of workspace.proposals) proposal.transportDetails = 'HIDDEN_TRANSPORT';
  return workspace;
}
