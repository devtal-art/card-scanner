/** Permanent deletion. Photos go first: if a file cannot be removed the record stays, so it can be tried again. */
import { Activities, Contacts, DuplicateReviews, OcrJobs, Scans, type Contact, type Scan, type User } from '../db/models.js';
import { conflict, forbidden } from '../lib/errors.js';
import { storage } from '../storage/index.js';
import { record } from './activity.js';

async function eraseScan(scanId: string) {
  await storage.removeScan(scanId);
  await Scans.deleteOne({ _id: scanId });
  await Promise.all([OcrJobs.deleteMany({ ref: { $in: [scanId, `${scanId}:front`, `${scanId}:back`] } }), DuplicateReviews.deleteMany({ scanId }), Activities.deleteMany({ entity: 'scan', entityId: scanId })]);
  await storage.removeScan(scanId); // a photo saved in the meantime
}

/** Members can delete their own unsaved scans. One that belongs to a shared contact needs an admin. */
export async function deleteScan(scan: Scan, user: User) {
  if (scan.contactId && user.role !== 'admin') throw forbidden('This card belongs to a saved contact. Ask an admin to delete it.');
  if (scan.status === 'approved') throw conflict('busy', 'This card is being saved. Try again in a moment.');
  await eraseScan(scan._id);
  if (scan.contactId) {
    // The contact keeps its details, and shows the photos of its latest remaining scan.
    const latest = await Scans.findOne({ contactId: scan.contactId }).sort({ createdAt: -1 }).lean<Scan>();
    await Contacts.updateOne({ _id: scan.contactId }, {
      $pull: { scanIds: scan._id }, $set: { images: { front: latest?.images.front?.key ?? '', back: latest?.images.back?.key ?? '' } },
    }, { timestamps: false });
  }
  await record(String(user._id), 'scan.deleted', 'deleted', scan._id);
}

/** The contacts, every scan that made or updated them, the photos, and the log entries that quote their details. */
export async function deleteContacts(ids: string[], userId: string): Promise<number> {
  let deleted = 0;
  for (const contact of await Contacts.find({ _id: { $in: ids } }, { scanIds: 1 }).lean<Contact[]>()) {
    const scans = await Scans.find({ $or: [{ contactId: contact._id }, { _id: { $in: contact.scanIds } }] }, { _id: 1 }).lean();
    for (const scan of scans) await eraseScan(scan._id);
    await Contacts.deleteOne({ _id: contact._id });
    await Promise.all([
      Activities.deleteMany({ entity: 'contact', entityId: contact._id }),
      DuplicateReviews.updateMany({ 'matches.contactId': contact._id }, { $pull: { matches: { contactId: contact._id } } }),
    ]);
    await record(userId, 'contact.deleted', 'deleted', contact._id, { scans: scans.length });
    deleted++;
  }
  return deleted;
}
