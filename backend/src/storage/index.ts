import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { Photos } from '../db/models.js';
import { sign, verify } from '../lib/crypto.js';

/** Where card images live: files on this computer, or MongoDB for hosts that do not keep files, such as Render's free plan. */
export interface ImageStorage {
  put(key: string, data: Buffer): Promise<void>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  /** Delete everything stored for one scan. */
  removeScan(scanId: string): Promise<void>;
}

const SCAN_ID = /^SC-[0-9A-Z]{8}$/;
const KEY = /^scans\/SC-[0-9A-Z]{8}\/[a-z0-9-]+\.(jpg|png|webp)$/;
export const isImageKey = (key: string) => KEY.test(key);

class FolderStorage implements ImageStorage {
  constructor(private readonly root: string) {}

  private resolve(key: string) {
    if (!isImageKey(key)) throw new Error('Invalid image key');
    return path.join(this.root, ...key.split('/'));
  }
  async put(key: string, data: Buffer) {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.part`, data);
    await rename(`${file}.part`, file); // a crash never leaves a half-written image under its real name
  }
  read(key: string) { return readFile(this.resolve(key)); }
  async remove(key: string) { await rm(this.resolve(key), { force: true }); }
  async removeScan(scanId: string) {
    if (!SCAN_ID.test(scanId)) throw new Error('Invalid scan ID');
    // Retries because Windows briefly locks a file that is being viewed.
    await rm(path.join(this.root, 'scans', scanId), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

class DatabaseStorage implements ImageStorage {
  async put(key: string, data: Buffer) {
    if (!isImageKey(key)) throw new Error('Invalid image key');
    await Photos.create({ _id: key, data });
  }
  async read(key: string) {
    const photo = await Photos.findById(key);
    if (!photo) throw new Error('The photo is not stored');
    return photo.data;
  }
  async remove(key: string) { await Photos.deleteOne({ _id: key }); }
  async removeScan(scanId: string) {
    if (!SCAN_ID.test(scanId)) throw new Error('Invalid scan ID');
    await Photos.deleteMany({ _id: { $regex: `^scans/${scanId}/` } });
  }
}

export const storage: ImageStorage = config.PHOTO_STORAGE === 'database' ? new DatabaseStorage() : new FolderStorage(config.STORAGE_DIR);

const HOUR = 3_600_000;
/** Link that stops working after one to two hours. The expiry is rounded so the browser can cache the image. */
export function signedUrl(key: string): string {
  if (!key) return '';
  const exp = (Math.floor(Date.now() / HOUR) + 2) * HOUR;
  return `/api/v1/cardcapture/images/${key}?exp=${exp}&sig=${sign(`image:${key}:${exp}`)}`;
}
export const signatureIsValid = (key: string, exp: string, sig: string) => Number(exp) > Date.now() && verify(`image:${key}:${exp}`, sig);
