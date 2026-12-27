import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from '@nobodyworld/ui-react/feedback';
import '@nobodyworld/ui-tokens/tokens.css';
import '@nobodyworld/ui-react/styles.css';
import './styles.css';
import { applyTheme } from '../src/theme.mjs';
import { connectReader } from './client';
import { App } from './App';

applyTheme('system');
const root = document.getElementById('root');
if (!root) throw new Error('The React mount point is missing.');
// One connection per page, including StrictMode effect replays. No new store.
const connection = connectReader();
createRoot(root).render(
  <StrictMode>
    <ErrorBoundary fallback={<p role="alert">The workspace could not render. Reload the page to retry.</p>}>
      <App connection={connection} />
    </ErrorBoundary>
  </StrictMode>,
);
