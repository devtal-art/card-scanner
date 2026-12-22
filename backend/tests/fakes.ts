import sharp from 'sharp';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const body = (req: http.IncomingMessage) => new Promise<Buffer>((resolve) => {
  const parts: Buffer[] = [];
  req.on('data', (d) => parts.push(d)).on('end', () => resolve(Buffer.concat(parts)));
});
const listen = (server: http.Server, port = 0) => new Promise<number>((resolve) => server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
type Field = string | null;
const found = (value: Field) => value && { value, ocrConfidence: 0.98, certainty: 'strong', basis: 'test' };

/** A small real JPEG. */
const CARD = (await sharp({ create: { width: 200, height: 120, channels: 3, background: '#fff' } }).jpeg().toBuffer()).toString('base64');

/** Stands in for the Python OCR service, returning whatever card the test sets. */
export class FakeOcr {
  card: Record<string, unknown> = {};
  conflicts: { field: string; front: string; back: string }[] = [];
  status = 200;
  sides: string[] = [];
  delay = 0;
  busy = false;
  private server = http.createServer(async (req, res) => {
    const text = (await body(req)).toString('latin1');
    const quality = { width: 1000, height: 600, sharpness: 2, brightness: 200, contrast: 200, cardOutlineFound: true, warnings: [] };
    if (req.url === '/v1/merge') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ fields: this.card, conflicts: this.conflicts }));
      return;
    }
    const name = text.includes('filename="back"') ? 'back' : 'front';
    this.busy = true;
    await new Promise((r) => setTimeout(r, this.delay));
    this.busy = false;
    res.writeHead(this.status, { 'content-type': 'application/json' });
    if (this.status !== 200) { res.end(JSON.stringify({ detail: 'The image could not be read.' })); return; }
    this.sides.push(name);
    const side = { quality, steps: [], width: 1000, height: 600, lines: [{ text: 'x', box: [], score: 0.98 }], ocrSeconds: 0.1, processedImage: CARD };
    res.end(JSON.stringify({ engine: 'fake', seconds: 0.1, side, fields: this.card }));
  });
  async start() { await listen(this.server, 18001); }
  stop() { this.server.close(); }
  set(name: Field, company: Field = null) { this.card = { fullName: found(name), company: found(company), phones: [], emails: [], otherLinks: [], additionalInfo: '' }; this.conflicts = []; this.status = 200; this.sides = []; }
}
