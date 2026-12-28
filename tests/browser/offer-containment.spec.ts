import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { expenseShares, validateLedger, type Draft, type Trip } from '../../lib/model';

// Package 1.6: neutral offer selection, refusal of pooled multi-use offers, honest whole-bill copy.
const photo = path.resolve('tests/fixtures/receipts/v1/images/long-receipt.png');
const members = [{ id: 'alice', name: 'Alice', userId: 'owner' }, { id: 'bob', name: 'Bob' }];
const base: Trip = { id: 'r1-trip', ownerId: 'owner', name: 'Groceries', currency: 'GBP', members, expenses: [], drafts: [], payments: [] };
const draft = (extra: Partial<Draft> = {}): Draft => ({ id: 'r1-draft', receiptId: 'photo', title: 'Shop', date: '2026-11-06', time: '12:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'bob', source: 'ai', status: 'review', tax: 0, tip: 0, discount: 0,
  items: [350, 300, 280, 250].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'alice' : 'bob'] })), ...extra });

async function fixtures(page: Page, start: Trip) {
  let current = start, revision = 1;
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/ledger' && request.method() === 'POST') {
      try { current = validateLedger(request.postDataJSON().data, { source: 'web', previous: { trips: [current] } }).trips[0]; }
      catch (error) { return route.fulfill({ status: 400, json: { error: String(error) } }); }
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    if (pathname === '/api/receipt' && request.method() === 'GET') return route.fulfill({ contentType: 'image/png', path: photo });
    const json = pathname === '/api/ledger' ? { data: { trips: [current] }, revision }
      : pathname === '/api/receipt/offer-rules' ? []
      : pathname === '/api/profile' ? { id: 'owner', displayName: 'Alice', email: 'alice@example.invalid', authMethod: 'password' }
      : pathname === '/api/receipt/ai-status' ? { configured: true, connected: true, provider: 'api', eligible: true, manageable: false, siwcAvailable: false }
      : pathname === '/api/trip-language' ? { accountId: 'owner', tripId: base.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {} });
  });
}
async function open(page: Page) {
  await page.goto('/expenses?receiptDraft=r1-draft&receiptTrip=r1-trip');
  await expect(page.locator('.editor')).toBeVisible();
}
const discounts = (page: Page) => page.locator('#expense-discounts');
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('the offer selector starts neutral, lists presets first, and a pooled custom offer cannot be added', async ({ page }, testInfo) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
  await open(page);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  const select = form.getByRole('combobox', { name: 'Offer rule' });
  await expect(select).toHaveValue('');
  await expect(select.locator('option').first()).toHaveText('Choose an offer…');
  await expect(select.locator('option').last()).toHaveText('Custom rule…');
  await expect(form.getByRole('textbox', { name: 'Portions per offer' })).toHaveCount(0);
  await expect(form.getByText('Choose an offer to continue')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('offer-select-neutral.png') });
  // A preset still works from the same select.
  await select.selectOption('bogof');
  await expect(form.getByText('Choose an offer to continue')).toHaveCount(0);
  // Custom "2 for £5" over two deals is refused, with the alternatives.
  await select.selectOption('custom');
  await form.getByLabel('Portions per offer').fill('2');
  await form.getByLabel('Cheapest portions discounted').fill('');
  await form.getByLabel('Saving type').selectOption('price');
  await form.getByRole('textbox', { name: 'Offer price' }).fill('5');
  for (let i = 0; i < 4; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
  const refusal = form.getByRole('status').filter({ hasText: 'can’t yet keep each use’s saving' });
  await expect(refusal).toBeVisible();
  // The alternatives it names are ones that work, never the configuration it refuses.
  await expect(refusal).toContainText('Add each use as its own offer on just its items');
  await expect(refusal).not.toContainText('Choose Buy one');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('offer-refused-custom.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // One deal (two items) is a single use and is accepted.
  await form.getByRole('checkbox', { name: /Item 2/ }).uncheck();
  await form.getByRole('checkbox', { name: /Item 3/ }).uncheck();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
});

test('a named credit with a whole-bill split explains its precedence and matches the shares', async ({ page }, testInfo) => {
  const entry = draft({ items: [{ id: 'main', name: 'Meal', amount: 1500, members: [] }, { id: 'wine', name: 'Wine', amount: 500, members: [] }],
    percentages: { alice: 50, bob: 50 },
    adjustments: [{ id: 'coupon', kind: 'discount', label: 'Coupon', amount: 400, scope: { type: 'items', itemIds: ['main'] }, memberSplit: { mode: 'exact', amounts: { alice: 400 } } }] });
  await fixtures(page, { ...structuredClone(base), drafts: [entry] });
  await open(page);
  const note = page.locator('[data-named-credits]');
  await expect(note).toContainText('Named credits affect only the people named: Coupon −£4.00 for Alice.');
  await expect(note).toContainText('Whole-bill percentages set the shares before these named adjustments are applied.');
  await expect(discounts(page)).toContainText('Applied only to the people below, after calculating their whole-bill percentage shares.');
  await expect(discounts(page)).not.toContainText('remaining bill is split');
  await expect(note).not.toContainText('These shares apply to the whole receipt');
  await note.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('whole-bill-named-credit.png') });
  expect(expenseShares({ ...entry, id: 'x' } as never, members, 'GBP')).toEqual([600, 1000]);
});

test('without named credits the concise whole-bill sentence is unchanged', async ({ page }) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft({ percentages: { alice: 50, bob: 50 } })] });
  await open(page);
  await expect(page.getByText('These shares apply to the whole receipt, including tax, tip, discounts and any bank charge.')).toBeVisible();
  await expect(page.locator('[data-named-credits]')).toHaveCount(0);
});

test('the set-price preset may share its saving across the offer’s items, said plainly; a differing printed saving cannot', async ({ page }, testInfo) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
  await open(page);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('secondPrice');
  for (let i = 0; i < 4; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
  // As chosen (saving on the discounted portions) the preset is allocated per pair and is accepted.
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  // Sharing across the offer's items (owner decision D01) is offered by name, with its meaning, and accepted.
  await form.getByText('Change split', { exact: true }).click();
  const split = form.getByRole('combobox', { name: 'Split method' });
  await expect(split.locator('option[value="items"]')).toHaveText('Share across all the offer’s items');
  await split.selectOption('items');
  await expect(form.getByText('The saving from every pair is shared across all the offer’s items in proportion to price')).toBeVisible();
  await expect(form.getByRole('status').filter({ hasText: 'Preview only' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('offer-preset-shared.png') });
  // A printed saving that differs from the calculation (£3.30 for two pairs at £1) cannot be divided by pair.
  await form.getByLabel('Printed saving (optional)').fill('2.50');
  const refusal = form.getByRole('status').filter({ hasText: 'its printed saving differs from the offer’s own calculation' });
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText('Clear the printed saving');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await form.getByLabel('Printed saving (optional)').fill('3.30');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  // Customised (£1 off each pair instead of a set price), it is no longer the preset: following item shares pools
  // unequal savings and is refused. Opening Custom rule without changing anything leaves the same preset rule.
  await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('custom');
  await form.getByLabel('Printed saving (optional)').fill('');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  await form.getByLabel('Saving type').selectOption('amount');
  await form.getByRole('textbox', { name: 'Amount off' }).fill('1');
  await expect(split.locator('option[value="items"]')).toHaveText('Follow item shares');
  await expect(form.getByRole('status').filter({ hasText: 'can’t yet keep each use’s saving' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
});

test('a percentage off the cheaper item used twice is refused, and its suggested split is accepted', async ({ page }, testInfo) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
  await open(page);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('custom');
  await form.getByLabel('Portions per offer').fill('2');
  await form.getByLabel('Cheapest portions discounted').fill('1');
  await form.getByLabel('Saving type').selectOption('percent');
  await form.getByRole('textbox', { name: 'Percentage off' }).fill('50');
  for (let i = 0; i < 4; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
  const refusal = form.getByRole('status').filter({ hasText: 'can’t yet keep each use’s saving' });
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText('Choose Give saving to discounted portions');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('offer-refused-percentage.png') });
  await form.getByText('Change split', { exact: true }).click();
  await form.getByRole('combobox', { name: 'Split method' }).selectOption('cheapest');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(discounts(page).locator('.adjustment-form')).toHaveCount(0);
});

for (const byGroup of [true, false]) {
  test(`a repeated offer can be reviewed and added as a fixed discount ${byGroup ? 'by group' : 'by price'}`, async ({ page }) => {
    await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
    await open(page);
    await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
    const form = discounts(page).locator('.adjustment-form');
    await form.getByRole('radio', { name: 'Offer rule' }).check();
    await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('custom');
    await form.getByLabel('Portions per offer').fill('2');
    await form.getByLabel('Saving type').selectOption('price');
    await form.getByRole('textbox', { name: 'Offer price' }).fill('5');
    for (let i = 0; i < 4; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
    await expect(form.locator('.offer-review li')).toHaveText(['Item 0 + Item 1 · £1.50', 'Item 2 + Item 3 · £0.30']);
    await form.getByRole('button', { name: byGroup ? 'Use these groups' : 'Spread by item price' }).click();
    await expect(form.locator('.adjustment-preview')).toContainText('New total £10.00');
    await expect(form.locator('.adjustment-preview')).toContainText(byGroup ? 'Alice −£1.50' : 'Alice −£0.99');
    await form.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.locator('.editor .expense-shares')).toContainText(byGroup ? 'Alice £5.00' : 'Alice £5.51');
  });
}

for (const locale of [
  { language: 'es', addDiscount: 'Añadir descuento', rule: 'Regla de oferta', neutral: 'Elige una oferta…', custom: 'Regla personalizada…', portions: 'Unidades por oferta', saving: 'Tipo de ahorro', price: 'Precio de oferta', label: 'Etiqueta (opcional)', printed: 'Ahorro impreso (opcional)', invalid: 'Introduce un ahorro impreso positivo', preview: 'Vista previa · Nuevo total', add: 'Añadir' },
  { language: 'fr', addDiscount: 'Ajouter une remise', rule: 'Règle de promotion', neutral: 'Choisir une offre…', custom: 'Règle personnalisée…', portions: 'Unités par promotion', saving: 'Type de remise', price: 'Prix promotionnel', label: 'Libellé (facultatif)', printed: 'Économie sur le reçu (facultatif)', invalid: 'Saisissez une économie positive', preview: 'Aperçu uniquement · Nouveau total', add: 'Ajouter' },
  { language: 'de', addDiscount: 'Rabatt hinzufügen', rule: 'Angebotsregel', neutral: 'Angebot auswählen…', custom: 'Eigene Regel…', portions: 'Einheiten pro Angebot', saving: 'Rabattart', price: 'Angebotspreis', label: 'Bezeichnung (optional)', printed: 'Rabatt laut Beleg (optional)', invalid: 'Gib einen positiven Rabatt laut Beleg', preview: 'Nur Vorschau · Neuer Gesamtbetrag', add: 'Hinzufügen' },
] as const) {
  test(`translated custom offer controls preserve exact receipt values in ${locale.language}`, async ({ page }) => {
    await page.addInitScript(language => localStorage.setItem('triptab.ui-language', language), locale.language);
    await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
    await open(page);
    await discounts(page).getByRole('button', { name: locale.addDiscount, exact: true }).click();
    const form = discounts(page).locator('.adjustment-form');
    await form.getByRole('radio', { name: locale.rule, exact: true }).check();
    const select = form.getByRole('combobox', { name: locale.rule, exact: true });
    await expect(select.locator('option').first()).toHaveText(locale.neutral);
    await expect(select.locator('option').last()).toHaveText(locale.custom);
    await select.selectOption('custom');
    await form.getByLabel(locale.portions, { exact: true }).fill('2');
    await form.getByRole("combobox", { name: locale.saving, exact: true }).selectOption('price');
    await form.getByRole('textbox', { name: locale.price, exact: true }).fill('5');
    await form.getByLabel(locale.label, { exact: true }).fill('Shop offer {value0}');
    for (let i = 0; i < 2; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
    const printed = form.getByLabel(locale.printed, { exact: true });
    const add = form.getByRole('button', { name: locale.add, exact: true });
    await printed.fill('0');
    await expect(printed).toHaveAttribute('aria-invalid', 'true');
    await expect(form.getByRole('status')).toContainText(locale.invalid);
    await expect(add).toBeDisabled();
    await printed.fill('1.50');
    const money = (amount: number) => new Intl.NumberFormat(locale.language, { style: 'currency', currency: 'GBP' }).format(amount);
    // £11.80 total less (£3.50 + £3.00 − £5.00) = £10.30.
    await expect(form.locator('.adjustment-preview')).toContainText(locale.preview);
    await expect(form.locator('.adjustment-preview')).toContainText(money(10.30));
    await expect(form.locator('.adjustment-preview')).toContainText(`Alice −${money(1.50)}`);
    await expect(add).toBeEnabled();
    await add.click();
    await expect(discounts(page).locator('.adjustment-row')).toContainText('Shop offer {value0}');
    await expect(page.locator('.editor .expense-shares')).toContainText(`Alice ${money(5)}`);
  });
}
