import mongoose, { Schema, type Model } from 'mongoose';

export type Role = 'admin' | 'member';
export type Side = 'front' | 'back';
export type CardType = 'single' | 'double';
export const SCAN_STATUSES = ['draft', 'processing', 'review_required', 'duplicate_review', 'approved', 'saved', 'failed'] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];

export interface Phone { number: string; label: string }
export interface ContactFields {
  fullName: string; company: string; designation: string; department: string;
  phones: Phone[]; emails: string[]; website: string;
  address: string; city: string; state: string; country: string;
  linkedin: string; otherLinks: string[]; additionalInfo: string; category: string;
}
export const TEXT_FIELDS = ['fullName', 'company', 'designation', 'department', 'website', 'address', 'city', 'state', 'country', 'linkedin', 'additionalInfo', 'category'] as const;
export const LIST_FIELDS = ['phones', 'emails', 'otherLinks'] as const;
export const CONTACT_FIELDS = [...TEXT_FIELDS, ...LIST_FIELDS] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

export interface User {
  _id: mongoose.Types.ObjectId; email: string; name: string; role: Role; passwordHash: string; active: boolean;
  lastLoginAt?: Date; createdAt: Date; updatedAt: Date;
}
export interface Session { _id: string; userId: string; expiresAt: Date }

export interface Contact extends ContactFields {
  _id: string; cardType: CardType | null;
  images: { front: string; back: string };
  scanIds: string[];
  /** Set once per scan or request, and unique: saving twice can never create two contacts. */
  creationKey: string;
  /** Goes up on every edit; used to stop one person overwriting another's change. */
  rev: number;
  keys: { name: string; company: string; phones: string[]; tokens: string[] };
  createdBy: string; updatedBy: string; createdAt: Date; updatedAt: Date; lastScannedAt: Date | null;
  isDeleted: boolean; archivedAt: Date | null; archivedBy: string;
}

export interface Quality { width: number; height: number; sharpness: number; brightness: number; contrast: number; cardOutlineFound: boolean; warnings: { code: string; message: string }[] }
/** thumbnail: a tiny copy kept inside the scan, so lists do not have to fetch whole photos. Missing on scans made before it existed. */
/** read: what was found on this side, kept so that it is read only once even if the card is read again. */
export interface SideRead { engine: string; fields: Record<string, unknown>; lines: unknown[]; steps: string[]; width: number; height: number; seconds: number }
export interface ScanImage { key: string; processedKey: string; thumbnail?: string; read?: SideRead | null; width: number; height: number; source: 'camera' | 'upload'; quality: Quality | null; uploadedAt: Date }
export interface Extracted { value: string; ocrConfidence: number; certainty: 'strong' | 'moderate' | 'weak'; basis: string; side?: Side; label?: string }
export interface Extraction {
  fields: Record<string, Extracted | Extracted[] | string | null>;
  conflicts: { field: string; front: string; back: string }[];
}
export interface Decision { action: 'create' | 'update'; contactId?: string; contactRev?: number; values?: Partial<ContactFields>; by: string; at: Date }

export interface Scan {
  _id: string; clientScanId: string; userId: string; cardType: CardType; status: ScanStatus;
  images: { front: ScanImage | null; back: ScanImage | null };
  ocr: { engine: string; seconds: number; sides: Record<Side, unknown> } | null;
  extraction: Extraction | null;
  review: { fields: ContactFields; resolvedConflicts: string[]; savedAt: Date; approvedBy: string; approvedAt: Date | null } | null;
  decision: Decision | null;
  contactId: string | null;
  error: { message: string; at: Date } | null;
  timeline: { uploadedAt?: Date; processingAt?: Date; processedAt?: Date; approvedAt?: Date; savedAt?: Date };
  createdAt: Date; updatedAt: Date;
}

export interface DuplicateMatch { contactId: string; priority: number; reason: string }
export interface DuplicateReview {
  _id: mongoose.Types.ObjectId; scanId: string; matches: DuplicateMatch[]; status: 'open' | 'resolved' | 'cancelled';
  decision: string; decidedBy: string; decidedAt: Date | null; createdAt: Date;
}

export interface Job {
  _id: mongoose.Types.ObjectId; ref: string; status: string; attempts: number; nextRunAt: Date; leaseUntil: Date | null;
  lastError: string; result: string; finishedAt: Date | null; createdAt: Date; updatedAt: Date;
}

export interface Activity { _id: mongoose.Types.ObjectId; userId: string; action: string; entity: string; entityId: string; details: Record<string, unknown>; at: Date }
export interface Settings { _id: string; categories: string[] }

const mixed = Schema.Types.Mixed;
const text = { type: String, default: '', trim: true, maxlength: 500 };
const phone = new Schema<Phone>({ number: { type: String, required: true, maxlength: 60 }, label: { type: String, default: '', maxlength: 30 } }, { _id: false });

const userSchema = new Schema<User>({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, required: true, trim: true },
  role: { type: String, enum: ['admin', 'member'], required: true },
  passwordHash: { type: String, required: true, select: false },
  active: { type: Boolean, default: true },
  lastLoginAt: Date,
}, { timestamps: true });

const sessionSchema = new Schema<Session>({
  _id: String, userId: { type: String, required: true, index: true }, expiresAt: { type: Date, required: true, expires: 0 },
});

const contactSchema = new Schema<Contact>({
  _id: { type: String, required: true },
  fullName: text, company: text, designation: text, department: text, website: text, city: text, state: text, country: text,
  linkedin: text, category: text,
  address: { ...text, maxlength: 1000 }, additionalInfo: { ...text, maxlength: 5000 },
  phones: [phone], emails: [{ type: String, lowercase: true, trim: true }], otherLinks: [String],
  cardType: { type: String, enum: ['single', 'double', null], default: null },
  images: { front: { type: String, default: '' }, back: { type: String, default: '' } },
  scanIds: { type: [String], index: true },
  creationKey: { type: String, required: true, unique: true },
  rev: { type: Number, default: 1 },
  keys: { name: String, company: String, phones: [String], tokens: [String] },
  createdBy: { type: String, required: true }, updatedBy: { type: String, required: true },
  lastScannedAt: { type: Date, default: null },
  isDeleted: { type: Boolean, default: false }, archivedAt: { type: Date, default: null }, archivedBy: { type: String, default: '' },
}, { timestamps: true });
contactSchema.index({ emails: 1 });
contactSchema.index({ 'keys.phones': 1 });
contactSchema.index({ 'keys.name': 1, 'keys.company': 1 });
contactSchema.index({ 'keys.tokens': 1 });
contactSchema.index({ isDeleted: 1, createdAt: -1 });
contactSchema.index({ isDeleted: 1, category: 1 });
contactSchema.index({ createdBy: 1 });

const scanSchema = new Schema<Scan>({
  _id: { type: String, required: true },
  clientScanId: { type: String, required: true },
  userId: { type: String, required: true },
  cardType: { type: String, enum: ['single', 'double'], required: true },
  status: { type: String, enum: SCAN_STATUSES, default: 'draft' },
  images: { front: { type: mixed, default: null }, back: { type: mixed, default: null } },
  ocr: { type: mixed, default: null }, extraction: { type: mixed, default: null }, review: { type: mixed, default: null },
  decision: { type: mixed, default: null },
  contactId: { type: String, default: null, index: true },
  error: { type: mixed, default: null }, timeline: { type: mixed, default: {} },
}, { timestamps: true, minimize: false });
scanSchema.index({ userId: 1, clientScanId: 1 }, { unique: true });
scanSchema.index({ userId: 1, createdAt: -1 });
scanSchema.index({ status: 1, updatedAt: 1 });

const duplicateSchema = new Schema<DuplicateReview>({
  scanId: { type: String, required: true, index: true },
  matches: [new Schema<DuplicateMatch>({ contactId: String, priority: Number, reason: String }, { _id: false })],
  status: { type: String, enum: ['open', 'resolved', 'cancelled'], default: 'open' },
  decision: { type: String, default: '' }, decidedBy: { type: String, default: '' }, decidedAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

function jobSchema() {
  const schema = new Schema<Job>({
    ref: { type: String, required: true }, status: { type: String, required: true }, attempts: { type: Number, default: 0 },
    nextRunAt: { type: Date, required: true }, leaseUntil: { type: Date, default: null },
    lastError: { type: String, default: '' }, result: { type: String, default: '' }, finishedAt: { type: Date, default: null },
  }, { timestamps: true });
  schema.index({ status: 1, nextRunAt: 1 });
  // At most one waiting job per record, so repeated requests collapse into one.
  schema.index({ ref: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
  return schema;
}

const activitySchema = new Schema<Activity>({
  userId: String, action: { type: String, required: true }, entity: String, entityId: String, details: { type: mixed, default: {} },
  at: { type: Date, default: Date.now, index: -1 },
}, { minimize: false });
activitySchema.index({ entityId: 1, at: -1 });

export interface Photo { _id: string; data: Buffer }
const settingsSchema = new Schema<Settings>({ _id: String, categories: [String] });
const photoSchema = new Schema<Photo>({ _id: String, data: { type: Buffer, required: true } }, { versionKey: false });

const model = <T>(name: string, schema: Schema<T>, collection: string) => mongoose.model(name, schema as Schema, collection) as unknown as Model<T>;

export const Users = model<User>('User', userSchema, 'users');
export const Sessions = model<Session>('Session', sessionSchema, 'sessions');
export const Contacts = model<Contact>('Contact', contactSchema, 'contacts');
export const Scans = model<Scan>('Scan', scanSchema, 'scans');
export const DuplicateReviews = model<DuplicateReview>('DuplicateReview', duplicateSchema, 'duplicate_reviews');
export const OcrJobs = model<Job>('OcrJob', jobSchema(), 'ocr_jobs');
export const Activities = model<Activity>('Activity', activitySchema, 'activity_logs');
export const AppSettings = model<Settings>('Settings', settingsSchema, 'settings');
/** Only used with PHOTO_STORAGE=database. */
export const Photos = model<Photo>('Photo', photoSchema, 'photos');

/** Atlas gives out addresses without a database name, and MongoDB would then quietly use one called "test". */
export const databaseName = (uri: string) => (/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(uri)?.[1] ? undefined : 'cardcapture');

export async function connect(uri: string) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000, autoIndex: false, dbName: databaseName(uri) });
  await Promise.all(Object.values(mongoose.models).map((m) => m.createIndexes()));
}

/** Tidy records written by versions that copied contacts to Google Sheets. Does nothing once they are clean. */
export async function upgradeData() {
  await Scans.collection.updateMany({ status: { $in: ['sync_pending', 'synced'] } }, { $set: { status: 'saved' } });
  await Contacts.collection.updateMany({ sheetSyncStatus: { $exists: true } }, { $unset: { sheetSyncStatus: '', sheetRowId: '', sheetSyncedAt: '', sheetSyncError: '' } });
}
