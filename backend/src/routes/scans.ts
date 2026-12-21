import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { CONTACT_FIELDS } from '../db/models.js';
import { AppError, invalid } from '../lib/errors.js';
import { deleteScan } from '../services/deletion.js';
import * as scans from '../services/scans.js';
import { contactDraft, parse } from '../services/validation.js';
import { isImageKey, signatureIsValid, storage } from '../storage/index.js';
import { heavy, paging, param } from './http.js';

export const scanRoutes = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.MAX_IMAGE_MB * 1024 * 1024, files: 1, fields: 5 } });
const side = z.enum(['front', 'back']);

scanRoutes.get('/images/*key', async (req, res) => {
  const key = ([] as string[]).concat(req.params.key as unknown as string[]).join('/');
  if (!isImageKey(key) || !signatureIsValid(key, String(req.query.exp), String(req.query.sig))) {
    throw new AppError(403, 'link_expired', 'This image link has expired. Reload the page.');
  }
  const data = await storage.read(key).catch(() => null);
  if (!data) throw new AppError(404, 'not_found', 'This photo is no longer stored.');
  res.set({ 'cache-control': 'private, max-age=3600', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': 'inline' });
  res.type(key.split('.').pop()!).send(data);
});

scanRoutes.post('/scans', async (req, res) => {
  const body = parse(z.object({ clientScanId: z.uuid(), cardType: z.enum(['single', 'double']) }), req.body);
  res.status(201).json(await scans.presentScan(await scans.createScan(req.user, body.clientScanId, body.cardType)));
});

scanRoutes.get('/scans', async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.string().max(200).optional(), userId: z.string().max(24).optional() }), req.query);
  res.json(await scans.listScans(req.user, q));
});

scanRoutes.get('/scans/:id', async (req, res) => {
  res.json(await scans.presentScan(await scans.loadScan(param(req, 'id'), req.user)));
});

scanRoutes.delete('/scans/:id', async (req, res) => {
  await deleteScan(await scans.loadScan(param(req, 'id'), req.user), req.user);
  res.status(204).end();
});

scanRoutes.post('/scans/:id/images', heavy, async (req, _res, next) => {
  await scans.loadScan(param(req, 'id'), req.user); // check access before accepting the file
  next();
}, upload.single('image'), async (req, res) => {
  const body = parse(z.object({ side, source: z.enum(['camera', 'upload']).default('upload') }), req.body);
  if (!req.file) throw invalid('No photo was received.');
  const scan = await scans.loadScan(param(req, 'id'), req.user);
  res.status(201).json(await scans.presentScan(await scans.addImage(scan, body.side, req.file.buffer, body.source)));
});

scanRoutes.delete('/scans/:id/images/:side', async (req, res) => {
  const scan = await scans.loadScan(param(req, 'id'), req.user);
  res.json(await scans.presentScan(await scans.removeImage(scan, parse(side, req.params.side))));
});

scanRoutes.post('/scans/:id/extract', heavy, async (req, res) => {
  res.status(202).json(await scans.presentScan(await scans.startExtraction(await scans.loadScan(param(req, 'id'), req.user))));
});

const reviewBody = z.object({ fields: contactDraft, resolvedConflicts: z.array(z.string().max(40)).max(20).default([]), approve: z.boolean().default(false) });
scanRoutes.put('/scans/:id/review', async (req, res) => {
  const body = parse(reviewBody, req.body);
  const scan = await scans.loadScan(param(req, 'id'), req.user);
  res.json(await scans.presentScan(body.approve
    ? await scans.approve(scan, body.fields, body.resolvedConflicts, req.user)
    : await scans.saveReview(scan, body.fields, body.resolvedConflicts)));
});

scanRoutes.get('/scans/:id/duplicates', async (req, res) => {
  const scan = await scans.loadScan(param(req, 'id'), req.user);
  res.json({ scanned: scan.review?.fields ?? null, matches: await scans.duplicatesFor(scan) });
});

const decisionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create') }),
  z.object({ action: z.literal('cancel') }),
  z.object({
    action: z.literal('update'), contactId: z.string().max(20), contactRev: z.number().int(),
    choices: z.partialRecord(z.enum(CONTACT_FIELDS), z.enum(['old', 'new', 'both'])),
  }),
]);
scanRoutes.post('/scans/:id/duplicate-decision', async (req, res) => {
  const answer = parse(decisionBody, req.body);
  const scan = await scans.loadScan(param(req, 'id'), req.user);
  res.json(await scans.presentScan(await scans.decide(scan, req.user, answer)));
});
