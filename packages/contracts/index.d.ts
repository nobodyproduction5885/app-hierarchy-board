/** Product contracts. No Tauri, renderer, SQLite, or MCP imports. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type NodeKind = 'item' | 'container';
export type Color = 'blue' | 'violet' | 'teal' | 'amber' | 'rose' | 'slate';
export interface HierarchyNode {
  id: string;
  kind: NodeKind;
  label: string;
  parentId: string | null;
  data: { [key: string]: Json };
  notes?: string;
  tags?: string[];
  color?: Color;
  collapsed?: boolean;
  origins?: Json[];
}
export interface Position { x: number; y: number }
export interface Layout extends Position { width?: number; height?: number }
export interface Board {
  formatVersion: 1;
  id: string;
  name: string;
  revision: number;
  profile: Json;
  schema?: Json;
  nodes: HierarchyNode[];
  layout: Record<string, Layout>;
}
export type Operation =
  | { type: 'create'; node: HierarchyNode; position?: Position }
  | { type: 'edit'; id: string; changes: Partial<Pick<HierarchyNode, 'label' | 'data' | 'notes' | 'tags' | 'color'>> }
  | { type: 'move'; ids: string[]; parentId: string | null; positions?: Record<string, Position> }
  | { type: 'position'; positions: Record<string, Position> }
  | { type: 'resize'; id: string; width: number; height: number }
  | { type: 'collapse'; id: string; collapsed: boolean }
  | { type: 'merge'; sourceId: string; targetId: string }
  | { type: 'delete'; ids: string[] }
  | { type: 'tidy'; parentId?: string | null }
  | { type: 'renameBoard'; name: string }
  | { type: 'profile'; profile: Json; schema?: Json }
  | { type: 'import'; board: Board; mode: 'replace' | 'append' | 'update' };
export interface ProposalRequest {
  boardId: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: Operation | { type: 'undo' };
}
export type ProposalStatus = 'pending' | 'stale' | 'rejected' | 'committed';
export interface Proposal {
  /** Exact saved owner-only transition; evidence is never included in summaries. */
  bindingTransition?: {
    format: string;
    intent: {
      format: string;
      action: 'unlink' | 'rebind';
      nodeId: string;
      previousRef: { id: string; kind: string; namespace: string };
      nextRef: { id: string; kind: string; namespace: string } | null;
      previousObservation: { record?: { observedName?: string } };
      nextObservation: { record?: { observedName?: string } } | null;
    };
    fingerprint: string;
  };
  id: string;
  boardId: string;
  baseRevision: number;
  /** Optional on proposals saved before scoped review-policy adoption. */
  reviewPolicyRevision?: number;
  idempotencyKey: string;
  actor: 'human' | 'agent';
  at: string;
  status: ProposalStatus;
  summary: string;
  operation: ProposalRequest['operation'];
  affected: string[];
  resolvedAt?: string;
  committedRevision?: number;
}
