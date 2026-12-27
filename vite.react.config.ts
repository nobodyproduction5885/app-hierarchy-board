import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { productionCsp } from './react/production-csp.mjs';

// Keep the production policy identical to the accepted renderer. Vite's dev
// server uses its normal HMR tooling; neither route changes native permissions.

export default defineConfig({
  root: fileURLToPath(new URL('./react', import.meta.url)),
  base: './',
  publicDir: false,
  plugins: [react(), {
    name: 'preserve-production-csp',
    apply: 'build',
    transformIndexHtml: () => [{
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: productionCsp },
      injectTo: 'head-prepend',
    }],
  }],
  server: { host: '127.0.0.1', port: 3144, strictPort: true },
  preview: { host: '127.0.0.1', port: 3144, strictPort: true },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    manifest: true,
  },
});
