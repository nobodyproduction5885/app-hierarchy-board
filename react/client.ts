import { connect } from '../src/client.mjs';
import type { Board, Operation, Proposal } from '../packages/contracts/index';

/** Read projections of the existing human RPC, not a new domain model. */
export interface BoardSummary {
  id: string;
  name: string;
  revision: number;
  items: number;
  categories: number;
  unsorted: number;
  agentAccess: boolean;
}
export interface HistoryEntry {
  id: string;
  at: string;
  kind: 'commit' | 'undo' | 'redo' | 'policy';
  summary: string;
  actor: 'human' | 'agent';
  revision: number;
}
export type ReviewMode = 'standard' | 'review';
export interface ReviewPolicy {
  format: 'nobodyworld.hierarchy-board.review-policy.v1';
  revision: number;
  defaultMode: ReviewMode;
  overrides: Record<string, ReviewMode>;
}
export interface HumanBoardRecord {
  board: Board;
  reviewPolicy?: ReviewPolicy;
  // Only retained counts are consumed, never patch contents or authority.
  undo: readonly unknown[];
  redo: readonly unknown[];
  history: readonly HistoryEntry[];
  agentAccess: boolean;
}
export type ProposalSummary = Pick<Proposal,
  'id' | 'boardId' | 'baseRevision' | 'actor' | 'at' | 'status' | 'summary' |
  'resolvedAt' | 'committedRevision'>;
export interface WorkspaceReader {
  readonly mode: string;
  call(method: 'listBoards'): Promise<BoardSummary[]>;
  call(method: 'getBoard', payload: { boardId: string }): Promise<HumanBoardRecord>;
  call(method: 'listProposals', payload: { boardId: string }): Promise<ProposalSummary[]>;
}
export type DirectOperation = Extract<Operation, { type: 'create' | 'edit' | 'renameBoard' | 'position' | 'resize' | 'collapse' | 'tidy' }>;
export interface RevisionScope { boardId: string; expectedRevision: number }
export type HumanMutation = RevisionScope & (
  | { method: 'commit'; operation: DirectOperation }
  | { method: 'undo' | 'redo' }
);
export type Mutate = (request: HumanMutation) => Promise<boolean>;
export type LifecycleRequest = { method: 'createBoard'; name: string } | { method: 'duplicateBoard' };
// Ordinary forms cannot supply layout. Only the canvas proposal path exposes
// the existing move.positions payload; both paths use the same human review.
export type ProposedOperation =
  | (Omit<Extract<Operation, { type: 'move' }>, 'positions'> & { positions?: never })
  | Extract<Operation, { type: 'merge' | 'delete' }>;
export type ProposeRequest = RevisionScope & { operation: ProposedOperation; idempotencyKey: string };
export type Propose = (request: ProposeRequest) => Promise<boolean>;
export type RepositoryBindingProposeRequest = RevisionScope & {
  operation: Extract<Operation, { type: 'edit' }>; idempotencyKey: string;
};
export type RepositoryBindingPropose = (request: RepositoryBindingProposeRequest) => Promise<boolean>;
export type RepositoryTransitionRequest = RevisionScope & {
  idempotencyKey: string; planText: string; sourceText: string | null; definitionsText: string;
};
export type RepositoryTransitionPropose = (request: RepositoryTransitionRequest) => Promise<boolean>;
export type CanvasProposeRequest = RevisionScope & {
  operation: Extract<Operation, { type: 'move' | 'merge' }>; idempotencyKey: string;
};
export type CanvasPropose = (request: CanvasProposeRequest) => Promise<boolean>;
export type ImportOperation = Extract<Operation, { type: 'import' | 'profile' }>;
export type ImportRequest = { method: 'importNew'; board: Board } |
  (RevisionScope & { method: 'importProposal'; operation: ImportOperation; idempotencyKey: string });
export type ApplyImport = (request: ImportRequest) => Promise<boolean>;
// Validation borrows the same synchronous busy boundary as mutations. The
// returned release belongs only to that validation and is safe to call once.
export type BeginImportValidation = () => (() => void) | null;
export type ResolveProposal = (method: 'accept' | 'reject' | 'acceptBindingTransition', proposal: Proposal) => Promise<boolean>;
export interface WorkspaceClient extends WorkspaceReader {
  readonly info?: unknown;
  call(method: 'listBoards'): Promise<BoardSummary[]>;
  call(method: 'getBoard', payload: { boardId: string }): Promise<HumanBoardRecord>;
  call(method: 'listProposals', payload: { boardId: string }): Promise<ProposalSummary[]>;
  call(method: 'commit', payload: RevisionScope & { operation: DirectOperation }): Promise<{ board: Board; summary: string; changed: boolean }>;
  call(method: 'undo' | 'redo', payload: RevisionScope): Promise<{ board: Board; summary: string }>;
  call(method: 'propose', payload: RevisionScope & { operation: ProposedOperation | CanvasProposeRequest['operation'] | ImportOperation | Extract<Operation, { type: 'create' | 'edit' }> | RepositoryBindingProposeRequest['operation']; idempotencyKey: string }): Promise<Proposal>;
  call(method: 'getProposal', payload: { proposalId: string }): Promise<Proposal>;
  call(method: 'proposeBindingTransition', payload: RepositoryTransitionRequest): Promise<Proposal>;
  call(method: 'acceptBindingTransition', payload: { proposalId: string }):
    Promise<{ board: Board; summary: string; changed?: boolean }>;
  call(method: 'accept', payload: { proposalId: string }): Promise<{ board: Board; summary: string; changed?: boolean }>;
  call(method: 'reject', payload: { proposalId: string }): Promise<Proposal>;
  call(method: 'createBoard', payload: { name: string }): Promise<Board>;
  call(method: 'importNew', payload: { board: Board; name: string }): Promise<{ board: Board; summary: string; changed: boolean }>;
  call(method: 'duplicateBoard' | 'export', payload: { boardId: string }): Promise<Board>;
  call(method: 'setAgentAccess', payload: { boardId: string; enabled: boolean }): Promise<{ enabled: boolean }>;
  call(method: 'setReviewPolicy', payload: RevisionScope & {
    expectedPolicyRevision: number; scopeNodeId: string | null;
    mode: ReviewMode | 'inherit';
  }): Promise<ReviewPolicy>;
  call(method: 'backup', payload: Record<string, never>): Promise<{ path: string }>;
}
// The unchanged transport selects browser/connected/desktop and enforces roles.
// These are human UI calls, not credentials or authority granted to an agent.
export const connectReader: () => Promise<WorkspaceClient> = connect;
