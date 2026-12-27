import { useEffect, useState } from 'react';
import { version } from '../package.json';
import { readBuildIdentity } from './build-identity.mjs';

type IdentityState = { status: 'loading' | 'unavailable' | 'development' }
  | { status: 'available'; fingerprint: string };

export function BuildIdentity() {
  const [identity, setIdentity] = useState<IdentityState>(() => ({
    status: import.meta.env.DEV ? 'development' : 'loading',
  }));

  useEffect(() => {
    if (import.meta.env.DEV) return;
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    void (async () => {
      try {
        // Resolve beside index.html, including when hosted below a subdirectory.
        // Never carry owner URL query strings, credentials or fragments forward.
        const url = new URL('./build-info.json', window.location.href);
        url.username = ''; url.password = '';
        const response = await fetch(url, {
          mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        });
        const result = response.ok ? await readBuildIdentity(await response.text(), version) : null;
        if (active) setIdentity(result
          ? { status: 'available', fingerprint: result.fingerprint }
          : { status: 'unavailable' });
      } catch {
        if (active) setIdentity({ status: 'unavailable' });
      } finally {
        window.clearTimeout(timeout);
      }
    })();
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, []);

  return <section className="settings-section" aria-labelledby="build-identity-title">
    <h3 id="build-identity-title">About Hierarchy Board</h3>
    <p>Version {version}</p>
    <p role="status">{identity.status === 'available'
      ? <>Frontend manifest <code>{identity.fingerprint.slice(0, 12)}</code></>
      : identity.status === 'loading' ? 'Reading frontend build details…'
        : identity.status === 'development' ? 'Development build · frontend manifest unavailable.'
          : 'Frontend build details are unavailable.'}</p>
    {identity.status === 'available' ? <details className="inspector-advanced">
      <summary>Frontend build details</summary>
      <dl className="identity-fields">
        <dt>Manifest fingerprint (SHA-256)</dt>
        <dd><code style={{ overflowWrap: 'anywhere' }}>{identity.fingerprint}</code></dd>
      </dl>
      <p className="muted">Identifies the frontend manifest. It does not verify loaded files or identify the installed executable or installer.</p>
    </details> : null}
  </section>;
}
