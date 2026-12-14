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
    const names = dlg().locator('input[aria-label^="Item"][aria-label$="name"]');
    await names.last().fill(`Dish ${i + 1}`); c.add('fill', `line ${i + 1} name`);
    const prices = dlg().locator('input[aria-label^="Item"][aria-label$="total"]');
    await prices.last().fill(String(12 + i)); c.add('fill', `line ${i + 1} price`);
    const chips = dlg().locator('fieldset.share-split').last().locator('.personchips button[aria-pressed=true]');
    if (await chips.count() === 3) { await chips.last().click(); c.add('tap', `line ${i + 1} deselect third person`); }
  }
  await inventory('before save:');
  await page.screenshot({ path: `${SCRATCH}/j-itemised-before-save.png`, fullPage: false });
  await dlg().getByRole('button', { name: /Save expense/ }).click(); c.add('tap', 'Save expense'); await page.waitForTimeout(1500);
  const sc = page.getByRole('button', { name: /^Save change|^Save expense anyway|^Confirm/ }); if (await sc.count()) { await sc.last().click(); c.add('tap', 'confirm'); await page.waitForTimeout(1200); }
  log('after save dialogs:', await page.evaluate(() => [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(d => d.innerText.slice(0, 300).replace(/\n/g, ' | '))));
});
await J('C4 change one line to percentages + C4b add discount (on the saved itemised entry)', async c => {
  await page.locator('.expense-open').first().click(); c.add('tap', 'open entry'); await page.waitForTimeout(1200);
  const sum = dlg().locator('fieldset.share-split details.split-method summary');
  log('split-method summaries in itemised editor:', await sum.count());
  await sum.nth(1).click(); c.add('tap', 'line 1 Change'); await page.waitForTimeout(300);
  await inventory('after line Change:');
  await dlg().locator('.split-modes').first().getByRole('button').nth(1).click(); c.add('tap', 'Percentages'); await page.waitForTimeout(300);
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
  const ok = page.getByRole('button', { name: /^Save change/ }); if (await ok.count()) { await ok.last().click(); c.add('tap', 'Save change (impact confirm)'); await page.waitForTimeout(1200); }
  log('C4 saved entry items:', (await page.locator('.expense-open').first().innerText()).replace(/\n/g,' | '));
});
await J('C5 foreign-currency expense with manual rate + bank charge', async c => {
  await page.keyboard.press('Escape').catch(() => {});
  await page.getByRole('button', { name: /Add expense/ }).first().click(); c.add('tap', 'Add expense'); await page.waitForTimeout(700);
  await page.getByPlaceholder('What was it?').fill('Ramen at Ichiran'); c.add('fill', 'title');
  await page.getByPlaceholder('0.00').first().fill('4800'); c.add('fill', 'amount');
  await dlg().getByRole('combobox', { name: /Currency/ }).first().selectOption('JPY'); c.add('select', 'currency JPY'); await page.waitForTimeout(1500);
  await inventory('FX section:');
  const rate = dlg().getByRole('textbox', { name: /rate/i }).first(); if (await rate.count()) { await rate.fill('0.0052'); c.add('fill', 'manual rate'); }
  const bank = dlg().getByRole('textbox', { name: /bank/i }).first(); if (await bank.count()) { await bank.fill('25.31'); c.add('fill', 'bank charge'); }
  await inventory('FX after fills:');
  await dlg().getByRole('button', { name: /Save expense/ }).click(); c.add('tap', 'Save expense'); await page.waitForTimeout(1500);
  log('FX after save:', await page.evaluate(() => [...document.querySelectorAll('[role=dialog]')].map(d => d.innerText.slice(0, 200).replace(/\n/g, ' | '))), (await page.locator('.expense-open').first().innerText()).replace(/\n/g,' | '));
  await page.screenshot({ path: `${SCRATCH}/j-fx-section.png`, fullPage: false });
});
writeLog('journeys2.log', out.join('\n'));
await browser.close();
