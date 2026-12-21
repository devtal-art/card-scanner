import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Writes dist/sw.js with the list of built files, so the app opens without a connection. */
function serviceWorker(): Plugin {
  let out = 'dist';
  return {
    name: 'service-worker', apply: 'build',
    configResolved(config) { out = path.resolve(config.root, config.build.outDir); },
    writeBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => f.startsWith('assets/') && !f.endsWith('.woff')).sort();
      const version = createHash('sha256').update(files.join()).digest('hex').slice(0, 12);
      const source = readFileSync(path.resolve(import.meta.dirname, 'sw.template.js'), 'utf8');
      writeFileSync(path.join(out, 'sw.js'), source.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files.map((f) => `/${f}`))));
    },
  };
}

if (process.env.VERCEL && readFileSync(path.resolve(import.meta.dirname, 'vercel.json'), 'utf8').includes('backend-address-not-set')) {
  throw new Error('Put the address Render gave you in frontend/vercel.json, in place of https://backend-address-not-set.invalid');
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:4000' } } },
  build: { assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
});
