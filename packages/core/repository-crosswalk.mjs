/** Offline, preview-only repository bindings. No storage, service, filesystem or network access. */
import { clone, fail, isRecord, LIMITS, own, safeJSON, validateBoard, validateId } from './model.mjs';

export const CROSSWALK_PLAN_FORMAT = 'nobodyworld.hierarchy-board.repository-crosswalk-plan.v1';
export const REFERENCE_METADATA_KEY = 'nwRepositoryReference';
const REFERENCE_FORMAT = 'nobodyworld.hierarchy-board.repository-reference.v1';
export const REFERENCE_DEFINITION_PIN = Object.freeze({
    repository: 'local/unavailable',
    commit: 'unavailable',
    path: 'governance/org-variables.v1.json',
    blob: 'unavailable',
    sha256: '803e107be42ad7b7d328f315614c07bff40caafc7bc154256f7e1d13fa56427a',
    encodingStatus: 'candidate',
});
export const TAG_TARGET_SOURCE_PIN = Object.freeze({
    repository: 'local/unavailable',
    commit: 'unavailable',
});
const TAG_CATALOG = Object.freeze({
    repository: 'local/unavailable',
    revision: 'unavailable',
    status: 'proposed',
});
const reject = (code, message) => fail(`CROSSWALK_${code}`, message);
function requireValue(condition, code, message) { if (!condition) reject(code, message); }
function exact(value, keys, context, optional = []) {
    requireValue(isRecord(value) && keys.every(key => own(value, key)) &&
        Object.keys(value).every(key => keys.includes(key) || optional.includes(key)),
    'SHAPE', `${context} has missing or unsupported fields.`);
}
function textValue(value, max, context, empty = false) {
    requireValue(typeof value === 'string' && (empty || value.length > 0) && value.length <= max,
        'VALUE', `${context} must be a bounded ${empty ? '' : 'nonempty '}string.`);
}
function integer(value, min, max, context) {
    requireValue(Number.isSafeInteger(value) && value >= min && value <= max,
        'VALUE', `${context} is outside the supported integer range.`);
}
function digest(value, context) {
    requireValue(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && value.length === 64,
        'DIGEST', `${context} must be a lowercase SHA-256 digest.`);
}
function workspaceId(value) {
    requireValue(value === null || (typeof value === 'string' && value.length === 36 &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)),
    'WORKSPACE', 'Unsupported source workspace identity.');
}
function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
}
function same(a, b) { return canonical(a) === canonical(b); }

// The ordinary board importer accepts JSON.parse semantics. This identity boundary
// additionally refuses duplicate keys (including escaped spellings) instead of
// allowing last-key-wins to select a reference, pin or permission field.
function parse(text) {
    const value = safeJSON(text);
    const stack = [];
    for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]/g)) {
        const top = stack.at(-1);
        if (token === '{') stack.push({ keys: new Set(), key: true });
        else if (token === '[') stack.push({ array: true });
        else if (token === '}' || token === ']') stack.pop();
        else if (token === ',' && top && !top.array) top.key = true;
        else if (token.startsWith('"') && top?.key) {
            const key = JSON.parse(token);
            requireValue(!top.keys.has(key), 'DUPLICATE_KEY', 'Duplicate JSON property names are not supported.');
            top.keys.add(key);
            top.key = false;
        }
    }
    return value;
}
/** Reuse the identity boundary's bounded, duplicate-key-rejecting JSON parser. */
export function parseRepositoryIdentityDocument(text) { return parse(text); }
export async function sha256Text(text) {
    requireValue(typeof text === 'string', 'VALUE', 'Digest input must be text.');
    const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function definitions(text) {
    const catalog = parse(text);
    requireValue(await sha256Text(text) === REFERENCE_DEFINITION_PIN.sha256,
        'DEFINITION_PIN', 'Definition bytes differ from the reviewed candidate. Explicit contract review is required.');
    requireValue(catalog.format === 'nobodyworld.org-variables' && catalog.schema_version === 1 &&
        catalog.encoding_status === REFERENCE_DEFINITION_PIN.encodingStatus,
    'DEFINITION_PIN', 'Unsupported definition status or version.');
    const namespace = catalog.namespaces.find(value => value.kind === 'nw.repository' && value.key === 'github.com/repository');
    requireValue(Boolean(namespace), 'DEFINITION_PIN', 'The pinned repository definition is missing.');
    return namespace;
}
function reference(ref, definition) {
    exact(ref, ['kind', 'namespace', 'id'], 'Entity reference');
    requireValue(ref.kind === definition.kind && ref.namespace === definition.key,
        'REFERENCE', 'Only the reviewed GitHub repository namespace is supported; no other producer is allocated here.');
    requireValue(typeof ref.id === 'string' &&
        new RegExp(`^(?:${definition.id_pattern})$`, 'u').exec(ref.id)?.[0] === ref.id,
    'REFERENCE', 'Repository IDs must be full immutable decimal strings; names and numeric coercion are unsupported.');
}
function timestamp(value, context) {
    textValue(value, 24, context);
    requireValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value), 'VALUE', `${context} must be a UTC timestamp.`);
    const date = new Date(value);
    const normalized = value.includes('.') ? value.replace(/\.(\d{1,3})Z$/, (_, ms) => `.${ms.padEnd(3, '0')}Z`) : value.replace('Z', '.000Z');
    requireValue(Number.isFinite(date.valueOf()) && date.toISOString() === normalized,
        'VALUE', `${context} is not a valid calendar timestamp.`);
}
function record(value, definition) {
    exact(value, ['ref', 'observedName', 'displayLabel', 'sourceUrl', 'sourceRevision', 'observedAt', 'origin', 'assignments', 'unresolvedTags'], 'Source record');
    reference(value.ref, definition);
    textValue(value.observedName, 240, 'Observed name');
    textValue(value.displayLabel, 240, 'Source display label');
    textValue(value.sourceUrl, 2048, 'Source URL', true);
    if (value.sourceUrl) {
        let url;
        try { url = new URL(value.sourceUrl); } catch { reject('VALUE', 'Source URL is invalid.'); }
        requireValue(url.protocol === 'https:' && !url.username && !url.password,
            'VALUE', 'Source URL must be an inert HTTPS reference without credentials.');
    }
    textValue(value.sourceRevision, 240, 'Source observation revision');
    timestamp(value.observedAt, 'Source observation time');
    requireValue(['github-snapshot', 'user-reference', 'local'].includes(value.origin), 'VALUE', 'Unsupported observation origin.');
    requireValue(Array.isArray(value.assignments) && value.assignments.length <= 64 &&
        Array.isArray(value.unresolvedTags) && value.unresolvedTags.length <= 64,
    'VALUE', 'Source annotations exceed the supported bounds.');
    for (const assignment of value.assignments) {
        exact(assignment, ['tagId', 'at', 'actor', 'origin', 'catalogRevision'], 'Tag assignment');
        textValue(assignment.tagId, 240, 'Tag ID');
        textValue(assignment.actor, 240, 'Assignment actor');
        timestamp(assignment.at, 'Assignment time');
        requireValue(['manual', 'import'].includes(assignment.origin), 'VALUE', 'Unsupported assignment origin.');
        textValue(assignment.catalogRevision, 240, 'Assignment catalog revision');
        // Definitions of proposed, pending, retired or unknown annotations are not
        // imported. Keep their IDs and provenance verbatim, without execution rights.
    }
    for (const tag of value.unresolvedTags) textValue(tag, 240, 'Unresolved tag');
}
function sourceSnapshot(value, definition) {
    exact(value, ['format', 'schemaVersion', 'producer', 'coverage', 'workspaceId', 'workspaceRevision', 'catalog',
        'totalMatches', 'offset', 'limit', 'nextOffset', 'records', 'readOnly', 'executionAuthorized'], 'Source snapshot');
    requireValue(value.format === 'nobodyworld.tag-target.query-result.v1' && value.schemaVersion === 1 &&
        value.producer === 'app-tag-target' && value.coverage === 'local-workspace-only' &&
        value.readOnly === true && value.executionAuthorized === false,
    'SOURCE_CONTRACT', 'Unsupported query format, producer, coverage or authority flags.');
    requireValue(same(value.catalog, TAG_CATALOG), 'SOURCE_CATALOG', 'Only the reviewed proposed Tag Target catalog is supported.');
    workspaceId(value.workspaceId);
    integer(value.workspaceRevision, 0, Number.MAX_SAFE_INTEGER, 'Workspace revision');
    integer(value.totalMatches, 0, 1000, 'Match count');
    integer(value.offset, 0, 1000, 'Page offset');
    integer(value.limit, 1, 200, 'Page limit');
    const length = Math.min(value.limit, Math.max(0, value.totalMatches - value.offset));
    requireValue(Array.isArray(value.records) && value.records.length === length &&
        value.nextOffset === (value.offset + length < value.totalMatches ? value.offset + length : null),
    'SOURCE_PAGE', 'Query pagination is incomplete or inconsistent.');
    requireValue(value.workspaceId !== null || (value.workspaceRevision === 0 && value.totalMatches === 0),
        'WORKSPACE', 'A missing workspace cannot contain records or a nonzero revision.');
    const index = new Map();
    for (const item of value.records) {
        record(item, definition);
        const key = canonical(item.ref);
        requireValue(!index.has(key), 'AMBIGUOUS_SOURCE', 'Duplicate immutable references in one source page are ambiguous.');
        index.set(key, item);
    }
    return index;
}
function sourcePin(value) {
    exact(value, ['repository', 'commit', 'sha256', 'workspaceId', 'workspaceRevision'], 'Source pin');
    requireValue(value.repository === TAG_TARGET_SOURCE_PIN.repository && value.commit === TAG_TARGET_SOURCE_PIN.commit,
        'PRODUCER_PIN', 'Unreviewed producer source. A new source pin needs explicit contract review.');
    digest(value.sha256, 'Source digest');
    workspaceId(value.workspaceId);
    integer(value.workspaceRevision, 0, Number.MAX_SAFE_INTEGER, 'Expected workspace revision');
}
function existingBinding(value, definition) {
    exact(value, ['format', 'entity_ref', 'definition', 'observation', 'upstreamProvenance', 'lifecycle', 'readOnly', 'executionAuthorized'], 'Existing binding');
    requireValue(value.format === REFERENCE_FORMAT && same(value.definition, REFERENCE_DEFINITION_PIN) &&
        value.upstreamProvenance === 'unverified' && value.lifecycle === 'unknown' &&
        value.readOnly === true && value.executionAuthorized === false,
    'EXISTING_BINDING', 'Occupied reference metadata is not a supported preview binding.');
    reference(value.entity_ref, definition);
    const observation = value.observation;
    exact(observation, ['repository', 'commit', 'sha256', 'workspaceId', 'workspaceRevision', 'coverage', 'catalog', 'record'], 'Existing observation');
    sourcePin(Object.fromEntries(['repository', 'commit', 'sha256', 'workspaceId', 'workspaceRevision'].map(key => [key, observation[key]])));
    requireValue(observation.workspaceId !== null && observation.coverage === 'local-workspace-only' && same(observation.catalog, TAG_CATALOG),
        'EXISTING_BINDING', 'Existing binding has unsupported source scope.');
    record(observation.record, definition);
    requireValue(same(observation.record.ref, value.entity_ref), 'EXISTING_BINDING', 'Existing observation does not match its reference.');
}
/** Pure, exact-source validator reused by candidate unbind/rebind previews. */
export async function verifyExistingRepositoryBinding(value, definitionsText) {
    reject('UNAVAILABLE', 'Private repository bindings are disabled in this edition.');
    const definition = await definitions(definitionsText);
    existingBinding(value, definition);
    return clone(value);
}

/** A caller supplies four captured JSON texts. Successful output is an inert native
 * board candidate; any missing reference withholds the entire candidate. No apply,
 * approval, source retrieval, database or UI pathway is introduced by this function.
 */
export async function previewRepositoryCrosswalk({ boardText, planText, sourceText, definitionsText }) {
    reject('UNAVAILABLE', 'Private repository bindings are disabled in this edition.');
    const definition = await definitions(definitionsText);
    const plan = parse(planText);
    exact(plan, ['format', 'board', 'source', 'bindings'], 'Crosswalk plan');
    requireValue(plan.format === CROSSWALK_PLAN_FORMAT, 'PLAN_VERSION', 'Unsupported crosswalk plan version.');
    exact(plan.board, ['id', 'revision', 'sha256'], 'Board pin');
    validateId(plan.board.id);
    integer(plan.board.revision, 0, Number.MAX_SAFE_INTEGER, 'Expected board revision');
    digest(plan.board.sha256, 'Board digest');
    sourcePin(plan.source);
    const board = parse(boardText);
    exact(board, ['formatVersion', 'id', 'name', 'revision', 'nodes', 'layout'], 'Native board', ['profile', 'schema']);
    validateBoard(board);
    requireValue(board.id === plan.board.id && board.revision === plan.board.revision &&
        await sha256Text(boardText) === plan.board.sha256,
    'BOARD_PIN', 'The selected board bytes, ID or revision changed. Review a fresh explicit plan.');
    const source = parse(sourceText);
    requireValue(await sha256Text(sourceText) === plan.source.sha256,
        'SOURCE_PIN', 'Source bytes differ from the explicit expected digest.');
    const index = sourceSnapshot(source, definition);
    requireValue(source.workspaceId === plan.source.workspaceId && source.workspaceRevision === plan.source.workspaceRevision,
        'SOURCE_PIN', 'Source workspace identity or revision differs from the explicit plan.');
    requireValue(Array.isArray(plan.bindings) && plan.bindings.length > 0 && plan.bindings.length <= board.nodes.length,
        'SELECTION', 'Select one or more existing local nodes explicitly.');
    const nodes = new Map(board.nodes.map(node => [node.id, node]));
    const selected = new Set();
    const rows = [];
    for (const binding of plan.bindings) {
        exact(binding, ['nodeId', 'entity_ref'], 'Selected binding');
        validateId(binding.nodeId);
        reference(binding.entity_ref, definition);
        const node = nodes.get(binding.nodeId);
        requireValue(Boolean(node) && !selected.has(binding.nodeId), 'SELECTION', 'Selected node is missing or selected more than once.');
        selected.add(binding.nodeId);
        const previous = own(node.data, REFERENCE_METADATA_KEY) ? node.data[REFERENCE_METADATA_KEY] : undefined;
        if (own(node.data, REFERENCE_METADATA_KEY)) {
            existingBinding(previous, definition);
            requireValue(same(previous.entity_ref, binding.entity_ref), 'RETARGET', 'An existing binding cannot be retargeted by this preview.');
            requireValue(previous.observation.workspaceId === source.workspaceId, 'SOURCE_WORKSPACE', 'A binding cannot silently change source workspaces.');
            requireValue(previous.observation.workspaceRevision <= source.workspaceRevision,
                'STALE_SOURCE', 'Source revision is older than the existing binding.');
        }
        const observed = index.get(canonical(binding.entity_ref));
        if (observed && previous && previous.observation.workspaceRevision === source.workspaceRevision)
            requireValue(same(previous.observation.record, observed), 'SOURCE_CONFLICT', 'The same source revision contains a conflicting observation.');
        rows.push({ nodeId: binding.nodeId, entity_ref: clone(binding.entity_ref), status: observed ? 'matched' : 'unresolved',
            ...(observed ? {} : { reason: 'not-in-local-projection', lifecycle: 'unknown' }) });
    }
    const ready = rows.every(row => row.status === 'matched');
    let candidateBoard = null;
    if (ready) {
        const encodedLength = value => new TextEncoder().encode(JSON.stringify(value)).length;
        let projectedBytes = encodedLength(board);
        const metadata = new Map();
        for (const row of rows) {
            const value = {
                format: REFERENCE_FORMAT,
                entity_ref: row.entity_ref,
                definition: REFERENCE_DEFINITION_PIN,
                observation: { ...plan.source, coverage: source.coverage, catalog: source.catalog, record: index.get(canonical(row.entity_ref)) },
                upstreamProvenance: 'unverified', lifecycle: 'unknown', readOnly: true, executionAuthorized: false,
            };
            const data = nodes.get(row.nodeId).data;
            projectedBytes += encodedLength(value);
            projectedBytes += own(data, REFERENCE_METADATA_KEY) ? -encodedLength(data[REFERENCE_METADATA_KEY]) :
                encodedLength(REFERENCE_METADATA_KEY) + 1 + (Object.keys(data).length ? 1 : 0);
            requireValue(projectedBytes <= LIMITS.bytes, 'SIZE_LIMIT', 'The preview candidate would exceed the 4 MiB UTF-8 board limit.');
            metadata.set(row.nodeId, value);
        }
        // Budget before copying repeated observations; 5,000 selected views must
        // not multiply a bounded source record into an unbounded allocation.
        candidateBoard = clone(board);
        for (const node of candidateBoard.nodes)
            if (metadata.has(node.id)) node.data[REFERENCE_METADATA_KEY] = clone(metadata.get(node.id));
        validateBoard(candidateBoard);
        // Check UTF-8 byte bounds too; validateBoard's legacy size check uses code units.
        safeJSON(JSON.stringify(candidateBoard));
    }
    return {
        format: 'nobodyworld.hierarchy-board.repository-crosswalk-preview.v1', schemaVersion: 1,
        mode: 'preview-only', readOnly: true, executionAuthorized: false,
        status: ready ? 'ready' : 'unresolved', candidateAvailable: ready,
        board: clone(plan.board), definition: clone(REFERENCE_DEFINITION_PIN),
        source: { ...clone(plan.source), coverage: source.coverage, catalog: clone(source.catalog), upstreamProvenance: 'unverified',
            page: { offset: source.offset, limit: source.limit, totalMatches: source.totalMatches, nextOffset: source.nextOffset } },
        bindings: rows, unselectedNodeIds: board.nodes.filter(node => !selected.has(node.id)).map(node => node.id),
        candidateBoard,
    };
}
