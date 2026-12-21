export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields: Record<string, string> = {}, readonly details: Record<string, unknown> = {}) {
    super(message);
  }
  /** The server could not be reached at all, as opposed to answering with an error. */
  get offline() { return this.code === 'offline'; }
}

export const BASE = '/api/v1/cardcapture';

/** Lists already shown, kept in memory only, so that coming back to a page is instant while it refreshes. Any change empties it. */
const seen = new Map<string, unknown>();
let changes = 0;
export const lastSeen = <T,>(key: string) => seen.get(key) as T | undefined;
export const forgetSeen = () => { changes++; seen.clear(); };
/** Runs a load and remembers its answer, unless something was changed in the meantime. */
export async function remember<T>(key: string, load: () => Promise<T>): Promise<T> {
  const before = changes;
  const data = await load();
  if (before === changes) seen.set(key, data);
  return data;
}

let onSignedOut = () => {};
export const whenSignedOut = (callback: () => void) => { onSignedOut = callback; };

export async function api<T>(path: string, method = 'GET', body?: unknown, timeout = 90_000): Promise<T> { // a sleeping server needs up to a minute to start
  const form = body instanceof FormData;
  let response: Response;
  if (method !== 'GET') forgetSeen();
  try {
    response = await fetch(BASE + path, {
      method, body: body === undefined ? undefined : form ? body : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
      headers: { 'x-cardcapture': '1', ...(body !== undefined && !form && { 'content-type': 'application/json' }) },
    });
  } catch {
    throw new ApiError(0, 'offline', 'CardCapture could not be reached. Check your connection.');
  } finally {
    if (method !== 'GET') forgetSeen(); // also drops lists that were loading while the change was made
  }
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (response.ok) return data as T;
  // A gateway in front of a stopped server answers with its own page, not our JSON.
  if (!data?.error) throw new ApiError(response.status, response.status >= 500 ? 'offline' : 'error', 'CardCapture is not responding. Try again shortly.');
  const { code, message, fields, ...details } = data.error;
  if (response.status === 401 && code === 'signed_out') onSignedOut();
  throw new ApiError(response.status, code, message, fields, details);
}
export const get = <T,>(path: string) => api<T>(path);
export const post = <T,>(path: string, body: unknown = {}) => api<T>(path, 'POST', body);
export const put = <T,>(path: string, body: unknown) => api<T>(path, 'PUT', body);
export const query = (values: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(values).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');
