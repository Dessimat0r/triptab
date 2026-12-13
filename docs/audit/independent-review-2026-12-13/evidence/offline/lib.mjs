// Shared helpers for the `offline` area probes (independent review 2026-12-13).
// Real local Worker on TRIPTAB_URL (default 127.0.0.1:8790), real service worker,
// real IndexedDB/localStorage in a persistent Chromium profile. Any fault that is
// injected with Playwright routing is logged with the prefix SIMULATED.
import { chromium } from '/home/user/triptab/node_modules/playwright/index.mjs';
import { mkdtempSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.TRIPTAB_URL ||= 'http://127.0.0.1:8790';
const api = await import('../scripts/api.mjs');
export const { register, login, getLedger, postLedger, BASE } = api;
export const apiCall = api.api;
export const HERE = dirname(fileURLToPath(import.meta.url));
export const SCRATCH = '/tmp/claude-0/s/551615784971/scratchpad';

export function logger(name) {
  const file = join(HERE, name + '.log');
  writeFileSync(file, `# ${name} — ${new Date().toISOString()} — base ${BASE}\n`);
  const log = (...parts) => {
    const line = parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ');
    console.log(line); appendFileSync(file, line + '\n');
  };
  return log;
}

export const uid = () => crypto.randomUUID();
export const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Register a synthetic account and create one GBP holiday with the given extra members. */
export async function accountWithTrip(label, { others = ['Bob'], currency = 'GBP', expenses = [], payments = [], tripName } = {}) {
  const email = `${label.toLowerCase()}-${stamp()}@example.test`;
  const session = await register(label, email);
  const tripId = uid();
  const members = [{ id: 'm-' + label.toLowerCase(), name: label }, ...others.map(n => ({ id: 'm-' + n.toLowerCase(), name: n }))];
  const trip = { id: tripId, name: tripName || `${label} test holiday`, currency, members, expenses, drafts: [], payments };
  const first = await getLedger(session);
  const saved = await postLedger(session, { trips: [trip] }, first.body.revision);
  if (saved.status !== 200) throw Error('seed failed ' + saved.status + ' ' + JSON.stringify(saved.body));
  return { session, email, tripId, members, accountId: session.profile.id };
}

export function expense({ id = uid(), title, amount, payer, members, date = '2026-12-10', currency = 'GBP', extra = {} }) {
  return { id, title, date, time: '12:00', timezone: 'Europe/London', currency, payer,
    items: [{ id: uid(), name: title, amount, members }], tax: 0, tip: 0, discount: 0, ...extra };
}

export async function tripFromServer(session, tripId) {
  const res = await getLedger(session);
  return { trip: res.body.data.trips.find(t => t.id === tripId), revision: res.body.revision, revisions: res.body.revisions };
}

export function cookiesFor(session) {
  return session.cookie.split('; ').filter(Boolean).map(pair => {
    const i = pair.indexOf('=');
    // Same attributes as the server's Set-Cookie (HttpOnly; SameSite=Lax; Max-Age=2592000), so it survives a browser restart.
    return { name: pair.slice(0, i), value: pair.slice(i + 1), domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax', expires: Math.floor(Date.now() / 1000) + 2592000 };
  }).filter(c => c.value);
}

/** Persistent Chromium profile: the real service worker, IndexedDB and localStorage persist across restarts. */
export async function launch(dir, { width = 390, height = 844, scale = 2, mobile = true } = {}) {
  dir ||= mkdtempSync(join(SCRATCH, 'profile-offline-'));
  const context = await chromium.launchPersistentContext(dir, {
    executablePath: '/opt/pw-browsers/chromium', headless: true,
    viewport: { width, height }, deviceScaleFactor: scale, hasTouch: mobile, isMobile: mobile,
    serviceWorkers: 'allow',
  });
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(15000);
  return { context, page, dir };
}

export function watch(page, log, tag = '') {
  const dialogs = [];
  page.on('dialog', async d => { dialogs.push(d.type()); log(`${tag}dialog`, d.type(), JSON.stringify(d.message())); await d.accept(); });
  page.on('pageerror', e => log(`${tag}pageerror`, e.message));
  return dialogs;
}

/** Record API traffic so duplicates/retries are visible. */
export function traffic(page, log, tag = '') {
  const seen = [];
  page.on('request', r => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/') && r.method() !== 'GET') { seen.push(`${r.method()} ${u.pathname}`); log(`${tag}req`, r.method(), u.pathname + u.search); }
  });
  page.on('requestfailed', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) log(`${tag}requestfailed`, r.method(), u.pathname, r.failure()?.errorText); });
  page.on('response', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') && r.request().method() !== 'GET') log(`${tag}res`, r.status(), r.request().method(), u.pathname); });
  return seen;
}

export const queue = (page) => page.evaluate(async () => {
  const open = () => new Promise((res, rej) => { const r = indexedDB.open('triptab-capture-v1', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onupgradeneeded = () => { r.transaction.abort(); }; });
  try {
    const db = await open();
    const rows = await new Promise((res) => { const tx = db.transaction('queue'); const q = tx.objectStore('queue').getAll(); q.onsuccess = () => res(q.result); });
    db.close();
    return rows.map(q => ({ id: q.id, accountId: q.accountId, tripId: q.tripId, title: q.expense.title, amount: q.expense.items[0].amount, photo: q.photo?.size, receiptId: q.receiptId, revision: q.revision }));
  } catch (e) { return 'unavailable: ' + e; }
});

export const storageKeys = (page) => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('triptab:')).sort()
  .map(k => { let v = localStorage.getItem(k); try { const j = JSON.parse(v); v = j?.entry?.title ?? j?.changes?.title ?? (typeof j === 'string' ? j : v.slice(0, 60)); } catch {} return [k.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<uuid>'), v]; }));

export const wait = (page, ms) => page.waitForTimeout(ms);
export const shot = (page, name, fullPage = false) => page.screenshot({ path: join(HERE, name + '.png'), fullPage });

export async function gotoApp(page, path = '/expenses') {
  await page.goto(BASE + path, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
}

/** Pick the selected holiday through localStorage key used by the app, if needed. */
export async function selectTrip(page, accountId, tripId) {
  await page.evaluate(([a, t]) => { for (const k of Object.keys(localStorage)) if (k.includes('active-trip')) localStorage.removeItem(k); }, [accountId, tripId]);
}

export async function dbQuery(sql) {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--import', './scripts/sites-env.mjs', './node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB', '--local',
    '--config', 'dist/server/wrangler.json', '--persist-to', SCRATCH + '/state-offline', '--json', '--command', sql], { cwd: '/home/user/triptab', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out)[0].results;
}

/** Network cut: every request (page AND service worker) fails like a disconnected radio, and navigator.onLine=false.
 *  Playwright's setOffline alone did not reliably fail the service worker's own fetch() in this Chromium build. */
export async function goOffline(context) {
  await context.route('**/*', route => route.abort('internetdisconnected'));
  await context.setOffline(true);
}
export async function goOnline(context) {
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await context.setOffline(false);
}
