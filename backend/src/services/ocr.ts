import { config } from '../config.js';
import type { Extraction, Quality } from '../db/models.js';
import { PermanentError } from '../queue/index.js';

export interface OcrSide {
  quality: Quality; steps: string[]; width: number; height: number; ocrSeconds: number; processedImage: string;
  lines: { text: string; box: number[][]; score: number }[];
}
export type SideFields = Record<string, unknown>;
export interface SideResult { engine: string; seconds: number; side: OcrSide; fields: SideFields }

async function post(path: string, body: FormData | object, seconds: number): Promise<unknown> {
  let response: Response;
  const form = body instanceof FormData;
  try {
    response = await fetch(config.OCR_URL + path, {
      method: 'POST', body: form ? body : JSON.stringify(body), signal: AbortSignal.timeout(seconds * 1000),
      headers: { ...(config.OCR_SERVICE_TOKEN && { 'x-ocr-token': config.OCR_SERVICE_TOKEN }), ...(!form && { 'content-type': 'application/json' }) },
    });
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') throw new Error('Reading the card took too long. Try again.');
    throw new Error('The text reading service is not running.');
  }
  if (response.status === 422 || response.status === 413) {
    const detail = ((await response.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
    throw new PermanentError(typeof detail === 'string' ? detail : 'The image could not be read.');
  }
  if (!response.ok) throw new Error('The text reading service reported a problem.');
  return response.json();
}

const blob = (data: Buffer) => new Blob([new Uint8Array(data)]);

/** Read one side of a card. */
export async function read(image: Buffer, side: 'front' | 'back'): Promise<SideResult> {
  const form = new FormData();
  form.set('image', blob(image), side);
  form.set('region', config.DEFAULT_PHONE_REGION);
  return (await post('/v1/read', form, config.OCR_TIMEOUT_SECONDS)) as SideResult;
}

/** One record from the fields found on each side, with any disagreements for the user to settle. */
export const merge = async (front: SideFields, back: SideFields | null) => (await post('/v1/merge', { front, back }, 30)) as Extraction;

export async function health(): Promise<{ ok: boolean; engine?: string }> {
  try {
    const response = await fetch(`${config.OCR_URL}/health`, { signal: AbortSignal.timeout(2500) });
    const body = (await response.json()) as { engine: string };
    return { ok: response.ok, engine: body.engine };
  } catch {
    return { ok: false };
  }
}
