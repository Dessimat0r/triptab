// Part C journeys with interaction counts on a REAL 3-traveller holiday created through the UI in j1 (owner.json).
import { launch, newContext, open, counter, SCRATCH, SHOTS, BASE, writeLog } from './lib.mjs';
import fs from 'node:fs';
const owner = JSON.parse(fs.readFileSync(`${SCRATCH}/owner.json`, 'utf8'));
const out = []; const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); out.push(s); console.log(s.slice(0, 1200)); };
const browser = await launch();
const ctx = await newContext(browser, { width: 390, height: 844, cookie: owner.cookie });
const page = await ctx.newPage();
const dlg = () => page.getByRole('dialog').last();
const inventory = async (label) => log(label, await page.evaluate(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) return 'no dialog';
  return { inputs: [...d.querySelectorAll('input,select,textarea')].filter(e => e.offsetParent).map(e => `${e.tagName}[${e.type}] ${e.getAttribute('aria-label') || e.labels?.[0]?.innerText?.split('\n')[0] || e.placeholder}=${e.value}`.slice(0, 70)),
    buttons: [...d.querySelectorAll('button,summary')].filter(e => e.offsetParent).map(e => `${e.innerText.trim().replace(/\n/g, ' ') || e.getAttribute('aria-label')}${e.getAttribute('aria-pressed') === 'true' ? '*' : ''}`.slice(0, 40)) }; }));
const J = async (name, fn) => { log(`\n===== ${name} =====`); const c = counter(log); try { await fn(c); } catch (e) { log(`${name} STOPPED: ${String(e).slice(0, 300)}`); } log(`${name} COUNT`, c.summary()); };
await open(page, '/expenses', 2500);
await J('C3 itemised 5 lines x 2 people (3-traveller trip)', async c => {
  await page.getByRole('button', { name: /Add expense/ }).first().click(); c.add('tap', 'Add expense'); await page.waitForTimeout(700);
  await page.getByPlaceholder('What was it?').fill('Izakaya Torikizoku'); c.add('fill', 'title');
  await dlg().locator('details.split-method summary').first().click(); c.add('tap', 'Change (split method)');
  await dlg().getByRole('button', { name: 'By item' }).first().click(); c.add('tap', 'By item'); await page.waitForTimeout(600);
  await inventory('after By item:');
  for (let i = 0; i < 5; i++) {
    if (i > 0) { await dlg().getByRole('button', { name: /Add item/ }).last().click(); c.add('tap', 'Add item'); await page.waitForTimeout(300); }
    const names = dlg().locator('input[aria-label*="name" i]:not([aria-label*="Holiday"]), input[placeholder*="Item" i]');
    await names.last().fill(`Dish ${i + 1}`); c.add('fill', `line ${i + 1} name`);
    const prices = dlg().locator('input[aria-label*="price" i], input[aria-label*="amount" i][aria-label*="item" i], input[aria-label*="Amount for" i]');
    await prices.last().fill(String(12 + i)); c.add('fill', `line ${i + 1} price`);
    const chips = dlg().locator('fieldset.share-split').last().locator('.personchips button[aria-pressed=true]');
    if (await chips.count() === 3) { await chips.last().click(); c.add('tap', `line ${i + 1} deselect third person`); }
  }
  await inventory('before save:');
  await page.screenshot({ path: `${SCRATCH}/j-itemised-before-save.png`, fullPage: false });
  await dlg().getByRole('button', { name: /Save expense/ }).click(); c.add('tap', 'Save expense'); await page.waitForTimeout(1500);
  log('after save dialogs:', await page.evaluate(() => [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(d => d.innerText.slice(0, 300).replace(/\n/g, ' | '))));
});
await J('C4 change one line to percentages + C4b add discount (on the saved itemised entry)', async c => {
  await page.locator('.expense-open').first().click(); c.add('tap', 'open entry'); await page.waitForTimeout(1200);
  const sum = dlg().locator('fieldset.share-split details.split-method summary');
  log('split-method summaries in itemised editor:', await sum.count());
  await sum.nth(1).click(); c.add('tap', 'line 1 Change'); await page.waitForTimeout(300);
  await inventory('after line Change:');
  await dlg().getByRole('button', { name: /Percent/ }).first().click(); c.add('tap', 'Percentages'); await page.waitForTimeout(300);
  const pct = dlg().locator('.percentage-rows input');
  log('percentage inputs:', await pct.count(), await pct.evaluateAll(es => es.map(e => e.value)));
  await pct.nth(0).fill('70'); c.add('fill', 'pct A'); await pct.nth(1).fill('30'); c.add('fill', 'pct B');
  const add = dlg().getByRole('button', { name: /Add discount/ });
  log('Add discount buttons visible:', await add.count());
  if (!(await add.count())) { const t = dlg().getByText(/tax|discount/i).first(); await t.click().catch(() => {}); c.add('tap', 'expand tax/discount'); }
  await dlg().getByRole('button', { name: /Add discount/ }).first().click(); c.add('tap', 'Add discount'); await page.waitForTimeout(400);
  await inventory('discount form:');
  await dlg().getByRole('textbox', { name: /Discount amount/ }).fill('5'); c.add('fill', 'discount amount');
  await dlg().locator('[data-apply-adjustment]').click(); c.add('tap', 'apply discount');
  await dlg().getByRole('button', { name: /Save expense|Save changes/ }).last().click(); c.add('tap', 'Save'); await page.waitForTimeout(1500);
  const conf = page.getByRole('dialog').last(); log('post-save dialog:', (await conf.innerText().catch(() => '')).slice(0, 400).replace(/\n/g, ' | '));
  await page.screenshot({ path: `${SCRATCH}/j-pct-discount-confirm.png` });
  const ok = page.getByRole('button', { name: /^(Save|Confirm|Save changes|Update)/ }); if (await ok.count()) { await ok.last().click(); c.add('tap', 'confirm impact'); await page.waitForTimeout(1200); }
});
await J('C5 foreign-currency expense with manual rate + bank charge', async c => {
  await page.keyboard.press('Escape').catch(() => {});
  await page.getByRole('button', { name: /Add expense/ }).first().click(); c.add('tap', 'Add expense'); await page.waitForTimeout(700);
  await page.getByPlaceholder('What was it?').fill('Ramen at Ichiran'); c.add('fill', 'title');
  await page.getByPlaceholder('0.00').first().fill('4800'); c.add('fill', 'amount');
  await dlg().getByRole('combobox', { name: /Currency/ }).first().selectOption('JPY'); c.add('select', 'currency JPY'); await page.waitForTimeout(1500);
  await inventory('FX section:');
  await page.screenshot({ path: `${SCRATCH}/j-fx-section.png`, fullPage: false });
});
await J('C6 partial payment then overpayment', async c => {
  for (const b of ['Discard changes', 'Close']) { const x = page.getByRole('button', { name: b }); if (await x.count()) await x.last().click().catch(() => {}); }
  await page.keyboard.press('Escape').catch(() => {}); await page.waitForTimeout(400);
  const d2 = page.getByRole('button', { name: /Discard changes/ }); if (await d2.count()) await d2.click();
  await open(page, '/balances', 2500);
  log('suggestions:', await page.locator('.settlement').allInnerTexts());
  await page.locator('.settlement button.quiet').first().click(); c.add('tap', 'Record paid'); await page.waitForTimeout(800);
  const amt = dlg().getByRole('textbox', { name: /Amount/ }); log('prefilled amount:', await amt.inputValue());
  await amt.fill('10'); c.add('fill', 'partial amount');
  await dlg().locator('button.primary').click(); c.add('tap', 'Review payment'); await page.waitForTimeout(700);
  log('partial review:', (await dlg().innerText()).replace(/\n+/g, ' | ').slice(0, 500));
  await dlg().locator('button.primary').click(); c.add('tap', 'Confirm payment'); await page.waitForTimeout(1500);
  log('after partial:', await page.locator('.settlement').allInnerTexts());
  await page.locator('.settlement button.quiet').last().click(); c.add('tap', 'Record paid (2nd)'); await page.waitForTimeout(800);
  await dlg().getByRole('textbox', { name: /Amount/ }).fill('80'); c.add('fill', 'overpay amount');
  await dlg().locator('button.primary').click(); c.add('tap', 'Review payment'); await page.waitForTimeout(700);
  log('overpay review:', (await dlg().innerText()).replace(/\n+/g, ' | ').slice(0, 600));
  await page.getByRole('dialog').last().screenshot({ path: `${SHOTS}/c6-overpayment-review-390.png` });
  await dlg().locator('button.primary').click(); c.add('tap', 'Confirm payment'); await page.waitForTimeout(1500);
  log('after overpay:', await page.locator('.settlement').allInnerTexts());
});
await J('C7 correct a mistaken expense (96 -> 99)', async c => {
  await open(page, '/expenses', 2500);
  await page.locator('.expense-open', { hasText: 'Dinner at Pontocho' }).first().click(); c.add('tap', 'open entry'); await page.waitForTimeout(1000);
  await inventory('edit form:');
  const a = dlg().getByPlaceholder('0.00').first(); await a.fill('99'); c.add('fill', 'amount');
  await dlg().getByRole('button', { name: /Save expense|Save changes/ }).last().click(); c.add('tap', 'Save'); await page.waitForTimeout(1200);
  log('dialogs after save:', await page.evaluate(() => [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(d => d.innerText.slice(0, 400).replace(/\n/g, ' | '))));
  const ok = page.getByRole('alertdialog').getByRole('button').last(); if (await ok.count()) { log('confirm label:', await ok.innerText()); await ok.click(); c.add('tap', 'confirm impact'); await page.waitForTimeout(1200); }
});
await J('C8 delete and undo', async c => {
  await open(page, '/expenses', 2500);
  const before = await page.locator('.expense-open').count();
  await page.getByRole('button', { name: /^Actions for / }).first().click(); c.add('tap', 'row actions'); await page.waitForTimeout(400);
  await page.getByRole('menuitem', { name: /Delete/ }).or(page.getByRole('button', { name: /^Delete$/ })).first().click(); c.add('tap', 'Delete'); await page.waitForTimeout(1200);
  log('dialogs after delete:', await page.evaluate(() => [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(d => d.innerText.slice(0, 300).replace(/\n/g, ' | '))));
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: /Delete/ }); if (await confirm.count()) { await confirm.click(); c.add('tap', 'confirm delete'); await page.waitForTimeout(1200); }
  log('rows before/after delete:', before, await page.locator('.expense-open').count(), 'banner:', (await page.locator('.saved-banner').allInnerTexts()).join(' / '));
  await page.getByRole('button', { name: /Undo/ }).first().click(); c.add('tap', 'Undo'); await page.waitForTimeout(1500);
  log('rows after undo:', await page.locator('.expense-open').count());
});
await J('C9 invite a traveller (owner side + invitee side)', async c => {
  await open(page, '/travellers', 2500);
  await page.locator('.sharing-panel').getByRole('button', { name: /Create invite link/ }).click(); c.add('tap', 'Create invite link'); await page.waitForTimeout(1500);
  const url = await page.getByRole('textbox', { name: /Invitation link/ }).inputValue();
  c.add('tap', 'Copy (counted, clipboard not exercised)');
  const ctx2 = await newContext(browser, { width: 390, height: 844 }); const p2 = await ctx2.newPage();
  await p2.goto(url, { waitUntil: 'load' }); await p2.waitForTimeout(2500);
  await p2.getByRole('textbox', { name: 'Display name' }).fill('Bartholomew'); c.add('fill', 'invitee name');
  await p2.getByRole('textbox', { name: 'Email' }).fill(`ux-invitee-${Date.now()}@example.test`); c.add('fill', 'invitee email');
  await p2.getByRole('textbox', { name: 'Password' }).fill('synthetic passphrase 42'); c.add('fill', 'invitee password');
  await p2.getByRole('button', { name: 'Create account' }).click(); c.add('tap', 'Create account'); await p2.waitForTimeout(3000);
  log('invitee after register:', (await p2.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 700));
  const ack = p2.getByRole('checkbox'); if (await ack.count()) { await ack.first().check(); c.add('tap', 'acknowledge'); }
  const join = p2.getByRole('button', { name: /Join|Confirm/ }); log('join buttons:', await join.allInnerTexts());
  if (await join.count()) { await join.first().click(); c.add('tap', 'Join'); await p2.waitForTimeout(2500); }
  log('invitee final:', (await p2.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 300));
  await ctx2.close();
});
writeLog('journeys.log', out.join('\n'));
await browser.close();
