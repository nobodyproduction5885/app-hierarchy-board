import { useEffect, useState } from 'react';
import { Button } from '@nobodyworld/ui-react/forms';
import { pathOf } from '../packages/core/model.mjs';
import { BuildIdentity } from './BuildIdentity';
import type { HumanBoardRecord, ReviewMode } from './client';

export function BoardSettings({ record, mode, busy, rename, duplicate,
  exportBoard, copyBoard, setAgentAccess, setReviewPolicy, persistStorage, backup, copyConfig, agentConfig, connectionFile }: {
  record: HumanBoardRecord; mode: string; busy: boolean;
  rename: () => void; duplicate: () => void; exportBoard: () => void; copyBoard: () => void;
  setAgentAccess: (enabled: boolean) => void;
  setReviewPolicy: (scopeNodeId: string | null, mode: ReviewMode | 'inherit', expectedPolicyRevision: number) => Promise<boolean>;
  persistStorage: () => void; backup: () => void; copyConfig: () => void;
  agentConfig: string | null; connectionFile: string | null;
}) {
  const { board } = record;
  const reviewPolicy = record.reviewPolicy ?? { revision: 0, defaultMode: 'standard' as ReviewMode, overrides: {} as Record<string, ReviewMode> };
  const [scopeId, setScopeId] = useState('');
  const [draftMode, setDraftMode] = useState<ReviewMode | 'inherit' | null>(null);
  const [isReviewing, setIsReviewing] = useState(false);
  useEffect(() => { setDraftMode(null); setIsReviewing(false); }, [reviewPolicy.revision]);
  const selectedCategory = scopeId ? board.nodes.find(node => node.id === scopeId && node.kind === 'container') : null;
  const currentMode = selectedCategory ? (reviewPolicy.overrides[scopeId] ?? 'inherit') : reviewPolicy.defaultMode;
  const proposedMode = draftMode ?? currentMode;
  const hasDraft = proposedMode !== currentMode;
  const scopeLabel = selectedCategory ? pathOf(board, selectedCategory.id) : 'Whole board';
  const connected = mode === 'connected' || mode === 'desktop';
  return <section className="read-panel board-settings" aria-labelledby="board-settings-title">
    <h2 id="board-settings-title">Board settings</h2>
    <p>{board.name} · {mode === 'browser' ? 'Saved in this browser' : 'Saved in the local runtime'}</p>
    <details className="inspector-advanced" aria-label="Advanced board information">
      <summary>Advanced board information</summary>
      <dl className="identity-fields settings-facts">
      <dt>Board ID</dt><dd><code>{board.id}</code></dd>
      <dt>Board name</dt><dd>{board.name}</dd>
      <dt>Storage</dt><dd>{mode === 'browser' ? 'This browser · IndexedDB' : 'Local runtime · SQLite'}</dd>
      <dt>Document format</dt><dd>Version {board.formatVersion}</dd>
      <dt>Current revision</dt><dd>{board.revision}</dd>
      <dt>Undo depth</dt><dd>{record.undo.length} retained operations</dd>
      <dt>History</dt><dd>{record.history.length} retained entries</dd>
      </dl>
    </details>
    <div className="mutation-actions">
      <Button variant="secondary" disabled={busy} onClick={rename}>Rename board</Button>
      <Button variant="secondary" disabled={busy} onClick={duplicate}>Duplicate board</Button>
      <Button variant="secondary" disabled={busy} onClick={exportBoard} aria-keyshortcuts="Control+s Meta+s">Export JSON</Button>
      <Button variant="secondary" disabled={busy} onClick={copyBoard}>Copy board JSON</Button>
    </div>
    <p className="muted">JSON exports contain the portable board document. Local history, proposals and agent permissions stay in the workspace.</p>
    <section className="settings-section" aria-labelledby="review-policy-title">
      <h3 id="review-policy-title">Review policy</h3>
      <p>Every structural move, merge, delete and existing-board import requires saved owner review. Ordinary layout changes remain direct. Agents can only propose changes.</p>
      <div className="review-policy-editor">
        <label htmlFor="review-policy-scope">Policy scope</label>
        <select id="review-policy-scope" disabled={busy} value={selectedCategory ? scopeId : ''}
          onChange={event => { setScopeId(event.target.value); setDraftMode(null); setIsReviewing(false); }}>
          <option value="">Whole board</option>
          {board.nodes.filter(node => node.kind === 'container').map(node =>
            <option key={node.id} value={node.id}>{pathOf(board, node.id)} · {node.id}</option>)}
        </select>
        <label htmlFor="review-policy-mode">Low-risk owner changes</label>
        <select id="review-policy-mode" disabled={busy} value={proposedMode}
          onChange={event => { setDraftMode(event.target.value as ReviewMode | 'inherit'); setIsReviewing(false); }}>
          {selectedCategory ? <option value="inherit">Inherit from parent or board</option> : null}
          <option value="standard">Standard · direct create and edit</option>
          <option value="review">Review · require saved approval</option>
        </select>
        <p className="muted">Policy revision {reviewPolicy.revision}. This private setting is excluded from board JSON exports.</p>
        {!isReviewing ? <Button variant="secondary" disabled={busy || !hasDraft}
          onClick={() => setIsReviewing(true)}>Review policy change</Button> :
          <div className="review-policy-confirm" role="group" aria-label="Confirm review policy change">
            <p>Set <strong>{scopeLabel}</strong> to <strong>{proposedMode}</strong>? Pending proposals will become stale. Mandatory structural review remains enabled.</p>
            <div className="mutation-actions">
              <Button disabled={busy} onClick={() => {
                void setReviewPolicy(selectedCategory ? scopeId : null, proposedMode, reviewPolicy.revision)
                  .then(saved => { if (saved) { setDraftMode(null); setIsReviewing(false); } });
              }}>Apply reviewed policy</Button>
              <Button variant="secondary" disabled={busy}
                onClick={() => setIsReviewing(false)}>Cancel</Button>
            </div>
          </div>}
      </div>
    </section>
    <section aria-labelledby="storage-title" className="settings-section">
      <h3 id="storage-title">Storage and backup</h3>
      {mode === 'browser' ? <>
        <p>Browser storage is not a backup. Export important boards regularly. Browser and connected workspaces are independent.</p>
        <Button variant="secondary" disabled={busy} onClick={persistStorage}>Request persistent storage</Button>
      </> : connected ? <>
        <p>Create a database backup through the local runtime.</p>
        <Button variant="secondary" disabled={busy} onClick={backup}>Create backup</Button>
      </> : null}
    </section>
    <section aria-labelledby="agent-connection-title" className="settings-section">
      <h3 id="agent-connection-title">Agent connection</h3>
      {connected ? <>
        <label className="agent-access-toggle"><input type="checkbox" checked={record.agentAccess} disabled={busy}
          onChange={event => setAgentAccess(event.target.checked)} />Allow agent access</label>
        <p>Allow agents to read this board and propose changes. Only you can approve. Turning access off rejects pending agent proposals through the service.</p>
        <details className="inspector-advanced">
          <summary>Advanced agent configuration</summary>
          <h4>Local MCP config</h4>
          {agentConfig ? <pre className="metadata" aria-label="MCP config" tabIndex={0}>{agentConfig}</pre> : <p className="muted">MCP configuration is unavailable for this connection.</p>}
          <Button variant="secondary" disabled={busy || !agentConfig} onClick={copyConfig}>Copy config</Button>
          <h4>Connection descriptor</h4>
          {connectionFile ? <pre className="metadata" aria-label="Connection descriptor" tabIndex={0}>{connectionFile}</pre> : <p className="muted">The connection descriptor is unavailable.</p>}
          <p className="muted">Configuration and descriptor are local text. MCP has no approval or direct commit tools.</p>
        </details>
      </> : <>
        <p>This browser board is standalone. Start the connected runtime or desktop app to share boards with MCP clients.</p>
        <p>Use Start-Connected.cmd and open its private owner URL. Standalone browser data is not shared automatically.</p>
      </>}
    </section>
    <BuildIdentity />
  </section>;
}

