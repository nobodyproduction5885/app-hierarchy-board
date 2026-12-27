import type { Board } from '../../packages/contracts/index';
import type { ApplyImport, Propose, WorkspaceClient, WorkspaceReader } from '../../react/client';

// Compiled, never invoked. Only actual human read projections are available.
export async function assertReaderContract(client: WorkspaceReader) {
  const boards = await client.call('listBoards');
  const first = boards[0];
  if (first) {
    const record = await client.call('getBoard', { boardId: first.id });
    const board: Board = record.board;
    const retained: number = record.undo.length + record.redo.length;
    const summary: string | undefined = record.history[0]?.summary;
    const proposals = await client.call('listProposals', { boardId: first.id });
    void [board, retained, summary, proposals[0]?.status];
    // @ts-expect-error raw proposal operations are not consumed by read views
    void proposals[0]?.operation;
    // @ts-expect-error idempotency transport details are not presentation data
    void proposals[0]?.idempotencyKey;
  }
  // @ts-expect-error a label is not a board ID payload
  await client.call('getBoard', { label: 'Same label' });
  // @ts-expect-error proposals must be scoped to the selected board
  await client.call('listProposals');
  // @ts-expect-error no caller-supplied authority
  await client.call('getBoard', { boardId: 'board-parity', role: 'human' });
  // @ts-expect-error no mutation surface
  await client.call('commit', { boardId: 'board-parity', expectedRevision: 0 });
  // @ts-expect-error no approval surface
  await client.call('accept', { proposalId: 'proposal' });
  // @ts-expect-error no rejection surface
  await client.call('reject', { proposalId: 'proposal' });
  // @ts-expect-error no proposal creation
  await client.call('propose', { boardId: 'board-parity' });
  // @ts-expect-error exact operations require the explicit human review client
  await client.call('getProposal', { proposalId: 'proposal' });
  // @ts-expect-error no history actions
  await client.call('undo', { boardId: 'board-parity', expectedRevision: 0 });
  // @ts-expect-error no agent permission changes
  await client.call('setAgentAccess', { boardId: 'board-parity', enabled: true });
}

// Compiled only: direct writes stay narrow; gated operations use four existing RPCs.
export async function assertMutationContract(client: WorkspaceClient) {
  const scope = { boardId: 'board-parity', expectedRevision: 3 };
  const result = await client.call('commit', { ...scope, operation: { type: 'renameBoard', name: 'Renamed' } });
  const revision: number = result.board.revision;
  await client.call('undo', scope);
  await client.call('redo', scope);
  void revision;
  // @ts-expect-error exact revision is required
  await client.call('commit', { boardId: scope.boardId, operation: { type: 'renameBoard', name: 'Missing revision' } });
  // @ts-expect-error history actions also require an exact revision
  await client.call('undo', { boardId: scope.boardId });
  // @ts-expect-error caller-supplied role is not authority
  await client.call('commit', { ...scope, role: 'human', operation: { type: 'renameBoard', name: 'Spoofed' } });
  // @ts-expect-error edit cannot alter stable identity
  await client.call('commit', { ...scope, operation: { type: 'edit', id: 'alpha', changes: { id: 'replacement' } } });
  // @ts-expect-error approval-gated operations remain outside this slice
  await client.call('commit', { ...scope, operation: { type: 'delete', ids: ['alpha'] } });
  // @ts-expect-error structural moves never use direct commit
  await client.call('commit', { ...scope, operation: { type: 'move', ids: ['alpha'], parentId: null } });
  const proposed = await client.call('propose', { ...scope, idempotencyKey: 'ui-test', operation: { type: 'move', ids: ['alpha'], parentId: 'delivery' } });
  const exact = await client.call('getProposal', { proposalId: proposed.id });
  const accepted = await client.call('accept', { proposalId: exact.id });
  const rejected = await client.call('reject', { proposalId: 'another-proposal' });
  const approvedBoard: Board = accepted.board;
  const resolvedStatus: string = rejected.status;
  await client.call('propose', { ...scope, idempotencyKey: 'ui-delete', operation: { type: 'delete', ids: ['alpha'] } });
  await client.call('propose', { ...scope, idempotencyKey: 'ui-merge', operation: { type: 'merge', sourceId: 'planning', targetId: 'delivery' } });
  void [approvedBoard, resolvedStatus, exact.operation];
  // @ts-expect-error idempotency and an exact operation are mandatory
  await client.call('propose', scope);
  // @ts-expect-error proposing requires the current revision
  await client.call('propose', { boardId: scope.boardId, idempotencyKey: 'missing-revision', operation: { type: 'delete', ids: ['alpha'] } });
  // @ts-expect-error direct merge commits remain excluded
  await client.call('commit', { ...scope, operation: { type: 'merge', sourceId: 'planning', targetId: 'delivery' } });
  // @ts-expect-error proposal payloads cannot grant caller authority
  await client.call('propose', { ...scope, role: 'human', idempotencyKey: 'spoofed', operation: { type: 'delete', ids: ['alpha'] } });
  // @ts-expect-error review payloads cannot grant caller authority
  await client.call('getProposal', { proposalId: exact.id, actor: 'human' });
  // @ts-expect-error acceptance does not consume caller approval fields
  await client.call('accept', { proposalId: exact.id, approved: true });
  // @ts-expect-error rejection does not consume caller roles
  await client.call('reject', { proposalId: exact.id, role: 'human' });
  await client.call('propose', { ...scope, idempotencyKey: 'canvas', operation: { type: 'move', ids: ['alpha'], parentId: 'delivery', positions: { alpha: { x: 1, y: 2 } } } });
  await client.call('commit', { ...scope, operation: { type: 'position', positions: { alpha: { x: 5, y: 20 } } } });
  await client.call('commit', { ...scope, operation: { type: 'resize', id: 'planning', width: 500, height: 400 } });
  await client.call('commit', { ...scope, operation: { type: 'collapse', id: 'planning', collapsed: true } });
  await client.call('commit', { ...scope, operation: { type: 'tidy' } });
  // @ts-expect-error layout writes require the exact revision
  await client.call('commit', { boardId: scope.boardId, operation: { type: 'tidy' } });
  await client.call('propose', { ...scope, idempotencyKey: 'import', operation: { type: 'import', board: approvedBoard, mode: 'replace' } });
  await client.call('propose', { ...scope, idempotencyKey: 'profile', operation: { type: 'profile', profile: {}, schema: { type: 'array' } } });
  // @ts-expect-error no layout proposal authoring in this slice
  await client.call('propose', { ...scope, idempotencyKey: 'layout', operation: { type: 'position', positions: { alpha: { x: 1, y: 2 } } } });
  const created: Board = await client.call('createBoard', { name: 'New board' });
  const duplicated: Board = await client.call('duplicateBoard', { boardId: created.id });
  const portable: Board = await client.call('export', { boardId: duplicated.id });
  const access: boolean = (await client.call('setAgentAccess', { boardId: scope.boardId, enabled: true })).enabled;
  const backupPath: string = (await client.call('backup', {})).path;
  void [portable, access, backupPath];
  // @ts-expect-error lifecycle payloads cannot supply role authority
  await client.call('createBoard', { name: 'New board', role: 'human' });
  // @ts-expect-error duplicate follows existing fresh-record semantics, with no name override
  await client.call('duplicateBoard', { boardId: scope.boardId, name: 'Override' });
  // @ts-expect-error caller approval cannot authorize access changes
  await client.call('setAgentAccess', { boardId: scope.boardId, enabled: true, approved: true });
  // @ts-expect-error access must be an explicit boolean
  await client.call('setAgentAccess', { boardId: scope.boardId, enabled: 'true' });
  // @ts-expect-error backup has no caller-controlled destination or authority
  await client.call('backup', { path: 'injected', role: 'human' });
  // @ts-expect-error export selects by stable board ID
  await client.call('export', { name: 'Ambiguous label' });
  const imported: Board = (await client.call('importNew', { board: portable, name: 'Imported hierarchy' })).board;
  void imported;
  // @ts-expect-error no direct import commit
  await client.call('commit', { ...scope, operation: { type: 'import', board: portable, mode: 'replace' } });
  // @ts-expect-error no direct profile commit
  await client.call('commit', { ...scope, operation: { type: 'profile', profile: {} } });
  // @ts-expect-error importNew cannot carry caller authority
  await client.call('importNew', { board: portable, name: 'Imported hierarchy', approved: true });
  // @ts-expect-error deletion remains outside this slice
  await client.call('deleteBoard', { boardId: scope.boardId });
}

// Only the canvas callback widens move authoring to positions. Ordinary forms
// reject even pre-built payloads, not merely excess object-literal properties.
export async function assertFormProposalContract(propose: Propose) {
  const request = { boardId: 'board-parity', expectedRevision: 3, idempotencyKey: 'form',
    operation: { type: 'move' as const, ids: ['alpha'], parentId: 'delivery', positions: { alpha: { x: 1, y: 2 } } } };
  // @ts-expect-error canvas positions are unavailable to ordinary approval forms
  await propose(request);
  // @ts-expect-error ordinary structural forms cannot author profile operations
  await propose({ ...request, operation: { type: 'profile', profile: {} } });
  const imported = { ...request, operation: { type: 'import' as const, board: {} as Board, mode: 'replace' as const } };
  // @ts-expect-error ordinary structural forms cannot author import operations
  await propose(imported);
}

export async function assertImportContract(apply: ApplyImport, reader: WorkspaceReader) {
  await apply({ method: 'importNew', board: {} as Board });
  await apply({ method: 'importProposal', boardId: 'board', expectedRevision: 2, idempotencyKey: 'profile', operation: { type: 'profile', profile: {} } });
  // @ts-expect-error captured revision required for existing boards
  await apply({ method: 'importProposal', boardId: 'board', idempotencyKey: 'profile', operation: { type: 'profile', profile: {} } });
  // @ts-expect-error import-specific authoring does not permit structural operations
  await apply({ method: 'importProposal', boardId: 'board', expectedRevision: 2, idempotencyKey: 'delete', operation: { type: 'delete', ids: ['id'] } });
  // @ts-expect-error readers cannot import boards
  await reader.call('importNew', { board: {} as Board, name: 'Test' });
}
