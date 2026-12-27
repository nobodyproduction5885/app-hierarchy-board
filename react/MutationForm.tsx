import { useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Select } from '@nobodyworld/ui-react/forms';
import { COLORS, isRecord, pathOf, safeJSON, validateLabel } from '../packages/core/model.mjs';
import { newNode } from '../packages/core/operations.mjs';
import type { Board, Color, HierarchyNode, NodeKind } from '../packages/contracts/index';
import type { DirectOperation, Mutate } from './client';
import { readableChoices } from './choice-labels.mjs';
import { TagPicker } from './TagPicker';

// The existing JS helper defaults parentId to null; its accepted caller contract
// also permits a category ID. Only the renderer's inferred type is adapted here.
const createNode = newNode as (kind: NodeKind, label: string, parentId: string | null, color: Color) => HierarchyNode;

export type Editor = { revision: number } & (
  | { kind: 'item' | 'container'; parentId: string | null }
  | { kind: 'edit'; node: HierarchyNode }
  | { kind: 'rename' }
);
// Codes guide user action; service messages may contain private or imported text.
export function mutationError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'STALE_REVISION': return 'The board changed. Your change was not applied. Review the refreshed board and try again.';
    case 'REVIEW_REQUIRED': return 'This change requires a saved review. Open Change requests and approve the saved proposal.';
    case 'STALE_POLICY': return 'The approval policy changed. Refresh the board and review the current policy.';
    case 'INVALID_POLICY': case 'INVALID_POLICY_SCOPE': return 'Select a valid category and review setting.';
    case 'PROPOSAL_CLOSED': return 'This proposal is no longer pending. No change was applied. Review the refreshed requests.';
    case 'INVALID_MERGE': case 'CYCLE': case 'DEPTH_LIMIT':
      return 'That destination is not valid for this hierarchy. Review the refreshed board.';
    case 'PROPOSAL_LIMIT': return 'Review pending proposals before creating another.';
    case 'REFERENCE_TRANSITION_REQUIRED': return 'Existing repository identity cannot be removed or replaced through an ordinary edit or import. Use Change repository link and separate approval.';
    case 'TRANSITION_REVIEW_REQUIRED': case 'TRANSITION_SAVED_INTENT':
      return 'This repository change requires its verified saved owner review. Reject and recreate the preview if evidence changed.';
    case 'TRANSITION_BOARD': case 'TRANSITION_IDENTITY': case 'TRANSITION_SHAPE':
    case 'BINDING_TRANSITION_BOARD_PIN': case 'BINDING_TRANSITION_STALE_SOURCE':
      return 'The saved repository ID, board or source evidence changed. No transition was applied; review a fresh preview.';
    case 'INVALID_IDEMPOTENCY': case 'IDEMPOTENCY_CONFLICT':
      return 'This proposal could not be confirmed. Review existing requests before creating another.';
    case 'INVALID_LABEL': return 'Use a name containing 1–240 characters.';
    case 'INVALID_NOTES': return 'Use notes no longer than 10,000 characters.';
    case 'INVALID_TAGS': return 'Use at most 30 tags, each no longer than 80 characters.';
    case 'INVALID_JSON': case 'INVALID_DATA': case 'UNSAFE_KEY': case 'COMPLEXITY_LIMIT':
      return 'Metadata must be a valid JSON object with safe keys and supported values.';
    case 'SIZE_LIMIT': return 'The change exceeds the supported document size.';
    case 'INVALID_COLOR': return 'Choose one of the available colors.';
    case 'FORBIDDEN': return 'This connection cannot make human changes. Reopen the authorized workspace.';
    case 'EMPTY_HISTORY': return 'That history action is no longer available. Review the refreshed board.';
    case 'NOT_FOUND': case 'MISSING_PARENT': return 'The selected node or category is no longer available. Review the refreshed board.';
    default: return 'The change could not be confirmed. Review the refreshed board before trying again.';
  }
}
export function MutationForm({ board, editor, busy, mutate, onClose, onCreated, onRepeat }: {
  board: Board; editor: Editor; busy: boolean; mutate: Mutate; onClose: () => void;
  onCreated: (id: string) => void;
  onRepeat: (kind: 'item' | 'container', parentId: string | null, nextRevision: number) => void;
}) {
  const node = editor.kind === 'edit' ? editor.node : undefined;
  const [error, setError] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  const [color, setColor] = useState(node?.color ?? 'blue');
  const [parent, setParent] = useState(editor.kind === 'item' || editor.kind === 'container' ? editor.parentId ?? '' : '');
  const [tags, setTags] = useState<string[]>(() => [...(node?.tags ?? [])]);
  const [destinationQuery, setDestinationQuery] = useState('');
  const rename = editor.kind === 'rename';
  const category = editor.kind === 'container' || node?.kind === 'container';
  const destinations = useMemo(() => readableChoices(board.nodes.filter(item => item.kind === 'container')
    .map(item => ({ id: item.id, label: pathOf(board, item.id) }))), [board]);
  const availableTags = useMemo(() => board.nodes.flatMap(item => item.tags ?? []), [board]);
  const rootLabel = category ? 'Top level' : 'Unsorted';
  const destination = destinations.find(option => option.value === parent);
  const visibleDestinations = destinations.filter(option => option.value === parent ||
    option.label.toLocaleLowerCase().includes(destinationQuery.trim().toLocaleLowerCase()));
  const title = rename ? 'Rename board' : node ? 'Edit selected node' : `Create ${editor.kind === 'container' ? 'category' : 'item'}`;
  async function save(fields: FormData, repeat: boolean) {
    // Lock in the same event turn; no double-click or form event may replay a
    // successful create while the parent service refresh is in progress.
    if (busy || saving.current) return;
    saving.current = true;
    setError('');
    try {
      const label = String(fields.get('label')).trim();
      validateLabel(label);
      let operation: DirectOperation;
      if (rename) operation = { type: 'renameBoard', name: label };
      else {
        // A missing/stale destination never silently falls back to the root.
        if (!node && parent && !destination) { setError(mutationError({ code: 'MISSING_PARENT' })); return; }
        const data = safeJSON(String(fields.get('data')));
        if (!isRecord(data)) { setError(mutationError({ code: 'INVALID_DATA' })); return; }
        const changes = { label, notes: String(fields.get('notes')),
          tags, color, data };
        operation = node ? { type: 'edit', id: node.id, changes } : {
          type: 'create', node: { ...createNode(editor.kind === 'container' ? 'container' : 'item', label, parent || null, color), ...changes },
        };
      }
      if (await mutate({ method: 'commit', boardId: board.id, expectedRevision: editor.revision, operation })) {
        if (repeat && operation.type === 'create' &&
            (editor.kind === 'item' || editor.kind === 'container')) {
          // One committed node per click. Reopen at exactly the next revision
          // with the same explicitly selected destination; React remounts the
          // form with an empty focused name. Any external revision mismatch
          // closes it through the existing stale-editor guard.
          onRepeat(editor.kind, parent || null, editor.revision + 1);
        } else {
          if (operation.type === 'create') onCreated(operation.node.id);
          onClose();
        }
      }
    } catch (failure) { setError(mutationError(failure)); }
    finally { saving.current = false; }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(new FormData(event.currentTarget), false);
  }
  return <section className="mutation-editor" aria-labelledby="editor-title">
    <h2 id="editor-title">{title}</h2>
    {!rename && !node ? <p className="creation-guidance">{category
      ? 'A category groups items and can contain subcategories.'
      : 'An item represents a repository, document or other object.'}</p> : null}
    <form ref={formRef} onSubmit={submit} aria-label={title}>
      <fieldset disabled={busy}>
        <label>{rename ? 'Board name' : 'Name'}<input name="label" required maxLength={240}
          defaultValue={rename ? board.name : node?.label ?? ''} autoFocus data-initial-focus
          onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} /></label>
        {!rename ? <>
          {!node ? <div className="creation-destination">
            <p>{category ? 'Parent category' : 'Category'}: <strong>{parent ? destination?.label ?? 'Unavailable' : rootLabel}</strong></p>
            {!parent ? <p className="muted">{category
              ? 'Appears directly on this board. Add a subcategory inside a selected category when needed.'
              : 'You can find this item in Unsorted, then drag it into a category.'}</p> : null}
            {destinations.length ? <details className="destination-options">
              <summary>Change destination</summary>
              {destinations.length > 8 ? <label>Find a category<input type="search" value={destinationQuery}
                onChange={event => setDestinationQuery(event.target.value)} placeholder="Search by name or path…"
                onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} /></label> : null}
              <Select label={category ? 'Parent category' : 'Category'} value={parent}
                onChange={event => setParent(event.target.value)} options={[
                  { value: '', label: category ? 'Top level (board root)' : 'Unsorted (no category)' }, ...visibleDestinations,
                ]} />
            </details> : null}
          </div> : null}
          <details className="editor-options">
            <summary>More options</summary>
            <div className="editor-option-fields">
              <Select label="Color" value={color} onChange={event => setColor(event.target.value as Color)}
                options={COLORS.map(value => ({ value, label: value }))} />
              <div className="mutation-field"><label htmlFor="edit-notes">Notes</label>
                <textarea id="edit-notes" name="notes" rows={3} maxLength={10000} defaultValue={node?.notes ?? ''} /></div>
              <TagPicker selected={tags} available={availableTags}
                onChange={setTags} disabled={busy} />
              <details className="editor-advanced">
                <summary>Advanced metadata</summary>
                <div className="mutation-field"><label htmlFor="edit-metadata">Metadata JSON</label>
                  <textarea id="edit-metadata" name="data" rows={5} defaultValue={JSON.stringify(node?.data ?? {}, null, 2)} /></div>
                <p className="muted">Metadata must be a JSON object. Its content is never executed.</p>
              </details>
            </div>
          </details>
        </> : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="mutation-actions">
          <Button type="submit">{rename ? 'Save board name' : node ? 'Save changes' : title}</Button>
          {!node && !rename ? <Button type="button" variant="secondary" onClick={() => {
            const form = formRef.current;
            if (form?.reportValidity()) void save(new FormData(form), true);
          }}>Create and add another</Button> : null}
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </section>;
}

