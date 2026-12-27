import { createWorkspace, validateWorkspace } from '../service/workspace.mjs';
export class BrowserStore {
    constructor(name = 'hierarchy-board-v1') { this.name = name; this.database = null; this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(name) : null; }
    async open() { if (this.database)
        return; this.database = await new Promise((resolve, reject) => { const request = indexedDB.open(this.name, 1); request.onupgradeneeded = () => request.result.createObjectStore('state'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('Close older Hierarchy Board tabs before upgrading storage.')); }); this.database.onversionchange = () => this.database.close(); }
    async transact(fn) {
        await this.open();
        return new Promise((resolve, reject) => {
            const tx = this.database.transaction('state', 'readwrite');
            const store = tx.objectStore('state');
            const read = store.get('workspace');
            let result;
            let failure;
            let changed = false;
            read.onsuccess = () => { try {
                const existing = read.result;
                const workspace = existing ? validateWorkspace(existing) : createWorkspace();
                const next = fn(workspace);
                result = next.result;
                changed = next.mutated || !existing;
                if (changed)
                    store.put(next.workspace, 'workspace');
            }
            catch (error) {
                failure = error;
                tx.abort();
            } };
            tx.oncomplete = () => { if (changed)
                this.channel?.postMessage({ changed: true }); resolve(result); };
            tx.onabort = () => reject(failure || tx.error || new Error('Storage transaction was aborted.'));
            tx.onerror = () => { failure ??= tx.error; };
        });
    }
    onChange(callback) { if (this.channel)
        this.channel.onmessage = callback; }
    close() { this.database?.close(); this.channel?.close(); }
}
