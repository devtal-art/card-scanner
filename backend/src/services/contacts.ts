import type { QueryFilter } from 'mongoose';
import {
  CONTACT_FIELDS, Contacts, Scans, type Contact, type ContactField, type ContactFields, type DuplicateMatch, type Scan,
} from '../db/models.js';
import { newId } from '../lib/crypto.js';
import { AppError, conflict, isDuplicateKey, notFound } from '../lib/errors.js';
import { companyKey, escapeRegex, phoneKey } from '../lib/normalise.js';
import { signedUrl } from '../storage/index.js';
import { record, userNames } from './activity.js';
import { contactKeys, findDuplicates } from './duplicates.js';
import { checkContact } from './validation.js';

/** Only the editable fields, in a fixed order, so two versions can be compared. */
export const pickFields = (source: ContactFields): ContactFields =>
  Object.fromEntries(CONTACT_FIELDS.map((f) => [f, f === 'phones' ? source.phones.map(({ number, label }) => ({ number, label })) : source[f]])) as unknown as ContactFields;

export function changedFields(before: ContactFields, after: ContactFields): ContactField[] {
  const [a, b] = [pickFields(before), pickFields(after)];
  return CONTACT_FIELDS.filter((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f]));
}
export const describeChanges = (before: ContactFields, after: ContactFields) =>
  Object.fromEntries(changedFields(before, after).map((f) => [f, { from: pickFields(before)[f], to: pickFields(after)[f] }]));

/** Insert once per creationKey. A repeat returns the contact the first call made. */
export async function insertContact(creationKey: string, fields: ContactFields, userId: string, extra: Partial<Contact> = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const contact = await Contacts.create({ ...fields, ...extra, _id: newId('CC'), creationKey, keys: contactKeys(fields), createdBy: userId, updatedBy: userId });
      return { id: contact._id, created: true };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const existing = await Contacts.findOne({ creationKey }, { _id: 1 }).lean();
      if (existing) return { id: existing._id, created: false };
      // Otherwise the random ID was taken: try another.
    }
  }
  throw new Error('Could not create a contact ID');
}

export async function describeMatches(matches: DuplicateMatch[]) {
  const contacts = await Contacts.find({ _id: { $in: matches.map((m) => m.contactId) } }).lean<Contact[]>();
  const byId = new Map(contacts.map((c) => [c._id, c]));
  return matches.flatMap((m) => {
    const c = byId.get(m.contactId);
    return c ? [{ ...m, contact: { id: c._id, rev: c.rev, updatedAt: c.updatedAt, ...pickFields(c) } }] : [];
  });
}

async function rejectDuplicates(fields: ContactFields, excludeId?: string) {
  const matches = await findDuplicates(fields, excludeId);
  if (matches.length) throw conflict('duplicates', 'A contact like this already exists.', { matches: await describeMatches(matches) });
}

export async function createManually(requestId: string, fields: ContactFields, userId: string, ignoreDuplicates: boolean) {
  checkContact(fields);
  const creationKey = `manual:${userId}:${requestId}`;
  if (!ignoreDuplicates && !(await Contacts.exists({ creationKey }))) await rejectDuplicates(fields);
  const { id, created } = await insertContact(creationKey, fields, userId);
  if (created) await record(userId, 'contact.created', 'contact', id, { source: 'manual' });
  return id;
}

export async function updateContact(id: string, rev: number, fields: ContactFields, userId: string, ignoreDuplicates: boolean) {
  checkContact(fields);
  const before = await Contacts.findById(id).lean<Contact>();
  if (!before) throw notFound('That contact');
  if (before.isDeleted) throw conflict('archived', 'Restore this contact before editing it.');
  const stale = () => conflict('stale', 'Someone else changed this contact while you were editing. Reload it to see their changes.');
  if (before.rev !== rev) throw stale();
  const changed = changedFields(before, fields);
  if (!changed.length) return;
  // Only ask about duplicates when something that identifies the person has changed.
  if (!ignoreDuplicates && changed.some((f) => ['fullName', 'company', 'phones', 'emails'].includes(f))) await rejectDuplicates(fields, id);
  const updated = await Contacts.updateOne({ _id: id, rev }, { $set: { ...fields, keys: contactKeys(fields), updatedBy: userId }, $inc: { rev: 1 } });
  if (!updated.matchedCount) throw stale();
  await record(userId, 'contact.updated', 'contact', id, { changes: describeChanges(before, fields) });
}

export async function setArchived(id: string, archived: boolean, userId: string) {
  const result = await Contacts.updateOne(
    { _id: id, isDeleted: !archived },
    { $set: { isDeleted: archived, archivedAt: archived ? new Date() : null, archivedBy: archived ? userId : '', updatedBy: userId }, $inc: { rev: 1 } },
  );
  if (!result.matchedCount) {
    if (!(await Contacts.exists({ _id: id }))) throw notFound('That contact');
    return; // already in the requested state
  }
  await record(userId, archived ? 'contact.archived' : 'contact.restored', 'contact', id);
}

export interface ContactQuery {
  search?: string; userId?: string; from?: Date; to?: Date; company?: string; category?: string;
  cardType?: 'single' | 'double' | 'none'; status: 'active' | 'archived' | 'all';
  sort: 'newest' | 'oldest' | 'name' | 'company' | 'updated'; page: number; pageSize: number;
}
const SORTS: Record<ContactQuery['sort'], Record<string, 1 | -1>> = {
  newest: { createdAt: -1 }, oldest: { createdAt: 1 }, name: { 'keys.name': 1, _id: 1 }, company: { 'keys.company': 1, _id: 1 }, updated: { updatedAt: -1 },
};

export function contactFilter(q: ContactQuery): QueryFilter<Contact> {
  const and: QueryFilter<Contact>[] = [];
  if (q.status !== 'all') and.push({ isDeleted: q.status === 'archived' });
  if (q.search) {
    const words = new RegExp(escapeRegex(q.search), 'i');
    const digits = q.search.replace(/\D/g, '');
    const or: QueryFilter<Contact>[] = [{ fullName: words }, { company: words }, { emails: words }, { _id: words }];
    if (digits.length >= 4 && !/[a-z]/i.test(q.search)) or.push({ 'keys.phones': new RegExp(digits) }, { 'keys.phones': phoneKey(q.search) });
    and.push({ $or: or });
  }
  if (q.userId) and.push({ createdBy: q.userId });
  if (q.from) and.push({ createdAt: { $gte: q.from } });
  if (q.to) and.push({ createdAt: { $lt: q.to } });
  if (q.company) and.push({ $or: [{ company: new RegExp(escapeRegex(q.company), 'i') }, { 'keys.company': companyKey(q.company) }] });
  if (q.category) and.push({ category: q.category === 'none' ? '' : q.category });
  if (q.cardType) and.push({ cardType: q.cardType === 'none' ? null : q.cardType });
  return and.length ? { $and: and } : {};
}

const summary = (c: Contact, names: Record<string, string>) => ({
  id: c._id, rev: c.rev, ...pickFields(c), cardType: c.cardType, status: c.isDeleted ? 'archived' : 'active',
  createdBy: names[c.createdBy] ?? 'Former user', updatedBy: names[c.updatedBy] ?? 'Former user',
  createdAt: c.createdAt, updatedAt: c.updatedAt, lastScannedAt: c.lastScannedAt,
});

export async function listContacts(q: ContactQuery) {
  const filter = contactFilter(q);
  const [total, rows] = await Promise.all([
    Contacts.countDocuments(filter),
    Contacts.find(filter).sort(SORTS[q.sort]).skip((q.page - 1) * q.pageSize).limit(q.pageSize).lean<Contact[]>(),
  ]);
  const names = await userNames(rows.flatMap((c) => [c.createdBy, c.updatedBy]));
  return { total, page: q.page, pageSize: q.pageSize, contacts: rows.map((c) => summary(c, names)) };
}

export async function getContact(id: string) {
  const [contact, scans] = await Promise.all([
    Contacts.findById(id).lean<Contact>(),
    Scans.find({ contactId: id }, { ocr: 0, extraction: 0, 'images.front.read': 0, 'images.back.read': 0 }).sort({ createdAt: -1 }).lean<Scan[]>(),
  ]);
  if (!contact) throw notFound('That contact');
  const names = await userNames([contact.createdBy, contact.updatedBy, ...scans.map((s) => s.userId)]);
  const images = (i: { front?: string; back?: string }) => ({ front: signedUrl(i.front ?? ''), back: signedUrl(i.back ?? '') });
  return {
    ...summary(contact, names),
    images: images(contact.images),
    scans: scans.map((s) => ({
      id: s._id, cardType: s.cardType, status: s.status, by: names[s.userId] ?? 'Former user', createdAt: s.createdAt,
      decision: s.decision?.action ?? null, images: images({ front: s.images.front?.key, back: s.images.back?.key }),
    })),
  };
}

const CSV_COLUMNS: [string, (c: Contact, names: Record<string, string>) => string][] = [
  ['Contact ID', (c) => c._id], ['Full Name', (c) => c.fullName], ['Company', (c) => c.company], ['Designation', (c) => c.designation],
  ['Department', (c) => c.department], ['Phone Numbers', (c) => c.phones.map((p) => p.number).join('; ')], ['Email Addresses', (c) => c.emails.join('; ')],
  ['Website', (c) => c.website], ['Address', (c) => c.address], ['City', (c) => c.city], ['State', (c) => c.state], ['Country', (c) => c.country],
  ['LinkedIn', (c) => c.linkedin], ['Other Links', (c) => c.otherLinks.join('; ')], ['Additional Information', (c) => c.additionalInfo],
  ['Category', (c) => c.category], ['Card Type', (c) => c.cardType ?? ''], ['Status', (c) => (c.isDeleted ? 'Archived' : 'Active')],
  ['Scanned By', (c, n) => n[c.createdBy] ?? ''], ['Created', (c) => c.createdAt.toISOString()], ['Last Updated', (c) => c.updatedAt.toISOString()],
];

/** Quote for CSV, and stop card text that starts like a formula from running in Excel. Phone numbers are left as they are. */
export const csvCell = (value: string) => {
  const safe = /^[=@\t\r]|^[+-](?![\d\s()+;-]*$)/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

const EXPORT_LIMIT = 20_000;
export async function exportCsv(q: ContactQuery, ids: string[] | null, userId: string) {
  const rows = await Contacts.find(ids ? { _id: { $in: ids } } : contactFilter(q)).sort({ createdAt: -1 }).limit(EXPORT_LIMIT + 1).lean<Contact[]>();
  if (rows.length > EXPORT_LIMIT) throw new AppError(413, 'too_many', `Exports are limited to ${EXPORT_LIMIT} contacts. Narrow the filters and try again.`);
  const names = await userNames(rows.map((c) => c.createdBy));
  await record(userId, 'contacts.exported', 'contact', ids?.length === 1 ? ids[0]! : '', { count: rows.length });
  const lines = [CSV_COLUMNS.map(([header]) => header), ...rows.map((c) => CSV_COLUMNS.map(([, get]) => get(c, names)))];
  return '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
