import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Button } from '@nobodyworld/ui-react/forms';
import { absolutePosition, depthOf, descendants, topmostIds } from '../packages/core/model.mjs';
import type { Board, HierarchyNode, Operation, Position } from '../packages/contracts/index';
import './canvas.css';

export type LayoutOperation = Extract<Operation, { type: 'position' | 'resize' | 'collapse' | 'tidy' }>;
export type CanvasScope = { boardId: string; expectedRevision: number };
export type SidebarDrag = CanvasScope & { id: string };
export const SIDEBAR_DRAG_TYPE = 'application/x-nobodyworld-hierarchy-node';
type Camera = Position & { scale: number };
type Rectangle = Position & { width: number; height: number };
type NodeIndex = Map<string, HierarchyNode>;
type CanvasProps = {
  index: NodeIndex; itemCounts: Map<string, number>;
  board: Board; selection: Set<string>; setSelection: (ids: Set<string>) => void; query: string;
  disabled: boolean; isBlocked: () => boolean; onEdit: (id: string) => void;
  onLayout: (operation: LayoutOperation, scope: CanvasScope) => Promise<boolean>;
  onDrop: (ids: string[], parentId: string | null, positions: Record<string, Position>, scope: CanvasScope) => void;
  sidebarDrag: SidebarDrag | null;
  onSidebarDrop: (id: string, parentId: string | null, position: Position, scope: CanvasScope) => void;
  onSidebarDragEnd: () => void;
  onGestureChange?: (active: boolean) => void;
};
type Gesture = {
  kind: 'pan' | 'marquee' | 'nodes' | 'resize'; pointerId: number; start: Position;
  camera: Camera; selection: Set<string>; scope: CanvasScope; board: Board;
  ids: string[]; moved: boolean; clickedId?: string; additive?: boolean; capture: HTMLElement;
};
type Preview = {
  positions?: Record<string, Position>; resize?: { id: string; width: number; height: number };
  marquee?: Rectangle; target?: string | null; moving?: string[];
};
type SidebarHover = { id: string | null; valid: boolean };
const INITIAL_CAMERA: Camera = { x: 32, y: 32, scale: 1 };
const cameraKey = (boardId: string) => `hierarchy-board:react-camera:v1:${boardId}`;
function readCamera(boardId: string): Camera {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(cameraKey(boardId)) ?? 'null');
    if (saved && typeof saved === 'object' && 'version' in saved && saved.version === 1 &&
      'x' in saved && typeof saved.x === 'number' && Number.isFinite(saved.x) && Math.abs(saved.x) <= 1e7 &&
      'y' in saved && typeof saved.y === 'number' && Number.isFinite(saved.y) && Math.abs(saved.y) <= 1e7 &&
      'scale' in saved && typeof saved.scale === 'number' && Number.isFinite(saved.scale) && saved.scale >= .25 && saved.scale <= 1.7) {
      return { x: saved.x, y: saved.y, scale: saved.scale };
    }
  } catch { /* Storage can be unavailable; camera state is optional presentation data. */ }
  return { ...INITIAL_CAMERA };
}
function saveCamera(boardId: string, camera: Camera) {
  try { localStorage.setItem(cameraKey(boardId), JSON.stringify({ version: 1, ...camera })); }
  catch { /* Never route camera failures into board storage. */ }
}
function nodeRectangle(board: Board, node: HierarchyNode, searching: boolean, index: NodeIndex): Rectangle {
  return { ...absolutePosition(board, node.id, index), width: node.kind === 'container' ? board.layout[node.id]!.width! : 282,
    height: node.kind === 'container' ? node.collapsed && !searching ? 58 : board.layout[node.id]!.height! : 40 };
}
function fitCamera(board: Board, ids: Set<string> | null, host: HTMLElement, searching: boolean, index: NodeIndex): Camera {
  const targets = board.nodes.filter(node => ids ? ids.has(node.id) : node.kind === 'container' && node.parentId === null);
  if (!targets.length) return { ...INITIAL_CAMERA };
  const rectangles = targets.map(node => nodeRectangle(board, node, searching, index));
  const minX = Math.min(...rectangles.map(rect => rect.x)), minY = Math.min(...rectangles.map(rect => rect.y));
  const maxX = Math.max(...rectangles.map(rect => rect.x + rect.width)), maxY = Math.max(...rectangles.map(rect => rect.y + rect.height));
  const bounds = host.getBoundingClientRect();
  const scale = Math.max(.25, Math.min(1, (bounds.width - 72) / (maxX - minX), (bounds.height - 78) / (maxY - minY)));
  return { x: (bounds.width - (maxX - minX) * scale) / 2 - minX * scale,
    y: (bounds.height - (maxY - minY) * scale) / 2 - minY * scale, scale };
}

/** The board and layout are service projections. Only the camera and in-flight
 * gesture preview live here; every layout write leaves through an exact scope. */
export function Canvas(props: CanvasProps) {
  const { board, selection, query, disabled, index, itemCounts } = props;
  const latest = useRef(props);
  latest.current = props;
  const host = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<Camera>(() => readCamera(board.id));
  const cameraRef = useRef(camera);
  const cameraBoard = useRef(board.id);
  const [mode, setMode] = useState<'select' | 'pan'>('select');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sidebarHover, setSidebarHover] = useState<SidebarHover | null>(null);
  const [gesturing, setGesturing] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const completedClick = useRef<{ id: string; scope: CanvasScope } | null>(null);
  const space = useRef(false);
  const pendingFit = useRef<{ scope: CanvasScope; succeeded: boolean } | null>(null);
  const [fitVersion, setFitVersion] = useState(0);
  const normalized = query.trim().toLocaleLowerCase();
  const projection = useMemo(() => {
    const children = new Map<string | null, HierarchyNode[]>();
    const related = new Set<string>();
    const visible = new Set<string>();
    for (const node of board.nodes) {
      const siblings = children.get(node.parentId) ?? [];
      siblings.push(node);
      children.set(node.parentId, siblings);
      if (normalized && (node.label.toLocaleLowerCase().includes(normalized) || node.tags?.some(tag => tag.toLocaleLowerCase().includes(normalized)))) {
        related.add(node.id);
        let parentId = node.parentId;
        while (parentId) { related.add(parentId); parentId = index.get(parentId)?.parentId ?? null; }
      }
    }
    const visit = (parentId: string | null) => {
      for (const node of children.get(parentId) ?? []) {
        if (node.kind === 'item' && node.parentId === null) continue;
        visible.add(node.id);
        if (!node.collapsed || normalized) visit(node.id);
      }
    };
    visit(null);
    return { children, index, related, visible };
  }, [board, normalized, index]);
  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  function blocked() { return latest.current.disabled || latest.current.isBlocked(); }
  function scope(): CanvasScope { return { boardId: latest.current.board.id, expectedRevision: latest.current.board.revision }; }
  function updateCamera(next: Camera, persist = false) {
    cameraRef.current = next;
    setCamera(next);
    if (persist) saveCamera(latest.current.board.id, next);
  }
  function endGesture() {
    const previous = gesture.current;
    gesture.current = null;
    setGesturing(false);
    setPreview(null);
    latest.current.onGestureChange?.(false);
    if (previous?.capture.hasPointerCapture(previous.pointerId)) previous.capture.releasePointerCapture(previous.pointerId);
    return previous;
  }
  function cancelGesture() {
    completedClick.current = null;
    const previous = endGesture();
    if (!previous) return;
    if (previous.scope.boardId === latest.current.board.id) {
      updateCamera(previous.camera);
      latest.current.setSelection(new Set([...previous.selection].filter(id => latest.current.board.nodes.some(node => node.id === id))));
    }
  }
  function validGesture(event: { pointerId: number }): Gesture | null {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return null;
    if (blocked() || current.scope.boardId !== latest.current.board.id || current.scope.expectedRevision !== latest.current.board.revision) {
      cancelGesture();
      return null;
    }
    return current;
  }
  function point(client: Position, cameraValue = cameraRef.current): Position {
    const rect = host.current!.getBoundingClientRect();
    return { x: (client.x - rect.left - cameraValue.x) / cameraValue.scale, y: (client.y - rect.top - cameraValue.y) / cameraValue.scale };
  }
  function targetAt(client: Position, current: Gesture): string | null {
    const at = point(client, current.camera);
    const excluded = new Set(current.ids);
    for (const id of current.ids) for (const child of descendants(current.board, id) as string[]) excluded.add(child);
    const candidates = current.board.nodes.filter(node => {
      if (node.kind !== 'container' || excluded.has(node.id) || !projectionRef.current.visible.has(node.id)) return false;
      const rect = nodeRectangle(current.board, node, !!latest.current.query.trim(), projectionRef.current.index);
      return at.x >= rect.x && at.x <= rect.x + rect.width && at.y >= rect.y && at.y <= rect.y + rect.height;
    });
    candidates.sort((a, b) => depthOf(current.board, b.id, projectionRef.current.index) - depthOf(current.board, a.id, projectionRef.current.index));
    return candidates[0]?.id ?? null;
  }
  // HTML drag events originate from rendered in-app Explorer buttons. The
  // DataTransfer marker alone never creates an authoritative move source.
  function validSidebarDrag(event: ReactDragEvent<HTMLDivElement>): SidebarDrag | null {
    const dragged = latest.current.sidebarDrag;
    if (blocked() || gesture.current || !dragged ||
      dragged.boardId !== latest.current.board.id ||
      dragged.expectedRevision !== latest.current.board.revision ||
      !projectionRef.current.index.has(dragged.id) ||
      !event.dataTransfer.types.includes(SIDEBAR_DRAG_TYPE)) return null;
    return dragged;
  }
  function sidebarTarget(client: Position, dragged: SidebarDrag): SidebarHover {
    const board = latest.current.board;
    const world = point(client);
    const candidates = board.nodes.filter(node => {
      if (node.kind !== 'container' || !projectionRef.current.visible.has(node.id)) return false;
      const rect = nodeRectangle(board, node, !!latest.current.query.trim(), projectionRef.current.index);
      return world.x >= rect.x && world.x <= rect.x + rect.width &&
        world.y >= rect.y && world.y <= rect.y + rect.height;
    }).sort((a, b) => depthOf(board, b.id, projectionRef.current.index) - depthOf(board, a.id, projectionRef.current.index));
    const id = candidates[0]?.id ?? null;
    const source = projectionRef.current.index.get(dragged.id)!;
    if (!id) return { id: null, valid: source.kind === 'container' };
    // Self/descendant drops must show as invalid, not silently snap
    // to a less-specific category behind the prohibited destination.
    const excluded = new Set([dragged.id, ...(descendants(board, dragged.id) as string[])]);
    return { id, valid: !excluded.has(id) };
  }
  function sidebarDragOver(event: ReactDragEvent<HTMLDivElement>) {
    const dragged = validSidebarDrag(event);
    if (!dragged) { setSidebarHover(null); return; }
    event.preventDefault();
    const target = sidebarTarget({ x: event.clientX, y: event.clientY }, dragged);
    event.dataTransfer.dropEffect = target.valid ? 'move' : 'none';
    setSidebarHover(previous => previous?.id === target.id && previous.valid === target.valid ? previous : target);
  }
  function sidebarDrop(event: ReactDragEvent<HTMLDivElement>) {
    const dragged = validSidebarDrag(event);
    if (!dragged || event.dataTransfer.getData(SIDEBAR_DRAG_TYPE) !== 'local') return;
    event.preventDefault();
    const target = sidebarTarget({ x: event.clientX, y: event.clientY }, dragged);
    setSidebarHover(null);
    if (target.valid) {
      const board = latest.current.board;
      const destination = target.id ? absolutePosition(board, target.id) : { x: 0, y: 0 };
      const world = point({ x: event.clientX, y: event.clientY });
      // A sidebar drag has no canvas anchor. Place it near the actual pointer,
      // below the category header, in destination-parent coordinates.
      const position = {
        x: Math.max(target.id ? 20 : 0, Math.round(world.x - destination.x - 90)),
        y: Math.max(target.id ? 64 : 0, Math.round(world.y - destination.y - 20)),
      };
      latest.current.onSidebarDrop(dragged.id, target.id, position,
        { boardId: dragged.boardId, expectedRevision: dragged.expectedRevision });
    }
    latest.current.onSidebarDragEnd();
  }
  function sidebarDragLeave(event: ReactDragEvent<HTMLDivElement>) {
    if (!host.current?.contains(event.relatedTarget as Node | null)) setSidebarHover(null);
  }
  useEffect(() => { if (!props.sidebarDrag) setSidebarHover(null); }, [props.sidebarDrag]);
  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (blocked() || gesture.current || (event.button !== 0 && event.button !== 1)) return;
    completedClick.current = null;
    const target = event.target as HTMLElement;
    if (target.closest('button,input,select,textarea')) return;
    const beforeSelection = new Set(latest.current.selection);
    const current: Gesture = { kind: 'pan', pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
      camera: { ...cameraRef.current }, selection: beforeSelection, scope: scope(), board: latest.current.board,
      ids: [], moved: false, capture: host.current! };
    const resizeId = target.closest<HTMLElement>('[data-resize]')?.dataset.resize;
    const nodeElement = target.closest<HTMLElement>('[data-canvas-node-id]');
    const nodeId = nodeElement?.dataset.canvasNodeId;
    const node = nodeId ? projectionRef.current.index.get(nodeId) : null;
    const handle = target.closest('[data-drag-handle]');
    if (mode === 'pan' || event.button === 1 || space.current) current.kind = 'pan';
    else if (resizeId) { current.kind = 'resize'; current.ids = [resizeId]; }
    else if (node && (node.kind === 'item' || handle)) {
      const selected = new Set(latest.current.selection);
      if (event.shiftKey) { if (selected.has(node.id)) selected.delete(node.id); else selected.add(node.id); }
      else if (!selected.has(node.id)) { selected.clear(); selected.add(node.id); }
      latest.current.setSelection(selected);
      if (!selected.has(node.id)) return;
      current.kind = 'nodes';
      current.clickedId = node.id;
      current.additive = event.shiftKey;
      // Capture on the stable node itself so a completed click/double-click
      // retains its node target. Movement and release still bubble to the host.
      current.capture = nodeElement!;
      current.ids = topmostIds(current.board, [...selected]) as string[];
    } else if (event.shiftKey) current.kind = 'marquee';
    else latest.current.setSelection(new Set());
    event.preventDefault();
    host.current?.focus({ preventScroll: true });
    gesture.current = current;
    latest.current.onGestureChange?.(true);
    setGesturing(true);
    current.capture.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = validGesture(event);
    if (!current) return;
    const dx = event.clientX - current.start.x, dy = event.clientY - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    current.moved = true;
    if (current.kind === 'pan') { updateCamera({ ...current.camera, x: current.camera.x + dx, y: current.camera.y + dy }); return; }
    if (current.kind === 'resize') {
      const id = current.ids[0]!, initial = current.board.layout[id]!;
      setPreview({ resize: { id, width: Math.max(300, initial.width! + dx / current.camera.scale),
        height: Math.max(140, initial.height! + dy / current.camera.scale) } });
      return;
    }
    if (current.kind === 'marquee') {
      const bounds = host.current!.getBoundingClientRect();
      setPreview({ marquee: { x: Math.min(event.clientX, current.start.x) - bounds.left,
        y: Math.min(event.clientY, current.start.y) - bounds.top, width: Math.abs(dx), height: Math.abs(dy) } });
      return;
    }
    setPreview({ positions: Object.fromEntries(current.ids.map(id => [id, {
      x: current.board.layout[id]!.x + dx / current.camera.scale, y: current.board.layout[id]!.y + dy / current.camera.scale,
    }])), moving: current.ids, target: targetAt({ x: event.clientX, y: event.clientY }, current) });
  }
  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const current = validGesture(event);
    if (!current) return;
    endGesture();
    if (!current.moved) {
      if (current.clickedId) {
        completedClick.current = { id: current.clickedId, scope: current.scope };
        if (!current.additive) latest.current.setSelection(new Set([current.clickedId]));
      }
      return;
    }
    const dx = (event.clientX - current.start.x) / current.camera.scale, dy = (event.clientY - current.start.y) / current.camera.scale;
    if (current.kind === 'pan') { saveCamera(current.scope.boardId, cameraRef.current); return; }
    if (current.kind === 'marquee') {
      const start = point(current.start, current.camera), finish = point({ x: event.clientX, y: event.clientY }, current.camera);
      const selected = new Set<string>();
      for (const id of projectionRef.current.visible) {
        const at = absolutePosition(current.board, id);
        if (at.x >= Math.min(start.x, finish.x) && at.x <= Math.max(start.x, finish.x) &&
          at.y >= Math.min(start.y, finish.y) && at.y <= Math.max(start.y, finish.y)) selected.add(id);
      }
      latest.current.setSelection(selected);
      return;
    }
    if (current.kind === 'resize') {
      const id = current.ids[0]!, initial = current.board.layout[id]!;
      void latest.current.onLayout({ type: 'resize', id, width: Math.max(300, initial.width! + dx), height: Math.max(140, initial.height! + dy) }, current.scope);
      return;
    }
    const parentId = targetAt({ x: event.clientX, y: event.clientY }, current);
    const destination = parentId ? absolutePosition(current.board, parentId) : { x: 0, y: 0 };
    const positions = Object.fromEntries(current.ids.map(id => {
      const initial = absolutePosition(current.board, id);
      return [id, { x: initial.x + dx - destination.x, y: initial.y + dy - destination.y }];
    }));
    latest.current.onDrop(current.ids, parentId, positions, current.scope);
  }
  function zoom(multiplier: number, client?: Position) {
    if (blocked() || gesture.current || !host.current) return;
    const rect = host.current.getBoundingClientRect();
    const anchor = client ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const world = point(anchor), scale = Math.max(.25, Math.min(1.7, cameraRef.current.scale * multiplier));
    updateCamera({ x: anchor.x - rect.left - world.x * scale, y: anchor.y - rect.top - world.y * scale, scale }, true);
  }
  function fit(ids: Set<string> | null = null) {
    if (blocked() || gesture.current || !host.current) return;
    updateCamera(fitCamera(latest.current.board, ids, host.current, !!latest.current.query.trim(), latest.current.index), true);
  }
  async function tidy() {
    if (blocked() || gesture.current) return;
    const request = { scope: scope(), succeeded: false };
    pendingFit.current = request;
    request.succeeded = await latest.current.onLayout({ type: 'tidy' }, request.scope);
    if (!request.succeeded && pendingFit.current === request) pendingFit.current = null;
    setFitVersion(version => version + 1);
  }
  useLayoutEffect(() => {
    const active = gesture.current;
    const click = completedClick.current;
    if (click && (disabled || click.scope.boardId !== board.id || click.scope.expectedRevision !== board.revision)) completedClick.current = null;
    if (active && (disabled || props.isBlocked() || active.scope.boardId !== board.id || active.scope.expectedRevision !== board.revision)) cancelGesture();
    if (cameraBoard.current !== board.id) {
      cameraBoard.current = board.id;
      pendingFit.current = null;
      updateCamera(readCamera(board.id));
    }
    const pending = pendingFit.current;
    // A successful no-op tidy refreshes the same revision and still fits.
    if (pending?.succeeded && pending.scope.boardId === board.id && board.revision >= pending.scope.expectedRevision && host.current) {
      pendingFit.current = null;
      updateCamera(fitCamera(board, null, host.current, !!normalized, index), true);
    }
  }, [board.id, board.revision, disabled, fitVersion]);
  // Native non-passive wheel listener preserves pointer-anchored zoom while
  // preventing page scroll. Reading refs avoids listener churn on every move.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const cancelRef = useRef(cancelGesture);
  cancelRef.current = cancelGesture;
  useEffect(() => {
    const element = host.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1);
      zoomRef.current(Math.exp(-pixels * .0015), { x: event.clientX, y: event.clientY });
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && gesture.current) {
        event.preventDefault(); event.stopPropagation(); cancelRef.current(); return;
      }
      const target = event.target;
      if (event.code === 'Space' && !(target instanceof HTMLElement && target.closest('input,textarea,select,[contenteditable="true"]')) &&
        !latest.current.disabled && !latest.current.isBlocked()) {
        space.current = true;
        if (!(target instanceof HTMLElement && target.closest('button'))) event.preventDefault();
      }
    };
    const keyUp = (event: KeyboardEvent) => { if (event.code === 'Space') space.current = false; };
    const blur = () => { space.current = false; if (gesture.current) cancelRef.current(); };
    element.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', blur);
    return () => {
      element.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', blur);
      if (gesture.current) { gesture.current = null; latest.current.onGestureChange?.(false); }
    };
  }, []);

  function renderChildren(parentId: string | null): ReactNode {
    return (projection.children.get(parentId) ?? []).filter(node => projection.visible.has(node.id)).map(node => {
      const layout = board.layout[node.id]!, position = preview?.positions?.[node.id] ?? layout;
      const collapsed = !!node.collapsed && !normalized;
      const resizing = preview?.resize?.id === node.id ? preview.resize : null;
      const style: CSSProperties = { left: position.x, top: position.y,
        ...(node.kind === 'container' ? { width: resizing?.width ?? layout.width, height: collapsed ? 58 : resizing?.height ?? layout.height } : {}) };
      const classes = `canvas-node canvas-${node.kind} canvas-color-${node.color ?? 'slate'}${selection.has(node.id) ? ' selected' : ''}${normalized && !projection.related.has(node.id) ? ' dimmed' : ''}${preview?.moving?.includes(node.id) ? ' dragging' : ''}${preview?.target === node.id ? ' drop-target' : ''}${sidebarHover?.valid && sidebarHover.id === node.id ? ' sidebar-drop-target' : ''}`;
      const selectWithKeyboard = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.key !== ' ' || blocked() || gesture.current) return;
        event.preventDefault(); event.stopPropagation();
        const selected = new Set(event.shiftKey ? latest.current.selection : []);
        if (event.shiftKey && selected.has(node.id)) selected.delete(node.id); else selected.add(node.id);
        latest.current.setSelection(selected);
      };
      return <div key={node.id} className={classes} data-canvas-node-id={node.id} data-node-id={node.id}
        data-selected={selection.has(node.id)} data-parent-id={node.parentId ?? ''} style={style}>
        {node.kind === 'container' ? <>
          <div className="canvas-category-header" data-drag-handle={node.id}>
            <div className="canvas-category-handle" tabIndex={disabled ? -1 : 0} role="button"
              aria-label={`${node.label}, Category, ID ${node.id}`} aria-pressed={selection.has(node.id)} aria-disabled={disabled}
              onKeyDown={selectWithKeyboard}><span>{node.label}</span><code>{node.id}</code></div>
            <small className="canvas-category-count">{itemCounts.get(node.id) ?? 0} {(itemCounts.get(node.id) ?? 0) === 1 ? 'item' : 'items'}</small>
            <button type="button" className="canvas-collapse" disabled={disabled || gesturing}
              aria-label={`${node.collapsed ? 'Expand' : 'Collapse'} ${node.label}, ID ${node.id}`} aria-expanded={!node.collapsed}
              onClick={() => { if (!blocked() && !gesture.current) void latest.current.onLayout({ type: 'collapse', id: node.id, collapsed: !node.collapsed }, scope()); }}>
              {node.collapsed ? '+' : '−'}
            </button>
          </div>
          {!collapsed ? <div className="canvas-children">{renderChildren(node.id)}</div> : null}
          {!collapsed ? <div className="canvas-resize" data-resize={node.id} title={`Resize ${node.label}`} aria-hidden="true" /> : null}
        </> : <div className="canvas-item-handle" data-drag-handle={node.id} tabIndex={disabled ? -1 : 0} role="button"
          aria-label={`${node.label}, Item, ID ${node.id}`} aria-pressed={selection.has(node.id)} aria-disabled={disabled}
          onKeyDown={selectWithKeyboard}><span>{node.label}</span><code>{node.id}</code></div>}
      </div>;
    });
  }
  const controlsDisabled = disabled || gesturing;
  return <section className="react-canvas-section" aria-label="Canvas view">
    <div className="react-canvas-toolbar" aria-label="Canvas controls">
      <Button variant="secondary" disabled={controlsDisabled} aria-pressed={mode === 'select'} onClick={() => { if (!blocked() && !gesture.current) setMode('select'); }}>Select mode</Button>
      <Button variant="secondary" disabled={controlsDisabled} aria-pressed={mode === 'pan'} onClick={() => { if (!blocked() && !gesture.current) setMode('pan'); }}>Pan mode</Button>
      <Button variant="secondary" disabled={controlsDisabled} aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}>−</Button>
      <output className="canvas-zoom" aria-label="Canvas zoom">{Math.round(camera.scale * 100)}%</output>
      <Button variant="secondary" disabled={controlsDisabled} aria-label="Zoom in" onClick={() => zoom(1.2)}>+</Button>
      <Button variant="secondary" disabled={controlsDisabled} onClick={() => fit()}>Fit board</Button>
      <Button variant="secondary" disabled={controlsDisabled || !selection.size} onClick={() => fit(latest.current.selection)}>Fit selection</Button>
      <Button variant="secondary" disabled={controlsDisabled || !board.nodes.length} onClick={() => { void tidy(); }}>Arrange / Tidy</Button>
    </div>
    <div className="canvas-help muted">
      <span>Drag to arrange · Scroll to zoom</span>
      <details className="canvas-instructions">
        <summary>Controls</summary>
        <p id="canvas-help">Drag a node to move it. Shift-click toggles selection; Shift-drag empty space selects an area. Space-drag or middle-drag pans. Escape cancels a gesture.</p>
      </details>
    </div>
    <div ref={host} className={`react-canvas${mode === 'pan' ? ' pan-mode' : ''}${gesturing && gesture.current?.kind === 'pan' ? ' panning' : ''}${sidebarHover?.valid ? ' sidebar-drop-valid' : sidebarHover ? ' sidebar-drop-invalid' : ''}`}
      tabIndex={0} role="region" aria-label="Board canvas" aria-describedby="canvas-help" aria-busy={disabled}
      data-board-id={board.id} data-revision={board.revision} data-mode={mode}
      style={{ backgroundSize: `${24 * camera.scale}px ${24 * camera.scale}px`, backgroundPosition: `${camera.x}px ${camera.y}px` }}
      onDragOver={sidebarDragOver} onDrop={sidebarDrop} onDragLeave={sidebarDragLeave}
      onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
      onPointerCancel={event => { if (gesture.current?.pointerId === event.pointerId) cancelGesture(); }}
      onLostPointerCapture={event => { if (gesture.current?.pointerId === event.pointerId) cancelGesture(); }}
      onDoubleClick={event => {
        if (blocked() || gesture.current || (event.target as HTMLElement).closest('button,[data-resize]')) return;
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-canvas-node-id]')?.dataset.canvasNodeId;
        const click = completedClick.current;
        completedClick.current = null;
        if (id && click?.id === id && click.scope.boardId === latest.current.board.id &&
          click.scope.expectedRevision === latest.current.board.revision) latest.current.onEdit(id);
      }}
      onContextMenu={event => event.preventDefault()}>
      <div className="canvas-world" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>{renderChildren(null)}</div>
      {sidebarHover ? <div className="canvas-sidebar-drop-hint" role="status">
        {sidebarHover.valid ? (sidebarHover.id ?
          `Drop into ${projection.index.get(sidebarHover.id)?.label ?? 'category'}` : 'Drop category onto board') :
          'Invalid destination — choose a different category'}
      </div> : null}
      {preview?.marquee ? <div className="canvas-marquee" style={{ left: preview.marquee.x, top: preview.marquee.y, width: preview.marquee.width, height: preview.marquee.height }} /> : null}
      {!board.nodes.some(node => node.kind === 'container') ? <p className="canvas-empty">Create a category to start the canvas. Items without a parent remain in Unsorted.</p> : null}
    </div>
  </section>;
}
