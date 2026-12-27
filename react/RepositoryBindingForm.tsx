import type { Board } from '../packages/contracts/index';
import type { BeginImportValidation, RepositoryBindingPropose } from './client';

export function RepositoryBindingForm({onClose}: {
  board: Board; nodeId: string; busy: boolean; isBusy: () => boolean;
  beginValidation: BeginImportValidation; propose: RepositoryBindingPropose; onClose: () => void;
}) {
  return <section aria-label="Repository bindings">
    <p role="status">Repository bindings require a private catalog and are unavailable in this edition.</p>
    <button type="button" onClick={onClose}>Close</button>
  </section>;
}
