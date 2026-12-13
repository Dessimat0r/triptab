// Part B journeys + U2. Provider output is SIMULATED (no AI key): each journey sets a
// hand-written transcription through the repo shim. Counts: one action per tap/fill.
// J1 clean receipt (+ U2: stored-photo GET answered 404 as if the object were missing)
// J2 one wrong price with a printed total
// J3 45-line supermarket receipt, Alice/Bob/Cara each bought 15 different lines
import { withHarness, transcription, Counter, scanFromExpenses, saveButton, geometry, logger } from './harness.mts';
import { expenseShares } from '../../../../../lib/model.ts';

const log = logger('journeys');
await withHarness(async h => {
  const a = h.alice;
  const photoStatuses: number[] = [];
  a.on('response', r => { if (/\/api\/receipt\?id=/.test(r.url())) photoStatuses.push(r.status()); });

  // ---- J1 + U2
  await a.route(/\/api\/receipt\?id=/, route => route.request().method() === 'GET'
    ? route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' }) : route.continue());
  await h.setProvider(transcription({ title: 'Corner shop', items: [['Bread', 500], ['Milk', 200], ['Eggs', 300]], printedTotal: 1000 }));
  const c1 = new Counter();
  await scanFromExpenses(h, 'cropped-receipt.png', c1);
  await a.locator('.items > .item').first().waitFor({ timeout: 20000 });
  await a.waitForTimeout(1000);
  log('J1 geometry', await geometry(a));
  log('U2 photo buttons', await a.evaluate(`[...document.querySelectorAll('button[aria-label="View receipt photo"]')].map(b => { const r = b.getBoundingClientRect(); const i = b.querySelector('img'); return { cls: b.className, visible: r.width > 0 && r.height > 0, w: Math.round(r.width), h: Math.round(r.height), imgComplete: i.complete, naturalWidth: i.naturalWidth }; })`));
  const thumb = a.locator('button[aria-label="View receipt photo"]:visible').first();
  await thumb.scrollIntoViewIfNeeded();
  await h.shot(a, 'U2-missing-photo-thumbnail');
  await thumb.click();
  const dialog = a.locator('.receipt-photo-dialog');
  log('U2 dialog opened', await dialog.isVisible().catch(() => false));
  await a.waitForTimeout(600);
  log('U2 dialog text', (await dialog.innerText().catch(() => '')).replace(/\n+/g, ' / '));
  log('U2 dialog image', await a.evaluate(`(() => { const i = document.querySelector('.receipt-photo-dialog img'); return i ? { complete: i.complete, naturalWidth: i.naturalWidth, alt: i.alt } : null; })()`));
  await h.shot(a, 'U2-missing-photo-dialog');
  await a.getByRole('button', { name: 'Close receipt photo' }).click();
  log('U2 photo GET statuses', photoStatuses);
  await a.unroute(/\/api\/receipt\?id=/);
  log('J1 footer label', await saveButton(a).innerText());
  await saveButton(a).click(); c1.tap('Footer: Save');
  await a.locator('.editor').waitFor({ state: 'detached', timeout: 15000 }).catch(() => log('J1 editor still open'));
  let t = await h.trip();
  let e = t.expenses.find((x: any) => x.title === 'Corner shop');
  log('J1 posted', e?.items.map((i: any) => [i.name, i.amount]), e?.receiptScan?.status, e && expenseShares(e, t.members, 'GBP'));
  log('J1 interactions', c1.summary());

  // ---- J2 wrong price, printed total present
  await h.setProvider(transcription({ title: 'Cafe', items: [['Coffee', 300], ['Pastry', 850]], printedTotal: 650 }));
  const c2 = new Counter();
  await scanFromExpenses(h, 'cropped-receipt.png', c2);
  await a.locator('.items > .item').first().waitFor({ timeout: 20000 });
  await a.waitForTimeout(1000);
  log('J2 geometry', await geometry(a));
  log('J2 footer label before', await saveButton(a).innerText());
  await saveButton(a).click(); c2.tap('Footer: Save (blocked)');
  await a.waitForTimeout(600);
  log('J2 checklist', await a.locator('.save-checklist').innerText().catch(() => '(none)'));
  log('J2 difference box', (await a.locator('#expense-receipt-difference').innerText().catch(() => '(none)')).replace(/\n+/g, ' / '));
  const row2 = a.locator('.items > .item').nth(1);
  log('J2 item 2 flagged?', await row2.locator('.item-flag').count());
  await row2.locator('.item-edit > summary').click(); c2.tap('Open item 2');
  await row2.getByRole('textbox', { name: /Item 2 total/ }).fill('3.50'); c2.fill('Item 2 total 3.50');
  await a.waitForTimeout(500);
  log('J2 after fix: footer', await saveButton(a).innerText(), 'difference box', await a.locator('#expense-receipt-difference').count(), 'checklist', await a.locator('.save-checklist').innerText().catch(() => '(none)'));
  await h.shot(a, 'J2-wrong-price-fixed');
  await saveButton(a).click(); c2.tap('Footer: Save');
  await a.locator('.editor').waitFor({ state: 'detached', timeout: 15000 }).catch(() => log('J2 editor still open'));
  t = await h.trip();
  e = t.expenses.find((x: any) => x.title === 'Cafe');
  log('J2 posted', e?.items.map((i: any) => [i.name, i.amount, i.fieldSources?.amount ?? null]), e?.receiptScan?.status, e && expenseShares(e, t.members, 'GBP'));
  log('J2 interactions', c2.summary());

  // ---- J3 long receipt, three buyers
  const amounts = Array.from({ length: 45 }, (_, i) => 99 + ((i * 137) % 900));
  const total = amounts.reduce((s, v) => s + v, 0);
  await h.setProvider(transcription({ title: 'Supermarket', items: amounts.map((amt, i) => [`Line ${String(i + 1).padStart(2, '0')}`, amt] as [string, number]), printedTotal: total }));
  const c3 = new Counter();
  await scanFromExpenses(h, 'cropped-receipt.png', c3);
  await a.locator('.items > .item').nth(44).waitFor({ timeout: 30000 });
  await a.waitForTimeout(1200);
  log('J3 geometry before', await geometry(a));
  log('J3 collapsed share summaries', [...new Set(await a.locator('.item-share-summary').allInnerTexts())]);
  const started = Date.now();
  const defaults = a.locator('.bill-default-split .personchips');
  for (const n of ['Bob', 'Cara']) { await defaults.getByRole('button', { name: n, exact: true }).click(); c3.tap(`Bill default: remove ${n}`); }
  for (let i = 15; i < 45; i++) {
    const row = a.locator('.items > .item').nth(i);
    await row.locator('.item-edit > summary').click(); c3.tap(`open line ${i + 1}`);
    const who = i < 30 ? 'Bob' : 'Cara';
    const chips = row.locator('.personchips').first();
    await chips.getByRole('button', { name: who, exact: true }).click(); c3.tap(`line ${i + 1}: add ${who}`);
    await chips.getByRole('button', { name: 'Alice', exact: true }).click(); c3.tap(`line ${i + 1}: remove Alice`);
  }
  log('J3 automation ms', Date.now() - started);
  log('J3 geometry after', await geometry(a));
  log('J3 collapsed share summaries after', [...new Set(await a.locator('.item-share-summary').allInnerTexts())]);
  await h.shot(a, 'J3-long-receipt-assigned');
  log('J3 footer label', await saveButton(a).innerText(), 'checklist', await a.locator('.save-checklist').innerText().catch(() => '(none)'));
  await saveButton(a).click(); c3.tap('Footer: Save');
  await a.locator('.editor').waitFor({ state: 'detached', timeout: 20000 }).catch(() => log('J3 editor still open'));
  t = await h.trip();
  e = t.expenses.find((x: any) => x.title === 'Supermarket');
  const sum = (from: number, to: number) => amounts.slice(from, to).reduce((s, v) => s + v, 0);
  log('J3 posted lines', e?.items.length, 'status', e?.receiptScan?.status, 'shares alice,bob,cara', e && expenseShares(e, t.members, 'GBP'), 'expected', [sum(0, 15), sum(15, 30), sum(30, 45)], 'total', total);
  const s3 = c3.summary();
  log('J3 interactions', { actions: s3.actions, taps: s3.taps, fills: s3.fills, filePicks: s3.filePicks, naivePerLinePath: 45 * 3 + 3 });
}, { members: [{ id: 'cara', name: 'Cara' }] });
