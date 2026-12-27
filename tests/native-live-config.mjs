import assert from 'node:assert/strict';
import { isAbsolute, join, relative, resolve, win32 } from 'node:path';

import { isolatedWindow, PRODUCTION_ID } from '../scripts/native-profile.mjs';
export { PRODUCTION_ID };
export const ACCEPTANCE_PREFIX = 'com.nobodyworld.nativeacceptance.hierarchyboard.';

export function acceptanceIdentifier(nonce) {
  assert.match(nonce, /^[a-f0-9]{16}$/, '16-character lowercase hexadecimal nonce required');
  return ACCEPTANCE_PREFIX + nonce;
}

export function acceptanceConfig(base, identifier) {
  assert.equal(base.identifier, PRODUCTION_ID, 'unexpected production identity');
  assert.match(identifier, /^com\.nobodyworld\.nativeacceptance\.hierarchyboard\.[a-f0-9]{16}$/);
  return isolatedWindow(base, identifier, 'Hierarchy Board Native Acceptance');
}

/** Git for Windows emits forward slashes while Node uses backslashes.
 * Compare complete, absolute roots using Windows path semantics, including in
 * cross-platform unit tests. Do not accept merely nested/relative paths.
 */
export function assertWindowsWorktreeRoot(gitRoot, sourceRoot) {
  assert.ok(typeof gitRoot === 'string' && typeof sourceRoot === 'string' &&
    win32.isAbsolute(gitRoot) && win32.isAbsolute(sourceRoot),
  'absolute Windows worktree roots required');
  assert.equal(win32.resolve(gitRoot).toLowerCase(),
    win32.resolve(sourceRoot).toLowerCase(),
    'repository root required');
}

export function isUnder(parent, target) {
  const path = relative(resolve(parent), resolve(target));
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
}

export function assertIsolatedPaths({ identifier, appData, localAppData, sourceRoot, runRoot }) {
  assert.ok(identifier.startsWith(ACCEPTANCE_PREFIX) && !identifier.startsWith(PRODUCTION_ID));
  for (const path of [appData, localAppData, sourceRoot, runRoot])
    assert.ok(typeof path === 'string' && isAbsolute(path), 'absolute paths required');
  assert.ok(isUnder(localAppData, runRoot), 'private run must be below LOCALAPPDATA');
  assert.ok(!isUnder(sourceRoot, runRoot) && !isUnder(runRoot, sourceRoot), 'run cannot overlap source checkout');
  const dataDir = join(appData, identifier);
  assert.ok(!isUnder(join(appData, PRODUCTION_ID), dataDir), 'data directory cannot fall inside production data');
  assert.notEqual(resolve(dataDir).toLowerCase(), resolve(join(appData, PRODUCTION_ID)).toLowerCase());
  return dataDir;
}
