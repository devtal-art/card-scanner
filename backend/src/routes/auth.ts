import { Router } from 'express';
import { z } from 'zod';
import { closeSession, endSessions, openSession, signIn } from '../auth/service.js';
import { Users } from '../db/models.js';
import { checkPassword, hashPassword } from '../lib/crypto.js';
import { invalid } from '../lib/errors.js';
import { record } from '../services/activity.js';
import { parse } from '../services/validation.js';
import { limit, me } from './http.js';

export const password = z.string().min(10, 'Use at least 10 characters').max(200);
export const presentUser = (u: { _id: unknown; email: string; name: string; role: string }) => ({ id: String(u._id), email: u.email, name: u.name, role: u.role });

/** Reachable without signing in. */
export const publicRoutes = Router();

publicRoutes.get('/health', (_req, res) => { res.json({ ok: true }); });

publicRoutes.post('/auth/login', limit(10, 15 * 60_000, { skipSuccessfulRequests: true }), async (req, res) => {
  const body = parse(z.object({ email: z.string().max(254), password: z.string().max(200) }), req.body);
  const user = await signIn(body.email, body.password);
  await openSession(res, user);
  await record(String(user._id), 'auth.login', 'user', String(user._id));
  res.json(presentUser(user));
});

publicRoutes.post('/auth/logout', async (req, res) => {
  await closeSession(req, res);
  res.status(204).end();
});

export const accountRoutes = Router();

accountRoutes.get('/auth/me', (req, res) => { res.json(presentUser(req.user)); });

accountRoutes.post('/auth/password', limit(10, 15 * 60_000), async (req, res) => {
  const body = parse(z.object({ current: z.string().max(200), next: password }), req.body);
  const user = await Users.findById(req.user._id).select('+passwordHash').lean();
  if (!user || !(await checkPassword(body.current, user.passwordHash))) throw invalid('Your current password is not right.', { current: 'Check this password' });
  await Users.updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(body.next) } });
  await endSessions(me(req));
  await openSession(res, req.user);
  await record(me(req), 'auth.password_changed', 'user', me(req));
  res.status(204).end();
});
