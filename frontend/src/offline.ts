/**
 * Captured cards waiting to upload. Every capture is written here first and removed once the server
 * has it, so closing the app or losing signal half-way never loses a photo. Only photos are kept:
 * no contact details are stored in the browser.
 */
import { openDB, type DBSchema } from 'idb';
import { useEffect, useState } from 'react';
import { api, ApiError, post } from './api';
import type { CardType, Scan, Side } from './types';

export interface Photo { blob: Blob; source: 'camera' | 'upload' }
export interface Capture {
  id: string; userId: string; cardType: CardType; photos: Partial<Record<Side, Photo>>; createdAt: number;
  /** Set when the server refused it. It then waits for the user instead of retrying forever. */
  problem: string;
  /** Sides the server already has, sent while the person was still taking photos. */
  uploaded?: Side[];
}
interface Schema extends DBSchema { captures: { key: string; value: Capture; indexes: { user: string } } }

const db = openDB<Schema>('cardcapture', 1, {
  upgrade(database) { database.createObjectStore('captures', { keyPath: 'id' }).createIndex('user', 'userId'); },
});
const changed = new EventTarget();
const announce = () => changed.dispatchEvent(new Event('change'));

export const listCaptures = async (userId: string) => (await (await db).getAllFromIndex('captures', 'user', userId)).sort((a, b) => a.createdAt - b.createdAt);
export async function saveCapture(capture: Capture) {
  await (await db).put('captures', capture);
  announce();
  void navigator.storage?.persist?.(); // ask the browser not to clear waiting photos
}
/** Sends one photo for a capture. Creates the scan on the first photo, so the server can start reading the card. */
export async function sendPhoto(captureId: string, side: Side, photo: Photo | undefined): Promise<Scan> {
  const scan = await post<Scan>('/scans', { clientScanId: captureId, cardType: 'single' });
  if (!photo) return api<Scan>(`/scans/${scan.id}/images/${side}`, 'DELETE');
  const form = new FormData();
  form.set('side', side);
  form.set('source', photo.source);
  form.set('image', photo.blob, `${side}.jpg`);
  return api<Scan>(`/scans/${scan.id}/images`, 'POST', form, 120_000);
}

export async function removeCapture(id: string) {
  await (await db).delete('captures', id);
  announce();
}

/** Safe to repeat: the server recognises the capture's ID and never makes a second scan from it. */
async function send(capture: Capture): Promise<string> {
  const scan = await post<Scan>('/scans', { clientScanId: capture.id, cardType: 'single' });
  if (scan.status === 'draft') {
    for (const side of ['front', 'back'] as const) {
      const photo = side === 'back' && capture.cardType === 'single' ? undefined : capture.photos[side];
      if (photo ? !capture.uploaded?.includes(side) : scan.images[side]) await sendPhoto(capture.id, side, photo);
    }
    await post(`/scans/${scan.id}/extract`);
  }
  await removeCapture(capture.id);
  return scan.id;
}

const temporary = (error: unknown) => !(error instanceof ApiError) || error.offline || error.status >= 500 || error.status === 401 || error.status === 429;

/** One upload at a time, across tabs too where the browser supports it. */
const exclusively = <T,>(work: () => Promise<T>): Promise<T> => (navigator.locks ? navigator.locks.request('cardcapture-upload', work) as Promise<T> : work());

export function uploadCapture(id: string): Promise<string> {
  return exclusively(async () => {
    const capture = await (await db).get('captures', id);
    if (!capture) throw new Error('This capture has already been uploaded.');
    try {
      return await send(capture);
    } catch (error) {
      if (!temporary(error)) await saveCapture({ ...capture, problem: (error as Error).message });
      throw error;
    }
  });
}

/** Upload everything that is waiting. Returns the scans that were created. */
export async function uploadWaiting(userId: string): Promise<string[]> {
  const done: string[] = [];
  for (const capture of await listCaptures(userId)) {
    if (capture.problem) continue;
    try {
      done.push(await uploadCapture(capture.id));
    } catch (error) {
      if (temporary(error)) break; // still no connection: leave the rest for next time
    }
  }
  return done;
}

export function useCaptures(userId: string | undefined): Capture[] {
  const [captures, setCaptures] = useState<Capture[]>([]);
  useEffect(() => {
    if (!userId) return;
    const load = () => void listCaptures(userId).then(setCaptures);
    load();
    changed.addEventListener('change', load);
    return () => changed.removeEventListener('change', load);
  }, [userId]);
  return captures;
}
