import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { connect, Users, type ContactFields, type Role } from '../src/db/models.js';
import { hashPassword } from '../src/lib/crypto.js';

export const PASSWORD = 'correct horse battery';
let server: Server;
export let base = '';

export async function startApp() {
  if (!/test/.test(config.MONGODB_URI)) throw new Error('Refusing to run tests against a database that is not a test database');
  await connect(config.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.createIndexes()));
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/cardcapture`;
}
export async function stopApp() {
  server?.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export class Client {
  cookie = '';
  async call(method: string, path: string, data?: unknown, headers: Record<string, string> = {}) {
    const form = data instanceof FormData;
    const response = await fetch(base + path, {
      method, redirect: 'manual', body: data === undefined ? undefined : form ? data : JSON.stringify(data),
      headers: { 'x-cardcapture': '1', cookie: this.cookie, ...(!form && data !== undefined && { 'content-type': 'application/json' }), ...headers },
    });
    const set = response.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('json');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (json ? JSON.parse(text) : text) as any, headers: response.headers };
  }
  get = (path: string) => this.call('GET', path);
  post = (path: string, data: unknown = {}) => this.call('POST', path, data);
  put = (path: string, data: unknown) => this.call('PUT', path, data);
}

export async function user(role: Role, email = `${role}-${randomUUID()}@example.com`, name = role === 'admin' ? 'Ada Admin' : 'Mo Member') {
  const doc = await Users.create({ email, name, role, passwordHash: await hashPassword(PASSWORD) });
  const client = new Client();
  await client.post('/auth/login', { email, password: PASSWORD });
  return Object.assign(client, { id: String(doc._id), email });
}

export const photo = (colour = '#fff', format: 'jpeg' | 'png' | 'webp' | 'gif' = 'jpeg', width = 1000, height = 600) =>
  sharp({ create: { width, height, channels: 3, background: colour } }).toFormat(format).toBuffer();

export async function send(client: Client, scanId: string, side: string, data?: Buffer) {
  const form = new FormData();
  form.set('side', side);
  form.set('image', new Blob([new Uint8Array(data ?? (await photo()))]), 'card.jpg');
  return client.post(`/scans/${scanId}/images`, form);
}

export async function until<T>(get: () => Promise<T>, ok: (value: T) => boolean, what = 'condition'): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await get();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(await get()).slice(0, 500)}`);
}

/** Take a scan as far as "review required". */
export async function scanned(client: Client, cardType: 'single' | 'double' = 'single') {
  const { body } = await client.post('/scans', { clientScanId: randomUUID(), cardType });
  await send(client, body.id, 'front');
  if (cardType === 'double') await send(client, body.id, 'back');
  await client.post(`/scans/${body.id}/extract`);
  await until(async () => (await client.get(`/scans/${body.id}`)).body, (s) => s.status !== 'processing', 'extraction');
  return body.id as string;
}

export const fields = (set: Partial<ContactFields>): Partial<ContactFields> => ({ phones: [], emails: [], ...set });
export const approve = (client: Client, scanId: string, set: Partial<ContactFields>, resolvedConflicts: string[] = []) =>
  client.put(`/scans/${scanId}/review`, { fields: fields(set), approve: true, resolvedConflicts });
