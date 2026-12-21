import { Router } from 'express';
import { z } from 'zod';
import { Activities, Contacts, Scans, type Activity } from '../db/models.js';
import { invalid } from '../lib/errors.js';
import { presentActivity } from '../services/activity.js';
import * as contacts from '../services/contacts.js';
import { deleteContacts } from '../services/deletion.js';
import { listScans } from '../services/scans.js';
import { contactDraft, parse } from '../services/validation.js';
import { admin, filled, heavy, me, paging, param } from './http.js';

export const contactRoutes = Router();

const contactQuery = z.object({
  ...paging, search: z.string().trim().max(100).optional(), userId: z.string().max(24).optional(), company: z.string().trim().max(200).optional(),
  category: z.string().max(60).optional(), cardType: z.enum(['single', 'double', 'none']).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'), from: z.coerce.date().optional(), to: z.coerce.date().optional(),
  sort: z.enum(['newest', 'oldest', 'name', 'company', 'updated']).default('newest'),
});

contactRoutes.get('/contacts', async (req, res) => { res.json(await contacts.listContacts(parse(contactQuery, filled(req.query)))); });

contactRoutes.get('/contacts/export', heavy, async (req, res) => {
  const ids = typeof req.query.ids === 'string' && req.query.ids ? req.query.ids.split(',') : null;
  if (ids && ids.length > 500) throw invalid('Select up to 500 contacts at a time.');
  const csv = await contacts.exportCsv(parse(contactQuery, filled(req.query)), ids, me(req));
  res.type('text/csv').attachment(`contacts-${new Date().toISOString().slice(0, 10)}.csv`).send(csv);
});

contactRoutes.post('/contacts', admin, async (req, res) => {
  const body = parse(z.object({ requestId: z.uuid(), fields: contactDraft, ignoreDuplicates: z.boolean().default(false) }), req.body);
  res.status(201).json(await contacts.getContact(await contacts.createManually(body.requestId, body.fields, me(req), body.ignoreDuplicates)));
});

contactRoutes.get('/contacts/:id', async (req, res) => { res.json(await contacts.getContact(param(req, 'id'))); });

contactRoutes.put('/contacts/:id', async (req, res) => {
  const body = parse(z.object({ rev: z.number().int(), fields: contactDraft, ignoreDuplicates: z.boolean().default(false) }), req.body);
  await contacts.updateContact(param(req, 'id'), body.rev, body.fields, me(req), body.ignoreDuplicates);
  res.json(await contacts.getContact(param(req, 'id')));
});

for (const [path, archived] of [['archive', true], ['restore', false]] as const) {
  contactRoutes.post(`/contacts/:id/${path}`, admin, async (req, res) => {
    await contacts.setArchived(param(req, 'id'), archived, me(req));
    res.json(await contacts.getContact(param(req, 'id')));
  });
}

/** Permanent: the contact, its scans and their photos. Archive is the undoable alternative. */
contactRoutes.post('/contacts/delete', admin, async (req, res) => {
  const { ids } = parse(z.object({ ids: z.array(z.string().max(20)).min(1).max(500) }), req.body);
  res.json({ deleted: await deleteContacts([...new Set(ids)], me(req)) });
});

contactRoutes.get('/contacts/:id/activity', async (req, res) => {
  res.json(await presentActivity(await Activities.find({ entityId: param(req, 'id'), entity: 'contact' }).sort({ at: -1 }).limit(100).lean<Activity[]>()));
});

contactRoutes.get('/dashboard/stats', async (req, res) => {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const { since } = parse(z.object({ since: z.coerce.date().default(midnight) }), req.query); // the browser sends its own midnight
  const own = req.user.role === 'admin' ? {} : { userId: me(req) };
  const [totalContacts, scannedToday, pendingReviews, recent] = await Promise.all([
    Contacts.countDocuments({ isDeleted: false }),
    Scans.countDocuments({ ...own, createdAt: { $gte: since } }),
    Scans.countDocuments({ ...own, status: { $in: ['review_required', 'duplicate_review'] } }),
    listScans(req.user, { page: 1, pageSize: 6 }),
  ]);
  res.json({ totalContacts, scannedToday, pendingReviews, recentScans: recent.scans });
});
