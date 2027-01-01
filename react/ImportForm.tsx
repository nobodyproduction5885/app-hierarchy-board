import { useEffect, useId, useRef, useState } from 'react';
import { Button, Select } from '@nobodyworld/ui-react/forms';
import { DEFAULT_PROFILE } from '../packages/core/import.mjs';
import { LIMITS, uid } from '../packages/core/model.mjs';
import type { Board, Json } from '../packages/contracts/index';
import type { ApplyImport, BeginImportValidation, RevisionScope } from './client';

type Mode = 'new' | 'replace' | 'append' | 'update';
type Profile = { [Key in keyof typeof DEFAULT_PROFILE]: string };
type Result = { summary: string; warnings: string[]; profile: Json } & (
  { kind: 'board'; board: Board } | { kind: 'schema'; schema: Json }
);
type Validated = { result: Result; scope: RevisionScope; mode: Mode };
const formats = [{ value: 'auto', label: 'Auto' }, { value: 'nested', label: 'Nested' }, { value: 'flat', label: 'Flat' }];
const modes = [
  { value: 'new', label: 'New board' }, { value: 'replace', label: 'Replace' },
  { value: 'append', label: 'Append' }, { value: 'update', label: 'Update' },
];
const fields = [
  ['labelField', 'Name field'], ['idField', 'ID field'], ['parentField', 'Parent field'],
  ['childrenField', 'Children field'], ['rootPath', 'Root path'],
] as const;
const sizeError = 'JSON data and schema must each be no larger than 4 MiB. No changes were made.';
function validationError(code: unknown) {
  if (code === 'SIZE_LIMIT') return sizeError;
  if (code === 'INVALID_LABEL') return 'Use names between 1 and 240 characters. No changes were made.';
  if (code === 'EMPTY_LIST') return 'Paste at least one item.';
  if (code === 'NODE_LIMIT') return 'A board can contain up to 5,000 items and categories.';
  if (code === 'DUPLICATE_ID') return 'Duplicate IDs are not allowed. Give each record a unique ID. No changes were made.';
  if (['UNSUPPORTED_SCHEMA', 'EXTERNAL_REF', 'INVALID_SCHEMA', 'SCHEMA_LIMIT', 'SCHEMA_VALIDATION'].includes(String(code)))
    return 'The schema is unsupported or the source data does not match it. Use the supported subset and local #/ references only. No changes were made.';
  return 'Validation failed. Check the JSON, mapping, hierarchy limits and reserved keys. No changes were made.';
}
// This is only intake/presentation. The existing worker owns parsing, schema
// validation and normalization; the existing service owns every write.
export function ImportForm({ board, busy, isBusy, beginValidation, applyImport, onClose }: {
  board: Board; busy: boolean; isBusy: () => boolean; beginValidation: BeginImportValidation;
  applyImport: ApplyImport; onClose: () => void;
}) {
  const dataId = useId();
  const schemaId = useId();
  const [list, setList] = useState(false);
  const [lines, setLines] = useState('');
  const [title, setTitle] = useState('');
  const [page, setPage] = useState(0);
  const [text, setText] = useState('');
  const [schemaText, setSchemaText] = useState('');
  const [profile, setProfile] = useState<Profile>({ ...DEFAULT_PROFILE });
  const [mode, setMode] = useState<Mode>('new');
  const [preview, setPreview] = useState<Validated | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [fileErrors, setFileErrors] = useState({ data: false, schema: false });
  const currentBoard = useRef(board);
  currentBoard.current = board;
  const validated = useRef<Validated | null>(null);
  const generation = useRef(0);
  const cancelJob = useRef<(() => void) | null>(null);
  const submitting = useRef(false);
  useEffect(() => () => { generation.current++; cancelJob.current?.(); }, []);

  function invalidate() {
    generation.current++;
    cancelJob.current?.();
    cancelJob.current = null;
    validated.current = null;
    setPreview(null);
    setError('');
    setPage(0);
    setWorking(false);
  }
  function change(update: () => void) {
    if (submitting.current || (isBusy() && !cancelJob.current)) return;
    invalidate();
    update();
  }
  async function readFile(file: File | undefined, target: 'data' | 'schema') {
    if (!file || submitting.current || (isBusy() && !cancelJob.current)) return;
    invalidate();
    // An oversized replacement must not leave older text available to validate.
    const set = target === 'data' ? setText : setSchemaText;
    set('');
    setFileErrors(previous => ({ ...previous, [target]: true }));
    if (file.size > LIMITS.bytes) { setError(sizeError); return; }
    const release = beginValidation();
    if (!release) return;
    const epoch = generation.current;
    cancelJob.current = release;
    setWorking(true);
    try {
      const value = await file.text();
      if (epoch !== generation.current) return;
      if (new TextEncoder().encode(value).byteLength > LIMITS.bytes) setError(sizeError);
      else { set(value); setFileErrors(previous => ({ ...previous, [target]: false })); }
    } catch { if (epoch === generation.current) setError('The JSON file could not be read. No changes were made.'); }
    finally {
      release();
      if (epoch === generation.current) { cancelJob.current = null; setWorking(false); }
    }
  }
  const sourceBlocked = !list && (fileErrors.data || fileErrors.schema);
  const input = list ? lines : text;
  function validate() {
    if (isBusy() || submitting.current || sourceBlocked) return;
    invalidate();
    if ((list ? [lines] : [text, schemaText]).some(value => new TextEncoder().encode(value).byteLength > LIMITS.bytes)) {
      setError(sizeError); return;
    }
    const release = beginValidation();
    if (!release) return;
    const epoch = generation.current;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      worker?.terminate();
      release();
      if (epoch === generation.current) { cancelJob.current = null; setWorking(false); }
      return true;
    };
    cancelJob.current = finish;
    setWorking(true);
    try {
      worker = new Worker(new URL('../src/import-worker.mjs', import.meta.url), { type: 'module' });
      timer = setTimeout(() => {
        if (!finish()) return;
        if (epoch === generation.current) setError('Validation exceeded 3 seconds. Simplify the file or schema. No changes were made.');
      }, 3000);
      worker.onmessage = event => {
        if (!finish()) return;
        if (epoch !== generation.current) return;
        if (!event.data.ok) { setError(validationError(event.data.error?.code)); return; }
        const value = { result: event.data.result as Result, mode: list ? 'new' as const : mode,
          scope: { boardId: currentBoard.current.id, expectedRevision: currentBoard.current.revision } };
        validated.current = value;
        setPreview(value);
      };
      worker.onerror = event => {
        event.preventDefault();
        if (!finish()) return;
        if (epoch === generation.current) setError(validationError(undefined));
      };
      worker.onmessageerror = () => {
        if (!finish()) return;
        if (epoch === generation.current) setError(validationError(undefined));
      };
      worker.postMessage(list ? { list: true, text: lines, name: title } : { text, profile, schemaText });
    } catch { finish(); setError(validationError(undefined)); }
  }
  async function approve() {
    const value = validated.current;
    if (!value || submitting.current || isBusy()) return;
    submitting.current = true;
    setApplying(true);
    // Consume approval synchronously. A failure can never replay this preview.
    validated.current = null;
    setPreview(null);
    try {
      const result = value.result;
      const success = await applyImport(result.kind === 'board' && value.mode === 'new'
        ? { method: 'importNew', board: result.board }
        : { method: 'importProposal', ...value.scope, idempotencyKey: uid('ui'), operation: result.kind === 'schema'
          ? { type: 'profile', profile: result.profile, schema: result.schema }
          : { type: 'import', board: result.board, mode: value.mode as Exclude<Mode, 'new'> } });
      if (success) onClose();
    } finally { submitting.current = false; setApplying(false); }
  }
  const disabled = applying || (busy && !working);
  return <section className="mutation-editor import-editor" aria-labelledby="import-title">
    <h2 id="import-title">Import a hierarchy</h2>
    <p>Choose or paste JSON, or start a board from a list. Review the preview before approval. Validation never changes the workspace.</p>
    <fieldset disabled={disabled}>
      <legend className="sr-only">Import source and mapping</legend>
      <Button variant="secondary" onClick={() => change(() => setList(!list))}>
        {list ? 'Back to JSON' : 'Paste a list'}
      </Button>
      {list ? <div className="import-source">
        <div className="mutation-field"><label>New board name<input value={title} maxLength={LIMITS.label}
          placeholder="Imported list" onChange={event => change(() => setTitle(event.target.value))} /></label></div>
        <div className="mutation-field"><label htmlFor={dataId}>One item per line</label>
          <textarea id={dataId} rows={9} spellCheck={false} value={lines}
            onChange={event => change(() => setLines(event.target.value))} /></div>
        <p className="muted">Creates a new board. Blank lines are skipped. Repeated names stay separate. Up to 5,000 items, 240 characters each.</p>
      </div> : <div className="import-grid">
        <div className="import-source">
          <div className="import-drop-zone" data-testid="import-drop-zone"
            onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'; }}
            onDrop={event => {
              event.preventDefault();
              if (disabled) return;
              if (event.dataTransfer.files.length !== 1) {
                change(() => { setText(''); setError('Drop one JSON file at a time. No changes were made.'); });
              } else void readFile(event.dataTransfer.files[0], 'data');
            }}>
            <label>Choose JSON file<input id="import-file" type="file" accept=".json,application/json" onChange={event => {
              void readFile(event.target.files?.[0], 'data'); event.target.value = '';
            }} /></label>
            <p className="muted">Or drop one JSON file here · up to 4 MiB</p>
          </div>
          <div className="mutation-field"><label htmlFor={dataId}>JSON data</label><textarea id={dataId} rows={9} spellCheck={false} value={text}
            onChange={event => change(() => { setText(event.target.value); setFileErrors(previous => ({ ...previous, data: false })); })} /></div>
          <details className="import-schema"><summary>Optional validation schema</summary>
            <p>Validates source data before mapping. Only the documented safe subset and local #/ references are supported.</p>
            <label>Choose schema JSON<input type="file" accept=".json,application/json" onChange={event => {
              void readFile(event.target.files?.[0], 'schema'); event.target.value = '';
            }} /></label>
            <div className="mutation-field"><label htmlFor={schemaId}>Validation schema JSON</label><textarea id={schemaId} rows={5} spellCheck={false} value={schemaText}
              onChange={event => change(() => { setSchemaText(event.target.value); setFileErrors(previous => ({ ...previous, schema: false })); })} /></div>
            <Button variant="secondary" onClick={() => change(() => {
              setSchemaText(''); setFileErrors(previous => ({ ...previous, schema: false }));
            })}>Clear schema</Button>
          </details>
        </div>
        <div className="import-mapping">
          <h3>Map your structure</h3>
          <Select label="Format" value={profile.kind} options={formats}
            onChange={event => change(() => setProfile({ ...profile, kind: event.target.value }))} />
          {fields.map(([key, label]) => <label key={key}>{label}<input value={profile[key]} maxLength={240}
            onChange={event => change(() => setProfile({ ...profile, [key]: event.target.value }))} /></label>)}
          <p className="muted">Simple dot paths only. Node kind uses the existing “kind” field.</p>
          <Select label="Import behavior" value={mode} options={modes}
            onChange={event => change(() => setMode(event.target.value as Mode))} />
          <p className="muted">Replace replaces contents. Append rejects existing IDs. Update keeps absent records. Schema-only input saves a profile on this board.</p>
        </div>
      </div>}
    </fieldset>
    {working ? <p role="status">Reading or validating…</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {preview ? <section className="import-preview" aria-label="Import preview">
      <h3>Valid {preview.result.kind === 'schema' ? 'schema profile' : 'hierarchy'}</h3>
      <p>{preview.result.summary}</p>
      {preview.result.kind === 'board' ? <>
        <p>{preview.result.board.nodes.length} total nodes · {page === 0 ? `Showing the first ${Math.min(7, preview.result.board.nodes.length)}` : `Showing ${page * 7 + 1}–${Math.min((page + 1) * 7, preview.result.board.nodes.length)}`}</p>
        <ul className="proposal-nodes">{preview.result.board.nodes.slice(page * 7, page * 7 + 7).map(node => <li key={node.id}>
          <strong>{node.label}</strong> · {node.kind === 'container' ? 'Category' : 'Item'}
          <code>ID: {node.id} · Parent: {node.parentId ?? 'Workspace'}</code>
        </li>)}</ul>
        {preview.result.board.nodes.length > 7 ? <div className="mutation-actions">
          <Button variant="secondary" disabled={!page} onClick={() => setPage(page - 1)}>Previous items</Button>
          <span role="status">Page {page + 1} of {Math.ceil(preview.result.board.nodes.length / 7)}</span>
          <Button variant="secondary" disabled={(page + 1) * 7 >= preview.result.board.nodes.length} onClick={() => setPage(page + 1)}>Next items</Button>
        </div> : null}
      </> : <p>No inventory will be created.</p>}
      {preview.result.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
      {preview.result.kind === 'schema' || preview.mode !== 'new'
        ? <p>Board ID: <code>{preview.scope.boardId}</code> · Validated revision {preview.scope.expectedRevision}</p>
        : <p>Creates a new board. Undo clears its imported contents.</p>}
    </section> : <p className="muted">Validate the current inputs to enable approval.</p>}
    <div className="mutation-actions">
      <Button disabled={busy || working || applying || sourceBlocked || !input.trim()} onClick={validate}>Validate &amp; preview</Button>
      <Button disabled={busy || working || applying || !preview} onClick={() => { void approve(); }}>
        {preview?.result.kind === 'schema' ? 'Save schema profile' : 'Approve import'}</Button>
      <Button variant="secondary" disabled={applying || (busy && !working)}
        onClick={() => { if (!submitting.current) { invalidate(); onClose(); } }}>Cancel</Button>
    </div>
  </section>;
}
