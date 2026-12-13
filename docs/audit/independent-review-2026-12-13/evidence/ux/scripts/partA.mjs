// Part A reproductions in one run (Chromium only). Real local accounts/data; U5 and A6 use SIMULATED 503s via route interception.
import { launch, newContext, open, probe, SCRATCH, SHOTS, BASE, writeLog, setLanguage } from './lib.mjs';
import { register, api, getLedger, postLedger } from '../../scripts/api.mjs';
import fs from 'node:fs';
const seed = JSON.parse(fs.readFileSync(`${SCRATCH}/big-owner.json`, 'utf8'));
const L = await getLedger({ cookie: seed.cookie });
const accountId = L.body.data.trips[0].ownerId;
const out = []; const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); out.push(s); console.log(s.slice(0, 1500)); };
const browser = await launch();
const only = process.argv[2] ? process.argv[2].split(',') : null;
const want = id => !only || only.includes(id);
async function ownerPage({ w = 390, h = 844, trip = seed.trips.big, dsf = 1 } = {}) {
  const ctx = await newContext(browser, { width: w, height: h, dsf, cookie: seed.cookie, mobile: w < 1000 });
  await ctx.addInitScript(([k, v]) => { if (!sessionStorage.getItem('s')) { localStorage.setItem(k, v); sessionStorage.setItem('s', '1'); } }, [`triptab:selected:${accountId}`, trip]);
  return { ctx, page: await ctx.newPage() };
}
const block = async (id, fn) => { if (!want(id)) return; log(`\n===== ${id} =====`); try { await fn(); } catch (e) { log(`${id} ERROR`, String(e).slice(0, 400)); } };
const axe = async (page, label) => {
  await page.addScriptTag({ path: '/home/user/triptab/node_modules/axe-core/axe.min.js' });
  const r = await page.evaluate(async () => { const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } });
    return res.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes.slice(0, 3).map(n => ({ t: n.target.join(' ').slice(0, 70), msg: (n.any[0]?.message || n.all[0]?.message || '').slice(0, 140) })) })); });
  log(`A1/A2 axe ${label}:`, r.length ? r : 'no violations');
};

await block('U3', async () => {
  for (const [w, h] of [[320, 568], [390, 844]]) {
    const { ctx, page } = await ownerPage({ w, h });
    await open(page, '/travellers', 2600);
    const pos = await page.evaluate(() => ({ H: document.documentElement.scrollHeight, vh: innerHeight,
      headings: [...document.querySelectorAll('main h2, main h3')].map(e => `${e.innerText.slice(0, 32)}@${Math.round(e.getBoundingClientRect().top + scrollY)}`).slice(0, 30),
      firstViewport: [...document.querySelectorAll('main h1, main h2, main h3, main button')].filter(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight - 76; }).map(e => e.innerText.trim().slice(0, 25)) }));
    log(`U3 Travellers ${w}x${h}`, pos);
    if (w === 320) await page.screenshot({ path: `${SHOTS}/u3-travellers-first-viewport-320.png` });
    await ctx.close();
  }
});

await block('U5', async () => {
  const { ctx, page } = await ownerPage();
  let n = 0; await page.route('**/api/ledger*', r => (r.request().method() === 'GET' && n++ === 0) ? r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Service unavailable' }) }) : r.continue());
  await open(page, '/expenses', 3000);
  const t = await page.locator('main').innerText();
  log('U5 (SIMULATED first-ledger 503) main text:', t.replace(/\n+/g, ' | ').slice(0, 600));
  log('U5 shows create-first-holiday:', /Create your first holiday/.test(t), 'shows error:', /unavailable|Retry/i.test(t));
  await page.screenshot({ path: `${SCRATCH}/u5.png` });
  await page.waitForTimeout(7000);
  log('U5 after 7 s (auto-retry?):', (await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 300));
  await ctx.close();
});

await block('U6', async () => {
  const { ctx, page } = await ownerPage();
  await open(page, '/balances', 2500);
  await page.locator('nav.tabs').getByRole('link', { name: /Expenses/ }).click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Add expense/ }).first().click(); await page.waitForTimeout(800);
  await page.getByPlaceholder('What was it?').fill('Coach to Hakone');
  await page.goBack(); await page.waitForTimeout(1200);
  const s = await page.evaluate(() => ({ path: location.pathname, current: document.querySelector('nav.tabs [aria-current=page]')?.innerText, dialogOpen: !!document.querySelector('[role=dialog]'), title: document.querySelector('[placeholder="What was it?"]')?.value }));
  log('U6 after one browser Back with dirty editor open:', s);
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);
  log('U6 after Escape:', await page.evaluate(() => ({ dialogs: [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(d => d.innerText.slice(0, 160).replace(/\n/g, ' | ')) })));
  await ctx.close();
});

await block('U8', async () => {
  const s = { cookie: seed.cookie };
  const led = await getLedger(s);
  const bill = { kind: 'bill', id: `bill-${seed.stamp}`, name: 'Sushi dinner bill', currency: 'GBP', members: [{ id: `b1-${seed.stamp}`, name: 'Alexandra' }, { id: `b2-${seed.stamp}`, name: 'Sam' }],
    expenses: [{ id: `be-${seed.stamp}`, title: 'Sushi', date: '2026-12-01', time: '19:00', timezone: 'Europe/London', currency: 'GBP', payer: `b1-${seed.stamp}`, tax: 0, tip: 0, discount: 0, items: [{ id: `bei-${seed.stamp}`, name: 'Sushi', amount: 8000, members: [`b1-${seed.stamp}`, `b2-${seed.stamp}`] }] }], payments: [], drafts: [] };
  if (!led.body.data.trips.some(t => t.id === bill.id)) log('U8 create bill via API:', (await postLedger(s, { trips: [...led.body.data.trips, bill] }, led.body.revision)).status);
  const { ctx, page } = await ownerPage({ trip: bill.id, dsf: 2 });
  await open(page, '/expenses', 2600);
  const boxes = await page.$$eval('nav.tabs a', els => els.map(e => { const r = e.getBoundingClientRect(); return `${e.innerText.trim()}: x=${Math.round(r.left)}-${Math.round(r.right)}`; }));
  log('U8 bill nav at 390:', boxes, 'nav width', await page.$eval('nav.tabs', e => Math.round(e.getBoundingClientRect().width)), 'grid', await page.$eval('nav.tabs', e => getComputedStyle(e).gridTemplateColumns));
  await page.locator('nav.tabs').screenshot({ path: `${SHOTS}/u8-bill-nav-two-of-five-columns-390.png` });
  await ctx.close();
});

await block('U9', async () => {
  const u = await register('Sam Newcomer', `ux-u9-${Date.now()}@example.test`);
  const ctx = await newContext(browser, { width: 390, height: 844, cookie: u.cookie });
  const page = await ctx.newPage(); const writes = []; page.on('request', r => { if (r.url().includes('/api/ledger') && r.method() === 'POST') writes.push(r.url()); });
  await open(page, '/', 2500);
  await page.getByRole('button', { name: /Create your first holiday/ }).click(); await page.waitForTimeout(500);
  const d = page.getByRole('dialog');
  await d.getByRole('textbox').first().fill('   ');
  await d.locator('textarea').fill('Sam Newcomer, Kit');
  await d.getByRole('button', { name: /Create/ }).last().click(); await page.waitForTimeout(1500);
  const r = await page.evaluate(() => ({ alerts: [...document.querySelectorAll('[role=alert]')].map(a => a.innerText.replace(/\n/g, ' | ').slice(0, 200)),
    nameInvalid: document.querySelector('[role=dialog] input[name=name]')?.getAttribute('aria-invalid'), describedBy: document.querySelector('[role=dialog] input[name=name]')?.getAttribute('aria-describedby'), focus: document.activeElement?.name || document.activeElement?.tagName }));
  log('U9 unnamed holiday:', r, 'ledger POSTs:', writes.length);
  await page.screenshot({ path: `${SHOTS}/u9-unnamed-holiday-raw-error-390.png` });
  await ctx.close();
});

await block('U11', async () => {
  const s = { cookie: seed.cookie };
  const inv = await api(s, '/api/invite', { method: 'POST', body: { mode: 'create', tripId: seed.trips.porto, memberId: `pm3-${seed.stamp}` } });
  log('U11 invite create:', inv.status, inv.body.url ? 'url ok' : inv.body);
  const ctx = await newContext(browser, { width: 390, height: 844 });
  const page = await ctx.newPage();
  await page.goto(inv.body.url, { waitUntil: 'load' }); await page.waitForTimeout(2500);
  const before = await page.evaluate(() => ({ name: !!document.querySelector('input[autocomplete=name], input[name=displayName]') || [...document.querySelectorAll('label')].some(l => /Display name/.test(l.innerText) && l.offsetParent), buttons: [...document.querySelectorAll('main button')].filter(b => b.offsetParent).map(b => b.innerText.trim()).filter(Boolean).slice(0, 10) }));
  log('U11 signed-out invite landing:', before);
  const b = page.getByRole('button', { name: /Create an account or sign in/i });
  if (await b.count()) { await b.first().click(); await page.waitForTimeout(800);
    const after = await page.evaluate(() => ({ displayNameVisible: [...document.querySelectorAll('label')].some(l => /Display name/.test(l.innerText) && l.offsetParent), heading: [...document.querySelectorAll('main h2, [role=dialog] h2')].map(h => h.innerText).slice(0, 3), buttons: [...document.querySelectorAll('main button, [role=dialog] button')].filter(b => b.offsetParent).map(b => b.innerText.trim()).filter(Boolean).slice(0, 8) }));
    log('U11 after pressing "Create an account or sign in":', after); }
  await ctx.close();
});

await block('A2', async () => {
  const { ctx, page } = await ownerPage();
  await open(page, '/expenses', 2500);
  await page.locator('.expense-open').first().click(); await page.waitForTimeout(1200);
  const r = await page.evaluate(() => [...document.querySelectorAll('[aria-controls]')].map(e => ({ name: (e.getAttribute('aria-label') || e.innerText).trim().slice(0, 40), controls: e.getAttribute('aria-controls'), exists: e.getAttribute('aria-controls').split(' ').every(id => document.getElementById(id)) })));
  log('A2 aria-controls in open expense editor:', r);
  await axe(page, 'expense editor (existing expense)');
  await ctx.close();
});

await block('A1', async () => {
  const { ctx, page } = await ownerPage();
  await open(page, '/balances', 2500); await axe(page, 'Balances 390');
  await open(page, '/travellers', 2500); await axe(page, 'Travellers 390');
  await page.getByRole('button', { name: 'Profile and app settings' }).click(); await page.waitForTimeout(1500); await axe(page, 'Profile dialog 390');
  await ctx.close();
  const d = await ownerPage({ w: 1280, h: 800 }); await d.ctx.close();
  const ctx2 = await newContext(browser, { width: 390, height: 844, cookie: seed.cookie, colorScheme: 'dark' });
  await ctx2.addInitScript(([k, v]) => localStorage.setItem(k, v), [`triptab:selected:${accountId}`, seed.trips.big]);
  const p2 = await ctx2.newPage(); await open(p2, '/expenses', 2500); await axe(p2, 'Expenses 390 DARK');
  await ctx2.close();
});

await block('A4', async () => {
  const { ctx, page } = await ownerPage({ w: 1440, h: 900 });
  await open(page, '/expenses', 2500);
  const stops = [];
  for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); stops.push(await page.evaluate(() => { const a = document.activeElement; return `${a.tagName}:${(a.getAttribute('aria-label') || a.innerText || '').trim().slice(0, 28)}${a.closest('main') ? ' [main]' : ''}`; })); }
  log('A4 Tab stops at 1440:', stops, 'skip link present:', await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')].some(a => /skip/i.test(a.innerText))));
  await ctx.close();
});

await block('A5', async () => {
  const { ctx, page } = await ownerPage({ trip: seed.trips.porto });
  await open(page, '/travellers', 2500);
  const name = page.getByRole('textbox', { name: /Holiday name/ }).first();
  await name.fill('   ');
  await page.getByRole('button', { name: /Save holiday details/ }).click(); await page.waitForTimeout(1200);
  const r = await page.evaluate(() => { const i = [...document.querySelectorAll('input')].find(x => x.value === '   ' || /Holiday name/.test(x.labels?.[0]?.innerText || '')); const errs = [...document.querySelectorAll('.error, [role=alert]')].filter(e => e.innerText.trim());
    return { inputTop: i && Math.round(i.getBoundingClientRect().top), inViewport: i && i.getBoundingClientRect().top > 0 && i.getBoundingClientRect().bottom < innerHeight, ariaInvalid: i?.getAttribute('aria-invalid'), describedBy: i?.getAttribute('aria-describedby'), errors: errs.map(e => `${e.innerText.slice(0, 90)}@${Math.round(e.getBoundingClientRect().top)}`), focus: document.activeElement?.tagName + ':' + (document.activeElement?.innerText || document.activeElement?.value || '').slice(0, 30) }; });
  log('A5 blank holiday name in Travellers:', r);
  await ctx.close();
});

await block('A6', async () => {
  const { ctx, page } = await ownerPage({ w: 390, h: 580 });
  await page.route('**/api/account-activity**', async r => { await new Promise(x => setTimeout(x, 500)); await r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Service unavailable' }) }); });
  await open(page, '/expenses', 2500);
  await page.getByRole('button', { name: 'Profile and app settings' }).click(); await page.waitForTimeout(2500);
  const retry = page.getByRole('button', { name: /Retry/ }).filter({ hasText: /activity/i });
  log('A6 (SIMULATED account-activity 503) retry buttons:', await retry.count(), await page.getByRole('button', { name: /Retry/ }).allInnerTexts());
  const target = (await retry.count()) ? retry.first() : page.getByRole('button', { name: /Retry/ }).first();
  await target.focus();
  const samples = [];
  for (let i = 0; i < 48; i++) { samples.push(await page.evaluate(() => document.activeElement === document.body ? 'BODY' : (document.activeElement.innerText || document.activeElement.tagName).trim().slice(0, 20))); await page.waitForTimeout(250); }
  const changes = samples.filter((v, i) => i === 0 || v !== samples[i - 1]);
  log('A6 focus samples (transitions) over 12 s without key presses:', changes);
  await page.keyboard.press('Shift+Tab');
  log('A6 after Shift+Tab:', await page.evaluate(() => (document.activeElement.innerText || document.activeElement.getAttribute('aria-label') || document.activeElement.tagName).trim().slice(0, 30)));
  await ctx.close();
});

await block('U7', async () => {
  log('U7 set fr', (await setLanguage(seed.cookie, 'fr')).status);
  const { ctx, page } = await ownerPage({ dsf: 2 });
  await open(page, '/balances', 2600);
  const listAmounts = (await page.locator('.settlement b').allInnerTexts()).slice(0, 3);
  await page.locator('.settlement button.quiet').first().click(); await page.waitForTimeout(1200);
  const dlg = page.getByRole('dialog').last();
  const t1 = await dlg.innerText();
  await dlg.locator('button.primary').click(); await page.waitForTimeout(1000);
  const t2 = await page.getByRole('dialog').last().innerText();
  log('U7 fr settlement list amounts:', listAmounts);
  log('U7 fr payment editor:', t1.replace(/\n+/g, ' | ').slice(0, 700));
  log('U7 fr payment review:', t2.replace(/\n+/g, ' | ').slice(0, 700));
  await page.getByRole('dialog').last().screenshot({ path: `${SHOTS}/u7-fr-payment-review-mixed-format.png` });
  await page.keyboard.press('Escape'); await page.waitForTimeout(600);
  await open(page, '/expenses', 2600);
  const s = page.getByRole('searchbox').or(page.getByRole('textbox', { name: /Rechercher/ })).first();
  await s.fill('Dishoom'); await page.waitForTimeout(800);
  await page.locator('.expense-open').first().click(); await page.waitForTimeout(1500);
  const t3 = await page.getByRole('dialog').last().innerText();
  const english = t3.split('\n').filter(x => /\b(the|and|Add|Save|Split|item|items|Discount|charge|Receipt|Paid|Amount|between|equally|Choose|history)\b/.test(x)).slice(0, 25);
  log('U7 fr expense editor English-looking lines:', english);
  await page.keyboard.press('Escape');
  await ctx.close();
  log('U7 restore en', (await setLanguage(seed.cookie, 'en')).status);
});
writeLog(`partA${only ? '-' + only.join('_') : ''}.log`, out.join('\n'));
await browser.close();
