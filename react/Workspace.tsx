import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, KeyboardEvent, ReactNode } from 'react';
import { Button, Select } from '@nobodyworld/ui-react/forms';
import { EmptyState } from '@nobodyworld/ui-react/feedback';
import { counts, depthOf, descendantItemCounts, descendants, nodeIndex, pathOf, topmostIds, uid } from '../packages/core/model.mjs';
import type { Board, HierarchyNode, Position, Proposal } from '../packages/contracts/index';
import type { ApplyImport, BeginImportValidation, BoardSummary, CanvasPropose, HumanBoardRecord, Mutate, Propose, ProposalSummary, RepositoryBindingPropose, RepositoryTransitionPropose, ResolveProposal, RevisionScope, ReviewMode } from './client';
import { Canvas, SIDEBAR_DRAG_TYPE } from './Canvas';
import type { SidebarDrag } from './Canvas';
import { MutationForm } from './MutationForm';
import type { Editor } from './MutationForm';
import { ApprovalForm } from './ApprovalForm';
import type { ApprovalDraft } from './ApprovalForm';
import { ProposalReview } from './ProposalReview';
import { Details, HistoryPanel, ProposalsPanel } from './ReadPanels';
import { BoardLifecycleForm } from './BoardLifecycleForm';
import type { Lifecycle } from './BoardLifecycleForm';
import { BoardSettings } from './BoardSettings';
import { ImportForm } from './ImportForm';
import { RepositoryBindingForm } from './RepositoryBindingForm';
import { RepositoryTransitionForm } from './RepositoryTransitionForm';
import { readableChoices } from './choice-labels.mjs';

type Panel = 'canvas' | 'list' | 'history' | 'proposals' | 'settings';
type CanvasDrop = RevisionScope & { ids: string[]; parentId: string; positions: Record<string, Position>; idempotencyKey: string };
type Filter = 'all' | 'item' | 'container' | 'unsorted';
type Choose = (id: string, additive: boolean) => void;
const filters = [
  { value: 'all', label: 'All nodes' }, { value: 'container', label: 'Categories' },
  { value: 'item', label: 'Items' }, { value: 'unsorted', label: 'Unsorted items' },
];
// A non-modal native dialog behaves as a fixed-position editor drawer instead
// of joining document flow. Canvas stays visible, while Workspace disables
// writes behind the editor. Read-only Refresh remains available.
function WorkspaceDialog({ title, wide = false, busy, onCancel, restoreFocus, restoreScroll, children }: {
  title: string; wide?: boolean; busy: boolean; onCancel: () => void;
  restoreFocus: HTMLElement | null; restoreScroll: number; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (!element.open) element.show();
    // Native dialog autofocus may otherwise scroll the entire document rather
    // than the drawer. Keep the canvas at the initiating viewport position.
    const firstField = element.querySelector<HTMLElement>('[data-initial-focus], input, textarea, select') ??
      element.querySelector<HTMLElement>('button');
    firstField?.focus({ preventScroll: true });
    window.scrollTo(0, restoreScroll);
    return () => {
      if (element.open) element.close();
      // React may not have re-enabled the launching control until this commit
      // finishes. Restore focus on the next frame, without scrolling the board.
      requestAnimationFrame(() => {
        if (restoreFocus?.isConnected && !restoreFocus.matches(':disabled')) {
          restoreFocus.focus({ preventScroll: true });
        }
      });
    };
  }, []);
  const escape = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    // Never dismiss an in-flight write or owner approval before status is known.
    if (!busy) onCancel();
  };
  return <dialog ref={ref} className={`workspace-dialog${wide ? ' workspace-dialog-wide' : ''}`}
    aria-label={title} aria-modal={false} onKeyDown={escape} onCancel={event => {
      event.preventDefault();
      if (!busy) onCancel();
    }}><button type="button" className="workspace-dialog-close" aria-label={`Close ${title}`}
      disabled={busy} onClick={() => { if (!busy) onCancel(); }}>×</button>{children}</dialog>;
}
// Native buttons supply Enter/Space. Explicit modified activation makes Shift
// additive for keyboard users, matching the existing renderer's Shift-click.
function shiftActivation(event: KeyboardEvent<HTMLButtonElement>, id: string, choose: Choose) {
  if (event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    choose(id, true);
  }
}
// Canvas keyboard actions are selection commands, not global button/menu keys.
// Canvas node handles intentionally expose role="button": retain their shortcuts,
// while native toolbar, Explorer, navigation and disclosure controls keep focus.
function canUseSelectionShortcut(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('.react-canvas [data-drag-handle]')) return true;
  return !target.closest('button, a, summary, [aria-haspopup], [role="button"], [role="link"], ' +
    '[role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], ' +
    '[role="switch"], [role="slider"], [role="spinbutton"], [role="combobox"], ' +
    '[role="listbox"], [role="treeitem"]');
}
type BeginSidebarDrag = (id: string, event: ReactDragEvent<HTMLButtonElement>) => void;
// Canvas Explorer rows remain keyboard-accessible selection buttons and also
// supply a native drag ghost. The drag payload carries no write authority.
function NodeButton({ node, selected, choose, children, context, busy, dragSource = false, beginDrag, endDrag }: {
  node: HierarchyNode; selected: boolean; choose: Choose; children?: ReactNode; context?: string; busy: boolean;
  dragSource?: boolean; beginDrag?: BeginSidebarDrag; endDrag?: () => void;
}) {
  return <button type="button" className="node-button" aria-pressed={selected} disabled={busy}
    draggable={dragSource && !busy} aria-description={dragSource ?
      'Drag onto a category on the canvas. Keyboard: select, then Move selected nodes.' : undefined}
    aria-label={`${node.label}, ${node.kind === 'container' ? 'Category' : 'Item'}, ID ${node.id}${context ? `. ${context}` : ''}`}
    onDragStart={event => {
      if (!dragSource || busy || !beginDrag) { event.preventDefault(); return; }
      beginDrag(node.id, event);
    }}
    onDragEnd={endDrag}
    onClick={event => choose(node.id, event.shiftKey)}
    onKeyDown={event => shiftActivation(event, node.id, choose)}>
    <span>{node.label}</span>{children}<code>{node.id}</code>
  </button>;
}
function CategoryTree({ board, categories, selected, choose, busy, dragSource, beginDrag, endDrag,
  collapsed, toggle, matches, searching }: {
  board: Board; categories: Map<string | null, HierarchyNode[]>; selected: Set<string>; choose: Choose; busy: boolean;
  dragSource: boolean; beginDrag: BeginSidebarDrag; endDrag: () => void;
  collapsed: Set<string>; toggle: (id: string) => void; matches: Set<string> | null; searching: boolean;
}) {
  function branch(parentId: string | null): ReactNode {
    const children = (categories.get(parentId) ?? []).filter(node => !matches || matches.has(node.id));
    return children.length ? <ul>{children.map(node => node.kind === 'container' ?
      <li key={node.id} data-category-id={node.id}>
        <NodeButton node={node} selected={selected.has(node.id)} choose={choose} busy={busy}
          dragSource={dragSource} beginDrag={beginDrag} endDrag={endDrag}>
          <small>{counts(board, node.id).items} items</small>
        </NodeButton>
        {categories.get(node.id)?.length ? <span className="explorer-disclosure">
          <button type="button" disabled={busy || searching}
            aria-label={`${collapsed.has(node.id) && !searching ? 'Expand' : 'Collapse'} ${node.label} in Explorer`}
            aria-expanded={searching || !collapsed.has(node.id)}
            onClick={() => toggle(node.id)}>{collapsed.has(node.id) && !searching ? '+' : '−'}</button>
        </span> : null}
        {searching || !collapsed.has(node.id) ? branch(node.id) : null}
      </li> : <li key={node.id} data-tree-item-id={node.id}>
        <NodeButton node={node} selected={selected.has(node.id)} choose={choose} busy={busy}
          dragSource={dragSource} beginDrag={beginDrag} endDrag={endDrag} />
      </li>)}</ul> : null;
  }
  return <div className="category-tree">{branch(null) ??
    <p className="muted">{searching ? 'No matching categories or items.' : 'No categories yet.'}</p>}</div>;
}
function ancestorIds(index: Map<string, HierarchyNode>, id: string): Set<string> {
  const ancestors = new Set<string>();
  let parent = index.get(id)?.parentId ?? null;
  while (parent && !ancestors.has(parent)) {
    ancestors.add(parent);
    parent = index.get(parent)?.parentId ?? null;
  }
  return ancestors;
}
export function Workspace({ record, boards, proposals, onBoardChange, busy, saving, mutate,
  propose, proposeCanvas, isBusy, reviewProposal, resolveProposal, reviewed, closeReview,
  mode, lifecycle, exportBoard, copyBoard, setAgentAccess, setReviewPolicy, persistStorage, backup, copyConfig,
  agentConfig, connectionFile, beginImportValidation, applyImport, proposeBinding, proposeTransition }: {
  record: HumanBoardRecord; boards: BoardSummary[]; proposals: ProposalSummary[]; onBoardChange: (id: string) => void;
  busy: boolean; saving: boolean; mutate: Mutate;
  proposeCanvas: CanvasPropose; isBusy: () => boolean;
  propose: Propose; reviewProposal: (proposalId: string) => Promise<void>; resolveProposal: ResolveProposal;
  reviewed: Proposal | null; closeReview: () => void;
  mode: string; lifecycle: Lifecycle;
  exportBoard: () => Promise<boolean>; copyBoard: () => Promise<boolean>;
  setAgentAccess: (enabled: boolean) => Promise<boolean>;
  setReviewPolicy: (scopeNodeId: string | null, mode: ReviewMode | 'inherit', expectedPolicyRevision: number) => Promise<boolean>;
  persistStorage: () => Promise<boolean>; backup: () => Promise<boolean>; copyConfig: () => Promise<boolean>;
  agentConfig: string | null; connectionFile: string | null;
  beginImportValidation: BeginImportValidation; applyImport: ApplyImport;
  proposeBinding: RepositoryBindingPropose; proposeTransition: RepositoryTransitionPropose;
}) {
  const board = record.board;
  const [panel, setPanel] = useState<Panel>('canvas');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [isReviewInboxOpen, setReviewInboxOpen] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [createdNode, setCreatedNode] = useState<{ id: string; boardId: string; baseRevision: number } | null>(null);
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [importing, setImporting] = useState(false);
  const [binding, setBinding] = useState<{ nodeId: string; boardId: string; revision: number } | null>(null);
  const [transition, setTransition] = useState<{ nodeId: string; boardId: string; revision: number } | null>(null);
  const [approvalDraft, setApprovalDraft] = useState<ApprovalDraft | null>(null);
  const [canvasDrop, setCanvasDrop] = useState<CanvasDrop | null>(null);
  const [sidebarDrag, setSidebarDrag] = useState<SidebarDrag | null>(null);
  const [explorerCollapsed, setExplorerCollapsed] = useState<Set<string>>(() => new Set());
  const [gesturing, setGesturing] = useState(false);
  const gesture = useRef(false);
  const modal = useRef(false);
  // A refreshed revision invalidates the draft's basis; it is never rebased.
  const currentEditor = editor?.revision === board.revision ? editor : null;
  const currentDraft = approvalDraft?.revision === board.revision ? approvalDraft : null;
  const currentDrop = canvasDrop?.expectedRevision === board.revision && canvasDrop.boardId === board.id ? canvasDrop : null;
  const currentBinding = binding?.boardId === board.id && binding.revision === board.revision ? binding : null;
  const currentTransition = transition?.boardId === board.id && transition.revision === board.revision ? transition : null;
  useEffect(() => { if (binding && !currentBinding) setBinding(null); }, [binding, currentBinding]);
  useEffect(() => { if (transition && !currentTransition) setTransition(null); }, [transition, currentTransition]);
  // A direct Create/Edit can become a saved proposal under a stricter policy.
  // Close its editor instead of selecting a node that does not exist yet.
  useEffect(() => { if (reviewed && editor) setEditor(null); }, [reviewed?.id]);
  const approvalOpen = !!currentDraft || !!reviewed || !!currentDrop;
  const controlsDisabled = busy || !!currentEditor || creatingBoard || importing || !!currentBinding || !!currentTransition || approvalOpen || gesturing;
  modal.current = !!currentEditor || creatingBoard || importing || !!currentBinding || !!currentTransition || approvalOpen;
  const isInboxVisible = !!reviewed || (isReviewInboxOpen && !modal.current);
  const blocked = () => isBusy() || busy || modal.current;
  const inputBlocked = () => blocked() || gesture.current || !!sidebarDrag;
  const search = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLElement>(null);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const reviewInboxTrigger = useRef<HTMLButtonElement>(null);
  // A drag must not resize the canvas mid-pointer-gesture just because
  // selecting its source opens the inspector. Freeze the pre-gesture layout.
  const gestureDetails = useRef(false);
  const dialogFocus = useRef<HTMLElement | null>(null);
  const dialogScroll = useRef(0);
  function rememberDialogOrigin() {
    dialogFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogScroll.current = window.scrollY;
  }

  // These are presentation projections, using the existing pure hierarchy helpers.
  const presentation = useMemo(() => {
    const index = nodeIndex(board) as Map<string, HierarchyNode>;
    const categories = new Map<string | null, HierarchyNode[]>();
    for (const node of board.nodes) {
      // Preserve the categorized item inventory in Explorer. Root items
      // remain in Unsorted instead of being silently hidden from both views.
      if (node.kind === 'container' || node.parentId !== null) {
        const siblings = categories.get(node.parentId) ?? [];
        siblings.push(node);
        categories.set(node.parentId, siblings);
      }
    }
    const itemCounts = descendantItemCounts(board, index) as Map<string, number>;
    const rows = (descendants(board, null) as string[]).map(id => ({
      node: index.get(id)!, depth: depthOf(board, id, index), path: pathOf(board, id, index),
      contents: index.get(id)!.kind === 'container' ? (itemCounts.get(id) ?? 0) : null,
    }));
    return { index, rows, categories, itemCounts, totals: counts(board) };
  }, [board]);

  useEffect(() => {
    setSelection(previous => new Set([...previous].filter(id => presentation.index.has(id))));
  }, [presentation]);

  // The save callback runs after App refreshes, possibly from the old render.
  // Resolve only against the current board; never replay or invent a saved node.
  useEffect(() => {
    if (!createdNode || busy || board.revision <= createdNode.baseRevision) return;
    const node = createdNode.boardId === board.id ? presentation.index.get(createdNode.id) : undefined;
    if (node) {
      setQuery('');
      setFilter('all');
      setSelection(new Set([node.id]));
      setDetailsOpen(true);
      setExplorerCollapsed(previous => {
        const next = new Set(previous);
        for (const parent of ancestorIds(presentation.index, node.id)) next.delete(parent);
        return next;
      });
      if (node.kind === 'item' && node.parentId === null) setNavigationOpen(true);
    }
    setCreatedNode(null);
  }, [createdNode, busy, board, presentation]);

  const normalized = query.trim().toLocaleLowerCase();
  const matches = (node: HierarchyNode) => !normalized || node.label.toLocaleLowerCase().includes(normalized) ||
    !!node.tags?.some(tag => tag.toLocaleLowerCase().includes(normalized));
  const explorerMatches = useMemo(() => {
    if (!normalized) return null;
    const allowed = new Set<string>();
    for (const node of board.nodes) {
      if (!node.label.toLocaleLowerCase().includes(normalized) &&
        !node.tags?.some(tag => tag.toLocaleLowerCase().includes(normalized))) continue;
      let current: HierarchyNode | undefined = node;
      while (current && !allowed.has(current.id)) {
        allowed.add(current.id);
        current = current.parentId ? presentation.index.get(current.parentId) : undefined;
      }
    }
    return allowed;
  }, [board, normalized, presentation.index]);
  function toggleExplorer(id: string) {
    setExplorerCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  useEffect(() => { setExplorerCollapsed(new Set()); }, [board.id]);
  const rows = presentation.rows.filter(({ node }) => matches(node) && (
    panel === 'canvas' || filter === 'all' || node.kind === filter || (filter === 'unsorted' && node.kind === 'item' && node.parentId === null)
  ));
  const visibleIds = new Set(rows.map(({ node }) => node.id));
  const selected = [...selection].flatMap(id => {
    const node = presentation.index.get(id);
    return node ? [node] : [];
  });
  const detailsVisible = gesturing ? gestureDetails.current : detailsOpen && selected.length > 0;
  const hiddenSelected = selected.filter(node => !visibleIds.has(node.id)).length;
  const unsorted = board.nodes.filter(node => node.kind === 'item' && node.parentId === null && matches(node));
  const pendingRequests = proposals.filter(proposal => proposal.status === 'pending');
  const pending = pendingRequests.length;
  // Keep the selected node discoverable when globally collapsing its ancestors.
  // This is an Explorer-only projection; the board's collapsed flags and
  // persisted hierarchy history are not changed.
  const selectedAncestors = new Set<string>();
  for (const id of selection) {
    for (const parent of ancestorIds(presentation.index, id)) selectedAncestors.add(parent);
  }
  const expandableCategories = board.nodes.filter(node => node.kind === 'container' &&
    (presentation.categories.get(node.id)?.length ?? 0) > 0).map(node => node.id);
  const collapsibleCategories = expandableCategories.filter(id => !selectedAncestors.has(id));
  const isExplorerFullyCollapsed = collapsibleCategories.length > 0 &&
    collapsibleCategories.every(id => explorerCollapsed.has(id));
  function handleExplorerToggleAll() {
    if (inputBlocked() || normalized || !collapsibleCategories.length) return;
    setExplorerCollapsed(isExplorerFullyCollapsed ? new Set() : new Set(collapsibleCategories));
  }
  // Selecting an item from Canvas/List after a collapse also reveals its path.
  useEffect(() => {
    if (![...selectedAncestors].some(id => explorerCollapsed.has(id))) return;
    setExplorerCollapsed(previous => {
      const next = new Set(previous);
      for (const id of selectedAncestors) next.delete(id);
      return next;
    });
  }, [selection, presentation.index]);
  // Review is a transient drawer. Restore keyboard focus after any resolution
  // or Cancel, including an externally refreshed/stale proposal.
  const hadActiveReview = useRef(false);
  useEffect(() => {
    if (reviewed) {
      hadActiveReview.current = true;
      document.getElementById('review-inbox')?.focus({ preventScroll: true });
    } else if (hadActiveReview.current) {
      hadActiveReview.current = false;
      reviewInboxTrigger.current?.focus({ preventScroll: true });
    }
  }, [reviewed]);
  // Only an in-app Explorer button can establish this ephemeral source.
  // The DataTransfer marker is not an ID, credential or service authority.
  function beginSidebarDrag(id: string, event: ReactDragEvent<HTMLButtonElement>) {
    if (panel !== 'canvas' || blocked() || gesture.current || !presentation.index.has(id)) {
      event.preventDefault(); return;
    }
    event.dataTransfer.clearData();
    event.dataTransfer.setData(SIDEBAR_DRAG_TYPE, 'local');
    event.dataTransfer.effectAllowed = 'move';
    setSidebarDrag({ id, boardId: board.id, expectedRevision: board.revision });
  }
  function endSidebarDrag() { setSidebarDrag(null); }
  useEffect(() => {
    if (sidebarDrag && (sidebarDrag.boardId !== board.id ||
      sidebarDrag.expectedRevision !== board.revision || panel !== 'canvas')) setSidebarDrag(null);
  }, [sidebarDrag, board.id, board.revision, panel]);
  function create(kind: 'item' | 'container', nested = false) {
    if (inputBlocked()) return;
    rememberDialogOrigin();
    const node = selected.length === 1 ? selected[0] : undefined;
    modal.current = true;
    const contextualParent = node?.kind === 'container' ? node.id : node?.parentId ?? null;
    setEditor({ kind, revision: board.revision, parentId: kind === 'container' && !nested ? null : contextualParent });
  }
  function openRepositoryBinding() {
    if (inputBlocked() || selected.length !== 1 || selected[0]?.kind !== 'item') return;
    rememberDialogOrigin();
    modal.current = true;
    setBinding({ nodeId: selected[0].id, boardId: board.id, revision: board.revision });
    setNavigationOpen(false);
  }
  function openRepositoryTransition() {
    if (inputBlocked() || selected.length !== 1 || selected[0]?.kind !== 'item' ||
        !Object.hasOwn(selected[0]?.data ?? {}, 'nwRepositoryReference')) return;
    rememberDialogOrigin();
    modal.current = true;
    setTransition({ nodeId: selected[0].id, boardId: board.id, revision: board.revision });
    setNavigationOpen(false);
  }
  function openImport() {
    if (inputBlocked()) return;
    rememberDialogOrigin();
    modal.current = true;
    setImporting(true);
    setNavigationOpen(false);
    main.current?.focus();
  }
  function createBoard() {
    if (inputBlocked()) return;
    rememberDialogOrigin();
    modal.current = true;
    setCreatingBoard(true);
    setNavigationOpen(false);
  }
  function renameBoard() {
    if (inputBlocked()) return;
    rememberDialogOrigin();
    modal.current = true;
    setEditor({ kind: 'rename', revision: board.revision });
  }
  function runLocal(action: () => Promise<boolean>) {
    if (!inputBlocked()) void action();
  }
  function draftApproval(kind: ApprovalDraft['kind']) {
    if (inputBlocked() || !selected.length || (kind === 'merge' && (selected.length !== 1 || selected[0]?.kind !== 'container'))) return;
    rememberDialogOrigin();
    modal.current = true;
    setEditor(null);
    setApprovalDraft({ kind, ids: selected.map(node => node.id), revision: board.revision });
  }
  function choose(id: string, additive: boolean) {
    if (inputBlocked()) return;
    setSelection(previous => new Set([...(additive ? previous : []), id]));
    setPanel(previous => previous === 'canvas' ? 'canvas' : 'list');
    setDetailsOpen(true);
  }
  function navigate(next: Panel) {
    if (inputBlocked()) return;
    setPanel(next);
    setNavigationOpen(false);
    main.current?.focus();
  }
  function chooseFromNavigation(id: string, additive: boolean) {
    if (inputBlocked()) return;
    choose(id, additive);
    setNavigationOpen(false);
    main.current?.focus();
  }
  function edit(id: string) {
    if (inputBlocked()) return;
    const node = presentation.index.get(id);
    if (!node) return;
    rememberDialogOrigin();
    modal.current = true;
    setSelection(new Set([id]));
    setEditor({ kind: 'edit', node, revision: board.revision });
  }
  function history(method: 'undo' | 'redo') {
    if (inputBlocked() || !record[method].length) return;
    void mutate({ method, boardId: board.id, expectedRevision: board.revision });
  }
  function drop(ids: string[], parentId: string | null, positions: Record<string, Position>, scope: RevisionScope,
    source: 'canvas' | 'sidebar' = 'canvas') {
    if (source === 'sidebar') {
      if (blocked() || gesture.current || !sidebarDrag || ids.length !== 1 ||
        sidebarDrag.id !== ids[0] || sidebarDrag.boardId !== board.id ||
        sidebarDrag.expectedRevision !== board.revision) return;
    } else if (inputBlocked()) return;
    // A stale or fabricated source may never reach the service. The service
    // continues to enforce revision, hierarchy, idempotency and owner review.
    if (scope.boardId !== board.id || scope.expectedRevision !== board.revision ||
      ids.some(id => !presentation.index.has(id)) ||
      (parentId !== null && presentation.index.get(parentId)?.kind !== 'container')) return;
    const roots = topmostIds(board, ids) as string[];
    if (!roots.length) return;
    if (roots.every(id => presentation.index.get(id)?.parentId === parentId)) {
      void mutate({ method: 'commit', ...scope, operation: { type: 'position', positions } });
      return;
    }
    const idempotencyKey = uid('ui');
    if (roots.length === 1 && presentation.index.get(roots[0]!)?.kind === 'container' && parentId) {
      rememberDialogOrigin();
      modal.current = true;
      setCanvasDrop({ ...scope, ids: roots, parentId, positions, idempotencyKey });
      return;
    }
    void proposeCanvas({ ...scope, idempotencyKey, operation: { type: 'move', ids: roots, parentId, positions } });
  }
  async function resolveDrop(kind: 'move' | 'merge') {
    if (isBusy() || busy || !currentDrop) return;
    const { boardId, expectedRevision, ids, parentId, positions, idempotencyKey } = currentDrop;
    const operation = kind === 'move' ? { type: 'move' as const, ids, parentId, positions } :
      { type: 'merge' as const, sourceId: ids[0]!, targetId: parentId };
    if (await proposeCanvas({ boardId, expectedRevision, idempotencyKey, operation })) setCanvasDrop(null);
  }
  useEffect(() => {
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || inputBlocked()) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="dialog"], .mutation-editor, .review-inbox'))) return;
      const command = event.ctrlKey || event.metaKey;
      const selectionShortcut = canUseSelectionShortcut(target);
      if ((event.key === '/' && !command && !event.altKey) || (command && event.key.toLowerCase() === 'f')) {
        event.preventDefault();
        if (panel !== 'canvas') setPanel('list');
        requestAnimationFrame(() => search.current?.focus());
      } else if (command && !event.altKey && ['z', 'y'].includes(event.key.toLowerCase())) {
        event.preventDefault();
        history(event.key.toLowerCase() === 'y' || event.shiftKey ? 'redo' : 'undo');
      } else if (command && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void exportBoard();
      } else if (!command && !event.altKey && panel === 'canvas' && selectionShortcut &&
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && selected.length) {
        event.preventDefault();
        const step = event.shiftKey ? 20 : 5;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        const positions = Object.fromEntries((topmostIds(board, selected.map(node => node.id)) as string[]).map(id => {
          const at = board.layout[id]!;
          return [id, { x: at.x + dx, y: at.y + dy }];
        }));
        void mutate({ method: 'commit', boardId: board.id, expectedRevision: board.revision, operation: { type: 'position', positions } });
      } else if (!command && !event.altKey && event.key === 'Enter' && selected.length === 1 && selectionShortcut) {
        event.preventDefault(); edit(selected[0]!.id);
      } else if (!command && !event.altKey && selectionShortcut && ['Delete', 'Backspace'].includes(event.key) && selected.length) {
        event.preventDefault(); draftApproval('delete');
      }
    };
    document.addEventListener('keydown', keyDown);
    return () => document.removeEventListener('keydown', keyDown);
  });
  return <div className="workspace" data-panel={panel}>
    <div className="mobile-navigation">
      <Button variant="secondary" aria-controls="workspace-navigation" aria-expanded={navigationOpen} disabled={busy}
        onClick={() => setNavigationOpen(open => !open)}>{navigationOpen ? 'Close navigation' : 'Open navigation'}</Button>
    </div>
    <aside id="workspace-navigation" className="workspace-navigation" data-open={navigationOpen} aria-label="Workspace navigation">
      <h2>Workspace</h2>
      {boards.length > 1 ? <Select label="Board" value={board.id} disabled={saving || gesturing || creatingBoard || importing || !!currentBinding || !!currentTransition || !!currentEditor || approvalOpen}
        options={readableChoices(boards.map(item => ({ id: item.id, label: item.name })))}
        onChange={event => { if (!gesture.current && !creatingBoard && !importing && !currentBinding && !currentTransition) onBoardChange(event.target.value); }} /> :
        <p className="current-board-label"><span>Board</span><strong>{board.name}</strong></p>}
      <p className="board-count">{boards.length} {boards.length === 1 ? 'board' : 'boards'} in workspace</p>
      {board.id === 'board-example' ? <div className="sample-board-banner" role="note">
        <p><strong>Example board.</strong> These repository names are sample data, not a live GitHub inventory. Your own boards are not synchronized automatically.</p>
        <Button variant="secondary" disabled={controlsDisabled} onClick={openImport}>Import your JSON board</Button>
      </div> : null}
      <Button variant="secondary" disabled={controlsDisabled} onClick={createBoard}>New board</Button>
      <Button variant="secondary" disabled={controlsDisabled} onClick={openImport}>Import JSON</Button>
      <nav aria-label="Board views" className="view-navigation">
        <button type="button" disabled={controlsDisabled} aria-current={panel === 'canvas' ? 'page' : undefined} onClick={() => navigate('canvas')}>Canvas</button>
        <button type="button" disabled={controlsDisabled} aria-current={panel === 'list' ? 'page' : undefined} onClick={() => navigate('list')}>List <span>{board.nodes.length}</span></button>
        <button type="button" disabled={controlsDisabled} aria-current={panel === 'history' ? 'page' : undefined} onClick={() => navigate('history')}>History <span>{record.history.length}</span></button>
        <button type="button" disabled={controlsDisabled} aria-current={panel === 'proposals' ? 'page' : undefined} onClick={() => navigate('proposals')}>Change requests{pending ? <span>{pending} pending</span> : null}</button>
        <button type="button" disabled={controlsDisabled} aria-current={panel === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}>Board settings</button>
      </nav>
      <section aria-labelledby="categories-title">
        <div className="explorer-heading">
          <h3 id="categories-title">Categories <span>{presentation.totals.categories}</span></h3>
          <button type="button" className="explorer-toggle-all" aria-controls="category-explorer"
            disabled={controlsDisabled || !!normalized || collapsibleCategories.length === 0}
            onClick={handleExplorerToggleAll}>{isExplorerFullyCollapsed ? 'Expand all' : 'Collapse all'}</button>
        </div>
        <div id="category-explorer">
          <CategoryTree board={board} categories={presentation.categories} selected={selection} choose={chooseFromNavigation}
            busy={controlsDisabled} dragSource={panel === 'canvas'} beginDrag={beginSidebarDrag} endDrag={endSidebarDrag}
            collapsed={explorerCollapsed} toggle={toggleExplorer} matches={explorerMatches} searching={!!normalized} />
        </div>
      </section>
      <section aria-labelledby="unsorted-title">
        <h3 id="unsorted-title">Unsorted <span>{presentation.totals.unsorted}</span></h3>
        {unsorted.length ? <ul className="inventory">{unsorted.map(node => <li key={node.id} data-inventory-id={node.id}>
          <NodeButton node={node} selected={selection.has(node.id)} choose={chooseFromNavigation}
            busy={controlsDisabled} dragSource={panel === 'canvas'} beginDrag={beginSidebarDrag} endDrag={endSidebarDrag} />
        </li>)}</ul> : <p className="muted">{presentation.totals.unsorted ? 'No matching unsorted items.' : 'Everything has a place.'}</p>}
      </section>
    </aside>
    {isInboxVisible ? <aside id="review-inbox" className="review-inbox" tabIndex={-1}
      aria-label="Review inbox">
      <div className="review-inbox-heading">
        <h2>Review inbox</h2>
        <button type="button" aria-label="Close review inbox" disabled={busy}
          onClick={() => {
            if (reviewed) closeReview();
            setReviewInboxOpen(false);
            reviewInboxTrigger.current?.focus();
          }}>Close</button>
      </div>
      {reviewed ? <ProposalReview board={board} proposal={reviewed} busy={busy}
        resolveProposal={resolveProposal} onClose={closeReview} /> :
        pendingRequests.length ? <ol className="review-inbox-list" aria-label="Pending reviews">
          {pendingRequests.map(proposal => <li key={proposal.id}>
            <strong>{proposal.summary}</strong>
            <p>{proposal.actor === 'agent' ? 'Agent proposal' : 'Your proposal'} · Revision {proposal.baseRevision}</p>
            <Button variant="secondary" disabled={controlsDisabled}
              aria-label={`Review notification ID ${proposal.id}`}
              onClick={() => { rememberDialogOrigin(); void reviewProposal(proposal.id); }}>Review and decide</Button>
          </li>)}
        </ol> : <p className="muted">No pending requests.</p>}
      {!reviewed ? <Button variant="secondary" disabled={controlsDisabled}
        onClick={() => { setReviewInboxOpen(false); navigate('proposals'); }}>
        View request history</Button> : null}
    </aside> : null}
    <main id="board-content" className="work-area" ref={main} tabIndex={-1}>
      <header className="board-header">
        <p className="eyebrow">Workspace / {panel === 'canvas' ? 'Canvas' : panel === 'list' ? 'List' : panel === 'history' ? 'History' : panel === 'settings' ? 'Board settings' : 'Change requests'}</p>
        <h1>{board.name}{board.id === 'board-example' ? <small className="example-board-label" aria-hidden="true">Example · not synced</small> : null}</h1>
        <p className="board-counts">{presentation.totals.items} items · {presentation.totals.categories} categories · {presentation.totals.unsorted} unsorted<span className={panel === 'canvas' ? 'sr-only' : undefined}> · Revision {board.revision}</span></p>
        <p className="board-identity">Board ID: <code>{board.id}</code></p>
      </header>
      <div className="review-inbox-shortcut">
        <button ref={reviewInboxTrigger} type="button" aria-controls="review-inbox" aria-expanded={isInboxVisible}
          disabled={busy || (controlsDisabled && !reviewed)} onClick={() => {
            if (reviewed) closeReview();
            else setReviewInboxOpen(open => !open);
          }}>Review inbox <span aria-live="polite" aria-atomic="true">{pending} pending</span></button>
      </div>

      {panel !== 'settings' ? <div className="mutation-actions primary-actions" aria-label="Board actions">
        <Button disabled={controlsDisabled} onClick={() => create('item')}>Create item</Button>
        <Button disabled={controlsDisabled} onClick={() => create('container')}>Create category</Button>
        {selected.length ? <>
          {selected.length === 1 ? <Button variant="secondary" disabled={controlsDisabled}
            onClick={() => { if (selected[0]) edit(selected[0].id); }}>Edit selected node</Button> : null}
          {selected.length === 1 && selected[0]?.kind === 'item' ? <Button variant="secondary" disabled={controlsDisabled}
            onClick={openRepositoryBinding}>{Object.hasOwn(selected[0]?.data ?? {}, 'nwRepositoryReference') ? 'Review repository link' : 'Link repository identity'}</Button> : null}
          {selected.length === 1 && selected[0]?.kind === 'item' &&
           Object.hasOwn(selected[0]?.data ?? {}, 'nwRepositoryReference') ?
            <Button variant="secondary" disabled={controlsDisabled} onClick={openRepositoryTransition}>
              Change repository link</Button> : null}
          <Button variant="secondary" disabled={controlsDisabled} onClick={() => draftApproval('move')}>Move selected nodes</Button>
          <Button variant="secondary" disabled={controlsDisabled} onClick={() => draftApproval('delete')}>Delete selected nodes</Button>
          {selected.length === 1 && selected[0]?.kind === 'container' ? <>
            <Button variant="secondary" disabled={controlsDisabled} onClick={() => create('container', true)}>Create subcategory</Button>
            <Button variant="secondary" disabled={controlsDisabled} onClick={() => draftApproval('merge')}>Merge category</Button>
          </> : null}
        </> : null}
        <Button variant="secondary" disabled={controlsDisabled || !record.undo.length} onClick={() => history('undo')}>Undo</Button>
        <Button variant="secondary" disabled={controlsDisabled || !record.redo.length} onClick={() => history('redo')}>Redo</Button>
        <details className="board-action-menu">
          <summary>Board tools</summary>
          <div className="board-action-menu-items">
            <Button variant="secondary" disabled={controlsDisabled} onClick={renameBoard}>Rename board</Button>
            <Button variant="secondary" disabled={controlsDisabled} onClick={() => runLocal(exportBoard)}
              aria-keyshortcuts="Control+s Meta+s">Export JSON</Button>
            <Button variant="secondary" disabled={controlsDisabled} onClick={() => runLocal(copyBoard)}>
              Copy board JSON</Button>
          </div>
        </details>
      </div> : null}

      {editor && !currentEditor ? <p role="status">The board revision changed. The open form was closed; review the board before editing again.</p> : null}
      {approvalDraft && !currentDraft ? <p role="status">The board revision changed. The proposal draft was closed; review the board before proposing again.</p> : null}
      {binding && !currentBinding ? <p role="status">The board changed. The repository preview was closed; select the item and review a fresh snapshot.</p> : null}
      {(creatingBoard || importing || !!currentBinding || !!currentTransition || !!currentEditor || !!currentDraft || !!currentDrop) ? <WorkspaceDialog
        title={currentDrop ? 'Nest or merge' : currentDraft ? 'Confirm change'
          : currentBinding ? 'Link repository identity' : currentTransition ? 'Change repository link' :
            importing ? 'Import a hierarchy' : creatingBoard ? 'Create board'
            : currentEditor?.kind === 'rename' ? 'Rename board' : currentEditor?.kind === 'edit' ? 'Edit selected node'
              : currentEditor?.kind === 'container' ? 'Create category' : 'Create item'}
        wide={importing || !!currentBinding || !!currentTransition} busy={busy || saving}
        restoreFocus={dialogFocus.current} restoreScroll={dialogScroll.current}
        onCancel={() => {
          if (isBusy()) return;
          if (currentDrop) setCanvasDrop(null);
          else if (currentDraft) setApprovalDraft(null);
          else if (currentEditor) setEditor(null);
          else if (currentBinding) setBinding(null);
          else if (currentTransition) setTransition(null);
          else if (importing) setImporting(false);
          else if (creatingBoard) setCreatingBoard(false);
        }}>
        {creatingBoard ? <BoardLifecycleForm busy={busy} lifecycle={lifecycle}
          onClose={() => { if (!isBusy()) setCreatingBoard(false); }} /> : null}
        {currentBinding && !reviewed ? <RepositoryBindingForm board={board} nodeId={currentBinding.nodeId}
          busy={busy} isBusy={isBusy} beginValidation={beginImportValidation} propose={proposeBinding}
          onClose={() => setBinding(null)} /> : null}
        {currentTransition && !reviewed ? <RepositoryTransitionForm board={board} nodeId={currentTransition.nodeId}
          busy={busy} isBusy={isBusy} beginValidation={beginImportValidation} propose={proposeTransition}
          onClose={() => setTransition(null)} /> : null}
        {importing ? <ImportForm board={board} busy={busy} isBusy={isBusy}
          beginValidation={beginImportValidation} applyImport={applyImport} onClose={() => setImporting(false)} /> : null}
        {currentEditor ? <MutationForm key={`${board.revision}:${currentEditor.kind}:${currentEditor.kind === 'edit' ? currentEditor.node.id : ''}`}
          board={board} editor={currentEditor} busy={busy} mutate={mutate} onClose={() => { if (!isBusy()) setEditor(null); }}
          onCreated={id => setCreatedNode({ id, boardId: board.id, baseRevision: currentEditor.revision })}
          onRepeat={(kind, parentId, nextRevision) => {
            // Preserve the explicit destination, not the post-create selection.
            // The next board revision must match before this draft can render.
            setEditor({ kind, parentId, revision: nextRevision });
          }} /> : null}
        {currentDraft && !reviewed ? <ApprovalForm board={board} draft={currentDraft} busy={busy} propose={propose}
          onClose={() => setApprovalDraft(null)} /> : null}
        {currentDrop && !reviewed ? <section className="mutation-editor" role="region" aria-label="Nest or merge">
          <h2>Nest or merge</h2>
          <p>Move <strong>{pathOf(board, currentDrop.ids[0]!)}</strong> into <strong>{pathOf(board, currentDrop.parentId)}</strong>, or merge its contents?</p>
          <p>Source ID: <code>{currentDrop.ids[0]}</code> · Destination ID: <code>{currentDrop.parentId}</code> · Revision {currentDrop.expectedRevision}</p>
          <p className="muted">Both choices create a proposal for separate review and approval.</p>
          <p className="proposal-impact">Nest keeps both categories. Merge keeps <strong>{pathOf(board, currentDrop.parentId)}</strong>,
            {' '}removes <strong>{pathOf(board, currentDrop.ids[0]!)}</strong> as a category, and preserves
            {' '}all {(descendants(board, currentDrop.ids[0]!) as string[]).length} descendants and the source metadata.</p>
          <div className="mutation-actions">
            <Button disabled={busy} onClick={() => { void resolveDrop('move'); }}>Nest</Button>
            <Button disabled={busy || (descendants(board, currentDrop.parentId) as string[]).includes(currentDrop.ids[0]!)} onClick={() => { void resolveDrop('merge'); }}>Merge</Button>
            <Button variant="secondary" disabled={busy} onClick={() => { if (!isBusy()) setCanvasDrop(null); }}>Cancel</Button>
          </div>
        </section> : null}
      </WorkspaceDialog> : null}
      {panel === 'list' || panel === 'canvas' ? <>
        <div className="list-toolbar">
          <label className="search-field">Search items and categories
            <input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)}
              placeholder="Find by name or tag…" aria-keyshortcuts="/ Control+f Meta+f" disabled={controlsDisabled} />
          </label>
          {panel === 'list' ? <Select label="Filter" value={filter} options={filters} disabled={busy || gesturing} onChange={event => setFilter(event.target.value as Filter)} /> : null}
          <Button variant="secondary" onClick={() => { if (!inputBlocked()) { setQuery(''); setFilter('all'); } }} disabled={controlsDisabled || (!query && (panel === 'canvas' || filter === 'all'))}>Clear filters</Button>
        </div>
        <div className="list-heading"><h2>{panel === 'canvas' ? 'Hierarchy Canvas' : 'Hierarchy List'}</h2>
          {selected.length ? <Button ref={detailsToggle} variant="secondary" aria-controls="details-panel" aria-expanded={detailsVisible}
            disabled={controlsDisabled} onClick={() => { if (!inputBlocked()) setDetailsOpen(open => !open); }}>{detailsVisible ? 'Hide details' : 'Show details'}</Button> : null}
        </div>
        <p id="selection-help" className="muted">{panel === 'canvas'
          ? 'Click selects one node. Shift-click toggles selection. Enter edits one selected node.'
          : 'Select a node to inspect it. Shift-click or Shift+Enter/Space adds to the selection.'}</p>
        <div className="selection-toolbar">
          <p role="status" className="selection-status">{panel === 'canvas' ? `${board.nodes.length - presentation.totals.unsorted} canvas nodes` : `${rows.length} of ${board.nodes.length} nodes shown`} · {selected.length} selected{panel === 'list' && hiddenSelected ? ` · ${hiddenSelected} hidden by filters` : ''}</p>
          <Button variant="secondary" disabled={controlsDisabled || !selected.length} onClick={() => { if (!inputBlocked()) setSelection(new Set()); }}>Clear selection</Button>
        </div>
        <div className={`list-and-details${detailsVisible ? '' : ' details-closed'}`}>
          {panel === 'canvas' ? <Canvas board={board} index={presentation.index} itemCounts={presentation.itemCounts} selection={selection}
            setSelection={ids => { setSelection(ids); if (ids.size) setDetailsOpen(true); }} query={query}
            disabled={busy || !!currentEditor || creatingBoard || importing || !!currentBinding || !!currentTransition || approvalOpen} isBlocked={blocked} onEdit={edit}
            onGestureChange={active => {
              if (active) gestureDetails.current = detailsVisible;
              gesture.current = active; setGesturing(active);
            }}
            onLayout={(operation, scope) => blocked() ? Promise.resolve(false) : mutate({ method: 'commit', ...scope, operation })}
            onDrop={drop} sidebarDrag={sidebarDrag} onSidebarDragEnd={endSidebarDrag}
            onSidebarDrop={(id, parentId, position, scope) => {
              drop([id], parentId, { [id]: position }, scope, 'sidebar');
              setSelection(new Set([id]));
            }} /> : <section className="hierarchy-list" aria-label="Hierarchy List">
            {board.nodes.length ? rows.length ? <table className="hierarchy-table" aria-describedby="selection-help">
              <caption className="sr-only">Nodes in structural hierarchy order</caption>
              <thead><tr><th scope="col">Name</th><th scope="col">Type / contents</th><th scope="col">Parent</th></tr></thead>
              <tbody>{rows.map(({ node, depth, path, contents }) => <tr key={node.id} data-node-id={node.id} data-depth={depth} data-selected={selection.has(node.id)}>
                <th scope="row" style={{ paddingInlineStart: `${Math.min(depth, 4) * 0.65 + 0.5}rem` }}>
                  <NodeButton node={node} selected={selection.has(node.id)} choose={choose} busy={controlsDisabled}
                    context={`Level ${depth + 1}. Path: ${path}.`} />
                </th>
                <td>{node.kind === 'container' ? 'Category' : 'Item'}{contents !== null ? <small>{contents} items</small> : null}</td>
                <td>{node.parentId === null ? (node.kind === 'item' ? 'Unsorted' : 'Workspace') : <>
                  <span>{presentation.index.get(node.parentId)?.label}</span><code>{node.parentId}</code>
                </>}</td>
              </tr>)}</tbody>
            </table> : <EmptyState title="No matching items or categories" description="Try another name or clear the filters." /> :
              <EmptyState title="This board is empty" description="Create an item or category to start organizing." />}
          </section>}
          {detailsVisible ? <aside id="details-panel" className="details-panel" aria-labelledby="details-title">
            <div className="panel-heading"><h2 id="details-title">Details</h2>
              <Button variant="secondary" aria-label="Close details" disabled={controlsDisabled} onClick={() => { if (!inputBlocked()) { setDetailsOpen(false); detailsToggle.current?.focus(); } }}>Close</Button>
            </div>
            <Details board={board} selected={selected} busy={controlsDisabled} onInspect={id => choose(id, false)}
              onTagSearch={tag => { if (!inputBlocked()) { setQuery(tag); setFilter('all'); } }} />
          </aside> : null}
        </div>
      </> : panel === 'settings' ? <BoardSettings record={record} mode={mode} busy={controlsDisabled} rename={renameBoard}
        duplicate={() => runLocal(() => lifecycle({ method: 'duplicateBoard' }))} exportBoard={() => runLocal(exportBoard)}
        copyBoard={() => runLocal(copyBoard)}
        setAgentAccess={enabled => runLocal(() => setAgentAccess(enabled))}
        setReviewPolicy={(scopeNodeId, mode, expectedPolicyRevision) =>
          inputBlocked() ? Promise.resolve(false) : setReviewPolicy(scopeNodeId, mode, expectedPolicyRevision)}
        persistStorage={() => runLocal(persistStorage)}
        backup={() => runLocal(backup)} copyConfig={() => runLocal(copyConfig)} agentConfig={agentConfig} connectionFile={connectionFile} />
        : panel === 'history' ? <HistoryPanel record={record} /> : <ProposalsPanel proposals={proposals}
        busy={controlsDisabled} reviewProposal={id => { rememberDialogOrigin(); return reviewProposal(id); }} />}
    </main>
  </div>;
}

