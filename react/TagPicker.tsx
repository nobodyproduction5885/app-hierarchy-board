import { useId, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { addCustomTag, matchingTagChoices, MAX_TAG_LENGTH, MAX_TAGS, tagChoices, toggleTagChoice } from './tag-choices.mjs';

export type TagPickerProps = {
  selected: string[];
  available: string[];
  onChange: (tags: string[]) => void;
  disabled: boolean;
};

function displayTag(tag: string) {
  if (tag === '') return '(empty tag)';
  return tag.trim() === tag ? tag : JSON.stringify(tag);
}

export function TagPicker({ selected, available, onChange, disabled }: TagPickerProps) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  // Retain choices explicitly touched in this editor so a removed custom or
  // legacy tag can be added again before the board is saved.
  const [sessionChoices, setSessionChoices] = useState<string[]>([]);
  const choices = useMemo(() => tagChoices([...available, ...sessionChoices], selected), [available, sessionChoices, selected]);
  const chosen = useMemo(() => tagChoices(selected), [selected]);
  const matches = useMemo(() => matchingTagChoices(choices, selected, query), [choices, selected, query]);
  const atLimit = selected.length >= MAX_TAGS;

  function remember(tag: string) {
    setSessionChoices(current => tagChoices(current, [tag]));
  }

  function toggle(tag: string) {
    if (disabled) return;
    const result = toggleTagChoice(selected, tag);
    setError(result.error ?? '');
    if (result.error) return;
    remember(tag);
    onChange(result.tags);
  }

  function add() {
    if (disabled) return;
    const result = addCustomTag(selected, draft);
    setError(result.error ?? '');
    if (result.error) return;
    remember(draft.trim());
    onChange(result.tags);
    setDraft('');
  }

  function handleEnter(event: KeyboardEvent<HTMLInputElement>, action?: () => void) {
    if (event.key !== 'Enter') return;
    event.stopPropagation();
    event.preventDefault();
    // Let the IME finish its composition; its Enter is not an add command.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    action?.();
  }

  return <fieldset className="tag-picker" disabled={disabled} aria-describedby={`${id}-help`}>
    <legend>Tags <span className="muted">{selected.length}/{MAX_TAGS}</span></legend>
    <p id={`${id}-help`} className="muted">Choose tags used on this board.</p>
    {chosen.length ? <div className="tag-picker-chips" role="group" aria-label="Selected tags">
      {chosen.map(tag => <button key={tag} type="button" className="tag-chip" aria-pressed="true"
        onClick={() => toggle(tag)}>{displayTag(tag)}</button>)}
    </div> : <p className="muted">No tags selected.</p>}
    {choices.length > 12 ? <label htmlFor={`${id}-search`}>Find tags
      <input id={`${id}-search`} type="search" value={query} maxLength={MAX_TAG_LENGTH}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => handleEnter(event)} />
    </label> : null}
    {matches.visible.length ? <div className="tag-picker-chips" role="group" aria-label="Available tags">
      {matches.visible.map(tag => <button key={tag} type="button" className="tag-chip" aria-pressed="false"
        disabled={atLimit} onClick={() => toggle(tag)}>{displayTag(tag)}</button>)}
    </div> : <p className="muted">{query ? 'No other tags match.' : choices.length ? 'All available tags are selected.' : 'No tags on this board yet.'}</p>}
    {matches.total > matches.visible.length ? <p className="muted" role="status">
      Showing {matches.visible.length} of {matches.total} available tags. Search to narrow the choices.
    </p> : null}
    {atLimit ? <p className="muted">Remove a selected tag to choose another.</p> : null}
    <details className="tag-picker-custom">
      <summary>Add a custom tag</summary>
      <div className="tag-picker-custom-fields">
        <label htmlFor={`${id}-custom`}>Tag name
          <input id={`${id}-custom`} value={draft} maxLength={MAX_TAG_LENGTH}
            onChange={event => { setDraft(event.target.value); setError(''); }}
            onKeyDown={event => handleEnter(event, add)} />
        </label>
        <button type="button" disabled={!draft.trim() || (atLimit && !selected.includes(draft.trim()))}
          onClick={add}>Add tag</button>
      </div>
      <p className="muted">One tag at a time. Commas stay part of the name.</p>
    </details>
    {error ? <p role="alert">{error}</p> : null}
  </fieldset>;
}
