import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The backend folder. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (process.env.NODE_ENV !== 'test' && existsSync(envFile)) process.loadEnvFile(envFile);

const flag = z.string().default('false').transform((v) => /^(1|true|yes|on)$/i.test(v));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().default(4000),
  // Local testing only: a second, https address, so phones on the same Wi-Fi may use the live camera. Hosts provide https themselves.
  HTTPS_PORT: z.coerce.number().int().optional(),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/cardcapture'),
  APP_SECRET: z.string().min(32, 'APP_SECRET must be at least 32 characters. Run "npm run setup" to create one.'),
  ADMIN_EMAIL: z.string().trim().toLowerCase().default(''),
  ADMIN_PASSWORD: z.string().refine((v) => !v || v.length >= 10, 'ADMIN_PASSWORD must be at least 10 characters').default(''),
  SESSION_HOURS: z.coerce.number().positive().default(12),
  COOKIE_SECURE: flag,
  TRUST_PROXY: z.coerce.number().int().default(0),
  OCR_URL: z.string().default('http://127.0.0.1:8001'),
  OCR_SERVICE_TOKEN: z.string().trim().default(''),
  OCR_TIMEOUT_SECONDS: z.coerce.number().default(300),
  DEFAULT_PHONE_REGION: z.string().regex(/^[A-Z]{2}(,[A-Z]{2})*$/, 'Use two-letter countries separated by commas, such as GB,IN').default('GB,IN'),
  PHOTO_STORAGE: z.enum(['folder', 'database']).default('folder'),
  STORAGE_DIR: z.string().default('storage'),
  MAX_IMAGE_MB: z.coerce.number().positive().default(8),
});

// Empty lines in .env mean "use the default".
const parsed = schema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== '')));
if (!parsed.success) {
  console.error('Configuration problem:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
export const config = { ...parsed.data, STORAGE_DIR: path.resolve(ROOT, parsed.data.STORAGE_DIR) };
