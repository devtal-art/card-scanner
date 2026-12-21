import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { Sessions, Users, type Role, type User } from '../db/models.js';
import { checkPassword, hashPassword, randomToken, sha256 } from '../lib/crypto.js';
import { AppError, forbidden } from '../lib/errors.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user: User } }
}

const COOKIE = 'cardcapture_session';
const lifetime = config.SESSION_HOURS * 3_600_000;
const cookie: CookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.COOKIE_SECURE, path: '/' };

export async function openSession(res: Response, user: User) {
  const token = randomToken();
  // Only a hash is stored, so a copy of the database cannot be used to sign in.
  await Sessions.create({ _id: sha256(token), userId: String(user._id), expiresAt: new Date(Date.now() + lifetime) });
  await Users.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } }, { timestamps: false });
  res.cookie(COOKIE, token, { ...cookie, maxAge: lifetime });
}

const readCookie = (req: Request) => /(?:^|;\s*)cardcapture_session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];

export async function closeSession(req: Request, res: Response) {
  const token = readCookie(req);
  if (token) await Sessions.deleteOne({ _id: sha256(token) });
  res.clearCookie(COOKIE, cookie);
}

export const endSessions = (userId: string) => Sessions.deleteMany({ userId });

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = readCookie(req);
  const session = token ? await Sessions.findOne({ _id: sha256(token), expiresAt: { $gt: new Date() } }).lean() : null;
  const user = session && (await Users.findOne({ _id: session.userId, active: true }).lean<User>());
  if (!token || !user) throw new AppError(401, 'signed_out', 'Please sign in.');
  if (session.expiresAt.getTime() - Date.now() < lifetime / 2) {
    await Sessions.updateOne({ _id: session._id }, { $set: { expiresAt: new Date(Date.now() + lifetime) } });
    res.cookie(COOKIE, token, { ...cookie, maxAge: lifetime });
  }
  req.user = user;
  next();
}

export const requireRole = (role: Role) => (req: Request, _res: Response, next: NextFunction) => next(req.user.role === role ? undefined : forbidden());

/** Other sites cannot add this header without permission, which blocks cross-site form posts. */
export const requireAppHeader = (req: Request, _res: Response, next: NextFunction) =>
  next(['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.get('x-cardcapture') === '1' ? undefined : forbidden('This request did not come from CardCapture.'));

const placeholder = hashPassword(randomToken());

export async function signIn(email: string, password: string): Promise<User> {
  const user = await Users.findOne({ email: email.trim().toLowerCase(), active: true }).select('+passwordHash').lean<User>();
  // Always do the slow comparison, so response time does not reveal which emails exist.
  const ok = await checkPassword(password, user?.passwordHash ?? (await placeholder));
  if (!user || !ok) throw new AppError(401, 'bad_login', 'The email or password is not right.');
  return user;
}

/** Lets a new installation be opened without running a command. Does nothing once there is an admin, so it can never reset a password. */
export async function createFirstAdmin(email = config.ADMIN_EMAIL, password = config.ADMIN_PASSWORD): Promise<'exists' | 'created' | 'missing'> {
  if (await Users.exists({ role: 'admin', active: true })) return 'exists';
  if (!email.includes('@') || !password || (await Users.exists({ email }))) return 'missing';
  await Users.create({ email, name: 'Admin', role: 'admin', passwordHash: await hashPassword(password) });
  return 'created';
}
