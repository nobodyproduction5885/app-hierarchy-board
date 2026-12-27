import { useEffect, useRef, useState } from 'react';
import { Button, Select } from '@nobodyworld/ui-react/forms';
import { EmptyState, ErrorState, LoadingState } from '@nobodyworld/ui-react/feedback';
import { RefreshIcon } from '@nobodyworld/ui-icons/RefreshIcon';
import { applyTheme, readThemePreference, saveThemePreference } from '../src/theme.mjs';
import { downloadJSON } from '../src/ui/html.mjs';
import type { BoardSummary, CanvasProposeRequest, HumanBoardRecord, HumanMutation, ImportRequest, LifecycleRequest, ProposeRequest, RepositoryBindingProposeRequest, RepositoryTransitionRequest, ProposalSummary, WorkspaceClient, ReviewMode } from './client';
import type { Board, Proposal } from '../packages/contracts/index';
import { mutationError } from './MutationForm';
import { Workspace } from './Workspace';
import { BoardLifecycleForm } from './BoardLifecycleForm';

type View =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; mode: string; boards: BoardSummary[]; record: HumanBoardRecord | null; proposals: ProposalSummary[]; agentConfig: string | null; connectionFile: string | null };
const themes = [
  { value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' },
];
// This preference stores only a board ID; it is never a board-data or authority store.
// Browser, connected web and desktop selections are deliberately independent.
const lastBoardKey = (mode: string) =>
  ['browser', 'connected', 'desktop'].includes(mode)
    ? `hierarchy-board:last-open-board:v1:${mode}` : null;
function readLastBoard(mode: string): string {
  const key = lastBoardKey(mode);
  if (!key) return '';
  try {
    const id = window.localStorage.getItem(key);
    return id && id.length <= 128 && !/[\u0000-\u001f\u007f]/.test(id) ? id : '';
  } catch { return ''; } // Disabled storage cannot block workspace startup.
}
function saveLastBoard(mode: string, id: string) {
  const key = lastBoardKey(mode);
  if (!key) return;
  try {
    if (id) window.localStorage.setItem(key, id);
    else window.localStorage.removeItem(key);
  } catch { /* Optional display preference; never touch workspace persistence. */ }
}
type Action = HumanMutation | ((ProposeRequest | CanvasProposeRequest | RepositoryBindingProposeRequest) & { method: 'propose' }) |
  (RepositoryTransitionRequest & { method: 'proposeBindingTransition' }) |
  { method: 'accept' | 'reject' | 'acceptBindingTransition'; proposal: Proposal; boardId: string; expectedRevision: number };
function requireExactProposal(proposal: Proposal, id: string, boardId: string) {
  if (proposal.id !== id || proposal.boardId !== boardId) throw new Error('Proposal identity mismatch');
}
function requireActionable(proposal: Proposal, board: Board) {
  requireExactProposal(proposal, proposal.id, board.id);
  if (proposal.status !== 'pending') throw { code: 'PROPOSAL_CLOSED' };
  if (proposal.baseRevision !== board.revision) throw { code: 'STALE_REVISION' };
}
function agentConnection(client: WorkspaceClient) {
  const empty = { agentConfig: null, connectionFile: null };
  if (!['connected', 'desktop'].includes(client.mode) || !client.info || typeof client.info !== 'object') return empty;
  const info = client.info as { mcpCommand?: unknown; connectionFile?: unknown };
  const command = info.mcpCommand as { command?: unknown; args?: unknown } | undefined;
  // Project only the documented runtime fields. Extra transport fields and
  // credentials can never enter the displayed/copied config.
  const agentConfig = command && typeof command.command === 'string' && Array.isArray(command.args) && command.args.every(arg => typeof arg === 'string')
    ? JSON.stringify({ mcpServers: { 'hierarchy-board': { command: command.command, args: command.args } } }, null, 2) : null;
  return { agentConfig, connectionFile: typeof info.connectionFile === 'string' ? info.connectionFile : null };
}
async function readWorkspace(client: WorkspaceClient, preferred: string, exactBoard = false): Promise<Extract<View, { status: 'ready' }>> {
  const boards = await client.call('listBoards');
  const selected = boards.find(board => board.id === preferred) ?? (exactBoard ? undefined : boards[0]);
  if (exactBoard && !selected) throw new Error('Current board unavailable');
  const [record, proposals] = selected ? await Promise.all([
    client.call('getBoard', { boardId: selected.id }),
    client.call('listProposals', { boardId: selected.id }),
  ]) : [null, []];
  if (record && record.board.id !== selected?.id) throw new Error('Board identity mismatch');
  return { status: 'ready', mode: client.mode, boards, record, proposals, ...agentConnection(client) };
}
export function App({ connection }: { connection: Promise<WorkspaceClient> }) {
  const [view, setView] = useState<View>({ status: 'loading' });
  const activeBoard = useRef('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const reading = useRef(true);
  const readEpoch = useRef(0);
  const mutationInFlight = useRef(false);
  const validationInFlight = useRef(false);
  const [validating, setValidating] = useState(false);
  const isBusy = () => mutationInFlight.current || validationInFlight.current || reading.current;
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [reviewed, setReviewed] = useState<Proposal | null>(null);
  const [theme, setTheme] = useState(() => readThemePreference());
  const [creatingFirstBoard, setCreatingFirstBoard] = useState(false);

  function showReadyView(next: Extract<View, { status: 'ready' }>) {
    const id = next.record?.board.id ?? '';
    activeBoard.current = id;
    saveLastBoard(next.mode, id); // Only after a verified successful board read.
    setView(next);
  }

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => applyTheme(theme, { systemDark: media.matches });
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [theme]);

  useEffect(() => {
    const epoch = ++readEpoch.current;
    reading.current = true;
    setBusy(true);
    async function read() {
      try {
        const client = await connection;
        const current = activeBoard.current;
        // A remembered ID is a hint, never authority: readWorkspace checks
        // membership in listBoards and falls back only during initial load.
        const next = await readWorkspace(client, current || readLastBoard(client.mode), !!current);
        if (epoch === readEpoch.current) showReadyView(next);
      } catch {
        // Fail all required reads closed together; transport details stay private.
        if (epoch === readEpoch.current) setView({ status: 'error' });
      } finally {
        if (epoch === readEpoch.current) { reading.current = false; setBusy(false); }
      }
    }
    void read();
    return () => { if (epoch === readEpoch.current) readEpoch.current++; };
  }, [connection, refresh]);

  // An agent can add a proposal while the owner is already on this board.
  // Refresh only the read-only summary, only while this tab is visible; the
  // service still supplies the sole source of saved approval authority.
  const observedBoard = view.status === 'ready' ? view.record?.board.id ?? '' : '';
  const observedMode = view.status === 'ready' ? view.mode : '';
  useEffect(() => {
    if (!observedBoard || !['connected', 'desktop'].includes(observedMode)) return;
    let disposed = false;
    let inFlight = false;
    async function refreshPending() {
      if (disposed || inFlight || document.visibilityState !== 'visible' || isBusy() || reviewed) return;
      inFlight = true;
      const epoch = readEpoch.current;
      try {
        const proposals = await (await connection).call('listProposals', { boardId: observedBoard });
        if (disposed || epoch !== readEpoch.current || isBusy() || activeBoard.current !== observedBoard ||
            !Array.isArray(proposals) || proposals.some(proposal => proposal.boardId !== observedBoard)) return;
        setView(previous => {
          if (previous.status !== 'ready' || previous.record?.board.id !== observedBoard ||
              JSON.stringify(previous.proposals) === JSON.stringify(proposals)) return previous;
          return { ...previous, proposals };
        });
      } catch {
        // Background reads are advisory; the explicit Refresh button remains
        // available and a failed poll never dismisses or approves a proposal.
      } finally {
        inFlight = false;
      }
    }
    const onResume = () => { void refreshPending(); };
    const interval = window.setInterval(onResume, 30000);
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [connection, observedBoard, observedMode, reviewed?.id]);

  function refreshBoards() {
    // A read-only refresh may supersede an in-flight read. The Refresh button
    // can still be clickable in the narrow interval before the busy state
    // renders; silently dropping that click leaves stale board data visible.
    // Writes and source validation remain non-interruptible.
    if (mutationInFlight.current || validationInFlight.current) return;
    setReviewed(null);
    reading.current = true;
    setBusy(true);
    setRefresh(value => value + 1);
  }
  function changeBoard(id: string) {
    // Read-only refreshes may be superseded by navigation; readEpoch discards
    // their late results. Proposal/mutation work keeps the synchronous lock.
    if (mutationInFlight.current || validationInFlight.current || id === activeBoard.current) return;
    reading.current = true;
    readEpoch.current++;
    setBusy(true);
    setNotice(null);
    setReviewed(null);
    setView({ status: 'loading' });
    activeBoard.current = id;
    setRefresh(value => value + 1);
  }
  async function lifecycle(request: LifecycleRequest | { method: 'setAgentAccess'; enabled: boolean } |
    { method: 'setReviewPolicy'; scopeNodeId: string | null; mode: ReviewMode | 'inherit'; expectedPolicyRevision: number }): Promise<boolean> {
    if (isBusy() || view.status !== 'ready' || reviewed) return false;
    const board = view.record?.board;
    if (request.method !== 'createBoard' && !board) return false;
    if (request.method === 'setAgentAccess' && !['connected', 'desktop'].includes(view.mode)) return false;
    mutationInFlight.current = true;
    setSaving(true);
    setNotice(null);
    const epoch = ++readEpoch.current;
    let succeeded = false;
    let selectedId = board?.id ?? '';
    try {
      const client = await connection;
      try {
        if (request.method === 'setAgentAccess') {
          await client.call('setAgentAccess', { boardId: selectedId, enabled: request.enabled });
          succeeded = true;
        } else if (request.method === 'setReviewPolicy') {
          await client.call('setReviewPolicy', {
            boardId: selectedId, expectedRevision: board!.revision,
            expectedPolicyRevision: request.expectedPolicyRevision,
            scopeNodeId: request.scopeNodeId, mode: request.mode,
          });
          succeeded = true;
        } else {
          const created = request.method === 'createBoard'
            ? await client.call('createBoard', { name: request.name })
            : await client.call('duplicateBoard', { boardId: selectedId });
          succeeded = true;
          if (typeof created.id !== 'string' || !created.id || view.boards.some(item => item.id === created.id)) throw new Error('New board identity mismatch');
          selectedId = created.id;
        }
      } catch (error) {
        // A successful write with an invalid response must not be replayed or
        // silently presented as a successful switch to an unrelated board.
        if (succeeded) throw error;
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        setNotice({ error: true, text: code === 'BOARD_LIMIT'
          ? 'This workspace has reached its board limit. No board was created.' : mutationError(error) });
      }
      activeBoard.current = selectedId;
      const next = await readWorkspace(client, selectedId, !!selectedId);
      if (epoch === readEpoch.current) {
        showReadyView(next);
        if (succeeded) setNotice({ error: false, text: request.method === 'createBoard' ? 'Board created.'
          : request.method === 'duplicateBoard' ? 'Board duplicated.'
            : request.method === 'setReviewPolicy' ? 'Review policy saved.'
            : request.enabled ? 'Agent access enabled.' : 'Agent access disabled.' });
      }
      return succeeded;
    } catch {
      if (epoch === readEpoch.current) {
        setNotice({ error: true, text: succeeded
          ? 'The change was saved, but the board could not be refreshed. Reload to review it.'
          : 'The result could not be confirmed. Reload and review the board before trying again.' });
        setView({ status: 'error' });
      }
      return false;
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }
  async function localAction(action: 'export' | 'copyBoard' | 'persist' | 'copy' | 'backup'): Promise<boolean> {
    if (isBusy() || view.status !== 'ready' || !view.record || reviewed) return false;
    if (action === 'persist' && view.mode !== 'browser') return false;
    if (['copy', 'backup'].includes(action) && !['connected', 'desktop'].includes(view.mode)) return false;
    mutationInFlight.current = true;
    setSaving(true);
    setNotice(null);
    try {
      let text: string;
      if (action === 'export' || action === 'copyBoard') {
        // Both actions consume the *portable board document*, never workspace
        // history, proposal bodies, agent credentials or a raw database.
        const board = await (await connection).call('export', { boardId: view.record.board.id });
        if (board.id !== view.record.board.id) throw new Error('Export identity mismatch');
        if (action === 'copyBoard') {
          if (!navigator.clipboard?.writeText) {
            setNotice({ error: true, text: 'Clipboard is unavailable. Use Export JSON instead.' });
            return false;
          }
          await navigator.clipboard.writeText(JSON.stringify(board, null, 2));
          text = 'Board JSON copied. Paste it into your notes or ChatGPT.';
        } else {
          const saved = await downloadJSON(board, `${board.name.replace(/[^a-z0-9_-]/gi, '-').slice(0, 80)}.hierarchy.json`);
          text = saved ? 'Board exported.' : 'Export cancelled.';
        }
      } else if (action === 'persist') {
        if (!navigator.storage?.persist) text = 'Persistent storage is unavailable in this browser.';
        else text = await navigator.storage.persist() ? 'Persistent storage granted.' : 'Persistent storage was not granted. Keep portable backups.';
      } else if (action === 'copy') {
        if (!view.agentConfig || !navigator.clipboard?.writeText) {
          setNotice({ error: true, text: 'Clipboard is unavailable. Select and copy the displayed configuration.' });
          return false;
        }
        await navigator.clipboard.writeText(view.agentConfig);
        text = 'Configuration copied.';
      } else {
        const result = await (await connection).call('backup', {});
        if (typeof result?.path !== 'string' || !result.path.trim()) throw new Error('Backup response unavailable');
        text = `Backup created: ${result.path}`;
      }
      setNotice({ error: false, text });
      return true;
    } catch {
      setNotice({ error: true, text: action === 'export' ? 'Export could not be completed. Try again.'
        : action === 'copyBoard' ? 'Board JSON could not be copied. Use Export JSON instead.'
        : action === 'persist' ? 'Persistent storage could not be requested.'
          : action === 'copy' ? 'Configuration could not be copied. Select and copy the displayed configuration.'
            : 'Backup could not be completed. Check the local runtime and try again.' });
      return false;
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }
  async function act(request: Action): Promise<boolean> {
    // The synchronous guard also covers submissions before React rerenders.
    if (isBusy() || view.status !== 'ready' || !view.record) return false;
    const board = view.record.board;
    if (['accept', 'reject', 'acceptBindingTransition'].includes(request.method) &&
      'proposal' in request && request.proposal !== reviewed) return false;
    if (request.boardId !== board.id || request.expectedRevision !== board.revision) {
      setNotice({ error: true, text: mutationError({ code: 'STALE_REVISION' }) });
      refreshBoards();
      return false;
    }
    mutationInFlight.current = true;
    setSaving(true);
    setNotice(null);
    if (!['accept', 'reject', 'acceptBindingTransition'].includes(request.method)) setReviewed(null);
    const epoch = ++readEpoch.current;
    let succeeded = false;
    let proposalToReview: Proposal | null = null;
    let directReviewPending = false;
    try {
      const client = await connection;
      try {
        const scope = { boardId: board.id, expectedRevision: request.expectedRevision };
        if (request.method === 'commit') {
          try {
            await client.call('commit', { ...scope, operation: request.operation });
          } catch (error) {
            // Only an explicit service-level REVIEW_REQUIRED refusal is safe
            // to turn into a new saved proposal; ambiguous failures never replay.
            if ((error as { code?: string })?.code !== 'REVIEW_REQUIRED') throw error;
            if (request.operation.type !== 'create' && request.operation.type !== 'edit') throw error;
            const created = await client.call('propose', {
              ...scope, operation: request.operation, idempotencyKey: crypto.randomUUID(),
            });
            succeeded = true;
            directReviewPending = true;
            requireExactProposal(created, created.id, board.id);
            proposalToReview = await client.call('getProposal', { proposalId: created.id });
            requireExactProposal(proposalToReview, created.id, board.id);
          }
        } else if (request.method === 'propose') {
          const created = await client.call('propose', { ...scope, operation: request.operation, idempotencyKey: request.idempotencyKey });
          // Fetch the saved proposal, not a renderer-built preview. A successful
          // creation remains a separate action from any approval.
          succeeded = true;
          requireExactProposal(created, created.id, board.id);
          proposalToReview = await client.call('getProposal', { proposalId: created.id });
          requireExactProposal(proposalToReview, created.id, board.id);
        } else if (request.method === 'proposeBindingTransition') {
          const created = await client.call('proposeBindingTransition', {
            ...scope, idempotencyKey: request.idempotencyKey,
            planText: request.planText, sourceText: request.sourceText,
            definitionsText: request.definitionsText,
          });
          succeeded = true;
          requireExactProposal(created, created.id, board.id);
          proposalToReview = await client.call('getProposal', { proposalId: created.id });
          requireExactProposal(proposalToReview, created.id, board.id);
          if (!proposalToReview.bindingTransition) throw new Error('Transition evidence unavailable');
        } else if (request.method === 'accept' || request.method === 'reject' ||
                   request.method === 'acceptBindingTransition') {
          requireActionable(request.proposal, board);
          // The service remains authoritative. Recheck the immutable proposal
          // immediately before resolution; never accept a changed/unseen body.
          const current = await client.call('getProposal', { proposalId: request.proposal.id });
          requireExactProposal(current, request.proposal.id, board.id);
          requireActionable(current, board);
          if (JSON.stringify(current.operation) !== JSON.stringify(request.proposal.operation) ||
              JSON.stringify(current.bindingTransition) !== JSON.stringify(request.proposal.bindingTransition))
            throw new Error('Saved proposal changed');
          if (request.method === 'acceptBindingTransition') {
            if (!current.bindingTransition) throw new Error('Missing saved transition intent');
            await client.call('acceptBindingTransition', { proposalId: current.id });
          } else if (request.method === 'accept') {
            if (current.bindingTransition) throw new Error('Transition requires its dedicated review');
            await client.call('accept', { proposalId: current.id });
          } else await client.call('reject', { proposalId: current.id });
        } else await client.call(request.method, scope);
        succeeded = true;
      } catch (error) {
        proposalToReview = null;
        setNotice({ error: true, text: directReviewPending
          ? 'A proposal was saved, but review could not be confirmed. Open Change requests before trying again.'
          : mutationError(error) });
      }
      // Never replay. Hold the lock through refresh, including failures, and
      // never fall back to another board after a write attempt.
      const next = await readWorkspace(client, board.id, true);
      if (epoch === readEpoch.current) {
        setView(next);
        if (proposalToReview) {
          const proposal = proposalToReview;
          const status = next.proposals.find(item => item.id === proposal.id);
          // Cross-client changes during these reads make the review inert.
          if (status?.status === 'pending' && next.record?.board.revision === proposalToReview.baseRevision) {
            setReviewed(proposalToReview);
            setNotice({ error: false, text: 'Proposal created. Review it before approving.' });
          } else setNotice({ error: true, text: mutationError({ code: 'PROPOSAL_CLOSED' }) });
        } else if (succeeded && !directReviewPending && request.method !== 'propose' &&
                   request.method !== 'proposeBindingTransition') setNotice({ error: false, text:
          request.method === 'accept' || request.method === 'acceptBindingTransition' ? 'Proposal approved.' :
          request.method === 'reject' ? 'Proposal rejected.' : 'Changes saved.' });
      }
      // A reviewed proposal is saved, but the node was not committed yet.
      // Do not tell direct-create forms to select it or advance repeat-create.
      return succeeded && !(request.method === 'commit' && directReviewPending);
    } catch {
      if (epoch === readEpoch.current) {
        setNotice({ error: true, text: succeeded
          ? request.method === 'propose' || request.method === 'proposeBindingTransition' || directReviewPending
            ? 'The proposal was saved, but the board could not be refreshed. Reload to review existing requests.'
            : request.method === 'reject'
              ? 'The proposal was rejected, but the board could not be refreshed. Reload to review it.'
              : 'The change was saved, but the board could not be refreshed. Reload to review it.'
          : 'The result could not be confirmed. Reload and review the board before trying again.' });
        setView({ status: 'error' });
      }
      return false;
    } finally {
      if (['accept', 'reject', 'acceptBindingTransition'].includes(request.method)) setReviewed(null);
      mutationInFlight.current = false;
      setSaving(false);
    }
  }
  async function reviewProposal(proposalId: string) {
    if (isBusy() || view.status !== 'ready' || !view.record) return;
    const board = view.record.board;
    mutationInFlight.current = true;
    setSaving(true);
    setReviewed(null);
    setNotice(null);
    const epoch = ++readEpoch.current;
    try {
      const client = await connection;
      let proposal: Proposal | null = null;
      try {
        proposal = await client.call('getProposal', { proposalId });
        requireExactProposal(proposal, proposalId, board.id);
      } catch (error) {
        proposal = null;
        setNotice({ error: true, text: mutationError(error) });
      }
      const next = await readWorkspace(client, board.id, true);
      if (epoch === readEpoch.current) {
        setView(next);
        if (proposal) {
          const status = next.proposals.find(item => item.id === proposal.id);
          if (status?.status === proposal.status && next.record?.board.revision === proposal.baseRevision) setReviewed(proposal);
          else setNotice({ error: true, text: mutationError({ code: 'PROPOSAL_CLOSED' }) });
        }
      }
    } catch {
      if (epoch === readEpoch.current) {
        setNotice({ error: true, text: 'The proposal could not be confirmed. Reload and review the board.' });
        setView({ status: 'error' });
      }
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }
  function closeReview() {
    if (!isBusy()) setReviewed(null);
  }
  function beginImportValidation() {
    if (isBusy() || view.status !== 'ready' || reviewed) return null;
    validationInFlight.current = true;
    setValidating(true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      validationInFlight.current = false;
      setValidating(false);
    };
  }
  async function applyImport(request: ImportRequest): Promise<boolean> {
    if (isBusy() || view.status !== 'ready' || !view.record || reviewed) return false;
    const board = view.record.board;
    if (request.method === 'importProposal' && (request.boardId !== board.id || request.expectedRevision !== board.revision)) {
      setNotice({ error: true, text: 'The board changed. This preview was not applied. Review the board before validating again.' });
      refreshBoards();
      return false;
    }
    mutationInFlight.current = true;
    setSaving(true);
    setNotice(null);
    const epoch = ++readEpoch.current;
    let phase: 'unconfirmed' | 'proposal' | 'saved' = 'unconfirmed';
    let selectedId = board.id;
    let failure = '';
    try {
      const client = await connection;
      try {
        if (request.method === 'importNew') {
          const result = await client.call('importNew', { board: request.board,
            name: request.board.name === 'Imported board' ? 'Imported hierarchy' : request.board.name });
          phase = 'saved';
          const id = result.board.id;
          if (typeof id !== 'string' || !id || view.boards.some(item => item.id === id)) throw new Error('New board identity mismatch');
          selectedId = id;
        } else {
          const { boardId, expectedRevision, operation, idempotencyKey } = request;
          const created = await client.call('propose', { boardId, expectedRevision, operation, idempotencyKey });
          phase = 'proposal';
          // One explicit owner approval authorizes only this exact preview and
          // revision. Never accept a substituted ID/body or caller authority.
          const requireImport = (proposal: Proposal, id: string) => {
            if (typeof id !== 'string' || !id) throw new Error('Proposal identity unavailable');
            requireExactProposal(proposal, id, boardId);
            requireActionable(proposal, board);
            if (proposal.actor !== 'human' || proposal.idempotencyKey !== idempotencyKey ||
              JSON.stringify(proposal.operation) !== JSON.stringify(operation)) throw new Error('Proposal changed');
          };
          requireImport(created, created.id);
          const exact = await client.call('getProposal', { proposalId: created.id });
          requireImport(exact, created.id);
          const result = await client.call('accept', { proposalId: exact.id });
          phase = 'saved';
          if (result.board.id !== boardId) throw new Error('Import board identity mismatch');
        }
      } catch (error) {
        if (phase === 'saved') throw error;
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        failure = phase === 'proposal'
          ? 'The proposal was saved, but approval could not be confirmed. Review existing change requests. It will not be submitted again.'
          : code === 'STALE_REVISION'
            ? 'The board changed. This preview was not applied. Review the board before validating again.'
            : code === 'DUPLICATE_ID'
              ? 'Import IDs conflict with this board. No import was applied. Review the board and input IDs.'
              : code === 'BOARD_LIMIT'
                ? 'This workspace has reached its board limit. No board was created.'
                : 'The import could not be confirmed. Review the workspace and existing requests before trying again.';
      }
      activeBoard.current = selectedId;
      const next = await readWorkspace(client, selectedId, true);
      if (epoch === readEpoch.current) {
        showReadyView(next);
        setNotice({ error: !!failure, text: failure || (request.method === 'importProposal' && request.operation.type === 'profile'
          ? 'Schema profile saved.' : 'Import saved.') });
      }
      return phase === 'saved';
    } catch {
      if (epoch === readEpoch.current) {
        setNotice({ error: true, text: phase === 'saved'
          ? 'The import was saved, but the board could not be refreshed. Reload to review it.'
          : phase === 'proposal'
            ? 'The proposal was saved, but its result could not be confirmed. Reload to review existing requests. It will not be submitted again.'
            : 'The import result could not be confirmed. Reload and review the workspace before trying again.' });
        setView({ status: 'error' });
      }
      return false;
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }
  return <div className="app-frame">
    <a className="skip-link" href="#board-content">Skip to workspace</a>
    <header className="app-header">
      <div className="brand"><strong>Hierarchy Board</strong></div>
      <div className="app-tools">
        <Select label="Appearance" value={theme} options={themes} disabled={busy || saving || validating}
          onChange={event => { if (!isBusy()) setTheme(saveThemePreference(event.target.value)); }} />
        <Button variant="secondary" leadingIcon={<RefreshIcon />} disabled={busy || saving || validating}
          onClick={refreshBoards}>Refresh boards</Button>
      </div>
    </header>
    {saving ? <p className="mutation-saving" role="status">Saving and refreshing…</p> : null}
    {notice ? <aside className="mutation-notice" role={notice.error ? 'alert' : 'status'}
      aria-label={notice.error ? 'Action needs attention' : 'Operation notification'}>
      <div className="mutation-notice-message">
        <strong>{notice.error ? 'Action needs attention' :
          notice.text.startsWith('Backup created:') ? 'Backup complete' : 'Done'}</strong>
        <span>{notice.text}</span>
      </div>
      <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}>Dismiss</button>
    </aside> : null}
    {view.status === 'loading' ? <main id="board-content" className="workspace-message" tabIndex={-1}><LoadingState title="Opening workspace…" /></main> : null}
    {view.status === 'error' ? <main id="board-content" className="workspace-message" tabIndex={-1}><ErrorState title="Workspace unavailable"
      description="Open the authorized workspace URL if you use connected mode, or reload to reconnect."
      action={<Button onClick={() => window.location.reload()}>Reload page</Button>} /></main> : null}
    {view.status === 'ready' ? <>
      <p className="connection-status" role="status">Connected: {view.mode}{busy ? ' · Refreshing…' : ''}</p>
      {view.record ? <Workspace key={view.record.board.id} record={view.record} boards={view.boards}
        mode={view.mode}
        lifecycle={lifecycle} exportBoard={() => localAction('export')} copyBoard={() => localAction('copyBoard')}
        setAgentAccess={enabled => lifecycle({ method: 'setAgentAccess', enabled })}
        setReviewPolicy={(scopeNodeId, mode, expectedPolicyRevision) =>
          lifecycle({ method: 'setReviewPolicy', scopeNodeId, mode, expectedPolicyRevision })}
        persistStorage={() => localAction('persist')} backup={() => localAction('backup')} copyConfig={() => localAction('copy')}
        agentConfig={view.agentConfig} connectionFile={view.connectionFile}
        proposals={view.proposals} onBoardChange={changeBoard} busy={busy || saving || validating} saving={saving || validating}
        beginImportValidation={beginImportValidation} applyImport={applyImport}
        proposeBinding={request => act({ ...request, method: 'propose' })}
        proposeTransition={request => act({ ...request, method: 'proposeBindingTransition' })}
        mutate={act} propose={request => act({ ...request, method: 'propose' })}
        proposeCanvas={request => act({ ...request, method: 'propose' })}
        isBusy={isBusy}
        reviewProposal={reviewProposal} reviewed={reviewed} closeReview={closeReview}
        resolveProposal={(method, proposal) => act({ method, proposal, boardId: proposal.boardId, expectedRevision: proposal.baseRevision })} /> :
        <main id="board-content" className="workspace-message" tabIndex={-1}>
          <EmptyState title="No boards available" action={<Button disabled={busy || saving || creatingFirstBoard}
            onClick={() => { if (!mutationInFlight.current && !reading.current) setCreatingFirstBoard(true); }}>New board</Button>} />
          {creatingFirstBoard ? <BoardLifecycleForm busy={busy || saving} lifecycle={lifecycle}
            onClose={() => { if (!mutationInFlight.current && !reading.current) setCreatingFirstBoard(false); }} /> : null}
        </main>}
    </> : null}
  </div>;
}

