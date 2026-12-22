import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import {
  CONTACT_FIELDS, Contacts, DuplicateReviews, OcrJobs, Scans,
  type CardType, type Contact, type ContactField, type ContactFields, type Decision, type Scan, type ScanStatus, type Side, type SideRead, type User,
} from '../db/models.js';
import { newId } from '../lib/crypto.js';
import { conflict, forbidden, invalid, isDuplicateKey, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { phoneKey } from '../lib/normalise.js';
import { signedUrl, storage } from '../storage/index.js';
import { record, userNames } from './activity.js';
import { describeChanges, describeMatches, insertContact, pickFields } from './contacts.js';
import { contactKeys, findDuplicates } from './duplicates.js';
import * as ocr from './ocr.js';
import { ocrQueue } from './queues.js';
import { checkContact } from './validation.js';

const EDITABLE: ScanStatus[] = ['draft', 'failed', 'review_required'];
const FINISHED: ScanStatus[] = ['approved', 'saved'];
const id = (user: User) => String(user._id);

/** Move a scan on only if it is still in an expected state. Null means another request got there first. */
const advance = (scanId: string, from: ScanStatus[], set: Record<string, unknown>) =>
  Scans.findOneAndUpdate({ _id: scanId, status: { $in: from } }, { $set: set }, { returnDocument: 'after' }).lean<Scan>();
const reload = async (scanId: string) => (await Scans.findById(scanId).lean<Scan>())!;

export async function loadScan(scanId: string, user: User): Promise<Scan> {
  const scan = await Scans.findById(scanId).lean<Scan>();
  // Same answer for "missing" and "someone else's", so scan IDs cannot be probed.
  if (!scan || (user.role !== 'admin' && scan.userId !== id(user))) throw notFound('That scan');
  return scan;
}

/** Repeating the same clientScanId returns the same scan, which makes offline uploads safe to retry. */
export async function createScan(user: User, clientScanId: string, cardType: CardType): Promise<Scan> {
  const existing = () => Scans.findOne({ userId: id(user), clientScanId }).lean<Scan>();
  const found = await existing();
  if (found) return found;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const scan = await Scans.create({ _id: newId('SC'), clientScanId, cardType, userId: id(user) });
      await record(id(user), 'scan.created', 'scan', scan._id, { cardType });
      return scan.toObject();
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const other = await existing();
      if (other) return other;
    }
  }
  throw new Error('Could not create a scan ID');
}

// ---------------------------------------------------------------- photos

const EXTENSIONS: Record<string, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const RESET = { status: 'draft', extraction: null, ocr: null, review: null, error: null };
const locked = () => conflict('locked', 'Photos cannot be changed at this stage.');

const dropImage = async (image: Scan['images'][Side]) => {
  for (const key of [image?.key, image?.processedKey]) if (key) await storage.remove(key);
};

/** The scan was deleted while its photo was being saved or read: leave no files behind. */
const removeOrphans = async (scanId: string) => { if (!(await Scans.exists({ _id: scanId }))) await storage.removeScan(scanId); };

export async function addImage(scan: Scan, side: Side, data: Buffer, source: 'camera' | 'upload') {
  if (!EDITABLE.includes(scan.status)) throw locked();
  // The file's real content decides what it is; its name and declared type are ignored.
  const meta = await sharp(data, { limitInputPixels: 25_000_000 }).metadata().catch(() => null);
  const extension = meta && EXTENSIONS[meta.format];
  if (!meta || !extension) throw invalid('Use a JPEG, PNG or WebP photo.');
  if (Math.min(meta.width, meta.height) < 200) throw invalid('This image is too small to read. Use one at least 200 pixels on each side.');

  const key = `scans/${scan._id}/${side}-${randomBytes(6).toString('hex')}.${extension}`;
  await storage.put(key, data);
  const { width, height } = meta.autoOrient;
  const image = { key, processedKey: '', width, height, source, quality: null, uploadedAt: new Date() };
  // Quality is measured when the card is read; the browser has already given advice on the photo.
  // A new photo makes earlier results out of date. The other side's photo is left alone.
  // The back is optional: adding one makes it a two-sided card.
  const updated = await advance(scan._id, EDITABLE, {
    ...RESET, [`images.${side}`]: image, 'timeline.uploadedAt': new Date(), ...(side === 'back' && { cardType: 'double' }),
  });
  if (!updated) {
    await storage.remove(key);
    await removeOrphans(scan._id);
    throw locked();
  }
  await dropImage(scan.images[side]);
  // Read this side straight away, while the person takes the next photo.
  await ocrQueue.enqueue(`${scan._id}:${side}`);
  return updated;
}

export async function removeImage(scan: Scan, side: Side) {
  const updated = await advance(scan._id, EDITABLE, { ...RESET, [`images.${side}`]: null, ...(side === 'back' && { cardType: 'single' }) });
  if (!updated) throw locked();
  await dropImage(scan.images[side]);
  return updated;
}

// ---------------------------------------------------------------- reading the card

export async function startExtraction(scan: Scan) {
  if (scan.status === 'processing') return scan;
  if (!scan.images.front) throw invalid('Add a photo of the front of the card first.');
  if (scan.cardType === 'double' && !scan.images.back) throw invalid('Add a photo of the back of the card first.');
  const updated = await advance(scan._id, EDITABLE, { status: 'processing', error: null, review: null, 'timeline.processingAt': new Date() });
  if (!updated) {
    const now = await reload(scan._id);
    if (now.status === 'processing') return now;
    throw conflict('locked', 'This scan has already been approved.');
  }
  await ocrQueue.enqueue(scan._id);
  return updated;
}

/** Twice the size lists show it at, for sharp screens. About 3 KB. */
const thumbnail = (photo: Buffer) =>
  sharp(photo).resize(124, 76, { fit: 'cover' }).jpeg({ quality: 65 }).toBuffer().then((small) => `data:image/jpeg;base64,${small.toString('base64')}`, () => '');

/**
 * Read one side and keep the result with its photo. Stored only if that photo is still the one on the scan,
 * so a photo replaced in the meantime is never given the old photo's text.
 */
async function readSide(scan: Scan, side: Side): Promise<SideRead | null> {
  const image = scan.images[side];
  if (!image) return null;
  if (image.read) return image.read;
  const result = await ocr.read(await storage.read(image.key), side);
  const photo = Buffer.from(result.side.processedImage, 'base64');
  const processedKey = `scans/${scan._id}/${side}-${randomBytes(6).toString('hex')}-ocr.jpg`;
  await storage.put(processedKey, photo);
  const read: SideRead = {
    engine: result.engine, fields: result.fields, lines: result.side.lines, steps: result.side.steps,
    width: result.side.width, height: result.side.height, seconds: result.side.ocrSeconds,
  };
  const stored = await Scans.updateOne({ _id: scan._id, [`images.${side}.key`]: image.key }, { $set: {
    [`images.${side}.processedKey`]: processedKey, [`images.${side}.quality`]: result.side.quality, [`images.${side}.read`]: read,
    ...(side === 'front' && { 'images.front.thumbnail': await thumbnail(photo) }),
  } });
  if (!stored.modifiedCount) {
    await storage.remove(processedKey);
    await removeOrphans(scan._id);
    return null;
  }
  if (image.processedKey) await storage.remove(image.processedKey);
  return read;
}

/** Queue handler. "SC-…:front" reads one side early; a plain scan ID reads whatever is left and builds the result. */
export async function processScan(ref: string): Promise<string> {
  const [scanId = '', early] = ref.split(':') as [string, Side | undefined];
  const scan = await Scans.findById(scanId).lean<Scan>();
  if (early) {
    if (!scan || ![...EDITABLE, 'processing'].includes(scan.status)) return 'skipped';
    // A head start only: if it fails, reading the card tries again and reports any problem.
    return readSide(scan, early).then(() => 'done', () => 'skipped');
  }
  if (!scan || scan.status !== 'processing' || !scan.images.front) return 'skipped';
  const front = await readSide(scan, 'front');
  const back = scan.images.back ? await readSide(scan, 'back') : null;
  if (!front || (scan.images.back && !back)) return 'skipped'; // the photo changed: no longer being read
  const merged = await ocr.merge(front.fields, back?.fields ?? null);
  const strip = (side: SideRead | null) => side && { lines: side.lines, steps: side.steps, width: side.width, height: side.height, seconds: side.seconds };
  const seconds = Math.round((front.seconds + (back?.seconds ?? 0)) * 100) / 100;
  const updated = await advance(scanId, ['processing'], {
    status: 'review_required', 'timeline.processedAt': new Date(),
    ocr: { engine: front.engine, seconds, sides: { front: strip(front), back: strip(back) } },
    extraction: { fields: merged.fields, conflicts: merged.conflicts },
  });
  if (!updated) await removeOrphans(scanId);
  return 'done';
}

// ---------------------------------------------------------------- review and approval

/** Keep corrections without approving. A failed read can be reviewed too: the user types from the photo. */
export async function saveReview(scan: Scan, fields: ContactFields, resolvedConflicts: string[]) {
  const review = { fields, resolvedConflicts, savedAt: new Date(), approvedBy: '', approvedAt: null };
  const updated = await advance(scan._id, ['review_required', 'failed'], { review, status: 'review_required', error: null });
  if (!updated) throw conflict('locked', 'This scan is not waiting for review.');
  return updated;
}

export async function approve(scan: Scan, fields: ContactFields, resolvedConflicts: string[], user: User): Promise<Scan> {
  if (FINISHED.includes(scan.status)) return scan; // repeated click or retry
  checkContact(fields);
  const open = (scan.extraction?.conflicts ?? []).filter((c) => !resolvedConflicts.includes(c.field));
  if (open.length) {
    throw invalid('The front and back of the card disagree. Choose which value to keep.', Object.fromEntries(open.map((c) => [c.field, 'Choose the front or back value'])));
  }
  const matches = await findDuplicates(fields);
  const now = new Date();
  const claimed = await advance(scan._id, ['review_required', 'failed'], {
    status: matches.length ? 'duplicate_review' : 'approved',
    review: { fields, resolvedConflicts, savedAt: now, approvedBy: id(user), approvedAt: now },
    decision: matches.length ? null : { action: 'create', by: id(user), at: now },
    error: null, 'timeline.approvedAt': now,
  });
  if (!claimed) {
    const current = await reload(scan._id);
    if (FINISHED.includes(current.status) || current.status === 'duplicate_review') return current;
    throw conflict('locked', 'This scan is not waiting for review.');
  }
  await record(id(user), 'scan.approved', 'scan', scan._id, { duplicatesFound: matches.length });
  if (!matches.length) return finalise(claimed);
  await DuplicateReviews.create({ scanId: scan._id, matches });
  return claimed;
}

export type Choice = 'old' | 'new' | 'both';
export type Choices = Partial<Record<ContactField, Choice>>;

/** Combine an existing contact with the scanned values, using the user's choice for each field. */
export function applyChoices(existing: ContactFields, scanned: ContactFields, choices: Choices): Partial<ContactFields> {
  const values: Partial<ContactFields> = {};
  for (const field of CONTACT_FIELDS) {
    const choice = choices[field] ?? 'old';
    if (choice === 'old') continue;
    if (choice === 'new') Object.assign(values, { [field]: scanned[field] });
    else if (field === 'phones') {
      const known = new Set(existing.phones.map((p) => phoneKey(p.number)));
      values.phones = [...existing.phones, ...scanned.phones.filter((p) => !known.has(phoneKey(p.number)))];
    } else if (field === 'emails' || field === 'otherLinks') values[field] = [...new Set([...existing[field], ...scanned[field]])];
    else throw invalid('Both values can only be kept for phones, emails and links.');
  }
  return values;
}

export type DuplicateAnswer = { action: 'create' } | { action: 'cancel' } | { action: 'update'; contactId: string; contactRev: number; choices: Choices };

export async function decide(scan: Scan, user: User, answer: DuplicateAnswer): Promise<Scan> {
  if (FINISHED.includes(scan.status)) return scan;
  if (scan.status !== 'duplicate_review' || !scan.review) throw conflict('locked', 'This scan is not waiting for a duplicate decision.');
  const by = id(user);
  const at = new Date();
  const close = (status: 'resolved' | 'cancelled') =>
    DuplicateReviews.updateMany({ scanId: scan._id, status: 'open' }, { $set: { status, decision: answer.action, decidedBy: by, decidedAt: at } });

  if (answer.action === 'cancel') {
    const back = await advance(scan._id, ['duplicate_review'], { status: 'review_required', decision: null, 'review.approvedAt': null, 'review.approvedBy': '' });
    if (!back) return reload(scan._id);
    await close('cancelled');
    await record(by, 'scan.duplicate_cancelled', 'scan', scan._id);
    return back;
  }

  let decision: Decision = { action: 'create', by, at };
  if (answer.action === 'update') {
    const contact = await Contacts.findOne({ _id: answer.contactId, isDeleted: false }).lean<Contact>();
    if (!contact) throw notFound('The contact to update');
    if (contact.rev !== answer.contactRev) throw conflict('stale', 'That contact has changed since you opened this page. Check the values again.');
    const values = applyChoices(pickFields(contact), scan.review.fields, answer.choices);
    checkContact({ ...pickFields(contact), ...values });
    decision = { action: 'update', contactId: contact._id, contactRev: contact.rev, values, by, at };
  }
  const claimed = await advance(scan._id, ['duplicate_review'], { status: 'approved', decision });
  if (!claimed) return reload(scan._id); // a second click lost the race: report what happened
  const done = await finalise(claimed);
  await close('resolved');
  return done;
}

/**
 * Turn an approved scan into a saved contact. Every step can be repeated safely, because this also
 * runs again for scans that were interrupted between approval and saving.
 */
export async function finalise(scan: Scan): Promise<Scan> {
  const { decision, review } = scan;
  if (!decision || !review) throw new Error('Scan has no decision');
  const seen = {
    images: { front: scan.images.front?.key ?? '', back: scan.images.back?.key ?? '' },
    cardType: scan.cardType, lastScannedAt: scan.createdAt,
  };
  let contactId: string;

  if (decision.action === 'create') {
    const saved = await insertContact(`scan:${scan._id}`, review.fields, decision.by, { ...seen, scanIds: [scan._id] });
    contactId = saved.id;
    if (saved.created) await record(decision.by, 'contact.created', 'contact', contactId, { scanId: scan._id });
  } else {
    contactId = decision.contactId!;
    const before = await Contacts.findById(contactId).lean<Contact>();
    if (before && !before.scanIds.includes(scan._id)) {
      const after = { ...pickFields(before), ...decision.values };
      // Earlier photos stay on their own scans, which remain linked through scanIds.
      const saved = await Contacts.updateOne(
        { _id: contactId, rev: decision.contactRev, isDeleted: false, scanIds: { $ne: scan._id } },
        { $set: { ...decision.values, ...seen, keys: contactKeys(after), updatedBy: decision.by }, $push: { scanIds: scan._id }, $inc: { rev: 1 } },
      );
      if (saved.matchedCount) await record(decision.by, 'contact.updated', 'contact', contactId, { scanId: scan._id, changes: describeChanges(before, after) });
    }
    if (!(await Contacts.exists({ _id: contactId, scanIds: scan._id }))) {
      await advance(scan._id, ['approved'], { status: 'duplicate_review', decision: null });
      throw conflict('stale', 'That contact changed while this scan was being saved. Check the values again.');
    }
  }
  return (await advance(scan._id, ['approved'], { status: 'saved', contactId, 'timeline.savedAt': new Date() })) ?? reload(scan._id);
}

/** Finish scans that were interrupted, for example by a restart between two steps. */
export async function recoverInterrupted(olderThanMs = 60_000) {
  const before = { $lt: new Date(Date.now() - olderThanMs) };
  for (const scan of await Scans.find({ status: 'approved', updatedAt: before }).lean<Scan[]>()) {
    await finalise(scan).catch((err) => logger.error({ err, scan: scan._id }, 'Could not finish an interrupted scan'));
  }
  // Marked as processing, but the job was never queued.
  for (const { _id } of await Scans.find({ status: 'processing', updatedAt: before }, { _id: 1 }).lean()) {
    if (!(await OcrJobs.exists({ ref: _id, status: { $in: ['pending', 'processing'] } }))) await ocrQueue.enqueue(_id);
  }
}

// ---------------------------------------------------------------- reading scans back

export const duplicatesFor = async (scan: Scan) => (scan.review ? describeMatches(await findDuplicates(scan.review.fields, scan.contactId ?? undefined)) : []);

export async function presentScan(scan: Scan) {
  const names = await userNames([scan.userId, scan.review?.approvedBy ?? '']);
  const image = (side: Side) => {
    const i = scan.images[side];
    return i && {
      url: signedUrl(i.key), processedUrl: signedUrl(i.processedKey), width: i.width, height: i.height, source: i.source,
      warnings: i.quality?.warnings ?? [],
    };
  };
  return {
    id: scan._id, clientScanId: scan.clientScanId, cardType: scan.cardType, status: scan.status, by: names[scan.userId] ?? 'Former user',
    images: { front: image('front'), back: image('back') }, extraction: scan.extraction, ocr: scan.ocr,
    review: scan.review && { ...scan.review, approvedBy: names[scan.review.approvedBy] ?? '' },
    decision: scan.decision?.action ?? null, contactId: scan.contactId, error: scan.error?.message ?? null,
    timeline: scan.timeline, createdAt: scan.createdAt, updatedAt: scan.updatedAt,
  };
}

export async function listScans(user: User, q: { status?: string; userId?: string; page: number; pageSize: number }) {
  if (q.userId && user.role !== 'admin' && q.userId !== id(user)) throw forbidden('You can only see your own scans.');
  const owner = user.role === 'admin' ? q.userId : id(user);
  const statuses = q.status?.split(',').filter(Boolean) as ScanStatus[] | undefined;
  const filter = { ...(owner && { userId: owner }), ...(statuses?.length && { status: { $in: statuses } }) };
  const [total, rows] = await Promise.all([
    Scans.countDocuments(filter),
    Scans.find(filter, { ocr: 0, 'images.front.read': 0, 'images.back.read': 0 }).sort({ createdAt: -1 }).skip((q.page - 1) * q.pageSize).limit(q.pageSize).lean<Scan[]>(),
  ]);
  const names = await userNames(rows.map((s) => s.userId));
  const value = (s: Scan, field: 'fullName' | 'company') => {
    const found = s.extraction?.fields[field];
    return s.review?.fields[field] || (found && typeof found === 'object' && 'value' in found ? found.value : '');
  };
  return {
    total, page: q.page, pageSize: q.pageSize,
    scans: rows.map((s) => ({
      id: s._id, cardType: s.cardType, status: s.status, by: names[s.userId] ?? 'Former user', createdAt: s.createdAt, contactId: s.contactId,
      name: value(s, 'fullName'), company: value(s, 'company'), decision: s.decision?.action ?? null, error: s.error?.message ?? null,
      thumbnail: s.images.front?.thumbnail || signedUrl(s.images.front?.processedKey || s.images.front?.key || ''),
    })),
  };
}
