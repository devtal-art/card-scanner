import { pino } from 'pino';

/** Never pass contact details, card text or credentials to the logger. */
export const logger = pino({ level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info') });
