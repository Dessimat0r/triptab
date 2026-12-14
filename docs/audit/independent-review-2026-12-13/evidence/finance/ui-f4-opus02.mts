// Browser evidence (local Worker, synthetic accounts): F4 late joiner refused; OPUS-02 JPY CSV import residuals.
import { chromium } from 'playwright';
import { register, getLedger, postLedger, api, uid } from '../scripts/api.mjs';
import { previewImport } from '../../../../../lib/import-ledger.ts';

const out = new URL('./screens/', import.meta.url).pathname;
const BASE = 'http://127.0.0.1:8787';
const today = '2026-10-01';

async function browserFor(session: any) {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await context.addCookies(session.cookie.split('; ').map((pair: string) => { const [name, ...rest] = pair.split('='); return { name, value: rest.join('='), url: BASE }; }));
  return { browser, page: await context.newPage() };
}

// F4 ---------------------------------------------------------------
{
  const s = await register('Ana', `opus-f4ui-${Date.now()}@example.test`);
  const ids = [uid(), uid(), uid()];
  const members = [{ id: ids[0], name: 'Ana' }, { id: ids[1], name: 'Ben' }, { id: ids[2], name: 'Cara' }];
  const amounts = [2350, 4199, 1001, 6743, 1255];
  const trip = { id: uid(), name: 'Lisbon', currency: 'GBP', members, drafts: [], payments: [],
    expenses: amounts.map((amount, i) => ({ id: uid(), title: ['Taxi', 'Dinner', 'Coffee', 'Museum', 'Lunch'][i], date: today, currency: 'GBP', payer: ids[i % 3], tax: 0, tip: 0, discount: 0,
      items: [{ id: uid(), name: 'Total', amount, members: ids }] })) };
  const r = (await getLedger(s)).body;
  const res = await postLedger(s, { trips: [...r.data.trips, trip] }, r.revision);
  console.log('F4 seed trip', res.status);
  const { browser, page } = await browserFor(s);
  await page.goto(BASE + '/', { waitUntil: 'load' }); await page.waitForTimeout(2500);
  const travellers = page.getByRole('link', { name: /Travellers/i }).or(page.getByRole('button', { name: /Travellers/i })).or(page.getByRole('tab', { name: /Travellers/i }));
  await travellers.first().click(); await page.waitForTimeout(1200);
  await page.getByLabel('New traveller name').fill('Dee (joins day 3)');
  await page.getByLabel('New traveller name').press('Enter');
  await page.waitForTimeout(2000);
  const alert = await page.locator('[role=alert], .error, .notice').allInnerTexts();
  console.log('F4 visible messages:', JSON.stringify(alert).slice(0, 400));
  await page.screenshot({ path: out + 'f4-add-traveller-refused.png', fullPage: false });
  const after = (await getLedger(s)).body.data.trips.find((t: any) => t.id === trip.id);
  console.log('F4 stored travellers after attempt:', after.members.map((m: any) => m.name).join(', '));
  await browser.close();
}

// OPUS-02 ------------------------------------------------------------
{
  const csv = ['Date,Description,Amount,Currency,Paid by,Shared by',
    '2026-10-01,Ramen,1000,JPY,Aki,Aki;Ben;Cho',
    '2026-10-02,Taxi,2000,JPY,Ben,Aki;Ben;Cho'].join('\n');
  const p = previewImport(csv, 'tokyo.csv').trips[0];
  const s = await register('Aki', `opus-o2ui-${Date.now()}@example.test`);
  const me = p.members.find((m: any) => m.name === 'Aki');
  const res = await api(s, '/api/import', { method: 'POST', body: { accountId: s.profile.id, trip: p, memberId: me.id } });
  console.log('OPUS-02 import (whole-yen amounts only)', res.status);
  const { browser, page } = await browserFor(s);
  await page.goto(BASE + '/', { waitUntil: 'load' }); await page.waitForTimeout(2500);
  const balancesTab = page.getByRole('link', { name: /Balances/i }).or(page.getByRole('button', { name: /Balances/i })).or(page.getByRole('tab', { name: /Balances/i }));
  await balancesTab.first().click(); await page.waitForTimeout(1500);
  await page.screenshot({ path: out + 'opus02-jpy-import-balances.png', fullPage: true });
  const text = await page.locator('main').innerText().catch(() => page.locator('body').innerText());
  console.log('OPUS-02 balances text:\n' + text.slice(0, 1400));
  await browser.close();
}
