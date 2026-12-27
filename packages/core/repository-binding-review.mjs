/** Read-only, human-review projection of a saved native-board import proposal.
 *  Never grants service authority: the existing owner-only accept path owns writes.
 */
import { REFERENCE_DEFINITION_PIN, REFERENCE_METADATA_KEY, TAG_TARGET_SOURCE_PIN } from './repository-crosswalk.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const refKey = value => value && typeof value === 'object' &&
  typeof value.kind === 'string' && typeof value.namespace === 'string' && typeof value.id === 'string'
  ? [value.kind, value.namespace, value.id].join(':') : null;
const binding = node => node?.data && Object.prototype.hasOwnProperty.call(node.data, REFERENCE_METADATA_KEY)
  ? node.data[REFERENCE_METADATA_KEY] : undefined;
const strip = board => {
  const copy = structuredClone(board);
  for (const node of copy.nodes) {
    if (node.data && typeof node.data === 'object') delete node.data[REFERENCE_METADATA_KEY];
  }
  return copy;
};

export function inspectRepositoryBindingProposal(board, operation) {
  // The owner UI emits a narrow edit(data) proposal. Retain read-only impact
  // inspection for saved native replace proposals from earlier preview tooling.
  const candidate = operation?.type === 'import' && operation.mode === 'replace'
    ? operation.board
    : operation?.type === 'edit' && operation.changes &&
      Object.prototype.hasOwnProperty.call(operation.changes, 'data')
      ? { ...board, nodes: board.nodes.map(node => node.id === operation.id
          ? { ...node, ...operation.changes } : node) }
      : null;
  if (!candidate || !Array.isArray(candidate.nodes)) return null;
  const oldNodes = new Map(board.nodes.map(node => [node.id, node]));
  const newNodes = new Map(candidate.nodes.map(node => [node.id, node]));
  const rows = [];
  for (const id of new Set([...oldNodes.keys(), ...newNodes.keys()])) {
    const previous = binding(oldNodes.get(id));
    const next = binding(newNodes.get(id));
    if (same(previous, next)) continue;
    if (previous === undefined && next === undefined) continue;
    const previousRef = refKey(previous?.entity_ref);
    const nextRef = refKey(next?.entity_ref);
    const validNext = next?.format === 'nobodyworld.hierarchy-board.repository-reference.v1' &&
      same(next.definition, REFERENCE_DEFINITION_PIN) &&
      next.upstreamProvenance === 'unverified' && next.lifecycle === 'unknown' &&
      next.readOnly === true && next.executionAuthorized === false &&
      next.entity_ref?.kind === 'nw.repository' &&
      next.entity_ref?.namespace === 'github.com/repository' &&
      typeof next.entity_ref?.id === 'string' && /^[1-9][0-9]{0,19}$/.test(next.entity_ref.id) &&
      next.observation?.record?.ref && same(next.observation.record.ref, next.entity_ref) &&
      next.observation?.repository === TAG_TARGET_SOURCE_PIN.repository &&
      next.observation?.commit === TAG_TARGET_SOURCE_PIN.commit &&
      typeof next.observation?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(next.observation.sha256) &&
      typeof next.observation?.workspaceId === 'string' &&
      Number.isSafeInteger(next.observation?.workspaceRevision) &&
      next.observation.workspaceRevision >= 0 &&
      next.observation?.catalog?.status === 'proposed' &&
      next.observation?.coverage === 'local-workspace-only';
    const preserveIdentity = previousRef === null || previousRef === nextRef;
    const preserveSource = previous === undefined ||
      (previous?.observation?.workspaceId === next?.observation?.workspaceId &&
       Number.isSafeInteger(previous?.observation?.workspaceRevision) &&
       Number.isSafeInteger(next?.observation?.workspaceRevision) &&
       previous.observation.workspaceRevision <= next.observation.workspaceRevision &&
       (previous.observation.workspaceRevision !== next.observation.workspaceRevision ||
        same(previous.observation.record, next.observation.record)));
    rows.push({
      nodeId: id, localLabel: oldNodes.get(id)?.label ?? '(missing node)',
      previousId: previous?.entity_ref?.id ?? null, nextId: next?.entity_ref?.id ?? null,
      observedName: typeof next?.observation?.record?.observedName === 'string'
        ? next.observation.record.observedName : '(unavailable)',
      kind: previous === undefined ? 'bind' : next === undefined ? 'remove' : 'refresh',
      valid: !!validNext && preserveIdentity && preserveSource && oldNodes.has(id) && newNodes.has(id),
    });
  }
  if (!rows.length) return null;
  const unchangedOutsideBindings = same(strip(board), strip(candidate));
  return {
    rows,
    referenceOnly: unchangedOutsideBindings && rows.every(row => row.valid),
    unchangedOutsideBindings,
  };
}
