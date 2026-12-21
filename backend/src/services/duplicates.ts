import { Contacts, type Contact, type ContactFields, type DuplicateMatch } from '../db/models.js';
import { companyKey, key, phoneKey, similarity, tokens } from '../lib/normalise.js';

export const contactKeys = (fields: ContactFields): Contact['keys'] => ({
  name: key(fields.fullName),
  company: companyKey(fields.company),
  phones: [...new Set(fields.phones.map((p) => phoneKey(p.number)).filter((p) => p.length >= 5))],
  tokens: [...new Set([...tokens(fields.fullName), ...tokens(fields.company)])],
});

type Candidate = Pick<Contact, '_id' | 'emails' | 'keys' | 'website'>;
const host = (url: string) => url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

/** Why a stored contact may be the same person, strongest reason first. Null when it does not look like one. */
export function compare(fields: ContactFields, keys: Contact['keys'], other: Candidate): Omit<DuplicateMatch, 'contactId'> | null {
  if (fields.emails.some((e) => other.emails.includes(e))) return { priority: 1, reason: 'Same email address' };
  if (keys.phones.some((p) => other.keys.phones.includes(p))) return { priority: 2, reason: 'Same phone number' };
  if (!keys.name || !other.keys.name) {
    // Company-only cards have no person to compare.
    return !keys.name && !other.keys.name && keys.company && keys.company === other.keys.company ? { priority: 5, reason: 'Same company, no name on either' } : null;
  }
  const name = similarity(keys.name, other.keys.name);
  const company = similarity(keys.company, other.keys.company);
  if (name === 1 && company === 1) return { priority: 3, reason: 'Same name and company' };
  if (name >= 0.7 && company >= 0.6) return { priority: 4, reason: 'Similar name and company' };
  if (name >= 0.85 && fields.website && host(fields.website) === host(other.website)) return { priority: 5, reason: 'Similar name and same website' };
  if (name === 1 && (!keys.company || !other.keys.company)) return { priority: 5, reason: 'Same name, company missing on one of them' };
  return null;
}

/** Possible matches among active contacts. This only reports; nothing is ever merged without a decision. */
export async function findDuplicates(fields: ContactFields, excludeId?: string): Promise<DuplicateMatch[]> {
  const keys = contactKeys(fields);
  const base = { isDeleted: false, ...(excludeId && { _id: { $ne: excludeId } }) };
  const projection = { emails: 1, keys: 1, website: 1 };
  const or = [
    ...(fields.emails.length ? [{ emails: { $in: fields.emails } }] : []),
    ...(keys.phones.length ? [{ 'keys.phones': { $in: keys.phones } }] : []),
    ...(keys.name ? [{ 'keys.name': keys.name }] : []),
  ];
  const [exact, similar] = await Promise.all([
    or.length ? Contacts.find({ ...base, $or: or }, projection).limit(50).lean() : [],
    keys.tokens.length ? Contacts.find({ ...base, 'keys.tokens': { $in: keys.tokens } }, projection).limit(1000).lean() : [],
  ]);
  const seen = new Map<string, DuplicateMatch>();
  for (const candidate of [...exact, ...similar] as Candidate[]) {
    if (seen.has(candidate._id)) continue;
    const match = compare(fields, keys, candidate);
    if (match) seen.set(candidate._id, { contactId: candidate._id, ...match });
  }
  return [...seen.values()].sort((a, b) => a.priority - b.priority).slice(0, 10);
}
