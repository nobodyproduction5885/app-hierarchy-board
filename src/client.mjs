import { BrowserStore } from '../packages/storage/browser.mjs';
import { createService } from '../packages/service/workspace.mjs';
import { BoardError } from '../packages/core/model.mjs';
export async function connect() {
    if (window.__TAURI__?.core?.invoke) {
        const invoke = window.__TAURI__.core.invoke;
        const info = await invoke('runtime_info');
        return { mode: 'desktop', info, call: async (method, payload = {}) => { const response = await invoke('runtime_request', { method, payload }); if (response.error)
                throw new BoardError(response.error.code, response.error.message); return response.result; } };
    }
    let runtime = false;
    try {
        const response = await fetch('./runtime-info', { cache: 'no-store' });
        if (response.ok)
            runtime = (await response.json()).mode === 'connected';
    }
    catch { /* Static hosting is supported. */ }
    if (runtime) {
        const params = new URLSearchParams(location.hash.slice(1));
        const supplied = params.get('access');
        if (supplied) {
            sessionStorage.setItem('hb-ui-access', supplied);
            history.replaceState(null, '', location.pathname + location.search);
        }
        const token = sessionStorage.getItem('hb-ui-access');
        if (!token)
            throw new Error('This is a connected workspace. Open the private URL printed by Start-Connected to authorize this browser. Do not use an MCP token.');
        const call = async (method, payload = {}) => { const response = await fetch('./ui/rpc', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ method, payload }) }); const body = await response.json(); if (body.error)
            throw new BoardError(body.error.code, body.error.message, body.error.details); return body.result; };
        return { mode: 'connected', call, info: await call('runtimeInfo') };
    }
    const store = new BrowserStore();
    await store.open();
    const service = createService(store);
    return { mode: 'browser', call: service.call, info: { mode: 'browser' }, onChange: callback => store.onChange(callback) };
}
