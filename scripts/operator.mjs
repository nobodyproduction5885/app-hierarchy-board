#!/usr/bin/env node
/**
 * Local-only operator interface for Hierarchy Board. No installation or restoration.
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  OperatorFailure, inspectWorkspace, backupWorkspace, exportWorkspace,
  verifyBackup, verifyExport, verifyRecovery, verifyInstallation, inspectInstalledBundle,
  verifyPreservation, previewNewBoardImport, importNewBoard, reconcileNewBoard, inspectBuild,
} from './operator-core.mjs';

const importPins = ['workspace','input','input-sha256','workspace-sha256','target-sha256','backup-dir','snapshot-sha256'];
const commands = {
  'inspect-build': { required: ['dist'], optional: ['exe','installer'] },
  'import-new': { required: [...importPins,'confirm'], optional: [] },
  'reconcile-import-new': { required: importPins, optional: [] },
  inspect: { required: ['workspace'], optional: [] },
  'preview-import-new': { required: ['workspace','input','input-sha256'], optional: [] },
  backup: { required: ['workspace','out-dir'], optional: ['apply'] },
  export: { required: ['workspace','out-dir'], optional: ['apply'] },
  'verify-backup': { required: ['out-dir'], optional: ['workspace'] },
  'verify-export': { required: ['out-dir'], optional: ['workspace'] },
  'verify-recovery': { required: ['exe','exe-sha256','snapshot','snapshot-sha256'], optional: [] },
  'verify-install': { required: ['plan'], optional: ['explain'] },
  'inspect-installed': { required: ['install-dir','exe-sha256','manifest-sha256'], optional: [] },
  'verify-preservation': { required: ['workspace','snapshot','snapshot-sha256'], optional: ['allow-new-board'] },
};
const optionHints = {
  dist: '<absolute dist directory>', exe: '<executable>', installer: '<installer>',
  workspace: '<SQLite file>', input: '<native-v1 JSON file>', 'backup-dir': '<backup directory>',
  'out-dir': '<directory>', 'install-dir': '<installation directory>', snapshot: '<snapshot file>',
  plan: '<reviewed install plan>', 'allow-new-board': '<exact board ID>', confirm: 'IMPORT-ONE-NEW-BOARD',
};
function commandUsage(command) {
  const { required, optional } = commands[command];
  function flag(name) {
    if (name === 'apply' || name === 'explain') return '--' + name;
    const value = name.endsWith('-sha256') ? '<64hex>' : optionHints[name];
    return `--${name} ${value}`;
  }
  return [command, ...required.map(flag), ...optional.map(name => `[${flag(name)}${name === 'allow-new-board' ? ' ...' : ''}]`)].join(' ');
}
const usage = `Usage: node scripts/operator.mjs <command> <options>
${Object.keys(commands).map(command => ' ' + commandUsage(command)).join('\n')}

Use <command> --help for its arguments. Paths must be absolute.
Never executes NSIS, restores a database, changes GitHub or stops processes.
import-new requires explicit local owner confirmation and retains one private intent beside the target.
See docs/OPERATOR_CLI.md.`;

export function parseCommand(argv) {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') return { command: 'help', values: {} };
  const command = argv[0];
  if (!Object.hasOwn(commands, command)) throw new OperatorFailure('COMMAND_UNKNOWN');
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) {
    return { command: 'help', values: { topic: command } };
  }
  const definition = commands[command];
  const allowed = new Set([...definition.required,...definition.optional]);
  const values = {};
  for (let i=1; i<argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--') || !allowed.has(token.slice(2))) throw new OperatorFailure('OPTION_UNKNOWN');
    const key = token.slice(2);
    if (Object.hasOwn(values,key) && key !== 'allow-new-board') throw new OperatorFailure('OPTION_DUPLICATE');
    if (key === 'apply' || key === 'explain') { values[key] = true; continue; }
    const next=argv[++i];
    if (typeof next!=='string'||next.length===0||next.startsWith('--')) throw new OperatorFailure('OPTION_VALUE_MISSING');
    if (key === 'allow-new-board') {
      values[key] ??= [];
      if (values[key].includes(next)) throw new OperatorFailure('OPTION_DUPLICATE');
      values[key].push(next);
    } else values[key]=next;
  }
  for (const name of definition.required) if (!values[name]) throw new OperatorFailure('OPTION_REQUIRED');
  return {command,values};
}
export function run(argv) {
  const {command,values}=parseCommand(argv);
  switch(command){
    case 'import-new': return importNewBoard(values);
    case 'reconcile-import-new': return reconcileNewBoard(values);
    case 'inspect-build': return inspectBuild(values.dist, values.exe, values.installer);
    case 'help': return { status: 'HELP', usage: values.topic ? 'Usage: node scripts/operator.mjs ' + commandUsage(values.topic) : usage };
    case 'inspect': return inspectWorkspace(values.workspace);
    case 'preview-import-new': return previewNewBoardImport(values.workspace,values.input,values['input-sha256']);
    case 'backup': return backupWorkspace(values.workspace, values['out-dir'], values.apply===true);
    case 'export': return exportWorkspace(values.workspace, values['out-dir'], values.apply===true);
    case 'verify-backup': return verifyBackup(values['out-dir'], values.workspace);
    case 'verify-export': return verifyExport(values['out-dir'], values.workspace);
    case 'verify-recovery': return verifyRecovery(values.exe, values['exe-sha256'], values.snapshot, values['snapshot-sha256']);
    case 'verify-install': return verifyInstallation(values.plan, { explain: values.explain });
    case 'inspect-installed': return inspectInstalledBundle(values['install-dir'], values['exe-sha256'], values['manifest-sha256']);
    case 'verify-preservation': return verifyPreservation(values.workspace, values.snapshot,
      values['snapshot-sha256'], values['allow-new-board']);
    default: throw new OperatorFailure('COMMAND_UNKNOWN');
  }
}
const invoked = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if(invoked){
  try {
    const result=run(process.argv.slice(2));
    if(result.status==='HELP') console.log(result.usage);
    else console.log(JSON.stringify(result));
    if (result.status === 'REVIEW_REQUIRED') process.exitCode = 2;
  } catch(error) {
    const code=error instanceof OperatorFailure?error.code:'OPERATOR_UNEXPECTED_FAILURE';
    console.error(`HIERARCHY_OPERATOR_FAIL=${code}`);
    if (error instanceof OperatorFailure && error.observation) {
      console.error('HIERARCHY_OPERATOR_OBSERVATION=' + JSON.stringify(error.observation));
    }
    const command = process.argv[2];
    if (code.startsWith('OPTION_') && Object.hasOwn(commands, command)) {
      console.error('Usage: node scripts/operator.mjs ' + commandUsage(command));
    }
    process.exitCode=1;
  }
}
