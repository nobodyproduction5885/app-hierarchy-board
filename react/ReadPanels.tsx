import { Badge, EmptyState } from '@nobodyworld/ui-react/feedback';
import { Button } from '@nobodyworld/ui-react/forms';
import { counts, pathOf } from '../packages/core/model.mjs';
import type { Board, HierarchyNode, ProposalStatus } from '../packages/contracts/index';
import type { HumanBoardRecord, ProposalSummary } from './client';

function timestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString();
}
function actor(value: string) {
  return value === 'agent' ? 'Agent' : value === 'human' ? 'You' : 'Unknown actor';
}
export function Details({ board, selected, onInspect, onTagSearch, busy }: {
  board: Board; selected: HierarchyNode[]; onInspect: (id: string) => void;
  onTagSearch: (tag: string) => void; busy: boolean;
}) {
  const node = selected.length === 1 ? selected[0] : undefined;
  if (!selected.length) return <EmptyState title="Select a node"
    description="Choose an item or category to read its details. Hold Shift while selecting to include more nodes." />;
  if (!node) return <>
    <h3>{selected.length} nodes selected</h3>
    <p>{selected.filter(item => item.kind === 'item').length} items · {selected.filter(item => item.kind === 'container').length} categories</p>
    <ul className="selection-list">{selected.map(item => <li key={item.id}>
      <Button variant="secondary" disabled={busy} onClick={() => onInspect(item.id)} aria-label={`Inspect ${item.label}, ID ${item.id}`}>{item.label}</Button>
      <span className="muted">{pathOf(board, item.id)}</span>
    </li>)}</ul>
    <details className="inspector-advanced">
      <summary>Advanced selection IDs</summary>
      <ul className="selection-list">{selected.map(item =>
        <li key={item.id}><span>{item.label}</span><code>{item.id}</code></li>)}</ul>
    </details>
  </>;
  const contents = node.kind === 'container' ? counts(board, node.id) : null;
  return <article data-inspected-id={node.id}>
    <p className="eyebrow">{node.kind === 'container' ? 'Category details' : 'Item details'}</p>
    <h3>{node.label}</h3><p className="detail-path">{pathOf(board, node.id)}</p>
    {contents ? <p>{contents.items} items · {contents.categories} nested categories</p> : null}
    <h4>Notes</h4><p className="notes">{node.notes || 'No notes.'}</p>
    <h4>Color</h4><p>{node.color || 'slate'}</p>
    <h4>Tags</h4>{node.tags?.length ? <ul className="tags">{node.tags.map((tag, index) => <li key={index}>
      <button type="button" className="tag-chip" disabled={busy || !tag.trim()}
        aria-label={`Search for tag ${tag || '(empty tag)'}`} onClick={() => onTagSearch(tag)}>{tag || '(empty tag)'}</button>
    </li>)}</ul> : <p className="muted">No tags.</p>}
    <details className="inspector-advanced">
      <summary>Advanced details</summary>
      <dl className="identity-fields">
        <dt>Node ID</dt><dd><code>{node.id}</code></dd>
        <dt>Parent ID</dt><dd><code>{node.parentId ?? 'none'}</code></dd>
      </dl>
      <h4>Metadata</h4><pre className="metadata" aria-label="Node metadata">{JSON.stringify(node.data, null, 2)}</pre>
      <h4>Merged origins · preserved</h4>{node.origins?.length ?
        <pre className="metadata" aria-label="Merged origins">{JSON.stringify(node.origins, null, 2)}</pre> :
        <p className="muted">No merged origins.</p>}
    </details>
  </article>;
}
export function HistoryPanel({ record }: { record: HumanBoardRecord }) {
  return <section className="read-panel" aria-labelledby="history-title">
    <h2 id="history-title">History</h2>
    <p>{record.undo.length} reversible changes · {record.redo.length} available to redo</p>
    <p className="muted">Retained history for this board. Undo and Redo above use the saved history.</p>
    {record.history.length ? <ol className="activity-list" aria-label="Board history">
      {[...record.history].reverse().map(entry => <li key={entry.id}>
        <Badge>{entry.kind === 'undo' ? 'Undo' : entry.kind === 'redo' ? 'Redo' : 'Change'}</Badge>
        <h3>{entry.summary}</h3><p>{actor(entry.actor)} · Revision {entry.revision}</p>
        <p className="muted">{timestamp(entry.at)}</p>
      </li>)}
    </ol> : <EmptyState title="No history yet" description="The first change to this board will appear here." />}
  </section>;
}
const statuses: Record<ProposalStatus, { label: string; description: string }> = {
  pending: { label: 'Pending', description: 'Awaiting human review.' },
  stale: { label: 'Stale', description: 'The board changed after this request was proposed.' },
  rejected: { label: 'Rejected', description: 'This request was declined.' },
  committed: { label: 'Committed', description: 'This request was applied.' },
};
export function ProposalsPanel({ proposals, busy, reviewProposal }: {
  proposals: ProposalSummary[]; busy: boolean; reviewProposal: (proposalId: string) => Promise<void>;
}) {
  return <section className="read-panel" aria-labelledby="requests-title">
    <h2 id="requests-title">Change requests</h2>
    <p>{proposals.filter(proposal => proposal.status === 'pending').length} pending · {proposals.length} total</p>
    <p className="muted">Open a request to review its exact operation. Only a human can approve or reject it.</p>
    {proposals.length ? <ol className="activity-list" aria-label="Board change requests">
      {[...proposals].reverse().map(proposal => {
        const status = Object.hasOwn(statuses, proposal.status) ? statuses[proposal.status] : undefined;
        return <li key={proposal.id} data-proposal-id={proposal.id}>
          <Badge>{status?.label ?? 'Unknown status'}</Badge>
          <h3>{proposal.summary}</h3><p>{actor(proposal.actor)} · Based on revision {proposal.baseRevision}</p>
          <p>{status?.description ?? 'Refresh to read this request again.'}</p>
          <p className="muted">{timestamp(proposal.at)}</p>
          {proposal.resolvedAt ? <p className="muted">Resolved {timestamp(proposal.resolvedAt)}</p> : null}
          {proposal.committedRevision !== undefined ? <p>Committed revision {proposal.committedRevision}</p> : null}
          {proposal.status === 'pending' ? <Button variant="secondary" disabled={busy} aria-label={`Review proposal ID ${proposal.id}`}
            onClick={() => { void reviewProposal(proposal.id); }}>Review proposal</Button> : null}
        </li>;
      })}
    </ol> : <EmptyState title="No change requests yet" />}
  </section>;
}

