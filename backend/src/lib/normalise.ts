import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { config } from '../config.js';

/** Letters and digits only, lower-case, without accents. Used for comparing names and companies. */
export const key = (value: string) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const LEGAL = /\b(ltd|limited|llc|llp|inc|incorporated|corp|corporation|plc|gmbh|uab|sia|bv|nv|srl|spa|sarl|pty|pvt|pte|co)\b\.?/giu;
export const companyKey = (value: string) => key(value.replace(LEGAL, ' ')) || key(value);

export const tokens = (value: string) => [
  ...new Set(value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1)),
];

/** The number with its country code. Without one, the first usual country it fits is used, by the same rules as the OCR service. */
export function phoneKey(value: string, regions = config.DEFAULT_PHONE_REGION): string {
  const parsed = regions.split(',').map((region) => ({ region, number: parsePhoneNumberFromString(value, region as CountryCode) }));
  // UK numbers are written with a leading 0, and 09 is only used for premium lines. Indian mobiles often look like either.
  const written = (region: string) => region !== 'GB' || /^[\s(]*(\+|0(?!\s*9))/.test(value);
  const ukMobile = (region: string) => region === 'GB' && /^07\d{9}$/.test(value.replace(/\D/g, ''));
  const best = parsed.find(({ region, number }) => (number?.isValid() && written(region)) || (number && ukMobile(region))) ?? parsed.find(({ number }) => number?.isPossible());
  return best?.number?.number ?? value.replace(/\D/g, '');
}

/** Sørensen-Dice similarity of two already-normalised strings, 0 to 1. */
export function similarity(a: string, b: string): number {
  if (a === b) return a ? 1 : 0;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) pairs.set(a.slice(i, i + 2), (pairs.get(a.slice(i, i + 2)) ?? 0) + 1);
  let shared = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const left = pairs.get(b.slice(i, i + 2)) ?? 0;
    if (left > 0) {
      shared++;
      pairs.set(b.slice(i, i + 2), left - 1);
    }
  }
  return (2 * shared) / (a.length + b.length - 2);
}

export const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
