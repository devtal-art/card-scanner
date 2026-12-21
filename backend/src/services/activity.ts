import { Activities, Users, type Activity } from '../db/models.js';

export const record = (userId: string, action: string, entity: string, entityId: string, details: Record<string, unknown> = {}) =>
  Activities.create({ userId, action, entity, entityId, details });

/** id -> display name, for showing who did what. */
export async function userNames(ids: Iterable<string>): Promise<Record<string, string>> {
  const wanted = [...new Set(ids)].filter((id) => /^[a-f0-9]{24}$/.test(id));
  const users = await Users.find({ _id: { $in: wanted } }, { name: 1 }).lean();
  return Object.fromEntries(users.map((u) => [String(u._id), u.name]));
}

export async function presentActivity(rows: Activity[]) {
  const names = await userNames(rows.map((r) => r.userId));
  return rows.map((r) => ({
    id: String(r._id), by: names[r.userId] ?? 'Former user', action: r.action, entity: r.entity, entityId: r.entityId, details: r.details, at: r.at,
  }));
}
