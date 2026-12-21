import { Activities, Users, type Activity } from '../db/models.js';

export const record = (userId: string, action: string, entity: string, entityId: string, details: Record<string, unknown> = {}) =>
  Activities.create({ userId, action, entity, entityId, details });

let known: { names: Record<string, string>; until: number } = { names: {}, until: 0 };
/** Call after renaming someone. */
export const forgetNames = () => { known = { names: {}, until: 0 }; };

/** id -> display name, for showing who did what. Remembered for a minute, because every list needs it. */
export async function userNames(ids: Iterable<string>): Promise<Record<string, string>> {
  const wanted = [...new Set(ids)].filter((id) => /^[a-f0-9]{24}$/.test(id));
  if (Date.now() > known.until || wanted.some((id) => !(id in known.names))) {
    const users = await Users.find({}, { name: 1 }).lean();
    known = { names: Object.fromEntries(users.map((u) => [String(u._id), u.name])), until: Date.now() + 60_000 };
  }
  return known.names;
}

export async function presentActivity(rows: Activity[]) {
  const names = await userNames(rows.map((r) => r.userId));
  return rows.map((r) => ({
    id: String(r._id), by: names[r.userId] ?? 'Former user', action: r.action, entity: r.entity, entityId: r.entityId, details: r.details, at: r.at,
  }));
}
