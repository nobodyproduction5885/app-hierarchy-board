import type { Board } from '../packages/contracts/index';
import type { BeginImportValidation, RepositoryTransitionPropose } from './client';

export function RepositoryTransitionForm({onClose}: {
  board: Board; nodeId: string; busy: boolean; isBusy: () => boolean;
  beginValidation: BeginImportValidation; propose: RepositoryTransitionPropose; onClose: () => void;
}) {
  return <section aria-label="Repository bindings">
    <p role="status">Repository bindings require a private catalog and are unavailable in this edition.</p>
    <button type="button" onClick={onClose}>Close</button>
  </section>;
}
