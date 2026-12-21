/**
 * Vercel settings. Vercel runs this file on every build; nothing else uses it.
 * The backend's address comes from BACKEND_URL in the .env file beside this one, or from the Vercel project's settings.
 * API calls go through Vercel to the backend, so the browser sees one address and the sign-in cookie stays first-party.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

function backendUrl() {
  if (process.env.BACKEND_URL) return process.env.BACKEND_URL;
  // Vercel may run a copy of this file from another folder, so look in the project folder too.
  const file = [import.meta.dirname, process.cwd()].filter(Boolean).map((folder) => path.join(folder, '.env')).find(existsSync);
  return file ? (/^BACKEND_URL=(.*)$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '') : '';
}

const address = backendUrl().trim().replace(/^["']|["']$/g, '');
let backend;
try {
  backend = new URL(/^https?:/.test(address) ? address : `https://${address}`);
} catch { /* reported below */ }
if (backend?.protocol !== 'https:' || !backend.hostname.includes('.')) {
  throw new Error('BACKEND_URL is missing. Put the address Render gave you in frontend/.env, for example BACKEND_URL=https://cardcapture-api.onrender.com');
}

const csp = "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export const config = {
  framework: 'vite',
  rewrites: [
    { source: '/api/:path*', destination: `${backend.origin}/api/:path*` },
    // Page addresses such as /contacts/CC-123 open the app. Missing files stay a 404.
    { source: '/((?!api/|.*\\.).*)', destination: '/index.html' },
  ],
  headers: [
    {
      source: '/((?!api/).*)',
      headers: [
        { key: 'content-security-policy', value: csp },
        { key: 'permissions-policy', value: 'camera=(self), microphone=(), geolocation=()' },
        { key: 'x-content-type-options', value: 'nosniff' },
        { key: 'referrer-policy', value: 'no-referrer' },
      ],
    },
    { source: '/assets/(.*)', headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }] },
  ],
};
