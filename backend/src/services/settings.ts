import { AppSettings } from '../db/models.js';

export const DEFAULT_CATEGORIES = ['Client', 'Supplier', 'Partner', 'Lead', 'Other'];

export async function getSettings() {
  const saved = await AppSettings.findById('app').lean();
  return { categories: saved?.categories?.length ? saved.categories : DEFAULT_CATEGORIES };
}

export async function saveSettings(set: Partial<{ categories: string[] }>) {
  await AppSettings.updateOne({ _id: 'app' }, { $set: set }, { upsert: true });
  return getSettings();
}
