import { Button } from '@nobodyworld/ui-react/forms';
import { Badge } from '@nobodyworld/ui-react/feedback';
import { inspectRepositoryBindingProposal } from '../packages/core/repository-binding-review.mjs';
import type { Board, Proposal } from '../packages/contracts/index';
import type { ResolveProposal } from './client';

export function ProposalReview({ board, proposal, busy, resolveProposal, onClose }: {
  board: Board; proposal: Proposal; busy: boolean; resolveProposal: ResolveProposal; onClose: () => void;
}) {
  const current = proposal.boardId === board.id && proposal.baseRevision === board.revision;
  const actionable = proposal.status === 'pending' && current;
  const status = proposal.status === 'pending' && !current ? 'stale' : proposal.status;
  const affectedCount = new Set(proposal.affected).size;
  const bindingImpact = inspectRepositoryBindingProposal(board, proposal.operation);
  const transition = proposal.bindingTransition?.format ===
    'nobodyworld.hierarchy-board.repository-binding-verified-proposal.v1'
    ? proposal.bindingTransition.intent : null;
  const row = bindingImpact?.rows.length === 1 ? bindingImpact.rows[0] : null;
  const transitionValid = !!transition && proposal.actor === 'human' &&
    proposal.operation.type === 'edit' && !!bindingImpact?.unchangedOutsideBindings &&
    !!row && row.nodeId === transition.nodeId &&
    row.previousId === transition.previousRef.id &&
    row.nextId === (transition.nextRef?.id ?? null) &&
    (transition.action === 'unlink' ? row.nextId === null :
      row.nextId !== null && row.nextId !== row.previousId);
  const canApprove = actionable && (proposal.bindingTransition ?
    transitionValid : (!bindingImpact || bindingImpact.referenceOnly));
  return <section className="mutation-editor proposal-review" aria-labelledby="proposal-review-title">
    <h2 id="proposal-review-title">Proposal review</h2>
    <Badge>{proposal.actor === 'agent' ? 'Agent proposal' : 'Your proposal'}</Badge>
    <p className="proposal-summary">{proposal.summary}</p>
    <dl className="identity-fields">
      <dt>Proposal ID</dt><dd><code>{proposal.id}</code></dd>
      <dt>Board ID</dt><dd><code>{proposal.boardId}</code></dd>
      <dt>Based on revision</dt><dd>{proposal.baseRevision}</dd>
      <dt>Status</dt><dd>{status}</dd>
    </dl>
    {transition ? <section className="repository-binding-impact" aria-label="Saved repository transition intent">
      <h3>{transition.action === 'unlink' ? 'Unlink local repository identity' : 'Rebind local repository identity'}</h3>
      <p>Saved node <code>{transition.nodeId}</code>. This saved intent was retrieved separately from the proposal form.</p>
      <p>Previous immutable GitHub ID <code>{transition.previousRef.id}</code> ·
        New ID <code>{transition.nextRef?.id ?? '(unlinked)'}</code></p>
      <p>Previous observed name: {transition.previousObservation?.record?.observedName ?? '(unknown)'} (unverified)</p>
      {transition.nextObservation ? <p>Proposed observed name: {transition.nextObservation.record?.observedName ?? '(unknown)'} (unverified)</p> : null}
      <p className="muted">The service will independently verify the exact saved source, current old identity and board revision again at approval. This is not a live GitHub operation.</p>
      {!transitionValid ? <p role="alert">Saved transition impact is inconsistent. Approval is blocked; reject and create a fresh verified preview.</p> : null}
    </section> : null}
    {proposal.operation.type === 'delete' ? <p className="proposal-impact">This removes {affectedCount} {affectedCount === 1 ? 'node' : 'nodes'}, including the full affected subtree.</p> : null}
    {bindingImpact ? <section className="repository-binding-impact" aria-label="Repository identity impact">
      <h3>Repository identity changes</h3>
      <p className="muted">These are local-view bindings to GitHub numeric IDs. Source names are unverified observations;
        org encoding remains candidate and source assignments proposed. This is not a live GitHub update.</p>
      <ul className="proposal-nodes">{bindingImpact.rows.map(row => <li key={row.nodeId}>
        <strong>{row.localLabel}</strong> · local node <code>{row.nodeId}</code>
        <p>Existing ID: <code>{row.previousId ?? '(unbound)'}</code> · Proposed ID: <code>{row.nextId ?? '(removed)'}</code></p>
        <p>Observed name: {row.observedName}</p>
      </li>)}</ul>
      {bindingImpact.referenceOnly || transitionValid ?
        <p className="proposal-impact">{transitionValid ? 'Only the selected reference metadata changes.' : 'Only the displayed reference metadata changes.'} All other board fields remain unchanged; the saved proposal still requires separate owner approval.</p> :
        <p role="alert">This operation changes unsupported binding metadata or unrelated board fields. Approval is blocked here; reject and create a fresh preview.</p>}
    </section> : null}
    <h3>Exact operation</h3>
    <pre className="metadata" aria-label="Exact operation">{JSON.stringify(proposal.operation, null, 2)}</pre>
    <p className="muted">{actionable ? 'Approval applies only to this exact operation and board revision. The board remains unchanged until you approve.' :
      'This proposal is no longer actionable. Review the current board; this operation will not be replayed.'}</p>
    <div className="mutation-actions">
      {canApprove ? <Button disabled={busy} onClick={() => {
        void resolveProposal(transition ? 'acceptBindingTransition' : 'accept', proposal);
      }}>{transition ? 'Approve transition' : 'Approve change'}</Button> : null}
      {actionable ? <Button variant="secondary" disabled={busy} onClick={() => { void resolveProposal('reject', proposal); }}>Reject proposal</Button> : null}
      <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel review</Button>
    </div>
  </section>;
}
