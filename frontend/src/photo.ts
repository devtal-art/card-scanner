/** Photo handling in the browser. The quality check runs on the device, so it also works offline. */
/** Longest side of an uploaded photo. Text reading uses 1600, and small files suit free hosting. */
const LONGEST = 2400;
const WORK = 1000;

const canvasOf = (image: ImageBitmap | HTMLCanvasElement, longest: number) => {
  const scale = Math.min(1, longest / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff'; // behind transparent images
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
};
const toJpeg = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The photo could not be saved.'))), 'image/jpeg', 0.85));

/** A frame from the live camera, at most as large as other photos. */
export const frameToJpeg = (frame: HTMLCanvasElement) => toJpeg(canvasOf(frame, LONGEST));

/** Every chosen file becomes a JPEG of a sensible size, if the browser can open it. */
export async function prepareFile(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error('This file could not be opened as a photo. Use a JPEG, PNG or WebP image.');
  return toJpeg(canvasOf(image, LONGEST));
}

/** Plain-language advice about a photo. Empty when it looks fine. The server checks again, including cropping. */
export async function checkPhoto(blob: Blob): Promise<string[]> {
  const image = await createImageBitmap(blob);
  const canvas = canvasOf(image, WORK);
  const { width: w, height: h } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, w, h);
  const gray = new Uint8Array(w * h);
  const levels = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) {
    const v = (data[i * 4]! * 77 + data[i * 4 + 1]! * 150 + data[i * 4 + 2]! * 29) >> 8;
    gray[i] = v;
    levels[v]!++;
  }
  const percentile = (bins: Uint32Array, count: number, p: number) => {
    let seen = 0;
    for (let v = 0; v < bins.length; v++) if ((seen += bins[v]!) >= count * p) return v;
    return bins.length - 1;
  };
  const high = percentile(levels, gray.length, 0.99);
  const spread = high - percentile(levels, gray.length, 0.01);

  // Edge strength relative to contrast, so a pale or dim card is not called blurry.
  const edges = new Uint32Array(2048);
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const [a, b, c, d, e, f, g, k] = [gray[i - w - 1]!, gray[i - w]!, gray[i - w + 1]!, gray[i - 1]!, gray[i + 1]!, gray[i + w - 1]!, gray[i + w]!, gray[i + w + 1]!];
      edges[Math.min(2047, Math.round(Math.hypot(c + 2 * e + k - a - 2 * d - f, f + 2 * g + k - a - 2 * b - c)))]!++;
      count++;
    }
  }
  const sharpness = percentile(edges, count, 0.995) / Math.max(spread, 12);

  const advice: string[] = [];
  if (spread < 25) advice.push('No card is visible. Check the camera is pointing at the card.');
  else if (sharpness < 1.2) advice.push('The photo looks blurry. Hold still and let the camera focus.');
  if (high < 90) advice.push('The photo is dark. Move to better light.');
  if (Math.max(image.width, image.height) < 700 || Math.min(image.width, image.height) < 350) advice.push('The image is small, so fine print may be missed.');
  return advice;
}
