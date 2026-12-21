/**
 * Vercel settings. Vercel runs this file on every build; nothing else uses it.
 * BACKEND_URL is set in the Vercel project, for example https://cardcapture-api.onrender.com
 * API calls go through Vercel to the backend, so the browser sees one address and the sign-in cookie stays first-party.
 */
let backend;
try {
  backend = new URL(process.env.BACKEND_URL ?? '');
} catch { /* reported below */ }
if (backend?.protocol !== 'https:') throw new Error('Set BACKEND_URL in the Vercel project to the https:// address of the Render backend.');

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
