import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Random readable ID such as CC-7K3QZ9TM. Random rather than sequential, so that a reset
 *  database can never reuse an ID that is already in an exported file. */
export const newId = (prefix: 'CC' | 'SC') => `${prefix}-${[...randomBytes(8)].map((b) => ALPHABET[b % 32]).join('')}`;

export const randomToken = () => randomBytes(32).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export const sign = (value: string, secret = config.APP_SECRET) => createHmac('sha256', secret).update(value).digest('base64url');
export function verify(value: string, signature: string, secret = config.APP_SECRET): boolean {
  const a = Buffer.from(sign(value, secret));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split(':');
  const expected = Buffer.from(hash, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
