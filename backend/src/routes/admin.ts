import { Router } from 'express';
import { z } from 'zod';
import { endSessions, openSession } from '../auth/service.js';
import { config } from '../config.js';
import { Activities, Users, type Activity, type User } from '../db/models.js';
import { hashPassword } from '../lib/crypto.js';
import { conflict, invalid, isDuplicateKey, notFound } from '../lib/errors.js';
import { forgetNames, presentActivity, record } from '../services/activity.js';
import { health } from '../services/ocr.js';
import { getSettings, saveSettings } from '../services/settings.js';
import { parse } from '../services/validation.js';
import { password, presentUser } from './auth.js';
import { admin, me, paging, param } from './http.js';

export const adminRoutes = Router();

// ---------------------------------------------------------------- settings
/** Only the categories, for the forms and filters that need nothing else. */
adminRoutes.get('/categories', async (_req, res) => { res.json((await getSettings()).categories); });

adminRoutes.get('/settings', async (req, res) => {
  if (req.user.role !== 'admin') {
    res.json(await getSettings());
    return;
  }
  const [settings, ocr] = await Promise.all([getSettings(), health()]);
  res.json({ ...settings, ocr, phoneRegion: config.DEFAULT_PHONE_REGION });
});

const settingsBody = z.object({
  categories: z.array(z.string().trim().min(1).max(60)).min(1, 'Keep at least one category').max(40).transform((v) => [...new Set(v)]).optional(),
});
adminRoutes.put('/settings', admin, async (req, res) => {
  const set = parse(settingsBody, req.body);
  const saved = await saveSettings(set);
  await record(me(req), 'settings.updated', 'settings', '', { fields: Object.keys(set) });
  res.json(saved);
});

// ---------------------------------------------------------------- users
const email = z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a full email address');
const name = z.string().trim().min(1, 'Enter a name').max(100);
const role = z.enum(['admin', 'member']);
const row = (u: User) => ({ ...presentUser(u), active: u.active, lastLoginAt: u.lastLoginAt ?? null });

adminRoutes.get('/users/names', async (_req, res) => {
  res.json((await Users.find({}, { name: 1 }).sort({ name: 1 }).lean()).map((u) => ({ id: String(u._id), name: u.name })));
});

adminRoutes.get('/users', admin, async (_req, res) => { res.json((await Users.find().sort({ name: 1 }).lean<User[]>()).map(row)); });

adminRoutes.post('/users', admin, async (req, res) => {
  const body = parse(z.object({ email, name, role, password }), req.body);
  try {
    const user = await Users.create({ email: body.email, name: body.name, role: body.role, passwordHash: await hashPassword(body.password) });
    await record(me(req), 'user.created', 'user', String(user._id), { role: body.role });
    res.status(201).json(row(user));
  } catch (error) {
    if (isDuplicateKey(error)) throw conflict('email_taken', 'Someone already uses that email address.', { fields: { email: 'Already in use' } });
    throw error;
  }
});

adminRoutes.put('/users/:id', admin, async (req, res) => {
  const body = parse(z.object({ name: name.optional(), role: role.optional(), active: z.boolean().optional(), password: password.optional() }), req.body);
  const id = param(req, 'id');
  if (!/^[a-f0-9]{24}$/.test(id)) throw notFound('That user');
  // Admins cannot lock themselves out, so there is always at least one working admin.
  if (id === me(req) && (body.active === false || body.role === 'member')) throw invalid('You cannot remove your own admin access. Ask another admin.');
  const { password: next, ...set } = body;
  const user = await Users.findByIdAndUpdate(id, { $set: { ...set, ...(next && { passwordHash: await hashPassword(next) }) } }, { returnDocument: 'after' }).lean<User>();
  if (!user) throw notFound('That user');
  forgetNames();
  if (next || body.active === false) await endSessions(id);
  if (next && id === me(req)) await openSession(res, req.user);
  await record(me(req), 'user.updated', 'user', id, { ...set, ...(next && { password: 'reset' }) });
  res.json(row(user));
});

// ---------------------------------------------------------------- activity log
adminRoutes.get('/activity', admin, async (req, res) => {
  const q = parse(z.object(paging), req.query);
  const [total, rows] = await Promise.all([
    Activities.countDocuments(),
    Activities.find().sort({ at: -1 }).skip((q.page - 1) * q.pageSize).limit(q.pageSize).lean<Activity[]>(),
  ]);
  res.json({ total, page: q.page, pageSize: q.pageSize, activity: await presentActivity(rows) });
});
