import { clone, validateBoard, validateLabel, validateId, requireNode, descendants, topmostIds, placement, growAncestors, tidyBoard, fail, uid, isRecord, inspectJSON } from './model.mjs';
/** Compute a complete candidate. The input document is never mutated. */
export function applyOperation(source, operation) {
    validateBoard(source);
    if (!isRecord(operation) || typeof operation.type !== 'string')
        fail('INVALID_OPERATION', 'An operation must include a type.');
    inspectJSON(operation);
    const board = clone(source);
    let summary = '';
    const affected = new Set();
    const destination = id => { if (id === null)
        return; if (requireNode(board, id).kind !== 'container')
        fail('INVALID_PARENT', 'Choose a category as the destination.'); };
    switch (operation.type) {
        case 'create': {
            const n = clone(operation.node);
            if (!n)
                fail('INVALID_NODE', 'A new node is required.');
            validateId(n.id);
            validateLabel(n.label);
            if (board.nodes.some(x => x.id === n.id))
                fail('DUPLICATE_ID', 'This identifier already exists.');
            n.parentId ??= null;
            n.data ??= {};
            n.notes ??= '';
            n.tags ??= [];
            n.color ??= n.kind === 'container' ? 'blue' : 'slate';
            destination(n.parentId);
            const pos = operation.position || placement(board, n.parentId, n.kind);
            board.nodes.push(n);
            board.layout[n.id] = n.kind === 'container' ? { x: pos.x, y: pos.y, width: 350, height: 200 } : { x: pos.x, y: pos.y };
            growAncestors(board, n.id);
            affected.add(n.id);
            summary = `Added ${n.kind === 'container' ? 'category' : 'item'} “${n.label}”`;
            break;
        }
        case 'edit': {
            const n = requireNode(board, operation.id);
            const edits = operation.changes;
            if (!isRecord(edits))
                fail('INVALID_OPERATION', 'Changes must be an object.');
            for (const key of Object.keys(edits)) {
                if (!['label', 'notes', 'tags', 'color', 'data'].includes(key))
                    fail('INVALID_OPERATION', `“${key}” cannot be edited here.`);
                n[key] = clone(edits[key]);
            }
            affected.add(n.id);
            summary = `Updated “${n.label}”`;
            break;
        }
        case 'move': {
            const ids = topmostIds(board, operation.ids || []);
            if (!ids.length)
                fail('EMPTY_SELECTION', 'Select at least one item or category.');
            const parentId = operation.parentId ?? null;
            destination(parentId);
            for (const id of ids) {
                if (id === parentId || descendants(board, id).includes(parentId))
                    fail('CYCLE', 'A category cannot be moved into itself or a descendant.');
            }
            for (const [i, id] of ids.entries()) {
                const n = requireNode(board, id);
                n.parentId = parentId;
                const p = operation.positions?.[id] || placement(board, parentId, n.kind);
                const next = { x: Math.max(parentId ? 16 : -50000, p.x), y: Math.max(parentId ? 62 : -50000, p.y) };
                board.layout[id] = { ...board.layout[id], ...next };
                if (parentId)
                    requireNode(board, parentId).collapsed = false;
                growAncestors(board, id);
                affected.add(id);
            }
            summary = `Moved ${ids.length === 1 ? `“${requireNode(board, ids[0]).label}”` : `${ids.length} nodes`} to ${parentId ? `“${requireNode(board, parentId).label}”` : 'Unsorted / board root'}`;
            break;
        }
        case 'position': {
            if (!isRecord(operation.positions))
                fail('INVALID_OPERATION', 'Positions are required.');
            for (const [id, p] of Object.entries(operation.positions)) {
                const n = requireNode(board, id);
                board.layout[id] = { ...board.layout[id], x: n.parentId ? Math.max(16, p.x) : p.x, y: n.parentId ? Math.max(62, p.y) : p.y };
                affected.add(id);
                growAncestors(board, id);
            }
            summary = `Repositioned ${affected.size} ${affected.size === 1 ? 'node' : 'nodes'}`;
            break;
        }
        case 'resize': {
            const n = requireNode(board, operation.id);
            if (n.kind !== 'container')
                fail('INVALID_OPERATION', 'Only categories can be resized.');
            const children = board.nodes.filter(c => c.parentId === n.id);
            const minWidth = Math.max(300, ...children.map(c => board.layout[c.id].x + (c.kind === 'container' ? board.layout[c.id].width : 282) + 20));
            const minHeight = Math.max(140, ...children.map(c => board.layout[c.id].y + (c.kind === 'container' ? board.layout[c.id].height : 40) + 20));
            board.layout[n.id].width = Math.max(minWidth, operation.width);
            board.layout[n.id].height = Math.max(minHeight, operation.height);
            growAncestors(board, n.id);
            affected.add(n.id);
            summary = `Resized “${n.label}”`;
            break;
        }
        case 'collapse': {
            const n = requireNode(board, operation.id);
            if (n.kind !== 'container')
                fail('INVALID_OPERATION', 'Only categories can be collapsed.');
            n.collapsed = Boolean(operation.collapsed);
            affected.add(n.id);
            summary = `${n.collapsed ? 'Collapsed' : 'Expanded'} “${n.label}”`;
            break;
        }
        case 'merge': {
            const from = requireNode(board, operation.sourceId);
            const to = requireNode(board, operation.targetId);
            if (from.kind !== 'container' || to.kind !== 'container')
                fail('INVALID_MERGE', 'Merge requires two categories.');
            if (from.id === to.id || descendants(board, from.id).includes(to.id) || descendants(board, to.id).includes(from.id))
                fail('INVALID_MERGE', 'Related categories cannot be merged. Choose categories that are not ancestors or descendants.');
            const children = board.nodes.filter(n => n.parentId === from.id);
            const total = descendants(board, from.id).length;
            // Preserve source category metadata even after its structural node is retired.
            to.origins ??= [];
            to.origins.push({ id: from.id, label: from.label, data: clone(from.data), notes: from.notes || '', tags: from.tags || [], color: from.color || 'slate', origins: from.origins || [] });
            for (const child of children) {
                const p = placement(board, to.id, child.kind);
                child.parentId = to.id;
                board.layout[child.id] = { ...board.layout[child.id], ...p };
                growAncestors(board, child.id);
                affected.add(child.id);
            }
            to.collapsed = false;
            board.nodes = board.nodes.filter(n => n.id !== from.id);
            delete board.layout[from.id];
            affected.add(from.id);
            affected.add(to.id);
            summary = `Merged “${from.label}” into “${to.label}” · ${total} descendant${total === 1 ? '' : 's'} preserved`;
            break;
        }
        case 'delete': {
            const ids = topmostIds(board, operation.ids || []);
            if (!ids.length)
                fail('EMPTY_SELECTION', 'Select something to remove.');
            for (const id of ids) {
                affected.add(id);
                for (const child of descendants(board, id))
                    affected.add(child);
            }
            board.nodes = board.nodes.filter(n => !affected.has(n.id));
            for (const id of affected)
                delete board.layout[id];
            summary = `Removed ${affected.size} ${affected.size === 1 ? 'node' : 'nodes'}`;
            break;
        }
        case 'tidy': {
            tidyBoard(board, operation.parentId ?? null);
            board.nodes.forEach(n => affected.add(n.id));
            summary = 'Arranged the board';
            break;
        }
        case 'renameBoard': {
            validateLabel(operation.name);
            board.name = operation.name.trim();
            summary = `Renamed board to “${board.name}”`;
            break;
        }
        case 'profile': {
            board.profile = clone(operation.profile);
            if (operation.schema !== undefined)
                board.schema = clone(operation.schema);
            else
                delete board.schema;
            summary = 'Updated import profile and schema';
            break;
        }
        case 'import': {
            const imported = clone(operation.board);
            validateBoard(imported);
            const mode = operation.mode || 'replace';
            if (!['replace', 'append', 'update'].includes(mode))
                fail('INVALID_IMPORT', 'Choose replace, append, or update import mode.');
            if (mode === 'replace') {
                board.nodes = imported.nodes;
                board.layout = imported.layout;
                board.profile = imported.profile;
                if (imported.schema !== undefined)
                    board.schema = imported.schema;
                else
                    delete board.schema;
            }
            else {
                for (const n of imported.nodes) {
                    const existing = board.nodes.find(x => x.id === n.id);
                    if (existing && mode === 'append')
                        fail('DUPLICATE_ID', `“${n.label}” already exists. Choose Update by ID or change its identifier.`);
                    if (existing) {
                        Object.assign(existing, n);
                        board.layout[n.id] = imported.layout[n.id];
                    }
                    else {
                        board.nodes.push(n);
                        board.layout[n.id] = imported.layout[n.id];
                    }
                }
            }
            imported.nodes.forEach(n => affected.add(n.id));
            summary = `${mode === 'replace' ? 'Replaced board with' : mode === 'append' ? 'Added' : 'Updated from'} ${imported.nodes.length} imported nodes`;
            break;
        }
        default: fail('UNKNOWN_OPERATION', `Unsupported operation: ${operation.type}`);
    }
    board.revision = source.revision + 1;
    validateBoard(board);
    return { board, summary, affected: [...affected] };
}
function changedEntries(before, after) {
    const left = new Map(before.map(x => [x.id, x]));
    const right = new Map(after.map(x => [x.id, x]));
    const entries = [];
    for (const id of new Set([...left.keys(), ...right.keys()]))
        if (JSON.stringify(left.get(id)) !== JSON.stringify(right.get(id)))
            entries.push({ id, before: left.get(id) ?? null, after: right.get(id) ?? null });
    return entries;
}
export function makePatch(before, after) {
    const layout = [];
    for (const id of new Set([...Object.keys(before.layout), ...Object.keys(after.layout)]))
        if (JSON.stringify(before.layout[id]) !== JSON.stringify(after.layout[id]))
            layout.push({ id, before: before.layout[id] ?? null, after: after.layout[id] ?? null });
    const fields = [];
    for (const key of ['name', 'profile', 'schema'])
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
            fields.push({ key, before: before[key] ?? null, after: after[key] ?? null });
    return { nodes: changedEntries(before.nodes, after.nodes), layout, fields };
}
export function applyPatch(source, patch, direction) {
    const board = clone(source);
    const expected = direction === 'before' ? 'after' : 'before';
    const nodes = new Map(board.nodes.map(n => [n.id, n]));
    for (const entry of patch.nodes) {
        if (JSON.stringify(nodes.get(entry.id) ?? null) !== JSON.stringify(entry[expected]))
            fail('UNDO_CONFLICT', 'The board has changed since this operation.');
        if (entry[direction] === null)
            nodes.delete(entry.id);
        else
            nodes.set(entry.id, clone(entry[direction]));
    }
    board.nodes = [...nodes.values()];
    for (const entry of patch.layout) {
        if (entry[direction] === null)
            delete board.layout[entry.id];
        else
            board.layout[entry.id] = clone(entry[direction]);
    }
    for (const entry of patch.fields) {
        if (entry[direction] === null)
            delete board[entry.key];
        else
            board[entry.key] = clone(entry[direction]);
    }
    board.revision++;
    validateBoard(board);
    return board;
}
export function newNode(kind, label, parentId = null, color = 'blue') { return { id: uid(kind === 'container' ? 'cat' : 'item'), kind, label, parentId, color, notes: '', tags: [], data: {} }; }
