/** Pure, host-independent hierarchy model. No DOM, filesystem, or network access. */
export const FORMAT_VERSION = 1;
export const LIMITS = Object.freeze({ nodes: 5000, depth: 32, bytes: 4 * 1024 * 1024, label: 240, history: 80, historyBytes: 16 * 1024 * 1024 });
export const COLORS = ['blue', 'violet', 'teal', 'amber', 'rose', 'slate'];
export class BoardError extends Error {
    constructor(code, message, details = undefined) { super(message); this.name = 'BoardError'; this.code = code; this.details = details; }
}
export const fail = (code, message, details) => { throw new BoardError(code, message, details); };
export const clone = value => structuredClone(value);
export const uid = (prefix = 'n') => `${prefix}_${globalThis.crypto.randomUUID()}`;
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
export function safeJSON(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > LIMITS.bytes)
        fail('SIZE_LIMIT', 'JSON must be no larger than 4 MiB.');
    let value;
    try {
        value = JSON.parse(text);
    }
    catch (error) {
        fail('INVALID_JSON', `Invalid JSON: ${error.message}`);
    }
    inspectJSON(value);
    return value;
}
export function inspectJSON(value, depth = 0, budget = { count: 0 }) {
    if (depth > 64 || ++budget.count > 200000)
        fail('COMPLEXITY_LIMIT', 'The JSON structure is too deeply nested or too large.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean')
        return;
    if (typeof value === 'number') {
        if (!Number.isFinite(value))
            fail('INVALID_DATA', 'Numbers must be finite.');
        return;
    }
    if (!Array.isArray(value) && !isRecord(value))
        fail('INVALID_DATA', 'Only JSON-compatible values are allowed.');
    for (const [key, item] of Object.entries(value)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key))
            fail('UNSAFE_KEY', `The reserved key “${key}” is not supported.`);
        inspectJSON(item, depth + 1, budget);
    }
}
export function validateId(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,179}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id))
        fail('INVALID_ID', 'Identifiers must be 1–180 safe letters, numbers, or . _ : @ / - characters.');
}
export function validateLabel(label) {
    if (typeof label !== 'string' || !label.trim() || label.length > LIMITS.label)
        fail('INVALID_LABEL', 'Names must contain 1–240 characters.');
}
export function emptyBoard(name = 'Untitled board') {
    validateLabel(name);
    return { formatVersion: FORMAT_VERSION, id: uid('board'), name, revision: 0, profile: { kind: 'auto', labelField: 'name', idField: 'id', parentField: 'parentId', childrenField: 'children' }, nodes: [], layout: {} };
}
export function validateBoard(board) {
    if (!isRecord(board) || board.formatVersion !== FORMAT_VERSION)
        fail('FORMAT_VERSION', 'Unsupported board format. Expected formatVersion 1.');
    validateId(board.id);
    validateLabel(board.name);
    if (!Number.isSafeInteger(board.revision) || board.revision < 0)
        fail('INVALID_REVISION', 'The board revision is invalid.');
    if (!Array.isArray(board.nodes) || board.nodes.length > LIMITS.nodes)
        fail('NODE_LIMIT', `A board may contain at most ${LIMITS.nodes.toLocaleString()} nodes.`);
    if (!isRecord(board.layout))
        fail('INVALID_LAYOUT', 'The board must include a layout object.');
    const index = new Map();
    for (const node of board.nodes) {
        if (!isRecord(node))
            fail('INVALID_NODE', 'Each node must be an object.');
        validateId(node.id);
        validateLabel(node.label);
        if (index.has(node.id))
            fail('DUPLICATE_ID', `Duplicate identifier: ${node.id}`);
        if (!['item', 'container'].includes(node.kind))
            fail('INVALID_KIND', `Invalid node kind for ${node.label}.`);
        if (node.parentId !== null && typeof node.parentId !== 'string')
            fail('INVALID_PARENT', `Invalid parent for ${node.label}.`);
        if (node.color && !COLORS.includes(node.color))
            fail('INVALID_COLOR', `Invalid color for ${node.label}.`);
        if (!isRecord(node.data))
            fail('INVALID_DATA', `Metadata for ${node.label} must be an object.`);
        if (node.notes !== undefined && (typeof node.notes !== 'string' || node.notes.length > 10000))
            fail('INVALID_NOTES', 'Notes must be shorter than 10,000 characters.');
        if (node.tags !== undefined && (!Array.isArray(node.tags) || node.tags.length > 30 || node.tags.some(t => typeof t !== 'string' || t.length > 80)))
            fail('INVALID_TAGS', 'Use at most 30 text tags, each no longer than 80 characters.');
        inspectJSON(node.data);
        if (node.origins !== undefined)
            inspectJSON(node.origins);
        const position = board.layout[node.id];
        if (!isRecord(position) || !['x', 'y'].every(k => Number.isFinite(position[k]) && Math.abs(position[k]) <= 100000))
            fail('INVALID_LAYOUT', `Invalid position for ${node.label}.`);
        if (node.kind === 'container' && (!Number.isFinite(position.width) || !Number.isFinite(position.height) || position.width < 280 || position.height < 110 || position.width > 50000 || position.height > 50000))
            fail('INVALID_LAYOUT', `Invalid category size for ${node.label}.`);
        index.set(node.id, node);
    }
    for (const node of board.nodes) {
        let current = node;
        const seen = new Set([node.id]);
        while (current.parentId !== null) {
            const parent = index.get(current.parentId);
            if (!parent || parent.kind !== 'container')
                fail('MISSING_PARENT', `“${current.label}” has a missing or non-category parent.`);
            if (seen.has(parent.id))
                fail('CYCLE', 'A category cannot contain itself or one of its ancestors.');
            seen.add(parent.id);
            if (seen.size > LIMITS.depth)
                fail('DEPTH_LIMIT', `Hierarchy depth is limited to ${LIMITS.depth}.`);
            current = parent;
        }
    }
    for (const key of Object.keys(board.layout))
        if (!index.has(key))
            fail('ORPHAN_LAYOUT', `Layout references missing node ${key}.`);
    if (board.schema !== undefined)
        inspectJSON(board.schema);
    if (board.profile !== undefined)
        inspectJSON(board.profile);
    if (JSON.stringify(board).length > LIMITS.bytes)
        fail('SIZE_LIMIT', 'The board exceeds the 4 MiB document limit.');
    return board;
}
export const nodeIndex = board => new Map(board.nodes.map(node => [node.id, node]));
export function requireNode(board, id) {
    const node = board.nodes.find(n => n.id === id);
    if (!node)
        fail('NOT_FOUND', `The node “${id}” no longer exists.`);
    return node;
}
export function descendants(board, id) {
    const byParent = new Map();
    for (const n of board.nodes) {
        if (!byParent.has(n.parentId))
            byParent.set(n.parentId, []);
        byParent.get(n.parentId).push(n.id);
    }
    const result = [];
    const visit = parent => { for (const child of byParent.get(parent) || []) {
        result.push(child);
        visit(child);
    } };
    visit(id);
    return result;
}
export function depthOf(board, id, index = nodeIndex(board)) {
    let depth = 0;
    let current = index.get(id);
    while (current?.parentId) {
        depth++;
        current = index.get(current.parentId);
    }
    return depth;
}
export function pathOf(board, id, index = nodeIndex(board)) {
    const parts = [];
    let current = index.get(id);
    while (current) {
        parts.unshift(current.label);
        current = index.get(current.parentId);
    }
    return parts.join(' / ');
}
export function absolutePosition(board, id, index = nodeIndex(board)) {
    let node = index.get(id);
    let x = 0;
    let y = 0;
    while (node) {
        const p = board.layout[node.id];
        x += p.x;
        y += p.y;
        node = index.get(node.parentId);
    }
    return { x, y };
}
export function topmostIds(board, ids) {
    const wanted = new Set(ids);
    const index = nodeIndex(board);
    return [...wanted].filter(id => { let n = index.get(id); if (!n)
        fail('NOT_FOUND', `Missing node ${id}.`); while (n.parentId) {
        if (wanted.has(n.parentId))
            return false;
        n = index.get(n.parentId);
    } return true; });
}
/** Number of nested items per category for a validated board. */
export function descendantItemCounts(board, index = nodeIndex(board)) {
    const counts = new Map();
    for (const node of board.nodes) {
        if (node.kind !== 'item') continue;
        let parentId = node.parentId;
        while (parentId !== null) {
            counts.set(parentId, (counts.get(parentId) ?? 0) + 1);
            parentId = index.get(parentId).parentId;
        }
    }
    return counts;
}
export function counts(board, parentId) {
    const ids = parentId ? new Set(descendants(board, parentId)) : null;
    const nodes = ids ? board.nodes.filter(n => ids.has(n.id)) : board.nodes;
    return { items: nodes.filter(n => n.kind === 'item').length, categories: nodes.filter(n => n.kind === 'container').length, unsorted: nodes.filter(n => n.kind === 'item' && n.parentId === null).length };
}
export function placement(board, parentId, kind = 'item') {
    const children = board.nodes.filter(n => n.parentId === parentId);
    if (parentId === null) {
        if (kind === 'item')
            return { x: 60, y: 80 + children.filter(n => n.kind === 'item').length * 50 };
        const containers = children.filter(n => n.kind === 'container');
        return { x: 60 + (containers.length % 3) * 400, y: 70 + Math.floor(containers.length / 3) * 400 };
    }
    const bottom = children.reduce((max, n) => Math.max(max, board.layout[n.id].y + (n.kind === 'container' ? board.layout[n.id].height : 40)), 58);
    return { x: 20, y: children.length ? bottom + 12 : 70 };
}
export function growAncestors(board, id) {
    const index = nodeIndex(board);
    let parent = index.get(index.get(id)?.parentId);
    while (parent) {
        const children = board.nodes.filter(n => n.parentId === parent.id);
        const p = board.layout[parent.id];
        for (const child of children) {
            const c = board.layout[child.id];
            p.width = Math.max(p.width, c.x + (child.kind === 'container' ? c.width : 282) + 20);
            p.height = Math.max(p.height, c.y + (child.kind === 'container' ? c.height : 40) + 20);
        }
        parent = index.get(parent.parentId);
    }
}
export function tidyBoard(board, rootId = null) {
    const tidy = parentId => {
        const children = board.nodes.filter(n => n.parentId === parentId);
        const items = children.filter(n => n.kind === 'item').sort((a, b) => a.label.localeCompare(b.label));
        const categories = children.filter(n => n.kind === 'container');
        let y = parentId ? 70 : 80;
        const x = parentId ? 20 : 60;
        items.forEach((n, i) => { board.layout[n.id] = { x, y: y + i * 50 }; });
        y += items.length * 50;
        let rowHeight = 0;
        categories.forEach((n, i) => {
            tidy(n.id);
            const l = board.layout[n.id];
            if (parentId) {
                l.x = x;
                l.y = y;
                y += l.height + 24;
            }
            else {
                if (i % 3 === 0 && i) {
                    y += rowHeight + 32;
                    rowHeight = 0;
                }
                l.x = x + (i % 3) * 400;
                l.y = y;
                rowHeight = Math.max(rowHeight, l.height);
            }
        });
        if (parentId) {
            const p = board.layout[parentId];
            p.width = Math.max(340, ...categories.map(n => board.layout[n.id].width + 40));
            p.height = Math.max(160, y + 12);
        }
    };
    tidy(rootId);
    return board;
}
