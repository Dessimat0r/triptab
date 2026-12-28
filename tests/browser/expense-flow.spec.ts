import { expect, test, type Page } from '@playwright/test';

const at = '2026-10-05T12:00:00.000Z';
const trip = {
  id: 'flow-trip', ownerId: 'flow-owner', name: 'Vienna', currency: 'GBP',
  members: [{ id: 'flow-gary', name: 'Gary', userId: 'flow-owner' }, { id: 'flow-sam', name: 'Sam' }],
  expenses: [], payments: [], drafts: [{
    id: 'flow-draft', receiptId: 'flow-photo', title: 'Café Central', status: 'review', currency: 'EUR',
    date: '2026-10-05', time: '13:42', timezone: 'Europe/Vienna', payer: 'flow-gary', tax: 0, tip: 0, discount: 0,
    fieldSources: { title: 'receipt', currency: 'receipt', date: 'receipt', time: 'receipt' },
    items: [
      { id: 'flow-coffee', name: 'Melange', amount: 520, members: [] },
      { id: 'flow-cake', name: 'Sachertorte', amount: 790, members: ['flow-sam'] },
    ],
    receiptScan: { version: 1, printedTotal: 1310, printedCurrency: 'EUR', status: 'matched', warnings: [] },
    conversation: [{ id: 'flow-summary', role: 'assistant', text: 'Read 2 items.', createdAt: at }],
  }],
};

// `holdRate` lets a test keep the rate lookup pending until it is ready;
// waiting on fixed delays races slower browsers.
async function fixtures(page: Page, holdRate?: () => Promise<void>, ledgerTrip: unknown = trip) {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ledger' && route.request().method() === 'POST') return route.fulfill({ status: 409, json: { error: 'Revision changed' } });
    if (path === '/api/receipt') return route.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="900"><rect width="400" height="900" fill="white"/></svg>' });
    if (path === '/api/fx') {
      await holdRate?.();
      return route.fulfill({ json: { rate: 0.86, asOf: '2026-10-05' } });
    }
    const json = path === '/api/ledger' ? { data: { trips: [ledgerTrip] }, revision: 1 }
      : path === '/api/profile' ? { id: 'flow-owner', displayName: 'Gary', email: 'flow@example.invalid', authMethod: 'password' }
      : path === '/api/trip-language' ? { accountId: 'flow-owner', tripId: 'flow-trip', revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': 'flow-owner' } : {} });
  });
}

function reactErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  return errors;
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
// In CI these can be the first pages a freshly launched WebKit opens in each
// worker; give that cold start room instead of failing at the 30s default.
test.slow(({ browserName }) => browserName === 'webkit', 'Cold WebKit start in CI');

// The tests need the editor, not the page's load event, which a slow first
// WebKit page could hold back indefinitely.
async function openDraft(page: Page) {
  await page.goto('/expenses?receiptDraft=flow-draft&receiptTrip=flow-trip', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.editor')).toBeVisible({ timeout: 30_000 });
}

test('a scanned foreign receipt fetches its rate, splits automatically and stays tidy', async ({ page }) => {
  const errors = reactErrors(page);
  await fixtures(page);
  await openDraft(page);
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  await expect(page.locator('.expense-more-options')).not.toHaveAttribute('open', '');
  await expect(page.locator('.purchase-details')).toHaveCount(1);
  // Payer and currency are always visible in Purchase, whichever layout is shown.
  await expect(page.getByRole('combobox', { name: 'Paid by' })).toHaveValue('flow-gary');
  await expect(page.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('EUR');
  await expect(page.getByRole('button', { name: 'Share the remaining item equally' })).toHaveCount(0);
  await expect(page.locator('.quick-split')).toHaveCount(0);
  await expect(page.locator('.expense-shares')).toContainText('Gary');
  await expect(page.locator('.expense-shares')).toContainText('Sam');
  await expect(page.locator('.receipt-proposal')).toHaveCount(0);
  await expect(page.locator('.save-checklist')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a rate typed while the automatic lookup is pending is kept', async ({ page }) => {
  const errors = reactErrors(page);
  let requested!: () => void, release!: () => void;
  const rateRequested = new Promise<void>(resolve => { requested = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  await fixtures(page, () => { requested(); return released; });
  await openDraft(page);
  await rateRequested;
  await expect(page.locator('.rate-result')).toContainText('Finding the EUR to GBP rate');
  await page.locator('.manual-rate summary').click();
  const manual = page.getByRole('textbox', { name: /1 EUR in GBP/ });
  await manual.fill('0.75');
  await expect(page.locator('.rate-result')).toContainText('Manual rate');
  // With a manual rate, the reference lookup is offered beside it and still pending.
  const lookupButton = page.locator('.manual-rate > button.quiet');
  await expect(lookupButton).toHaveText(/Finding rate/, { timeout: 1 });
  release();
  // The lookup has been answered and handled once the button is idle again.
  await expect(lookupButton).toHaveText('Use the daily reference rate');
  await expect(lookupButton).toBeEnabled();
  await expect(manual).toHaveValue('0.75');
  await expect(page.locator('.rate-result')).toContainText('Manual rate');
  await expect(page.locator('.purchase-details')).toHaveCount(1);
  expect(errors.filter(error => /same key|duplicate/i.test(error))).toEqual([]);
  expect(errors).toEqual([]);
});

test('receipt shares survive interruption and resume only on a fresh matching receipt', async ({ page }) => {
  await fixtures(page);
  let posts = 0, reads = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/ledger') {
      if (request.method() === 'POST') posts++;
      else reads++;
    }
  });
  await openDraft(page);
  const payer = page.getByRole('combobox', { name: 'Paid by' });
  await payer.selectOption('flow-sam');
  const first = page.getByRole('group', { name: 'People for 1', exact: true });
  await first.locator('summary').click();
  await first.getByRole('combobox', { name: 'Only this person on line 1' }).selectOption('flow-sam');
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('triptab-manual-recovery', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<string[] | undefined>((resolve, reject) => {
        const key = 'triptab:unsaved-entry:typed:v1:' + JSON.stringify(['flow-owner', 'flow-trip', 'receipt', 'flow-draft']);
        const request = db.transaction('drafts').objectStore('drafts').get(key);
        request.onsuccess = () => resolve(request.result?.draft?.entry?.fields?.items[0].members);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  })).toEqual(['flow-sam']);
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  const recovery = page.locator('.saved-expense-recovery');
  await expect(recovery).toBeVisible();
  await expect(payer).toHaveValue('flow-gary');
  const before = reads;
  await recovery.getByRole('button', { name: 'Resume' }).click();
  await expect(payer).toHaveValue('flow-sam');
  await expect(first.locator('.item-share-summary .sr-only')).toHaveText('Sam');
  expect(reads).toBeGreaterThan(before);
  expect(posts).toBe(0);
});

test('only edited receipt names are backed up and restored with fresh ledger evidence, without submitting', async ({ page }) => {
  await fixtures(page);
  let posts = 0, reads = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/ledger') {
      if (request.method() === 'POST') posts++;
      else reads++;
    }
  });
  await openDraft(page);
  const title = page.getByRole('textbox', { name: 'Expense name', exact: true });
  const item = page.getByRole('textbox', { name: 'Item 1 name', exact: true });
  const openLine = async (index: number) => {
    const details = page.locator('.item-edit').nth(index);
    if (!(await details.evaluate(el => el.hasAttribute('open')))) await details.locator('summary').first().click();
    await expect(details).toHaveAttribute('open', '');
  };
  await openLine(0);
  await title.fill('  Personal café correction  ');
  await item.fill('  Coffee edit  ');
  const readSlot = () => readReceiptSlot(page);
  await expect.poll(readSlot).toMatchObject({ version: 2, fields: { text: {
    title: '  Personal café correction  ', names: [{ id: 'flow-coffee', name: '  Coffee edit  ' }],
  } } });
  const stored = JSON.stringify(await readSlot());
  expect(stored).not.toContain('Café Central');
  expect(stored).not.toContain('Sachertorte');
  expect(stored).not.toContain('flow-photo');
  expect(stored).not.toContain('Read 2 items.');
  expect(stored).not.toContain('printedTotal');
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await expect(title).toHaveValue('Café Central');
  await openLine(0);
  await expect(item).toHaveValue('Melange');
  const recovery = page.locator('.saved-expense-recovery');
  await expect(recovery).toContainText('Unsaved receipt names, purchase details, amounts and shares on this device');
  const before = reads;
  await recovery.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(title).toHaveValue('  Personal café correction  ');
  await expect(item).toHaveValue('  Coffee edit  ');
  await openLine(1);
  await expect(page.getByRole('textbox', { name: 'Item 2 name', exact: true })).toHaveValue('Sachertorte');
  await expect(page.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('EUR');
  expect(reads).toBeGreaterThan(before);
  expect(posts).toBe(0);
});

test('receipt purchase corrections survive interruption without restoring a stale rate or posting', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  const details = page.locator('.purchase-details');
  const date = details.locator('input[type=date]');
  const time = details.locator('input[type=time]');
  const expand = async () => {
    await expect(details).toBeVisible();
    if (!await date.isVisible()) await details.getByRole('button', { name: 'Change' }).click();
  };
  await openDraft(page);
  await expand();
  await date.fill('2026-10-04');
  await time.fill('09:31');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 3, fields: {
    purchase: { date: '2026-10-04', time: '09:31' },
  } });
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await expand();
  await expect(date).toHaveValue('2026-10-05');
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(date).toHaveValue('2026-10-04');
  await expect(time).toHaveValue('09:31');
  expect(posts).toBe(0);
});

function readReceiptSlot(page: Page) { return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('triptab-manual-recovery', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const key = 'triptab:unsaved-entry:typed:v1:' + JSON.stringify(['flow-owner', 'flow-trip', 'receipt', 'flow-draft']);
        const request = db.transaction('drafts').objectStore('drafts').get(key);
        request.onsuccess = () => resolve(request.result?.draft?.entry);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
}

test('receipt amount recovery restores corrected and unfinished amounts without reusing confirmation', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++;
  });
  await openDraft(page);
  const openLine = async (index: number) => {
    const detail = page.locator('.item-edit').nth(index);
    if (!(await detail.evaluate(el => el.hasAttribute('open')))) await detail.locator('summary').first().click();
    await expect(detail).toHaveAttribute('open', '');
  };
  await openLine(0);
  await openLine(1);
  const first = page.getByRole('textbox', { name: 'Item 1 total', exact: true });
  const second = page.getByRole('textbox', { name: 'Item 2 total', exact: true });
  await first.fill('6.20');
  await second.fill('1000001.25');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 4, fields: { money: {
    currency: 'EUR', items: [{ id: 'flow-coffee', amount: 620 }], unfinished: { 'item:flow-cake': '1000001.25' },
  } } });
  const stored = JSON.stringify(await readReceiptSlot(page));
  expect(stored).not.toContain('printedTotal');
  expect(stored).not.toContain('Sachertorte');
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await openLine(0);
  await openLine(1);
  await expect(first).toHaveValue('5.20');
  await expect(second).toHaveValue('7.90');
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(first).toHaveValue('6.20');
  await expect(second).toHaveValue('1000001.25');
  await expect(second).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  await second.fill('7.90');
  await expect(second).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('typed translated receipt names survive reload and explicit resume without storing the original or AI pair', async ({ page }) => {
  const draft = trip.drafts[0];
  await fixtures(page, undefined, {...trip, drafts:[{...draft,items:[
    {...draft.items[0],nameLanguage:'de',translations:{en:{text:'Coffee',sourceText:'Melange',pairedText:'Coffee',sourceLanguage:'de',provenance:'ai'}}},
    draft.items[1],
  ]}]});
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  const openLine = async () => {
    const details = page.locator('.item-edit').first();
    if (!(await details.evaluate(el => el.hasAttribute('open')))) await details.locator('summary').first().click();
    await expect(details).toHaveAttribute('open', '');
  };
  await openDraft(page);
  await openLine();
  const original = page.getByRole('textbox', {name:'Item 1 name', exact:true});
  const reading = page.getByRole('textbox', {name:'Item 1 English name', exact:true});
  await expect(original).toHaveValue('Melange');
  await expect(reading).toHaveValue('Coffee');
  await reading.fill('  Coffee with milk  ');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({version:5, fields:{translated:[
    {id:'flow-coffee',language:'en',text:'  Coffee with milk  ',source:'original'},
  ]}});
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/Melange|sourceText|pairedText|provenance|flow-photo/);
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await openLine();
  await expect(reading).toHaveValue('Coffee');
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(reading).toHaveValue('  Coffee with milk  ');
  await expect(original).toHaveValue('Melange');
  await expect(page.locator('.item-edit').first().locator('.translation-stale').filter({hasText:'refresh suggested'})).toBeVisible();
  expect(posts).toBe(0);
});

test('explicit translation pairing refresh survives reload with no repeated translation request or expense post', async ({page})=>{
  const draft=trip.drafts[0];
  await fixtures(page,undefined,{...trip,drafts:[{...draft,items:[
    {...draft.items[0],nameLanguage:'de',translations:{en:{text:'Coffee',sourceText:'Melange',pairedText:'Coffee',sourceLanguage:'de',provenance:'ai'}}},
    draft.items[1],
  ]}]});
  let translations=0,posts=0;
  await page.route('**/api/receipt/translate',route=>{
    translations++;
    const request=route.request().postDataJSON();
    expect(request.rows[0]).toMatchObject({id:'flow-coffee',sourceText:'Melange',targetLanguage:'en'});
    return route.fulfill({json:{accountId:'flow-owner',tripId:'flow-trip',rows:[{id:'flow-coffee',text:'Viennese coffee',sourceLanguage:'de'}]}});
  });
  page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/ledger')posts++;});
  const openLine=async()=>{
    const detail=page.locator('.item-edit').first();
    if(!(await detail.evaluate(value=>value.hasAttribute('open'))))await detail.locator('summary').first().click();
  };
  await openDraft(page);await openLine();
  const reading=page.getByRole('textbox',{name:'Item 1 English name',exact:true});
  await reading.fill('Coffee with milk');
  await page.getByRole('button',{name:'Refresh item 1 English name',exact:true}).click();
  await expect(reading).toHaveValue('Viennese coffee');
  await expect.poll(()=>readReceiptSlot(page)).toMatchObject({version:16,fields:{pairs:[
    {id:'flow-coffee',language:'en',source:'original',sourceLanguage:'de',output:{kind:'new',value:'Viennese coffee'}},
  ]}});
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/Melange|sourceText|pairedText|provenance|flow-photo/);
  page.once('dialog',dialog=>void dialog.accept());await openDraft(page);await openLine();
  await expect(reading).toHaveValue('Coffee');
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(reading).toHaveValue('Viennese coffee');
  await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Melange');
  expect(translations).toBe(1);expect(posts).toBe(0);
});

test('explicit bank debit and unfinished bank amount survive reload and need fresh review', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  const panel = page.locator('.manual-rate');
  const useBank = page.getByRole('checkbox', { name: 'Use the actual bank charge' });
  const bank = page.getByRole('textbox', { name: 'Actual bank charge' });
  if (!await useBank.isVisible()) await panel.locator('summary').click();
  await useBank.check();
  await bank.fill('14.79');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 6, fields: {
    money: { currency: 'EUR', bank: { settlementCurrency: 'GBP', amount: 1479 } },
  } });
  await bank.fill('1000001.25');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 6, fields: {
    money: { bank: { settlementCurrency: 'GBP', amount: 1479 }, unfinished: { bank: '1000001.25' } },
  } });
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(panel.locator('summary')).toContainText('£14.79');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  if (!(await panel.evaluate(el => el.hasAttribute('open')))) await panel.locator('summary').click();
  await expect(useBank).toBeChecked();
  await expect(bank).toHaveValue('1000001.25');
  await expect(bank).toHaveAttribute('aria-invalid', 'true');
  await bank.fill('14.79');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.recovery-review')).toContainText('Bank charge');
  await expect(page.locator('.recovery-review')).toContainText('£14.79');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('a manually entered receipt rate survives reload and explicit resume without copying a reference result', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  const panel = page.locator('.manual-rate');
  const manual = page.getByRole('textbox', { name: /1 EUR in GBP/ });
  if (!await manual.isVisible()) await panel.locator('summary').click();
  await manual.fill('0.75234567');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 7, fields: { money: {
    currency: 'EUR', fx: { date: '2026-10-05', time: '13:42', timezone: 'Europe/Vienna', settlementCurrency: 'GBP', rate: 0.75234567 },
  } } });
  expect(JSON.stringify(await readReceiptSlot(page))).not.toContain('"rate":0.86');
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  if (!await manual.isVisible()) await panel.locator('summary').click();
  await expect(manual).toHaveValue('0.75234567');
  await expect(page.locator('.rate-result')).toContainText('Manual rate');
  await expect(page.locator('.recovery-review')).toContainText('Exchange rate');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('choosing the daily reference instead of a saved manual rate recovers a fresh lookup', async ({ page }) => {
  const ledger = { ...trip, drafts: [{ ...trip.drafts[0], fx: { source: 'manual', rate: 0.73, asOf: '2026-10-05' } }] };
  await fixtures(page, undefined, ledger);
  let posts = 0, rates = 0;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/ledger') posts++;
    if (path === '/api/fx') rates++;
  });
  await openDraft(page);
  const panel = page.locator('.manual-rate');
  await expect(page.locator('.rate-result')).toContainText('Manual rate');
  const lookup = page.getByRole('button', { name: 'Use the daily reference rate', exact: true });
  if (!await lookup.isVisible()) await panel.locator('summary').click();
  await lookup.click();
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 7, fields: { money: {
    fx: { settlementCurrency: 'GBP', rate: null },
  } } });
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await expect(page.locator('.rate-result')).toContainText('Manual rate');
  const before = rates;
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  expect(rates).toBeGreaterThan(before);
  await expect(page.locator('.recovery-review')).toContainText('Exchange rate');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('explicit receipt currency correction survives reload, preserves the printed currency and requires review', async ({ page }) => {
  const ledger = { ...trip, drafts: [{ ...trip.drafts[0], fx: { source: 'manual', rate: 0.73, asOf: '2026-10-05' }, bankAmount: 1479 }] };
  await fixtures(page, undefined, ledger);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  const currency = page.getByRole('combobox', { name:'Currency', exact:true });
  await expect(currency).toHaveValue('EUR');
  await currency.selectOption('GBP');
  await page.locator('.item-edit > summary').first().click();
  const amount = page.getByRole('textbox', { name:'Item 1 total', exact:true });
  await amount.fill('5.35');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({version:8,fields:{currencyChange:'GBP',money:{
    currency:'GBP',items:[{id:'flow-coffee',amount:535}],
  }}});
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/0\.73|1479|flow-photo/);
  page.once('dialog',dialog=>void dialog.accept());
  await openDraft(page);
  await expect(currency).toHaveValue('EUR');
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(currency).toHaveValue('GBP');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€13.10');
  await page.locator('.item-edit > summary').first().click();
  await expect(amount).toHaveValue('5.35');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('reviewed receipt retains manually added and removed lines across reload without approving the changed total', async ({ page }) => {
  await fixtures(page);
  let posts=0;
  page.on('request',request=>{ if(request.method()==='POST' && new URL(request.url()).pathname==='/api/ledger') posts++; });
  await openDraft(page);
  await page.locator('.item-edit > summary').first().click();
  await page.getByRole('button',{name:'Remove item 1',exact:true}).click();
  await page.getByRole('button',{name:'Add item',exact:true}).click();
  const name=page.getByRole('textbox',{name:'Item 2 name',exact:true});
  const amount=page.getByRole('textbox',{name:'Item 2 total',exact:true});
  await name.fill('Manual missing item');
  await amount.fill('6.24');
  await expect.poll(()=>readReceiptSlot(page)).toMatchObject({version:9,fields:{
    lineChange:{removed:['flow-coffee'],added:[expect.any(String)]},
    text:{names:[{id:expect.any(String),name:'Manual missing item'}]},
    money:{items:[{id:expect.any(String),amount:624}]},
  }});
  const checkpoint=await readReceiptSlot(page);
  expect(JSON.stringify(checkpoint)).not.toMatch(/Melange|Sachertorte|flow-photo|"amount":1310/);
  page.once('dialog',dialog=>void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(page.locator('.item-edit')).toHaveCount(2);
  await expect(page.locator('.item-edit').first()).toContainText('Sachertorte');
  await expect(page.locator('.item-edit').nth(1)).toContainText('Manual missing item');
  await expect(page.locator('.item-edit').first()).not.toContainText('Melange');
  if (!await name.isVisible()) await page.locator('.item-edit > summary').nth(1).click();
  await expect(name).toHaveValue('Manual missing item');
  await expect(amount).toHaveValue('6.24');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('printed receipt correction survives reload as evidence, with the independent itemised total unchanged', async ({ page }) => {
  await fixtures(page);
  let posts=0;
  page.on('request',request=>{if(request.method()==='POST' && new URL(request.url()).pathname==='/api/ledger') posts++;});
  await openDraft(page);
  const evidence=page.locator('.receipt-printed-evidence').first();
  await evidence.locator('summary').click();
  const printed=page.getByRole('textbox',{name:'Printed grand total',exact:true});
  await expect(printed).toHaveValue('13.10');
  await printed.fill('13.15');
  await expect.poll(()=>readReceiptSlot(page)).toMatchObject({version:10,fields:{printed:{printedTotal:1315}}});
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/flow-photo|Melange|Sachertorte|acknowledgement|"printedTotal":1310/);
  page.once('dialog',dialog=>void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€13.15');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€13.10');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('unfinished printed evidence stays visible and blocks saving through reload and explicit resume', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  const evidence = page.locator('.receipt-printed-evidence').first();
  const printed = page.getByRole('textbox', { name: 'Printed grand total', exact: true });
  await evidence.locator('summary').click();
  await expect(printed).toHaveValue('13.10');
  await printed.fill('1000001,25');
  await expect(printed).toHaveValue('1000001,25');
  await expect(printed).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 11, fields: { money: { unfinished: { printedTotal: '1000001,25' } } } });
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/flow-photo|Melange|Sachertorte|acknowledgement|"printedTotal":1310/);
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€13.10');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  // The checklist must reopen the collapsed independent evidence field and focus it.
  await page.getByRole('group', { name: 'Before you can save' }).getByRole('button', { name: /Too large to record/ }).click();
  await expect(printed).toBeFocused();
  await expect(printed).toHaveValue('1000001,25');
  await expect(printed).toHaveAttribute('aria-invalid', 'true');
  await printed.fill('.');
  await expect(printed).toHaveValue('.');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 11, fields: { money: { unfinished: { printedTotal: '.' } } } });
  await printed.fill('13.15');
  await expect(printed).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€13.15');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€13.10');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('applied discount removal and edited charge recover exactly without submitting the receipt', async ({ page }) => {
  const draft = trip.drafts[0];
  await fixtures(page, undefined, { ...trip, drafts: [{ ...draft,
    adjustments: [{ id: 'old-discount', kind: 'discount', label: 'Earlier coupon', amount: 100, scope: { type: 'receipt' }, source: 'receipt' }],
    receiptScan: { ...draft.receiptScan, printedTotal: 1210 },
  }] });
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  const section = page.locator('.adjustment-list');
  await section.getByRole('button', { name: 'Remove Earlier coupon', exact: true }).click();
  await section.getByRole('button', { name: 'Add charge', exact: true }).click();
  const form = section.locator('.adjustment-form');
  await form.getByRole('textbox', { name: 'Label (optional)' }).fill('Typed service');
  await form.getByRole('radio', { name: 'Whole receipt' }).check();
  await form.getByRole('textbox', { name: 'Charge amount' }).fill('1.00');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await section.getByRole('button', { name: 'Edit Typed service', exact: true }).click();
  await form.getByRole('textbox', { name: 'Charge amount' }).fill('1.25');
  await form.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 12, fields: { adjustments: {
    added: [{ id: expect.any(String), set: { kind: 'charge', label: 'Typed service', amount: 125, scope: { type: 'receipt' } }, unset: [] }],
    edited: [], removed: ['old-discount'], quantities: [],
  } } });
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/Earlier coupon|flow-photo|Melange|Sachertorte|acknowledgement/);
  const id = await section.locator('[data-adjustment-id]').getAttribute('data-adjustment-id');
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await expect(section).toContainText('Earlier coupon');
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(section).not.toContainText('Earlier coupon');
  await expect(section.locator('[data-adjustment-id]')).toHaveAttribute('data-adjustment-id', id!);
  await expect(section).toContainText('Typed service');
  await expect(section).toContainText('€1.25');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€14.35');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€12.10');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('a linked offer and explicitly entered purchased portions survive receipt recovery', async ({ page }) => {
  const draft = trip.drafts[0];
  await fixtures(page, undefined, { ...trip, drafts: [{ ...draft, receiptScan: {
    version: 1, printedCurrency: 'EUR', printedTotal: 1050, status: 'needs-review',
    sourceLines: [{ lineIndex: 7, observedText: 'Printed coffee offer', kind: 'adjustment', mappedTo: 'unmapped', amount: -260 }],
    warnings: [{ code: 'unmapped-adjustment', lineIndex: 7, observedText: 'Printed coffee offer' }],
  } }] });
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const form = page.locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('bogof');
  await form.getByRole('checkbox', { name: /Melange/ }).check();
  const purchased = form.getByRole('textbox', { name: 'Purchased portions for Melange' });
  await purchased.fill('2e-');
  await expect(purchased).toHaveValue('2e-');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await purchased.fill('2');
  await expect(form.locator('.adjustment-preview')).toContainText('New total €10.50');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 12, fields: { adjustments: {
    added: [{ id: expect.any(String), set: { kind: 'discount', rule: { buy: 2, cheapest: 1, benefit: 'price', value: 0 } }, evidence: { lineIndex: 7, printedAmount: true } }],
    edited: [], removed: [], quantities: [{ id: 'flow-coffee', total: 2 }],
  } } });
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/Printed coffee offer|flow-photo|Melange|Sachertorte|"printedAmount":260/);
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.adjustment-list')).toContainText('Buy one, get one free');
  await expect(page.locator('.receipt-scan-totals').first()).toContainText('€10.50');
  const line = page.locator('.item-edit').first();
  if (!(await line.evaluate(el => el.hasAttribute('open')))) await line.locator('summary').first().click();
  await expect(line.locator('.receipt-item-quantity')).toContainText('2 units');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('unfinished manual rate survives receipt interruption and is not replaced by background FX', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  const panel = page.locator('.manual-rate');
  const manual = page.getByRole('textbox', { name: /1 EUR in GBP/ });
  if (!await manual.isVisible()) await panel.locator('summary').click();
  await manual.fill('0,');
  await expect(manual).toHaveValue('0,');
  await expect(manual).toHaveAttribute('aria-invalid', 'true');
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({ version: 13, fields: { money: {
    currency: 'EUR', fx: { rate: null, settlementCurrency: 'GBP', date: '2026-10-05' }, unfinished: { fx: '0,' },
  } } });
  expect(JSON.stringify(await readReceiptSlot(page))).not.toContain('"rate":0.86');
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(manual).toHaveValue('0,');
  await expect(manual).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  await page.getByRole('group', { name: 'Before you can save' }).getByRole('button', { name: /Add an exchange rate or the amount your bank charged/ }).first().click();
  await expect(manual).toBeFocused();
  await manual.fill('0,10');
  await expect(manual).toHaveValue('0,10');
  await manual.press('End');
  await manual.press('5');
  await expect(manual).toHaveValue('0,105');
  await manual.fill('0.75234567');
  await expect(manual).toHaveAttribute('aria-invalid', 'false');
  await expect(page.locator('.rate-result')).toContainText('Manual rate');
  await expect(page.locator('.recovery-review')).toContainText('Exchange rate');
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('unsubmitted adjustment input resumes as a form and is never automatically applied', async ({ page }) => {
  await fixtures(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  const section = page.locator('.adjustment-list');
  await section.getByRole('button', { name: 'Add charge', exact: true }).click();
  const form = section.locator('.adjustment-form');
  const label = form.getByRole('textbox', { name: 'Label (optional)' });
  const amount = form.getByRole('textbox', { name: 'Charge amount' });
  const add = form.getByRole('button', { name: 'Add', exact: true });
  await label.fill('Retain my service charge');
  await form.getByRole('radio', { name: 'Whole receipt' }).check();
  await amount.fill('1000001,25');
  await expect(add).toBeDisabled();
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({version:14,fields:{adjustmentForm:{
    origin:{type:'new',kind:'charge'},changes:{label:'Retain my service charge',amountText:'1000001,25',scopeType:'receipt'},
  }}});
  const stored = await readReceiptSlot(page) as {fields:{adjustmentForm:{id:string}}};
  const id = stored.fields.adjustmentForm.id;
  expect(JSON.stringify(stored)).not.toMatch(/flow-photo|Melange|Sachertorte|printedTotal|acknowledgement/);
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await expect(form).toHaveCount(0);
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(label).toHaveValue('Retain my service charge');
  await expect(amount).toHaveValue('1000001,25');
  await expect(add).toBeDisabled();
  await expect(section.locator('[data-adjustment-id]')).toHaveCount(0);
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  await amount.fill('1.25');
  await expect(form.locator('.adjustment-preview')).toContainText('€14.35');
  await add.click();
  await expect(section.locator('[data-adjustment-id]')).toHaveAttribute('data-adjustment-id',id);
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({version:12,fields:{adjustments:{added:[{id,set:{amount:125}}]}}});
  expect((await readReceiptSlot(page) as {fields:unknown}).fields).not.toHaveProperty('adjustmentForm');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(page.locator('.editor-footer button.primary')).toBeDisabled();
  expect(posts).toBe(0);
});

test('typed receipt location and explicit hint removal recover without duplicating device coordinates', async ({ page }) => {
  const ledger = { ...trip, drafts: [{ ...trip.drafts[0],
    location: { label: 'Synthetic original place', source: 'receipt' },
    locationHint: { latitude: 12.3456, longitude: 45.6789, accuracy: 15, capturedAt: at },
  }] };
  await fixtures(page, undefined, ledger);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ledger') posts++; });
  await openDraft(page);
  const tools = page.locator('.expense-more-options');
  const place = tools.getByRole('textbox', { name: /Receipt location/ });
  if (!await place.isVisible()) await tools.locator('summary').first().click();
  await expect(place).toHaveValue('Synthetic original place');
  await place.fill('Typed synthetic cafe');
  await tools.getByRole('button', { name: 'Remove device hint', exact: true }).click();
  await expect.poll(() => readReceiptSlot(page)).toMatchObject({version:15,fields:{place:{label:'Typed synthetic cafe',removeHint:true}}});
  expect(JSON.stringify(await readReceiptSlot(page))).not.toMatch(/Synthetic original place|latitude|longitude|accuracy|capturedAt|12\.3456|flow-photo/);
  page.once('dialog', dialog => void dialog.accept());
  await openDraft(page);
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  if (!await place.isVisible()) await tools.locator('summary').first().click();
  await expect(place).toHaveValue('Typed synthetic cafe');
  await expect(tools.getByRole('button', { name: 'Remove device hint', exact: true })).toHaveCount(0);
  expect(posts).toBe(0);
});
