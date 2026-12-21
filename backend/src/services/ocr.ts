import { config } from '../config.js';
import type { Extraction, Quality } from '../db/models.js';
import { PermanentError } from '../queue/index.js';

export interface OcrSide {
  quality: Quality; steps: string[]; width: number; height: number; ocrSeconds: number; processedImage: string;
  lines: { text: string; box: number[][]; score: number }[];
}
export interface OcrResult extends Extraction { engine: string; seconds: number; sides: { front: OcrSide; back: OcrSide | null } }

async function post(path: string, form: FormData, seconds: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(config.OCR_URL + path, {
      method: 'POST', body: form, signal: AbortSignal.timeout(seconds * 1000),
      headers: config.OCR_SERVICE_TOKEN ? { 'x-ocr-token': config.OCR_SERVICE_TOKEN } : {},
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

export async function extract(images: { front: Buffer; back?: Buffer }): Promise<OcrResult> {
  const form = new FormData();
  form.set('front', blob(images.front), 'front');
  if (images.back) form.set('back', blob(images.back), 'back');
  form.set('region', config.DEFAULT_PHONE_REGION);
  return (await post('/v1/extract', form, config.OCR_TIMEOUT_SECONDS)) as OcrResult;
}

/** Photo quality is advice only, so a missing OCR service gives null instead of an error. */
export async function quality(image: Buffer): Promise<Quality | null> {
  const form = new FormData();
  form.set('image', blob(image), 'image');
  try {
    return (await post('/v1/quality', form, 10)) as Quality;
  } catch {
    return null;
  }
}

export async function health(): Promise<{ ok: boolean; engine?: string }> {
  try {
    const response = await fetch(`${config.OCR_URL}/health`, { signal: AbortSignal.timeout(2500) });
    const body = (await response.json()) as { engine: string };
    return { ok: response.ok, engine: body.engine };
  } catch {
    return { ok: false };
  }
}
