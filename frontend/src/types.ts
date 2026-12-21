export type Role = 'admin' | 'member';
export type Side = 'front' | 'back';
export type CardType = 'single' | 'double';
export type ScanStatus = 'draft' | 'processing' | 'review_required' | 'duplicate_review' | 'approved' | 'saved' | 'failed';

export interface User { id: string; name: string; email: string; role: Role }
export interface Phone { number: string; label: string }
export interface Fields {
  fullName: string; company: string; designation: string; department: string; phones: Phone[]; emails: string[]; website: string;
  address: string; city: string; state: string; country: string; linkedin: string; otherLinks: string[]; additionalInfo: string; category: string;
}
export type FieldName = keyof Fields;
export interface Images { front: string; back: string }

export interface Contact extends Fields {
  id: string; rev: number; cardType: CardType | null; status: 'active' | 'archived';
  createdBy: string; updatedBy: string; createdAt: string; updatedAt: string; lastScannedAt: string | null;
}
export interface ContactDetail extends Contact {
  images: Images;
  scans: { id: string; cardType: CardType; status: ScanStatus; by: string; createdAt: string; decision: 'create' | 'update' | null; images: Images }[];
}

export interface Extracted { value: string; ocrConfidence: number; certainty: 'strong' | 'moderate' | 'weak'; basis: string; side?: Side; label?: string }
export interface ScanImage { url: string; processedUrl: string; width: number; height: number; source: string; warnings: { code: string; message: string }[]; checked: boolean }
export interface Scan {
  id: string; clientScanId: string; cardType: CardType; status: ScanStatus; by: string; images: Record<Side, ScanImage | null>;
  extraction: { fields: Record<string, Extracted | Extracted[] | string | null>; conflicts: { field: FieldName; front: string; back: string }[] } | null;
  ocr: { engine: string; seconds: number } | null;
  review: { fields: Fields; resolvedConflicts: string[]; approvedBy: string; approvedAt: string | null } | null;
  decision: 'create' | 'update' | null; contactId: string | null; error: string | null; createdAt: string;
}
export interface ScanRow { id: string; cardType: CardType; status: ScanStatus; by: string; createdAt: string; contactId: string | null; name: string; company: string; thumbnail: string; error: string | null; decision: string | null }
export interface Match { contactId: string; reason: string; priority: number; contact: Fields & { id: string; rev: number; updatedAt: string } }
export interface Page { total: number; page: number; pageSize: number }
