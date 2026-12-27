import { previewImport } from '../packages/core/import.mjs';
self.onmessage = event => { try {
    const result = previewImport(event.data.text, event.data.profile, event.data.schemaText);
    self.postMessage({ ok: true, result });
}
catch (error) {
    self.postMessage({ ok: false, error: { message: error.message, code: error.code, details: error.details } });
} };
