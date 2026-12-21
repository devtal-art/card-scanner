import type { NextFunction, Request, Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireRole } from '../auth/service.js';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

export const admin = requireRole('admin');
export const me = (req: Request) => String(req.user._id);
export const param = (req: Request, name: string) => String(req.params[name]);

const off = config.NODE_ENV === 'test' && !process.env.TEST_RATE_LIMITS;
export const limit = (max: number, windowMs: number, { skipSuccessfulRequests = false } = {}) => rateLimit({
  windowMs, limit: max, skipSuccessfulRequests, skip: () => off, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: (req) => (req.user ? me(req) : ipKeyGenerator(req.ip ?? '')),
  handler: (_req: Request, _res: Response, next: NextFunction) => next(new AppError(429, 'too_many', 'Too many requests. Wait a little and try again.')),
});
/** Uploads, text extraction and exports. */
export const heavy = limit(60, 60_000);

export const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) };
/** An unused filter arrives as an empty string: drop it. */
export const filled = (query: Request['query']) => Object.fromEntries(Object.entries(query).filter(([, v]) => v !== ''));
