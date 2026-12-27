import { useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Select } from '@nobodyworld/ui-react/forms';
import { descendants, pathOf, topmostIds, uid } from '../packages/core/model.mjs';
import type { Board } from '../packages/contracts/index';
import type { Propose, ProposedOperation } from './client';
import { readableChoices } from './choice-labels.mjs';

export interface ApprovalDraft { kind: 'move' | 'delete' | 'merge'; ids: string[]; revision: number }

export function ApprovalForm({ board, draft, busy, propose, onClose }: {
  board: Board; draft: ApprovalDraft; busy: boolean; propose: Propose; onClose: () => void;
}) {
  const [idempotencyKey] = useState(() => uid('ui'));
  const roots = topmostIds(board, draft.ids) as string[];
  const affected = new Set<string>(draft.ids);
  for (const id of draft.ids) for (const child of descendants(board, id) as string[]) affected.add(child);
  const sourceId = draft.ids[0] ?? '';
  const candidates = board.nodes.filter(node => node.kind === 'container' && !affected.has(node.id) &&
    (draft.kind !== 'merge' || !(descendants(board, node.id) as string[]).includes(sourceId)));
  const [target, setTarget] = useState(draft.kind === 'merge' ? candidates[0]?.id ?? '' : '');
  const title = draft.kind === 'move' ? 'Move selected nodes' : draft.kind === 'delete' ? 'Delete selected nodes' : 'Merge category';
  const validTarget = draft.kind === 'delete' || (draft.kind === 'move' && target === '') || candidates.some(node => node.id === target);
  const choices = readableChoices(candidates.map(node => ({ id: node.id, label: pathOf(board, node.id) })));
  const source = board.nodes.find(node => node.id === sourceId);
  const destination = candidates.find(node => node.id === target);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !validTarget || !roots.length || draft.revision !== board.revision) return;
    const operation: ProposedOperation = draft.kind === 'move' ? { type: 'move', ids: roots, parentId: target || null } :
      draft.kind === 'delete' ? { type: 'delete', ids: roots } : { type: 'merge', sourceId, targetId: target };
    if (await propose({ boardId: board.id, expectedRevision: draft.revision, operation, idempotencyKey })) onClose();
  }

  return <section className="mutation-editor" aria-labelledby="approval-draft-title">
    <h2 id="approval-draft-title">{title}</h2>
    <p className="muted">Based on revision {draft.revision}. Creating a proposal leaves the board unchanged. Approval is a separate step.</p>
    <form aria-label={title} onSubmit={event => { void submit(event); }}>
      <fieldset disabled={busy}>
        <div><h3>{draft.kind === 'merge' ? 'Source category' : 'Selected nodes'}</h3>
          <ul className="proposal-nodes">{draft.ids.map(id => <li key={id}>
            <span>{pathOf(board, id)}</span><code>{id}</code>
          </li>)}</ul>
        </div>
        {draft.kind === 'move' ? <Select label="Move to" value={target} onChange={event => setTarget(event.target.value)} options={[
          { value: '', label: 'Board root (categories at top level; items in Unsorted)' }, ...choices,
        ]} /> : null}
        {draft.kind === 'merge' ? <>
          <Select label="Merge into" value={target} disabled={!candidates.length} onChange={event => setTarget(event.target.value)}
            options={choices} />
          {source && destination ? <p className="proposal-impact"><strong>{destination.label}</strong> survives.
            {' '}<strong>{source.label}</strong> is removed as a category; all {(descendants(board, sourceId) as string[]).length} descendants
            {' '}are kept inside the surviving category. Source metadata remains in its merged origins.</p> : null}
          {!candidates.length ? <p role="status">No unrelated category is available as a merge destination.</p> : null}
        </> : null}
        {draft.kind === 'delete' ? <p className="proposal-impact">This removes {affected.size} {affected.size === 1 ? 'node' : 'nodes'}, including every descendant of the selection.</p> : null}
        {draft.kind !== 'delete' && roots.length !== draft.ids.length ? <p className="muted">Selected descendants travel with their selected ancestor.</p> : null}
        <p className="muted">An accepted change can be restored with Undo.</p>
        <div className="mutation-actions">
          <Button type="submit" disabled={!validTarget || !roots.length}>Create proposal</Button>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </section>;
}

