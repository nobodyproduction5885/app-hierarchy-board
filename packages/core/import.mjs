import { uid, validateLabel, emptyBoard, validateBoard, safeJSON, fail, isRecord, validateId, tidyBoard, LIMITS, inspectJSON, clone } from './model.mjs';
import { checkSchema, validateSchemaData } from './schema.mjs';
export const DEFAULT_PROFILE = Object.freeze({ kind: 'auto', rootPath: '', idField: 'id', labelField: 'name', parentField: 'parentId', childrenField: 'children', kindField: 'kind' });
export function readPath(object, path) {
    if (!path)
        return object;
    if (typeof path !== 'string' || path.length > 240)
        fail('INVALID_MAPPING', 'Field paths must be shorter than 240 characters.');
    let current = object;
    for (const key of path.split('.')) {
        if (['__proto__', 'constructor', 'prototype'].includes(key))
            fail('UNSAFE_KEY', 'Reserved field names cannot be mapped.');
        current = current?.[key];
    }
    return current;
}
// A pasted list creates a new board only. Treat every line as a literal label,
// including JSON-looking strings. Never derive identity from a label.
export function previewList(text, name = '') {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > LIMITS.bytes)
        fail('SIZE_LIMIT', 'List exceeds the document size limit.');
    const title = name.trim() || 'Imported list';
    validateLabel(title);
    const board = emptyBoard(title);
    const seen = new Set();
    let repeats = 0;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
        const label = match[0].trim();
        if (!label) continue;
        const index = board.nodes.length;
        if (index >= LIMITS.nodes) fail('NODE_LIMIT', 'Too many list items.');
        validateLabel(label);
        const id = uid('item');
        board.nodes.push({ id, kind: 'item', label, parentId: null, data: {}, color: 'slate', notes: '', tags: [] });
        // Keep source order and fit even the largest supported list in the canvas bounds.
        board.layout[id] = { x: 60 + Math.floor(index / 50) * 360, y: 80 + (index % 50) * 50 };
        if (seen.has(label)) repeats++;
        seen.add(label);
    }
    if (!board.nodes.length) fail('EMPTY_LIST', 'Paste at least one item.');
    validateBoard(board);
    return { kind: 'board', board, profile: board.profile,
        summary: `${title} · ${board.nodes.length} items in pasted order`,
        warnings: repeats ? [`Repeated names kept as separate items: ${repeats}`] : [] };
}
export function previewImport(text, profile = {}, schemaText = '') {
    const raw = safeJSON(text);
    const mapping = { ...DEFAULT_PROFILE, ...profile };
    const schema = schemaText.trim() ? safeJSON(schemaText) : undefined;
    if (schema !== undefined)
        validateSchemaData(schema, raw);
    if (isRecord(raw) && raw.$schema && !raw.nodes) {
        checkSchema(raw);
        return { kind: 'schema', schema: raw, profile: mapping, summary: 'Schema profile ready. Import data separately to create items.', warnings: ['Only the documented safe JSON Schema subset is supported.'] };
    }
    const board = normalizeImport(raw, mapping);
    if (schema !== undefined)
        board.schema = schema;
    const names = new Map();
    for (const n of board.nodes) {
        names.set(n.label, (names.get(n.label) || 0) + 1);
    }
    const duplicates = [...names].filter(([, count]) => count > 1).map(([name]) => name);
    return { kind: 'board', board, profile: mapping, summary: `${board.nodes.filter(n => n.kind === 'item').length} items and ${board.nodes.filter(n => n.kind === 'container').length} categories`, warnings: duplicates.length ? [`Duplicate labels kept as distinct identities: ${duplicates.slice(0, 5).join(', ')}`] : [] };
}
export function normalizeImport(raw, mapping = DEFAULT_PROFILE) {
    inspectJSON(raw);
    if (isRecord(raw) && raw.formatVersion !== undefined) {
        const board = clone(raw);
        board.id ??= board.boardId;
        delete board.boardId;
        board.name ??= 'Imported board';
        board.revision ??= 0;
        board.nodes?.forEach(n => { n.data ??= {}; n.parentId ??= null; });
        return validateBoard(board);
    }
    const board = emptyBoard('Imported board');
    board.profile = { ...DEFAULT_PROFILE, ...mapping };
    let records = readPath(raw, mapping.rootPath || '');
    if (!Array.isArray(records)) {
        if (Array.isArray(records?.nodes))
            records = records.nodes;
        else if (Array.isArray(records?.categories))
            records = records.categories;
        else if (Array.isArray(records?.items))
            records = records.items;
        else if (isRecord(records) && (records.name || records.label || records.children))
            records = [records];
        else
            fail('IMPORT_SHAPE', 'Select an array using Root path, or provide a native board, flat records, or nested children.');
    }
    let kind = mapping.kind || 'auto';
    if (kind === 'auto')
        kind = records.some(x => isRecord(x) && (Array.isArray(readPath(x, mapping.childrenField || 'children')) || Array.isArray(x.items))) ? 'nested' : 'flat';
    if (!['nested', 'flat'].includes(kind))
        fail('INVALID_MAPPING', 'Choose Auto, Flat, or Nested for this JSON.');
    const used = new Set();
    let generated = 0;
    function recordNode(record, parentId = null, depth = 0) {
        if (depth > LIMITS.depth)
            fail('DEPTH_LIMIT', 'The imported hierarchy is too deep.');
        if (board.nodes.length >= LIMITS.nodes)
            fail('NODE_LIMIT', `Import is limited to ${LIMITS.nodes} nodes.`);
        if (typeof record === 'string')
            record = { name: record };
        if (!isRecord(record))
            fail('INVALID_RECORD', 'Every record must be an object or a text item.');
        let label = readPath(record, mapping.labelField || 'name') ?? record.label ?? record.name ?? record.full_name;
        if (typeof label !== 'string')
            fail('MISSING_LABEL', `A record is missing its label. Map the name field before importing.`);
        let rawId = readPath(record, mapping.idField || 'id');
        let id = rawId === undefined || rawId === null ? 'import-' + (++generated) : String(rawId);
        validateId(id);
        if (used.has(id))
            fail('DUPLICATE_ID', `Duplicate identifier “${id}”. Every record needs a stable unique ID.`);
        used.add(id);
        const children = readPath(record, mapping.childrenField || 'children') ?? record.items;
        const explicitKind = readPath(record, mapping.kindField || 'kind');
        const nodeKind = explicitKind === 'container' || explicitKind === 'category' || Array.isArray(children) ? 'container' : 'item';
        const parent = kind === 'flat' ? (readPath(record, mapping.parentField || 'parentId') ?? null) : parentId;
        const data = isRecord(record.data) ? clone(record.data) : {};
        const excluded = new Set(['children', 'items', 'data', 'name', 'label', 'id', 'parentId', 'kind', 'notes', 'tags', 'color', mapping.childrenField, mapping.idField, mapping.labelField, mapping.parentField, mapping.kindField]);
        for (const [key, value] of Object.entries(record))
            if (!excluded.has(key))
                data[key] = clone(value);
        const n = { id, kind: nodeKind, label, parentId: parent === null ? null : String(parent), data, color: ['blue', 'violet', 'teal', 'amber', 'rose', 'slate'].includes(record.color) ? record.color : nodeKind === 'container' ? 'blue' : 'slate', notes: typeof record.notes === 'string' ? record.notes : '', tags: Array.isArray(record.tags) ? record.tags : [] };
        board.nodes.push(n);
        board.layout[id] = nodeKind === 'container' ? { x: 0, y: 0, width: 350, height: 200 } : { x: 20, y: 70 };
        if (kind === 'nested' && children !== undefined) {
            if (!Array.isArray(children))
                fail('INVALID_CHILDREN', `Children of “${label}” must be an array.`);
            children.forEach(child => recordNode(child, id, depth + 1));
        }
    }
    records.forEach(record => recordNode(record));
    // A referenced parent record is structurally a category even without a kind field.
    if (kind === 'flat') {
        const byId = new Map(board.nodes.map(node => [node.id, node]));
        for (const n of board.nodes)
            if (n.parentId) {
                const p = byId.get(n.parentId);
                if (p && p.kind === 'item') {
                    p.kind = 'container';
                    p.color = 'blue';
                    board.layout[p.id] = { x: 0, y: 0, width: 350, height: 200 };
                }
            }
    }
    validateBoard(board);
    tidyBoard(board);
    return validateBoard(board);
}
