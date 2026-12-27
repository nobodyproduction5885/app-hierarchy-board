import { useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@nobodyworld/ui-react/forms';
import { validateLabel } from '../packages/core/model.mjs';
import { mutationError } from './MutationForm';
import type { LifecycleRequest } from './client';

export type Lifecycle = (request: LifecycleRequest) => Promise<boolean>;

export function BoardLifecycleForm({ busy, lifecycle, onClose }: {
  busy: boolean; lifecycle: Lifecycle; onClose: () => void;
}) {
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    setError('');
    try {
      validateLabel(name);
      if (await lifecycle({ method: 'createBoard', name })) onClose();
    } catch (failure) { setError(mutationError(failure)); }
  }
  return <section className="mutation-editor" aria-labelledby="create-board-title">
    <h2 id="create-board-title">Create board</h2>
    <p className="muted">Start an empty board with its own stable ID.</p>
    <form aria-label="Create board" onSubmit={event => { void submit(event); }}>
      <fieldset disabled={busy}>
        <label>Board name<input name="name" required maxLength={240} autoFocus /></label>
        {error ? <p role="alert">{error}</p> : null}
        <div className="mutation-actions">
          <Button type="submit">Create board</Button>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </section>;
}
