/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * npm run test:e2e: drives the built app in Chrome, with the real OCR service, a real MongoDB test database,
 * and a simulated camera. Synthetic cards only.
 * Needs: npm run build here and in the frontend folder. Screenshots go to storage/e2e.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Page } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '../..');
const shots = path.join(root, 'storage/e2e');
const cards = path.join(root, 'test-data/cards');
mkdirSync(shots, { recursive: true });
Object.assign(process.env, {
  NODE_ENV: 'test', APP_SECRET: 'e2e-secret-e2e-secret-e2e-secret-1234', STORAGE_DIR: 'storage/test', OCR_URL: 'http://127.0.0.1:18002', OCR_SERVICE_TOKEN: 'e2e-token',
  MONGODB_URI: process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/cardcapture_test_e2e',
  PHOTO_STORAGE: 'database', DEFAULT_PHONE_REGION: 'GB,IN',
});

const { chromium } = await import('playwright-core');
const { default: mongoose } = await import('mongoose');
const { default: sharp } = await import('sharp');
const { createApp } = await import('../../src/app.js');
const { config } = await import('../../src/config.js');
const { connect, Contacts, Photos, Scans, Users } = await import('../../src/db/models.js');
const { hashPassword } = await import('../../src/lib/crypto.js');
const { ocrQueue } = await import('../../src/services/queues.js');
const { processScan } = await import('../../src/services/scans.js');

let passed = 0;
const problems: string[] = [];
async function test(name: string, work: () => Promise<void>) {
  try {
    await work();
    passed++;
    console.log(`  ok    ${name}`);
  } catch (error) {
    problems.push(name);
    console.log(`  FAIL  ${name}\n        ${(error as Error).message.split('\n').slice(0, 6).join('\n        ')}`);
    await page.screenshot({ path: path.join(shots, `FAIL-${problems.length}.png`), fullPage: true }).catch(() => {});
  }
}
function check(ok: unknown, message: string) { if (!ok) throw new Error(message); }
function same(actual: unknown, expected: unknown, what: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
async function until(ok: () => Promise<unknown> | unknown, what: string, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) if (await ok()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

// ---------------------------------------------------------------- services
console.log('Starting the OCR service, database and app');
const ocr = spawn(process.execPath, [path.join(root, 'scripts/ocr.mjs')], { stdio: 'ignore', env: process.env });
await until(() => fetch('http://127.0.0.1:18002/health').then((r) => r.ok, () => false), 'the OCR service', 120);
if (!/test/.test(config.MONGODB_URI)) throw new Error('Not a test database');
await connect(config.MONGODB_URI);
await mongoose.connection.dropDatabase();
await Promise.all(Object.values(mongoose.models).map((m) => m.createIndexes()));
const passwordHash = await hashPassword('correct horse battery');
await Users.create([{ email: 'ada@example.com', name: 'Ada Admin', role: 'admin', passwordHash }, { email: 'mo@example.com', name: 'Mo Member', role: 'member', passwordHash }]);
ocrQueue.start(processScan);
const server = createApp().listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://localhost:${(server.address() as AddressInfo).port}`;

// The simulated camera shows the front of a card for two seconds, then the back, over and over.
const still = async (name: string) => sharp(path.join(cards, name)).resize(1280, 720, { fit: 'cover' }).jpeg({ quality: 88 }).toBuffer();
const camera = path.join(shots, 'camera.mjpeg');
writeFileSync(camera, Buffer.concat([...Array(60).fill(await still('04_front_photo.jpg')), ...Array(60).fill(await still('04_back_photo.jpg'))]));

const browser = await chromium.launch({
  channel: 'chrome', headless: !process.argv.includes('--show'),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${camera}`],
});
const consoleErrors: string[] = [];
async function open(options: Parameters<typeof browser.newContext>[0] = {}) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: 'en-GB', permissions: ['camera'], ...options });
  const p = await context.newPage();
  p.setDefaultTimeout(15_000);
  const watch = (q: Page) => {
    q.on('pageerror', (e) => consoleErrors.push(e.message));
    q.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });
  };
  watch(p);
  context.on('page', watch);
  return p;
}
async function signIn(p: Page, email: string) {
  await p.goto(url);
  await p.getByLabel('Email address').fill(email);
  await p.getByLabel('Password').fill('correct horse battery');
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.locator('h1:text-is("Dashboard"), .cc-scanner').first().waitFor(); // phones open on the camera
}
const shot = async (p: Page, name: string, fullPage = true) => { await p.waitForTimeout(250); await p.screenshot({ path: path.join(shots, `${name}.png`), fullPage }); };
/** The whole table shows without scrolling sideways. */
const fits = async (p: Page) => { const extra = await p.locator('.lh-table-wrapper').evaluate((e) => e.scrollWidth - e.clientWidth); check(extra <= 0, `The table is ${extra}px too wide`); };
/** Choose a photo from the gallery for the side the scanner is waiting for. */
const upload = (p: Page, name: string) => p.getByTestId('gallery').setInputFiles(path.join(cards, `${name}.jpg`));
async function capture(p: Page, front: string, back?: string) {
  await p.goto(`${url}/scan`);
  await upload(p, front);
  await p.getByRole('heading', { name: 'Front captured' }).waitFor();
  if (back) await addBack(p, 'gallery', back); // the front came from the gallery, so the back does too

  await p.getByRole('button', { name: 'Save card' }).click();
}
/** Tapping + opens the same place the front came from at once: no second choice to make. */
async function addBack(p: Page, from: 'gallery' | 'phone-camera', name: string) {
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: 'Add the back of the card' }).click()]);
  same(await chooser.element().getAttribute('data-testid'), from, 'where the back is taken from');
  await chooser.setFiles(path.join(cards, `${name}.jpg`));
  await p.getByRole('heading', { name: 'Front and back captured' }).waitFor();
}
async function scan(p: Page, front: string, back?: string) {
  await capture(p, front, back);
  await reviewing(p);
}
const reviewing = (p: Page) => p.getByRole('heading', { name: 'Check the details' }).waitFor({ timeout: 60_000 });
const value = (p: Page, label: string) => p.getByLabel(label, { exact: true }).inputValue();
const values = (p: Page, prefix: string) => p.locator(`input[aria-label^="${prefix}"]`).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
const digits = (list: string[]) => list.map((v) => v.replace(/\D/g, ''));
const approve = (p: Page) => p.getByRole('button', { name: 'Save contact' }).click();
const possibleMatch = (p: Page) => p.getByRole('heading', { name: 'Already in your contacts?' }).waitFor();
const thumb = (p: Page, i: number) => p.locator('.cc-scanner-thumb img').nth(i).getAttribute('src');
/** Wait until the simulated camera shows the wanted side: the front is white in the middle, the back is green. */
const showing = (p: Page, side: 'front' | 'back') => p.waitForFunction((wanted) => {
  const v = document.querySelector<HTMLVideoElement>('video');
  if (!v?.videoWidth) return false;
  const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
  const g = c.getContext('2d')!;
  g.drawImage(v, v.videoWidth * 0.35, v.videoHeight * 0.32, 20, 10, 0, 0, 1, 1);
  const is = g.getImageData(0, 0, 1, 1).data[0]! > 150 ? 'front' : 'back';
  const w = window as unknown as { last?: string };
  const fresh = is === wanted && w.last !== undefined && w.last !== wanted; // just changed, so it stays for two seconds
  w.last = is;
  return fresh;
}, side, { polling: 50 });

let page = await open();
const admin = page;
console.log('Running the browser tests');
try {
  await test('sign in, and a wrong password is refused', async () => {
    await page.goto(url);
    await page.getByLabel('Email address').fill('ada@example.com');
    await page.getByLabel('Password').fill('wrong password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByText('The email or password is not right.').waitFor();
    await shot(page, '01-login');
    await signIn(page, 'ada@example.com');
    await page.getByRole('link', { name: 'Scan a card' }).waitFor(); // computers open on the dashboard
    await shot(page, '02-dashboard-empty');
  });

  await test('single-sided upload: every field on the card is read, with two phone numbers', async () => {
    await scan(page, '01_photo');
    await shot(page, '05-review');
    same([await value(page, 'Full name'), await value(page, 'Company'), await value(page, 'Designation'), await value(page, 'City'), await value(page, 'Country')],
      ['Eleanor Whitcombe', 'Northgate Foods Ltd', 'Senior Procurement Manager', 'Leeds', 'United Kingdom'], 'fields');
    same((await values(page, 'Phone number')).length, 2, 'phone numbers');
    same(await values(page, 'Email address'), ['eleanor.whitcombe@northgatefoods.example'], 'emails');
  });

  await test('nothing is saved before approval, and corrections are what gets saved', async () => {
    same(await Contacts.countDocuments(), 0, 'contacts before approval');
    await page.getByLabel('Designation', { exact: true }).fill('Head of Procurement');
    await page.getByLabel('Email address 1', { exact: true }).fill('not-an-email');
    await approve(page);
    await page.locator('.cc-field-error').first().waitFor();
    same(await Contacts.countDocuments(), 0, 'contacts after a refused approval');
    await page.getByLabel('Email address 1', { exact: true }).fill('eleanor.whitcombe@northgatefoods.example');
    await approve(page);
    await page.getByRole('heading', { name: 'Contact saved' }).waitFor();
    const contact = await Contacts.findOne().lean();
    same([contact!.fullName, contact!.designation], ['Eleanor Whitcombe', 'Head of Procurement'], 'saved contact');
    await shot(page, '06-saved');
  });

  await test('camera capture: the front is read while the back is taken', async () => {
    await page.goto(`${url}/scan`);
    await page.getByText('Front of the card', { exact: true }).waitFor();
    await showing(page, 'front');
    await shot(page, '07-camera', false);
    await showing(page, 'front');
    await page.getByRole('button', { name: 'Take photo' }).click();
    await page.getByRole('heading', { name: 'Front captured' }).waitFor();
    await shot(page, '08-front-captured', false);
    await page.getByRole('button', { name: 'Add the back of the card' }).click();
    await page.getByText('Back of the card', { exact: true }).waitFor();
    // The server reads the front while the back is being photographed.
    await until(() => Scans.exists({ status: 'draft', 'images.front.read': { $ne: null } }), 'the front to be read early', 60);
    await showing(page, 'back');
    await shot(page, '08b-camera-back', false);
    await page.getByRole('button', { name: 'Take photo' }).click();
    await page.getByRole('heading', { name: 'Front and back captured' }).waitFor();
    await shot(page, '09-scanner-double', false);
  });

  await test('front and back are retaken and removed separately', async () => {
    // Compared on the server: the front is sent once, the new back replaces the old one.
    const draft = () => Scans.findOne({ status: 'draft' }).sort({ createdAt: -1 }).lean();
    await until(async () => (await draft())?.images.back, 'both photos on the server');
    const before = (await draft())!;
    await page.getByRole('button', { name: 'Remove the back photo' }).click();
    await page.getByRole('heading', { name: 'Front captured' }).waitFor();
    await page.getByRole('button', { name: 'Add the back of the card' }).click();
    await upload(page, '04_back_photo');
    await page.getByRole('heading', { name: 'Front and back captured' }).waitFor();
    await until(async () => { const b = (await draft())?.images.back?.key; return b && b !== before.images.back!.key; }, 'the new back photo on the server');
    same((await draft())!.images.front!.key, before.images.front!.key, 'front photo');
    check(await thumb(page, 1), 'No back preview');
    await page.getByRole('button', { name: 'Save card' }).click();
    await reviewing(page);
    await shot(page, '10-review-double');
    same([await value(page, 'Full name'), await value(page, 'Company'), await value(page, 'City')], ['Marcus Oyelaran', 'Vantage Logistics Group', 'Bristol'], 'merged fields');
    same(await value(page, 'Designation'), 'Sales Executive', 'job title');
    same((await values(page, 'Phone number')).length, 2, 'phones from both sides');
    await approve(page);
    await page.getByRole('heading', { name: 'Contact saved' }).waitFor();
    same(await Contacts.countDocuments({ fullName: 'Marcus Oyelaran' }), 1, 'contacts for one two-sided card');
  });

  await test('a disagreement between front and back must be settled by the user', async () => {
    await scan(page, '06_front', '06_back');
    check(await page.locator('.cc-conflict.is-open').count(), 'No conflict was shown');
    await shot(page, '11-conflict');
    const before = await Contacts.countDocuments();
    await approve(page);
    await page.waitForTimeout(600);
    same(await Contacts.countDocuments(), before, 'contacts while a conflict is open');
    while (await page.locator('.cc-conflict.is-open').count()) await page.locator('.cc-conflict.is-open input').first().check();
    await approve(page);
    await page.getByRole('heading', { name: 'Contact saved' }).waitFor();
  });

  await test('missing details are marked and never invented', async () => {
    await scan(page, '05_flat');
    same([await value(page, 'Full name'), await value(page, 'Company'), await value(page, 'Website'), await value(page, 'Address')], ['Hannah Lindqvist', '', '', ''], 'fields');
    same(await values(page, 'Email address'), [], 'emails');
    check((await page.getByText('Not found on the card').count()) >= 5, 'Missing fields are not marked');
    await shot(page, '12-review-missing');
  });

  await test('replacing the photo from the review page reads the card again', async () => {
    await page.getByTestId('replace-front').setInputFiles(path.join(cards, '02_photo.jpg'));
    await until(async () => (await page.getByLabel('Full name', { exact: true }).count()) && (await value(page, 'Full name')) === 'Tomas Petrauskas', 'the new reading', 60);
    same((await values(page, 'Email address')).sort(), ['sales@balticharvest.example', 'tomas@balticharvest.example'], 'two emails');
    same(digits(await values(page, 'Phone number')).sort(), ['37052123456', '37061234567'], 'two phones');
    await approve(page);
    await page.getByRole('heading', { name: 'Contact saved' }).waitFor();
  });

  await test('duplicate: update the existing contact, choosing each field', async () => {
    const before = await Contacts.findOne({ fullName: 'Eleanor Whitcombe' }).lean();
    await scan(page, '01_flat');
    await page.getByLabel('City', { exact: true }).fill('York');
    await page.getByLabel('Department', { exact: true }).fill('Purchasing');
    await approve(page);
    await possibleMatch(page);
    await page.getByText('Same email', { exact: false }).first().waitFor();
    await shot(page, '13-duplicate');
    await page.getByRole('button', { name: 'Update the existing contact instead' }).click();
    await page.getByLabel('Which city to keep').selectOption('new');
    await shot(page, '13b-duplicate-update');
    await page.getByRole('button', { name: 'Update this contact' }).click();
    await page.getByRole('heading', { name: 'Contact updated' }).waitFor();
    const after = await Contacts.findById(before!._id).lean();
    same([after!.city, after!.department, after!.designation], ['York', 'Purchasing', 'Head of Procurement'], 'updated contact');
    same(await Contacts.countDocuments({ fullName: 'Eleanor Whitcombe' }), 1, 'contacts');
  });

  await test('contact page: both scans, images, changes, and editing', async () => {
    await page.getByRole('link', { name: 'View contact' }).click();
    await page.getByRole('heading', { name: 'Scan history' }).waitFor();
    await page.getByText('Updated this contact', { exact: false }).waitFor();
    same(await page.locator('.cc-scan-entry').count(), 2, 'scans');
    await until(() => page.locator('.cc-photos img').first().evaluate((i) => (i as HTMLImageElement).naturalWidth > 0), 'the card image');
    await shot(page, '14-contact');
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('State', { exact: true }).fill('North Yorkshire');
    await page.getByRole('button', { name: 'Save contact' }).click();
    await page.getByText('North Yorkshire').first().waitFor();
  });

  await test('duplicate: going back keeps the scan, then keep it as a new contact', async () => {
    await scan(page, '10_upside_down');
    same(await value(page, 'Full name'), 'Eleanor Whitcombe', 'name on an upside-down photo');
    const address = page.url();
    await approve(page);
    await page.getByRole('button', { name: 'Back to the details' }).click();
    await reviewing(page);
    same(await Scans.countDocuments({ _id: address.split('/').pop(), status: 'review_required' }), 1, 'kept scan');
    await approve(page);
    await page.getByRole('button', { name: 'Keep as new contact' }).click();
    await page.getByRole('heading', { name: 'Contact saved' }).waitFor();
    same(await Contacts.countDocuments({ fullName: 'Eleanor Whitcombe' }), 2, 'contacts');
  });

  await test('duplicate: remove the card, and nothing is saved', async () => {
    await scan(page, '01_photo');
    const id = page.url().split('/').pop()!;
    const before = await Contacts.countDocuments();
    await approve(page);
    await possibleMatch(page);
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Remove this card' }).click();
    await page.getByRole('heading', { name: 'Front captured' }).or(page.getByText('Front of the card', { exact: true })).first().waitFor();
    same([await Contacts.countDocuments(), await Scans.countDocuments({ _id: id }), await Photos.countDocuments({ _id: { $regex: id } })], [before, 0, 0], 'after removing');
  });

  await test('a photo quality warning does not block the scan', async () => {
    const drafts = await Scans.countDocuments({ status: 'draft' });
    await page.goto(`${url}/scan`);
    await upload(page, '07_blurry');
    await page.locator('.cc-scanner-advice').first().waitFor();
    check(await page.getByRole('button', { name: 'Save card' }).isEnabled(), 'The warning blocked the scan');
    await shot(page, '15-quality-warning', false);
    await page.getByRole('button', { name: 'Remove the front photo' }).click();
    await page.locator('.cc-scanner').getByRole('link', { name: 'Dashboard' }).click();
    // Leaving without saving leaves nothing on the server.
    await until(async () => (await Scans.countDocuments({ status: 'draft' })) === drafts, 'the unsaved scan to be removed');
  });

  await test('a large phone photo is made smaller before it is uploaded', async () => {
    const big = await sharp(path.join(cards, '01_photo.jpg')).resize(4600, 3450, { fit: 'cover' }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
    check(big.length > 4 * 1024 * 1024, `The test photo is only ${big.length} bytes`);
    await page.goto(`${url}/scan`);
    const sent = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/images'));
    await page.getByTestId('gallery').setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: big });
    check((await sent).ok(), 'The upload was refused');
    await page.getByRole('button', { name: 'Save card' }).click();
    const scan = await Scans.findOne().sort({ createdAt: -1 }).lean();
    same(scan?.images.front?.width, 2400, 'photo width');
    const size = (await Photos.findById(scan!.images.front!.key))!.data.length;
    check(size <= 1024 * 1024, `The uploaded photo is ${size} bytes`);
    await page.getByRole('button', { name: 'Save contact' }).waitFor({ timeout: 60_000 });
    await Scans.deleteOne({ _id: scan!._id });
    await Photos.deleteMany({ _id: { $regex: scan!._id } });
  });

  await test('search and filters', async () => {
    await page.goto(`${url}/contacts`);
    await page.locator('tbody tr').nth(4).waitFor();
    await shot(page, '17-contacts');
    await fits(page);
    await page.getByLabel('Search contacts').fill('07700 900321');
    await until(async () => (await page.locator('tbody tr').count()) === 1, 'one result for a phone number');
    await page.getByText('Marcus Oyelaran').waitFor();
    await page.getByRole('button', { name: 'Clear' }).click();
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByLabel('Card type').selectOption('double');
    await until(async () => (await page.locator('tbody tr').count()) === 2, 'two double-sided contacts');
    await page.waitForTimeout(600);
    same(await page.locator('tbody tr').count(), 2, 'results a moment later');
    await shot(page, '18-contacts-filters');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export all' }).click()]);
    check(download.suggestedFilename().endsWith('.csv'), 'No CSV file');
  });

  await test('export and delete selected contacts', async () => {
    await page.goto(`${url}/contacts`);
    await page.getByLabel('Select Marcus Oyelaran').check();
    await page.getByLabel('Select Sofia Marchetti').check();
    await page.getByText('2 contacts selected').waitFor();
    await shot(page, '18b-contacts-selected');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export selected' }).click()]);
    const csv = readFileSync(await download.path(), 'utf8');
    same([csv.trim().split('\r\n').length, csv.includes('Marcus Oyelaran'), csv.includes('Sofia Marchetti'), csv.includes('Eleanor')], [3, true, true, false], 'exported rows');
    await page.getByLabel('Select Marcus Oyelaran').uncheck();
    const sofia = await Scans.findOne({ 'review.fields.fullName': 'Sofia Marchetti' }).lean();
    const photos = () => Photos.countDocuments({ _id: { $regex: sofia!._id } });
    check(await photos(), 'The photos should exist before deleting');
    page.once('dialog', (d) => void d.dismiss());
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(400);
    same(await Contacts.countDocuments({ fullName: 'Sofia Marchetti' }), 1, 'contacts after answering no');
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByText('1 contact deleted').waitFor();
    same([await Contacts.countDocuments({ fullName: 'Sofia Marchetti' }), await Scans.countDocuments({ _id: sofia!._id }), await photos()], [0, 0, 0], 'after deleting');
  });

  await test('delete an unwanted scan from the history', async () => {
    await scan(page, '05_flat');
    const id = page.url().split('/').pop()!;
    await page.goto(`${url}/history`);
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('row', { name: new RegExp(id) }).getByRole('button', { name: 'Delete' }).click();
    await page.getByText('Card deleted').waitFor();
    same([await Scans.countDocuments({ _id: id }), await Photos.countDocuments({ _id: { $regex: id } })], [0, 0], 'scan and photos');
  });

  await test('admin pages: history, settings, add a team member', async () => {
    await page.goto(`${url}/history`);
    await page.locator('tbody tr').first().waitFor();
    await shot(page, '19-history');
    await fits(page);
    await page.goto(`${url}/settings`);
    await page.getByText('Running', { exact: true }).waitFor();
    await shot(page, '20-settings');
    await page.getByRole('button', { name: 'Add user' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Tess Team');
    await dialog.getByLabel('Email address').fill('tess@example.com');
    await dialog.getByLabel('Password').fill('another good password');
    await shot(page, '21-add-user', false);
    await dialog.getByRole('button', { name: 'Add user' }).click();
    await page.getByText('Tess Team can now sign in').waitFor();
    await page.goto(url);
    await page.getByText('Recent scans').waitFor();
    await shot(page, '22-dashboard');
  });

  await test('team member on a phone: shared contacts, no admin tools, nothing wider than the screen', async () => {
    page = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await signIn(page, 'mo@example.com');
    await page.getByText('Front of the card', { exact: true }).waitFor();
    check(page.url().endsWith('/scan'), 'Phones should open on the camera');
    await shot(page, 'm0-opens-on-camera', false);
    await page.locator('.cc-scanner').getByRole('link', { name: 'Dashboard' }).click();
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
    for (const [name, where] of [['dashboard', '/'], ['scanner', '/scan'], ['contacts', '/contacts'], ['history', '/history'], ['settings', '/settings']] as const) {
      await page.goto(url + where);
      await page.waitForLoadState('networkidle');
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(extra <= 0, `${where} is ${extra}px too wide`);
      await shot(page, `m1-${name}`);
    }
    same(await page.getByRole('heading', { name: 'Team' }).count(), 0, 'team settings');
    await page.goto(`${url}/contacts`);
    await until(async () => (await page.locator('tbody tr').count()) === (await Contacts.countDocuments()), 'the shared contacts');
    await page.getByRole('link', { name: 'Marcus Oyelaran' }).click();
    await page.getByRole('heading', { name: 'Marcus Oyelaran' }).waitFor();
    same(await page.getByRole('button', { name: 'Archive' }).count(), 0, 'archive button');
    await shot(page, 'm2-contact');
    check((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, 'The contact page is too wide');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.waitForTimeout(300);
    await shot(page, 'm3-menu', false);
  });

  await test('no camera on a plain http link: a computer offers a photo, a phone opens its camera app for the back too', async () => {
    const insecure = async (options: Parameters<typeof open>[0] = {}) => {
      const p = await open(options);
      // As plain text: the test runner would otherwise add helpers to the function that do not exist in the page.
      await p.addInitScript({ content: "Object.defineProperty(window, 'isSecureContext', { get: () => false });" });
      await signIn(p, 'mo@example.com');
      await p.goto(`${url}/scan`);
      return p;
    };
    const desk = await insecure();
    await desk.getByRole('button', { name: 'Choose a photo of the front' }).waitFor();
    await desk.getByText('only opens the camera on a secure link').waitFor();
    same(await desk.getByRole('button', { name: /Take a photo/ }).count(), 0, '"Take a photo" buttons on a computer, which would only open files');
    await shot(desk, '07b-computer-no-camera', false);
    await upload(desk, '03_photo');
    await desk.getByRole('heading', { name: 'Front captured' }).waitFor();
    await addBack(desk, 'gallery', '04_back_photo');
    await desk.goto(`${url}/contacts`);
    await desk.context().close();

    const phone = await insecure({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await phone.getByRole('button', { name: 'Take a photo of the front' }).waitFor();
    await phone.getByTestId('phone-camera').setInputFiles(path.join(cards, '03_photo.jpg'));
    await phone.getByRole('heading', { name: 'Front captured' }).waitFor();
    await addBack(phone, 'phone-camera', '04_back_photo');
    same(await phone.getByRole('button', { name: 'Take a photo of the back' }).count(), 0, 'a second camera-or-gallery choice');
    await phone.goto(`${url}/contacts`);
    await phone.context().close();
  });

  await test('phone: camera capture through to a saved contact', async () => {
    await scan(page, '03_photo');
    check((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, 'The review page is too wide');
    await shot(page, 'm4-review');
    await shot(page, 'm4-review-top', false);
    await approve(page);
    await page.getByRole('heading', { name: 'Contact saved' }).waitFor();
    await scan(page, '03_flat');
    await approve(page);
    await possibleMatch(page);
    check((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, 'The duplicate page is too wide');
    await shot(page, 'm5-duplicate');
    await page.goto(`${url}/scan`);
    await showing(page, 'front');
    await shot(page, 'm6-camera', false);
    await showing(page, 'front');
    await page.getByRole('button', { name: 'Take photo' }).click();
    await page.getByRole('heading', { name: 'Front captured' }).waitFor();
    await shot(page, 'm6b-front-captured', false);
    await page.getByRole('button', { name: 'Add the back of the card' }).click();
    await showing(page, 'back');
    await shot(page, 'm6c-camera-back', false);
    await page.getByRole('button', { name: 'Take photo' }).click();
    await page.getByRole('heading', { name: 'Front and back captured' }).waitFor();
    await shot(page, 'm6d-both-captured', false);
    await page.getByRole('button', { name: 'Save card' }).click();
    await page.getByRole('heading', { name: 'Reading your card' }).or(page.getByRole('heading', { name: 'Check the details' })).first().waitFor();
    await shot(page, 'm6e-reading', false);
    await reviewing(page);
    same([await value(page, 'Full name'), await value(page, 'City')], ['Marcus Oyelaran', 'Bristol'], 'fields from the camera');
  });

  await test('offline: the app opens, a card is captured, and it uploads after reconnecting', async () => {
    await page.goto(url);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await until(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), 'the service worker');
    const before = await Scans.countDocuments();
    await page.context().setOffline(true);
    await page.goto(`${url}/scan`);
    await page.locator('.cc-scanner').getByText('Offline', { exact: true }).waitFor();
    await upload(page, '09_rotated90');
    await page.getByRole('button', { name: 'Save card' }).click();
    await page.getByText('Saved on this device', { exact: false }).waitFor();
    await page.getByRole('button', { name: '1 waiting' }).click();
    await page.getByRole('heading', { name: 'Waiting to upload (1)' }).waitFor();
    await shot(page, 'm7-offline', false);
    await page.getByRole('button', { name: 'Close' }).click();
    same(await Scans.countDocuments(), before, 'scans on the server while offline');
    const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat().filter((u) => u.includes('/api/')));
    same(cached, [], 'API answers in the browser cache');
    await page.context().setOffline(false);
    await page.getByText('One saved card was uploaded', { exact: false }).waitFor({ timeout: 30_000 });
    same(await Scans.countDocuments(), before + 1, 'scans after reconnecting');
  });

  await test('offline: closing the app and opening it later still uploads the capture once', async () => {
    const before = await Scans.countDocuments();
    await page.context().setOffline(true);
    await capture(page, '04_front', '04_back');
    await page.getByRole('button', { name: '1 waiting' }).waitFor();
    const context = page.context();
    await page.close();
    await context.setOffline(false);
    page = await context.newPage();
    await page.goto(url);
    await until(async () => (await Scans.countDocuments()) === before + 1, 'the upload after reopening');
    await page.reload();
    await page.waitForTimeout(1500);
    same(await Scans.countDocuments(), before + 1, 'scans after opening again');
    await until(() => Scans.exists({ status: 'review_required', cardType: 'double' }), 'the reading', 60);
  });

  await test('installable: Chrome finds no problem with the manifest', async () => {
    const session = await admin.context().newCDPSession(admin);
    const { installabilityErrors } = (await session.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] };
    same(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), [], 'installability');
  });

  await test('no errors in the browser console', async () => same([...new Set(consoleErrors)], [], 'console'));
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
  await ocrQueue.stop();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  ocr.kill();
}
console.log(`\n${passed} passed, ${problems.length} failed. Screenshots: ${shots}`);
process.exit(problems.length ? 1 : 0);
