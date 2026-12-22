import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFirstAdmin } from '../src/auth/service.js';
import { config } from '../src/config.js';
import { Activities, Contacts, databaseName, DuplicateReviews, OcrJobs, Photos, Scans, upgradeData, Users } from '../src/db/models.js';
import { phoneKey } from '../src/lib/normalise.js';
import { ocrQueue } from '../src/services/queues.js';
import { processScan, recoverInterrupted } from '../src/services/scans.js';
import { FakeOcr } from './fakes.js';
import { approve, base, Client, fields, PASSWORD, photo, scanned, send, startApp, stopApp, until, user } from './helpers.js';

const ocr = new FakeOcr();
let admin: Client & { id: string; email: string };
let member: Client & { id: string; email: string };

beforeAll(async () => {
  await startApp();
  await ocr.start();
  ocrQueue.start(processScan);
  admin = await user('admin');
  member = await user('member');
});
afterAll(async () => {
  await ocrQueue.stop();
  ocr.stop();
  await stopApp();
  await rm(config.STORAGE_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await until(() => OcrJobs.countDocuments({ status: { $in: ['pending', 'processing'] } }), (n) => n === 0, 'idle queue');
  await Promise.all([Contacts.deleteMany(), Scans.deleteMany(), OcrJobs.deleteMany(), DuplicateReviews.deleteMany()]);
  ocr.set('Jane Doe', 'Acme Ltd');
});

const contact = async (id: string) => (await admin.get(`/contacts/${id}`)).body;
async function saved(client: Client, set: Parameters<typeof fields>[0]) {
  const scanId = await scanned(client);
  const { body } = await approve(client, scanId, set);
  expect(body.contactId).toMatch(/^CC-/);
  return { scanId, contactId: body.contactId as string };
}

describe('sign-in and permissions', () => {
  it('rejects bad logins with one message, whether or not the email exists', async () => {
    const wrong = await new Client().post('/auth/login', { email: admin.email, password: 'wrong password' });
    const unknown = await new Client().post('/auth/login', { email: 'nobody@example.com', password: 'wrong password' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('protects every route', async () => {
    for (const path of ['/contacts', '/contacts/export', '/scans', '/dashboard/stats', '/users', '/activity', '/settings']) {
      expect((await new Client().get(path)).status, path).toBe(401);
    }
  });

  it('keeps admin actions away from team members', async () => {
    const { contactId } = await saved(member, { fullName: 'Perm Test', emails: ['perm@example.com'] });
    const tries = [
      member.get('/users'), member.post('/users', {}), member.get('/activity'), member.put('/settings', {}),
      member.post(`/contacts/${contactId}/archive`), member.post('/contacts', {}),
    ];
    expect((await Promise.all(tries)).map((r) => r.status)).toEqual(tries.map(() => 403));
  });

  it('blocks requests that another website could send', async () => {
    const response = await fetch(`${base}/scans`, { method: 'POST', headers: { cookie: member.cookie, 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(403);
  });

  it('signs out, and ends sessions when a user is deactivated', async () => {
    const temp = await user('member');
    await temp.post('/auth/logout');
    expect((await temp.get('/auth/me')).status).toBe(401);
    const other = await user('member');
    await admin.put(`/users/${other.id}`, { active: false });
    expect((await other.get('/auth/me')).status).toBe(401);
    expect((await new Client().post('/auth/login', { email: other.email, password: PASSWORD })).status).toBe(401);
  });

  it('stops an admin removing their own access', async () => {
    expect((await admin.put(`/users/${admin.id}`, { role: 'member' })).status).toBe(422);
  });

  it('never returns password hashes', async () => {
    expect(JSON.stringify((await admin.get('/users')).body)).not.toMatch(/hash/i);
  });
});

describe('database address', () => {
  it.each([
    ['mongodb+srv://u:p@c.example.net/', 'cardcapture'], ['mongodb+srv://u:p@c.example.net', 'cardcapture'], ['mongodb+srv://u:p@c.example.net/?retryWrites=true', 'cardcapture'],
    ['mongodb+srv://u:p@c.example.net/other?retryWrites=true', undefined], ['mongodb://127.0.0.1:27017/cardcapture', undefined],
  ])('%s', (uri, name) => { expect(databaseName(uri)).toBe(name); });
});

describe('the first admin', () => {
  it('is created once, and never replaces or resets an account', async () => {
    expect(await createFirstAdmin('new@example.com', 'a long password')).toBe('exists');
    await Users.updateMany({ role: 'admin' }, { $set: { active: false } });
    try {
      expect(await createFirstAdmin('', '')).toBe('missing');
      expect(await createFirstAdmin(member.email, 'a long password')).toBe('missing');
      expect(await createFirstAdmin('new@example.com', 'a long password')).toBe('created');
      expect((await new Client().post('/auth/login', { email: 'new@example.com', password: 'a long password' })).body.role).toBe('admin');
      expect(await createFirstAdmin('new@example.com', 'another password')).toBe('exists');
    } finally {
      await Users.deleteOne({ email: 'new@example.com' });
      await Users.updateMany({ role: 'admin' }, { $set: { active: true } });
    }
  });
});

describe('phone numbers without a country code', () => {
  it.each([
    ['98765 43210', '+919876543210'], ['098765 43210', '+919876543210'], ['+91 98765 43210', '+919876543210'],
    ['07700 900123', '+447700900123'], ['020 7946 0018', '+442079460018'], ['+44 7700 900123', '+447700900123'], ['123', '123'],
  ])('%s is read as %s', (typed, expected) => { expect(phoneKey(typed)).toBe(expected); });
});

describe('photos', () => {
  it('replaces one side without touching the other', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'double' });
    await send(member, scan.id, 'front', await photo('#111'));
    const before = (await send(member, scan.id, 'back', await photo('#222'))).body.images;
    const after = (await send(member, scan.id, 'front', await photo('#333'))).body.images;
    expect(after.back.url).toBe(before.back.url);
    expect(after.front.url).not.toBe(before.front.url);
    const removed = await member.call('DELETE', `/scans/${scan.id}/images/front`);
    expect(removed.body.images.front).toBeNull();
    expect(removed.body.images.back.url).toBe(before.back.url);
  });

  it('checks real file content, not the name', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    for (const bad of [Buffer.from('<script>alert(1)</script>'), await photo('#fff', 'gif'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>'), await photo('#fff', 'jpeg', 100, 60)]) {
      expect((await send(member, scan.id, 'front', bad)).status).toBe(422);
    }
    expect((await send(member, scan.id, 'front', Buffer.alloc((config.MAX_IMAGE_MB + 1) * 1024 * 1024))).status).toBe(413);
  });

  it('the back is optional: adding it makes a two-sided card, removing it a one-sided one', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    await send(member, scan.id, 'front');
    expect((await send(member, scan.id, 'back')).body.cardType).toBe('double');
    expect((await member.call('DELETE', `/scans/${scan.id}/images/back`)).body.cardType).toBe('single');
  });

  it('reads each side as soon as its photo arrives, and not again when the card is read', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    await send(member, scan.id, 'front');
    await until(() => Scans.findById(scan.id).lean(), (s) => Boolean(s?.images.front?.read), 'early read');
    await send(member, scan.id, 'back');
    await until(() => Scans.findById(scan.id).lean(), (s) => Boolean(s?.images.back?.read), 'early read of the back');
    expect(ocr.sides).toEqual(['front', 'back']);
    await member.post(`/scans/${scan.id}/extract`);
    const done = await until(async () => (await member.get(`/scans/${scan.id}`)).body, (s) => s.status !== 'processing', 'extraction');
    expect(done).toMatchObject({ status: 'review_required', cardType: 'double' });
    expect(ocr.sides).toEqual(['front', 'back']);
  });

  it('a photo replaced while it is being read never gets the old text', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    ocr.delay = 300;
    await send(member, scan.id, 'front', await photo('#111'));
    await until(async () => ocr.busy, Boolean, 'reading started');
    const replaced = (await send(member, scan.id, 'front', await photo('#222'))).body.images.front.url as string;
    ocr.delay = 0;
    await until(() => Scans.findById(scan.id).lean(), (s) => Boolean(s?.images.front?.read), 'reading the new photo');
    const stored = (await Scans.findById(scan.id).lean())!.images.front!;
    expect(replaced).toContain(stored.key);
    expect(stored.processedKey).toMatch(/-ocr\.jpg$/);
  });

  it('will not read a card with a missing photo', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'double' });
    expect((await member.post(`/scans/${scan.id}/extract`)).status).toBe(422);
    await send(member, scan.id, 'front');
    expect((await member.post(`/scans/${scan.id}/extract`)).body.error.message).toMatch(/back/);
  });

  it('serves images only with a valid signature and session', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    const url = ((await send(member, scan.id, 'front')).body.images.front.url as string).replace('/api/v1/cardcapture', '');
    expect((await member.get(url)).status).toBe(200);
    expect((await new Client().get(url)).status).toBe(401);
    expect((await member.get(url.replace(/sig=.*/, 'sig=wrong'))).status).toBe(403);
    expect((await member.get(url.replace(/exp=\d+/, 'exp=9999999999999'))).status).toBe(403);
    expect((await member.get('/images/..%2f..%2f.env?exp=9999999999999&sig=x')).status).toBe(403);
  });

  it('repeating an offline upload does not create a second scan', async () => {
    const clientScanId = randomUUID();
    const answers = await Promise.all([1, 2, 3].map(() => member.post('/scans', { clientScanId, cardType: 'single' })));
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
  });
});

describe('review and approval', () => {
  it('saves nothing until a person approves', async () => {
    const id = await scanned(member);
    await member.put(`/scans/${id}/review`, { fields: fields({ fullName: 'Half done', emails: ['not finished@'] }) });
    const scan = (await member.get(`/scans/${id}`)).body;
    expect(scan.status).toBe('review_required');
    expect(scan.review.fields.fullName).toBe('Half done');
    expect(await Contacts.countDocuments()).toBe(0);
  });

  it('stores corrected values, several phones and emails, and who did it', async () => {
    const id = await scanned(member);
    const { body } = await approve(member, id, { fullName: 'Jane Dough', phones: [{ number: '+44 7700 900111', label: 'mobile' }, { number: '01632 960 001', label: 'office' }], emails: ['Jane@Example.com', 'jd@example.com'] });
    const c = await contact(body.contactId);
    expect(c).toMatchObject({ fullName: 'Jane Dough', emails: ['jane@example.com', 'jd@example.com'], createdBy: 'Mo Member', updatedBy: 'Mo Member', status: 'active' });
    expect(c.phones).toHaveLength(2);
    expect(c.images.front).toContain('/images/scans/');
    expect((await member.get(`/scans/${id}`)).body.status).toBe('saved');
  });

  it('rejects malformed values field by field', async () => {
    const id = await scanned(member);
    const { status, body } = await approve(member, id, { emails: ['jane@'], phones: [{ number: 'call me', label: '' }] });
    expect(status).toBe(422);
    expect(Object.keys(body.error.fields).sort()).toEqual(['emails.0', 'fullName', 'phones.0']);
  });

  it('needs front/back conflicts to be settled', async () => {
    ocr.conflicts = [{ field: 'designation', front: 'Manager', back: 'Director' }];
    const id = await scanned(member, 'double');
    expect(ocr.sides).toEqual(['front', 'back']);
    expect((await approve(member, id, { fullName: 'Jane Doe' })).body.error.fields).toHaveProperty('designation');
    expect((await approve(member, id, { fullName: 'Jane Doe', designation: 'Director' }, ['designation'])).body.contactId).toBeTruthy();
    expect(await Contacts.countDocuments()).toBe(1);
  });

  it('approving twice at once makes one contact', async () => {
    const id = await scanned(member);
    await Promise.all([1, 2, 3, 4].map(() => approve(member, id, { fullName: 'Click Happy' })));
    await until(async () => (await member.get(`/scans/${id}`)).body.contactId, Boolean, 'contact');
    expect(await Contacts.countDocuments()).toBe(1);
  });

  it('finishes a scan that was interrupted after approval', async () => {
    const id = await scanned(member);
    await Scans.collection.updateOne({ _id: id as never }, { $set: { status: 'approved', decision: { action: 'create', by: member.id, at: new Date() }, review: { fields: { ...fields({ fullName: 'Power Cut' }), company: '', website: '', otherLinks: [] }, resolvedConflicts: [], approvedBy: member.id } } });
    await recoverInterrupted(-1000);
    await recoverInterrupted(-1000);
    expect(await Contacts.countDocuments({ fullName: 'Power Cut' })).toBe(1);
  });

  it('reports a failed read, and still allows typing the details', async () => {
    ocr.status = 422;
    const id = await scanned(member);
    const scan = (await member.get(`/scans/${id}`)).body;
    expect(scan).toMatchObject({ status: 'failed', error: 'The image could not be read.' });
    expect((await approve(member, id, { fullName: 'Typed Byhand' })).body.contactId).toBeTruthy();
  });

  it('retries when the OCR service is briefly down', async () => {
    ocr.status = 500;
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    await send(member, scan.id, 'front');
    await member.post(`/scans/${scan.id}/extract`);
    await new Promise((r) => setTimeout(r, 60));
    ocr.status = 200;
    expect((await until(async () => (await member.get(`/scans/${scan.id}`)).body, (s) => s.status !== 'processing')).status).toBe('review_required');
  });
});

describe('duplicates', () => {
  const jane = { fullName: 'Jane Doe', company: 'Acme Ltd', designation: 'Buyer', emails: ['jane@acme.example'], phones: [{ number: '+44 7700 900111', label: 'mobile' }] };
  const reason = async (set: Parameters<typeof fields>[0]) => {
    const id = await scanned(member);
    const { body } = await approve(member, id, set);
    const list = (await member.get(`/scans/${id}/duplicates`)).body.matches;
    return { id, status: body.status, reason: list[0]?.reason, contact: list[0]?.contact };
  };

  it('finds matches in priority order', async () => {
    await saved(member, jane);
    expect((await reason({ fullName: 'J. D.', emails: ['JANE@acme.example'], phones: jane.phones })).reason).toBe('Same email address');
    expect((await reason({ fullName: 'Other', phones: [{ number: '07700 900 111', label: '' }] })).reason).toBe('Same phone number');
    expect((await reason({ fullName: 'JANE DOE', company: 'Acme Limited' })).reason).toBe('Same name and company');
    expect((await reason({ fullName: 'Jane Does', company: 'Acme' })).reason).toBe('Similar name and company');
    expect(await Contacts.countDocuments()).toBe(1);
  });

  it('does not flag a similar name at another company', async () => {
    await saved(member, jane);
    expect((await reason({ fullName: 'Jane Does', company: 'Zenith Shipping' })).status).not.toBe('duplicate_review');
    expect((await reason({ fullName: 'Jane Doe', company: 'Borealis' })).status).not.toBe('duplicate_review');
  });

  it('updates only the chosen fields and keeps history', async () => {
    const first = await saved(member, jane);
    const other = await user('member', undefined, 'Olu Other');
    const id = await scanned(other);
    await approve(other, id, { ...jane, designation: 'Head Buyer', city: 'Leeds', phones: [{ number: '01632 960 001', label: 'office' }, { number: '07700 900111', label: '' }] });
    const match = (await other.get(`/scans/${id}/duplicates`)).body.matches[0].contact;
    const decision = { action: 'update', contactId: match.id, contactRev: match.rev, choices: { designation: 'new', phones: 'both', city: 'old' } };
    const answers = await Promise.all([1, 2].map(() => other.post(`/scans/${id}/duplicate-decision`, decision)));
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    const c = await contact(first.contactId);
    expect(c).toMatchObject({ designation: 'Head Buyer', city: '', createdBy: 'Mo Member', updatedBy: 'Olu Other', rev: 2 });
    expect(c.phones.map((p: { number: string }) => p.number)).toEqual(['+44 7700 900111', '01632 960 001']);
    expect(c.scans.map((s: { id: string }) => s.id).sort()).toEqual([first.scanId, id].sort());
    expect(c.scans.every((s: { images: { front: string } }) => s.images.front)).toBe(true);
    const log = (await other.get(`/contacts/${first.contactId}/activity`)).body;
    expect(log[0]).toMatchObject({ action: 'contact.updated', by: 'Olu Other', details: { scanId: id, changes: { designation: { from: 'Buyer', to: 'Head Buyer' } } } });
    expect(await Contacts.countDocuments()).toBe(1);
  });

  it('can keep both as separate contacts', async () => {
    const first = await saved(member, jane);
    const { id } = await reason(jane);
    const { body } = await member.post(`/scans/${id}/duplicate-decision`, { action: 'create' });
    expect(body.contactId).not.toBe(first.contactId);
    expect(await Contacts.countDocuments()).toBe(2);
  });

  it('cancel keeps the scan for later', async () => {
    await saved(member, jane);
    const { id } = await reason(jane);
    expect((await member.post(`/scans/${id}/duplicate-decision`, { action: 'cancel' })).body).toMatchObject({ status: 'review_required', review: { fields: { fullName: 'Jane Doe' } } });
    expect(await Contacts.countDocuments()).toBe(1);
    expect(await DuplicateReviews.countDocuments({ scanId: id, status: 'cancelled' })).toBe(1);
  });

  it('refuses to overwrite a contact that changed meanwhile', async () => {
    const { contactId } = await saved(member, jane);
    const { id, contact: seen } = await reason(jane);
    await admin.put(`/contacts/${contactId}`, { rev: seen.rev, fields: { ...jane, city: 'York' } });
    const answer = await member.post(`/scans/${id}/duplicate-decision`, { action: 'update', contactId, contactRev: seen.rev, choices: { designation: 'new' } });
    expect(answer.body.error.code).toBe('stale');
    expect((await contact(contactId)).city).toBe('York');
  });

  it('checks again when a contact is edited by hand', async () => {
    await saved(member, jane);
    const second = await saved(member, { fullName: 'Bo Reed', emails: ['bo@reed.example'] });
    const edit = { rev: 1, fields: fields({ fullName: 'Bo Reed', emails: ['jane@acme.example'] }) };
    expect((await member.put(`/contacts/${second.contactId}`, edit)).body.error).toMatchObject({ code: 'duplicates', matches: [{ reason: 'Same email address' }] });
    expect((await member.put(`/contacts/${second.contactId}`, { ...edit, ignoreDuplicates: true })).status).toBe(200);
  });
});

describe('contacts', () => {
  it('are shared, searchable and filterable', async () => {
    const a = await saved(member, { fullName: 'Zoë Ålund', company: 'North (UK) Ltd', category: 'Client', emails: ['zoe@north.example'], phones: [{ number: '+44 7700 900222', label: '' }] });
    await saved(admin, { fullName: 'Ben Kay', company: 'South', category: 'Supplier' });
    const find = async (q: string) => (await admin.get(`/contacts?${q}`)).body.contacts.map((c: { fullName: string }) => c.fullName);
    for (const q of ['search=zoë', 'search=north%20(', 'search=zoe@', 'search=07700%20900222', 'search=900222', 'category=Client', `userId=${member.id}`, 'company=north', `search=${a.contactId}`]) expect(await find(q), q).toEqual(['Zoë Ålund']);
    expect(await find('search=.*')).toEqual([]);
    expect(await find('cardType=double')).toEqual([]);
    expect(await find(`from=${new Date(Date.now() + 1e6).toISOString()}`)).toEqual([]);
    expect(await find('sort=name')).toEqual(['Ben Kay', 'Zoë Ålund']);
  });

  it('archive hides without deleting, and can be undone', async () => {
    const { contactId } = await saved(member, { fullName: 'Old Friend' });
    await admin.post(`/contacts/${contactId}/archive`);
    expect((await admin.get('/contacts')).body.total).toBe(0);
    expect((await admin.get('/contacts?status=archived')).body.total).toBe(1);
    await admin.post(`/contacts/${contactId}/restore`);
    expect((await admin.get('/contacts')).body.total).toBe(1);
  });

  it('two people editing at once cannot overwrite each other', async () => {
    const { contactId } = await saved(member, { fullName: 'Race Car' });
    const edit = (city: string) => member.put(`/contacts/${contactId}`, { rev: 1, fields: fields({ fullName: 'Race Car', city }) });
    expect((await Promise.all([edit('A'), edit('B')])).map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('exports safely to CSV', async () => {
    await saved(member, { fullName: '=HYPERLINK("http://evil.example")', company: 'Comma, "Quote" Ltd', phones: [{ number: '+44 7700 900333', label: '' }] });
    const { body, headers } = await member.get('/contacts/export');
    expect(headers.get('content-type')).toContain('text/csv');
    expect(body).toContain(`"'=HYPERLINK(""http://evil.example"")"`);
    expect(body).toContain('"Comma, ""Quote"" Ltd"');
    expect(body).toContain(',+44 7700 900333,');
    expect(await Activities.countDocuments({ action: 'contacts.exported' })).toBeGreaterThan(0);
  });

  it('admins can add one by hand, once', async () => {
    const body = { requestId: randomUUID(), fields: fields({ fullName: 'Hand Made' }) };
    const [a, b] = [await admin.post('/contacts', body), await admin.post('/contacts', body)];
    expect(a.body.id).toBe(b.body.id);
    expect(await Contacts.countDocuments()).toBe(1);
  });
});

describe('scan history', () => {
  it('shows members their own scans and admins everything', async () => {
    const mine = await scanned(member);
    const theirs = await scanned(admin);
    expect((await member.get('/scans')).body.scans.map((s: { id: string }) => s.id)).toEqual([mine]);
    expect((await admin.get('/scans')).body.total).toBe(2);
    expect((await member.get(`/scans/${theirs}`)).status).toBe(404);
    expect((await approve(member, theirs, { fullName: 'Nope' })).status).toBe(404);
    expect((await member.get(`/scans?userId=${admin.id}`)).status).toBe(403);
  });
  it('feeds the dashboard', async () => {
    await scanned(member);
    expect((await member.get('/dashboard/stats')).body).toMatchObject({ scannedToday: 1, pendingReviews: 1, totalContacts: 0 });
  });
});

describe('deleting', () => {
  const folder = async (scanId: string) => (config.PHOTO_STORAGE === 'database' ? (await Photos.countDocuments({ _id: { $regex: scanId } })) > 0 : existsSync(path.join(config.STORAGE_DIR, 'scans', scanId)));

  it('lists carry their own tiny pictures, and still show scans made before those existed', async () => {
    const scanId = await scanned(member);
    const picture = async () => (await member.get('/scans')).body.scans[0].thumbnail as string;
    expect(await picture()).toMatch(/^data:image\/jpeg;base64,/);
    await Scans.updateOne({ _id: scanId }, { $unset: { 'images.front.thumbnail': '' } });
    expect(await picture()).toContain(`/images/scans/${scanId}/`);
  });

  it('shows a new name at once after someone is renamed', async () => {
    const other = await user('member');
    await scanned(other);
    expect((await admin.get('/scans')).body.scans[0].by).toBe('Mo Member');
    await admin.put(`/users/${other.id}`, { name: 'New Name' });
    expect((await admin.get('/scans')).body.scans[0].by).toBe('New Name');
  });

  it('removes a contact, its scans, photos and personal log entries, and nothing else', async () => {
    const gone = await saved(member, { fullName: 'Wrong Card', emails: ['wrong@example.com'] });
    const second = await scanned(member);
    await approve(member, second, { fullName: 'Wrong Card', emails: ['wrong@example.com'] });
    await member.post(`/scans/${second}/duplicate-decision`, { action: 'update', contactId: gone.contactId, contactRev: 1, choices: {} });
    const kept = await saved(member, { fullName: 'Right Card' });
    expect(await Promise.all([gone.scanId, second, kept.scanId].map(folder))).toEqual([true, true, true]);
    expect((await member.post('/contacts/delete', { ids: [gone.contactId] })).status).toBe(403);
    expect((await admin.post('/contacts/delete', { ids: [gone.contactId, 'CC-NOTHERE1'] })).body).toEqual({ deleted: 1 });
    expect(await Promise.all([gone.scanId, second, kept.scanId].map(folder))).toEqual([false, false, true]);
    expect((await admin.get(`/contacts/${gone.contactId}`)).status).toBe(404);
    expect((await admin.get('/contacts')).body.contacts.map((c: { fullName: string }) => c.fullName)).toEqual(['Right Card']);
    expect((await admin.get('/scans')).body.scans.map((s: { id: string }) => s.id)).toEqual([kept.scanId]);
    expect(await Activities.countDocuments({ entity: { $in: ['contact', 'scan'] }, entityId: { $in: [gone.contactId, gone.scanId, second] } })).toBe(0);
    expect(await Activities.countDocuments({ action: 'contact.deleted', entityId: gone.contactId })).toBe(1);
  });

  it('lets people delete their own unsaved scans only', async () => {
    const mine = await scanned(member);
    const theirs = await scanned(admin);
    expect((await member.call('DELETE', `/scans/${theirs}`)).status).toBe(404);
    expect((await member.call('DELETE', `/scans/${mine}`)).status).toBe(204);
    expect(await Promise.all([mine, theirs].map(folder))).toEqual([false, true]);
    const { scanId } = await saved(member, { fullName: 'Shared Now' });
    expect((await member.call('DELETE', `/scans/${scanId}`)).status).toBe(403);
    expect(await folder(scanId)).toBe(true);
  });

  it('deleting one scan of a contact keeps the contact and its other photo', async () => {
    const { scanId, contactId } = await saved(member, { fullName: 'Two Scans', emails: ['two@example.com'] });
    const second = await scanned(member);
    await approve(member, second, { fullName: 'Two Scans', emails: ['two@example.com'] });
    await member.post(`/scans/${second}/duplicate-decision`, { action: 'update', contactId, contactRev: 1, choices: {} });
    await admin.call('DELETE', `/scans/${second}`);
    const c = await contact(contactId);
    expect(c.scans.map((s: { id: string }) => s.id)).toEqual([scanId]);
    expect(c.images.front).toContain(scanId);
    await admin.call('DELETE', `/scans/${scanId}`);
    expect(await contact(contactId)).toMatchObject({ fullName: 'Two Scans', scans: [], images: { front: '', back: '' } });
  });

  it('leaves no files when a card is deleted while it is being read', async () => {
    const { body: scan } = await member.post('/scans', { clientScanId: randomUUID(), cardType: 'single' });
    await send(member, scan.id, 'front');
    ocr.delay = 300;
    await member.post(`/scans/${scan.id}/extract`);
    await until(async () => ocr.busy, Boolean, 'the OCR request');
    expect((await member.call('DELETE', `/scans/${scan.id}`)).status).toBe(204);
    await until(async () => ocr.busy, (b) => !b, 'the OCR reply');
    await new Promise((r) => setTimeout(r, 200));
    ocr.delay = 0;
    expect(await folder(scan.id)).toBe(false);
  });

  it('exports only the selected contacts', async () => {
    const a = await saved(member, { fullName: 'Picked One' });
    await saved(member, { fullName: 'Left Out' });
    const { body } = await member.get(`/contacts/export?ids=${a.contactId}`);
    expect(body).toContain('Picked One');
    expect(body).not.toContain('Left Out');
  });

  it('tidies records from the version with Google Sheets', async () => {
    const { scanId, contactId } = await saved(member, { fullName: 'Older Data' });
    await Scans.collection.updateOne({ _id: scanId as never }, { $set: { status: 'sync_pending' } });
    await Contacts.collection.updateOne({ _id: contactId as never }, { $set: { sheetSyncStatus: 'pending' } });
    await upgradeData();
    expect((await member.get(`/scans/${scanId}`)).body.status).toBe('saved');
    expect(await Contacts.collection.findOne({ _id: contactId as never })).not.toHaveProperty('sheetSyncStatus');
  });
});

describe('settings and errors', () => {
  it('validates and saves settings', async () => {
    expect((await admin.put('/settings', { categories: ['A', 'A', 'B'] })).body.categories).toEqual(['A', 'B']);
    expect((await member.get('/settings')).body).toEqual({ categories: ['A', 'B'] });
    expect((await member.get('/categories')).body).toEqual(['A', 'B']);
  });
  it('gives safe errors for bad input', async () => {
    expect((await member.post('/scans', { clientScanId: 'x', cardType: 'triple' })).status).toBe(422);
    expect((await member.get('/contacts?page=-1')).status).toBe(422);
    expect((await member.get('/contacts/CC-NOPE')).status).toBe(404);
    expect((await member.get('/contacts?search[$ne]=x')).status).toBeLessThan(500);
    expect((await member.post('/auth/login', { email: { $gt: '' }, password: 'x' })).status).toBe(422);
    expect((await member.get('/nothing-here')).status).toBe(404);
    expect(await Users.countDocuments()).toBeGreaterThan(0);
  });
});
