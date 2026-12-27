const MAX_MANIFEST_LENGTH = 128 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isAssetPath = path => path.length > 0 && path.length <= 240
  && path.split('/').every(part => part !== '.' && part !== '..' && /^[A-Za-z0-9._-]+$/.test(part));

/**
 * Read only the existing deterministic product manifest. No paths or other
 * manifest-supplied text are displayed or fetched, and no source SHA is inferred.
 * @param {unknown} value
 * @returns {{ version: string, entries: [string, string][] } | null}
 */
export function validateBuildManifest(value) {
  if (!isRecord(value) || value.name !== 'Hierarchy Board' || value.renderer !== 'react'
    || value.formatVersion !== 1 || typeof value.version !== 'string'
    || value.version.length > 64 || !VERSION.test(value.version) || !isRecord(value.files)) return null;
  const entries = Object.entries(value.files);
  if (entries.length === 0 || entries.length > 256 || !Object.hasOwn(value.files, 'index.html')) return null;
  if (entries.some(([path, hash]) => !isAssetPath(path) || path === 'build-info.json'
    || typeof hash !== 'string' || !HASH.test(hash))) return null;
  entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { version: value.version, entries };
}

/**
 * Fingerprint the declared file hashes, not the installed executable or current
 * in-memory assets. Missing/malformed data and unavailable WebCrypto fail closed.
 * The canonical input is UTF-8 JSON of [version, sorted [relativePath, sha256] pairs].
 * @param {string} text
 * @param {string} expectedVersion
 * @param {Crypto | null} [cryptoProvider]
 * @returns {Promise<{ version: string, fingerprint: string } | null>}
 */
export async function readBuildIdentity(text, expectedVersion, cryptoProvider = globalThis.crypto) {
  if (typeof text !== 'string' || text.length > MAX_MANIFEST_LENGTH) return null;
  try {
    const manifest = validateBuildManifest(JSON.parse(text));
    if (!manifest || manifest.version !== expectedVersion || !cryptoProvider?.subtle) return null;
    const input = JSON.stringify([manifest.version, manifest.entries]);
    const hash = await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(input));
    const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    return { version: manifest.version, fingerprint };
  } catch {
    return null;
  }
}
