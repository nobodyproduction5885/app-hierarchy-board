// Accepted production HTML policy for the sole React renderer. Vite development
// retains its HMR behavior; HTTP response headers are owned by runtime/http.mjs.
export const productionCsp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://ipc.localhost ipc:; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
