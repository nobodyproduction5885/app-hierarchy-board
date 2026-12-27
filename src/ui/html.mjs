// Shared browser download and native save boundary used by the React renderer.
export async function downloadJSON(data, name) { if (window.__TAURI__?.core?.invoke)
    return window.__TAURI__.core.invoke('save_document', { name, text: JSON.stringify(data, null, 2) }); const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000); return true; }
