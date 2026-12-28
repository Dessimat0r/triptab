import { observeReceiptBytes, receiptRequestBytes } from './receipt-request-body';
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { expenseShares, validateLedger, type Draft, type Trip } from '../../lib/model';
import { getUiCatalog } from '../../lib/ui-language';
import { receiptScanFingerprint } from '../../lib/receipt-scan';

const photoId = (index:number) => `00000000-0000-4000-8000-${String(index).padStart(12,'0')}`;
const photo = path.resolve('tests/fixtures/receipts/v1/images/long-receipt.png');
const base: Trip = { id: 'confirm-trip', ownerId: 'owner', name: 'Vienna', currency: 'EUR',
  members: [{ id: 'gary', name: 'Gary', userId: 'owner' }, { id: 'sam', name: 'Sam' }], expenses: [], drafts: [], payments: [] };
const proposal = (overrides: Partial<Draft> = {}): Draft => ({ id: 'confirm-draft', receiptId: 'photo', title: 'Coffee and cake',
  date: '2026-10-08', time: '12:00', timezone: 'Europe/Vienna', currency: 'EUR', payer: 'gary', source: 'ai', status: 'review',
  tax: 0, tip: 0, discount: 0, fieldSources: { title: 'ai', date: 'ai', time: 'ai', timezone: 'ai', currency: 'ai' },
  items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: [] }],
  receiptScan: { version: 1, printedCurrency: 'EUR', printedTotal: 4210, status: 'matched', warnings: [] }, ...overrides });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

async function fixtures(page: Page, options: { trip?: Trip; draft?: Draft; scan?: Partial<Draft>; holdScan?: Promise<void>; holdUpload?: (index: number) => Promise<void>; holdSave?: Promise<void>; rejectSave?: boolean; holdDraftSave?: Promise<void>; rejectDraftSave?: boolean; loseUploadResponse?: boolean; loseDraftResponse?: boolean; language?: 'es' | 'fr' | 'de' } = {}) {
  let current = structuredClone(options.trip ?? base), revision = 1, uploads = 0, scans = 0, posts = 0, draftPosts = 0;
  let rejectDraftSave = !!options.rejectDraftSave, loseUploadResponse=!!options.loseUploadResponse, loseDraftResponse=!!options.loseDraftResponse, hideLedgerAfterDraft=false;
  await observeReceiptBytes(page);
  const attempts = new Map<string,{id:string;bytes:Buffer}>();
  const uploadKeys:string[]=[];
  if (options.draft) current.drafts.push(options.draft);
  await page.addInitScript(() => {
    const clicks: string[] = []; Object.defineProperty(window, '__expenseClicks', { value: clicks });
    document.addEventListener('click', event => {
      const target = event.target as HTMLElement;
      const action = target.closest('button, label.receipt-capture-action');
      if (action) clicks.push(action.textContent?.trim().replace(/\s+/g, ' ') || '');
    }, true);
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/ledger' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const posting = body.data.trips[0].expenses.length > current.expenses.length;
      if (posting) { posts++; await options.holdSave; }
      else if (body.data.trips[0].drafts.length > current.drafts.length) {
        draftPosts++; await options.holdDraftSave;
        if (rejectDraftSave) return route.fulfill({status:400,json:{error:'Unable to save the receipt draft.'}});
      }
      if (posting && options.rejectSave) return route.fulfill({ status: 400, json: { error: 'The server could not accept this expense.' } });
      const draftAdded = body.data.trips[0].drafts.length > current.drafts.length;
      try { current = validateLedger(body.data, { source: 'web', previous: { trips: [current] } }).trips[0]; }
      catch (error) { return route.fulfill({ status: 400, json: { error: String(error) } }); }
      revision++;
      if(draftAdded && loseDraftResponse) { loseDraftResponse=false; hideLedgerAfterDraft=true; return route.abort(); }
      return route.fulfill({ json: { data: { trips: [current] }, revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    if (pathname === '/api/receipt' && ['POST','PUT'].includes(request.method())) {
      const index = ++uploads;
      if(request.method()==='POST') { await options.holdUpload?.(index); return route.fulfill({json:{receiptId:`photo-${index}`}}).catch(()=>{}); }
      expect(request.headers()['x-triptab-account']).toBe('owner');
      const key=request.headers()['x-triptab-receipt-attempt'];
      expect(key).toMatch(/^\d{13}\.[0-9a-f-]{36}$/);
      uploadKeys.push(key);
      const bytes=await receiptRequestBytes(request);
      expect(bytes.length).toBeGreaterThan(0);
      const previous=attempts.get(key);
      if(previous) expect(bytes.equals(previous.bytes)).toBe(true);
      const stored=previous??{id:photoId(index),bytes};
      attempts.set(key,stored);
      await options.holdUpload?.(index);
      if(loseUploadResponse) {loseUploadResponse=false;return route.abort();}
      return route.fulfill({json:{receiptId:stored.id}}).catch(()=>{});
    }
    if(pathname==='/api/ledger' && hideLedgerAfterDraft) return route.fulfill({status:503,json:{error:'Synthetic lost read'}});
    if (pathname === '/api/receipt' && request.method() === 'GET') return route.fulfill({ contentType: 'image/png', path: photo });
    if (pathname === '/api/receipt/process') {
      scans++; await options.holdScan;
      const args = request.postDataJSON(), draft = current.drafts.find(value => value.id === args.draftId)!;
      // As the server does (receipt-ai.test.ts): a name the person typed is kept over the merchant's.
      const typed = draft.fieldSources?.title === 'user' ? { title: draft.title, fieldSources: { ...proposal(options.scan).fieldSources, title: 'user' as const } } : {};
      Object.assign(draft, proposal(options.scan), { id: draft.id, receiptId: draft.receiptId }, typed);
      // The page may have reloaded meanwhile (F-11): the proposal is stored either way.
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision } }).catch(() => {});
    }
    if (pathname === '/api/fx') return route.fulfill({ json: { rate: 0.86, asOf: '2026-10-08' } });
    const json = pathname === '/api/ledger' ? { data: { trips: [current] }, revision }
      : pathname === '/api/profile' ? { id: 'owner', displayName: 'Gary', email: 'gary@example.invalid', authMethod: 'password', uiLanguage: options.language }
      : pathname === '/api/receipt/ai-status' ? { configured: true, connected: true, provider: 'api', eligible: true, manageable: false, siwcAvailable: false }
      : pathname === '/api/trip-language' ? { accountId: 'owner', tripId: base.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {} });
  });
  return { get trip() { return current; }, get uploads() { return uploads; }, get scans() { return scans; }, get posts() { return posts; }, get draftPosts() { return draftPosts; }, recoverDraftSave() { rejectDraftSave = false; }, restoreLedgerRead(){hideLedgerAfterDraft=false;}, get uploadKeys(){return uploadKeys;},get uniqueUploads(){return attempts.size;} };
}
const clicks = (page: Page) => page.evaluate(() => (window as unknown as { __expenseClicks: string[] }).__expenseClicks);
async function openDraft(page: Page) { await page.goto('/expenses?receiptDraft=confirm-draft&receiptTrip=confirm-trip'); await expect(page.locator('.editor')).toBeVisible(); }
// F-07: Scan receipt opens the editor at its camera button; the photo is one more tap.
async function scan(page: Page, name?: string) {
  await page.getByRole('button', { name: 'Scan receipt', exact: true }).click();
  if (name) await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill(name);
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.editor .receipt-capture-action').filter({ hasText: 'Scan receipt' }).click();
  await (await chooser).setFiles(photo);
}
const save = (page: Page) => page.locator('.editor-footer').getByRole('button', { name: /^(Confirm & save expense|Save expense)$/ });

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('manual entry has two presses and an untouched Save explains and focuses missing fields', async ({ page }) => {
  const state = await fixtures(page); await page.goto('/expenses');
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await expect(save(page)).toBeEnabled(); await expect(page.locator('.save-checklist')).toHaveCount(0); await save(page).click();
  const checklist = page.locator('.save-checklist');
  await expect(checklist).toHaveAttribute('role', 'group');
  await expect(page.locator('.expense-save-announcement')).toContainText('Add an expense name');
  await expect(checklist).toContainText('Add an expense name'); await expect(checklist).toContainText('Enter the amount');
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toBeFocused();
  expect(state.posts).toBe(0);
  await page.evaluate(() => { (window as unknown as { __expenseClicks: string[] }).__expenseClicks.splice(1); });
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Taxi');
  await page.getByRole('textbox', { name: 'Amount', exact: true }).fill('12.50');
  await save(page).click(); await expect(page.locator('.editor')).toHaveCount(0);
  expect(await clicks(page)).toEqual(['Add expense', 'Save expense']); expect(state.posts).toBe(1);
});

test('Scan receipt starts reading and a clean scan defaults equally and needs only the footer Save', async ({ page }) => {
  const state = await fixtures(page); await page.goto('/expenses'); await scan(page);
  await expect(page.getByRole('textbox', { name: 'Item 1 name', exact: true })).toHaveValue('Coffee');
  await expect(page.getByRole('button', { name: 'Save expense now' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share the remaining item equally', exact: true })).toHaveCount(0);
  await expect(page.locator('.editor button[type=submit], .editor-footer .primary')).toHaveCount(1);
  await save(page).click(); await expect(page.locator('.editor')).toHaveCount(0);
  // F-07: Scan receipt first offers an optional name, then the camera button: one deliberate extra tap.
  expect(await clicks(page)).toEqual(['Scan receipt', 'Scan receipt', 'Save expense']);
  expect(state.uploads).toBe(1); expect(state.scans).toBe(1); expect(state.posts).toBe(1);
});

test('inbox upload starts on image selection and an allocated clean scan takes three presses', async ({ page }) => {
  const state = await fixtures(page, { scan: { items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: ['gary'] }] } });
  await page.goto('/receipts'); await page.getByRole('button', { name: 'Add receipt', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a receipt' });
  const chooser = page.waitForEvent('filechooser'); await dialog.getByText('Choose image', { exact: true }).click();
  await (await chooser).setFiles(photo); await expect(dialog).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Item 1 name', exact: true })).toHaveValue('Coffee');
  await save(page).click(); await expect(page.locator('.editor')).toHaveCount(0);
  expect(await clicks(page)).toEqual(['Add receipt', 'Choose image', 'Save expense']); expect(state.posts).toBe(1);
});

test('an allocated saved draft takes Review and Save', async ({ page }) => {
  const state = await fixtures(page, { draft: proposal({ items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: ['gary'] }] }) });
  await page.goto('/receipts'); await page.getByRole('button', { name: 'Review', exact: true }).click();
  await save(page).click(); await expect(page.locator('.editor')).toHaveCount(0);
  expect(await clicks(page)).toEqual(['Review', 'Save expense']); expect(state.posts).toBe(1);
});

for (const edits of [false, true]) test(`the footer reveals ambiguous currency, missing total and uncertain lines before confirmation${edits ? ' after edits' : ''}`, async ({ page }) => {
  const draft = proposal({ receiptScan: { version: 1, printedTotal: null, printedCurrency: 'EUR', status: 'incomplete', warnings: [{ code: 'ambiguous-currency' }] },
    items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: ['gary'], scanSource: { confidence: 'low', observedText: 'Coffee 42.10', lineIndex: 0 } }] });
  const state = await fixtures(page, { draft }); await openDraft(page);
  const summary = page.getByRole('region', { name: 'Confirm when saving' });
  await expect(summary).toContainText('Currency read as EUR'); await expect(summary).toContainText('Printed total not readable');
  await expect(page.getByRole('combobox', { name: 'Currency', exact: true })).toBeVisible();
  await expect(page.locator('.receipt-scan-review input[type=checkbox]')).toHaveCount(0);
  await expect(summary.getByRole('button', {name:/I checked|Confirm/})).toHaveCount(0);
  if (edits) {
    await save(page).click();
    await expect(summary.getByRole('heading')).toBeFocused();
    expect(state.posts).toBe(0);
    // A one-line receipt shows its line's price as the single amount.
    await page.getByRole('textbox', { name: 'Amount', exact: true }).fill('43.10');
    await page.getByText('Check or correct printed totals', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Printed subtotal (optional)', exact: true }).fill('43.11');
    await save(page).click(); expect(state.posts).toBe(0);
    await page.getByText('Save anyway with a written reason', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Reason for the receipt difference', exact: true }).fill('Printed subtotal contains a rounding difference.');
    await page.getByRole('button', { name: 'Accept this difference with my reason', exact: true }).click();
  }
  await expect(save(page)).toHaveText('Confirm & save expense');
  await save(page).click();
  await expect(summary.getByRole('heading')).toBeFocused();
  expect(state.posts).toBe(0);
  await save(page).click(); await expect(page.locator('.editor')).toHaveCount(0);
  const expense = state.trip.expenses[0]; expect(state.posts).toBe(1);
  expect(expense.receiptScan?.warnings).toContainEqual(expect.objectContaining({ code: 'low-confidence', itemId: 'coffee', resolved: true }));
  expect(expense.receiptScan?.warnings).toContainEqual({ code: 'ambiguous-currency', resolved: true });
  expect(expense.items.map(item => item.amount)).toEqual([edits ? 4310 : 4210]);
  expect(expense.receiptScan?.missingTotalAcknowledgement?.fingerprint).toBe(receiptScanFingerprint(expense));
  expect(expense.fieldSources?.currency).toBe('user'); expect(expense.receiptScan?.printedTotal).toBeNull();
  if (!edits) expect(await clicks(page)).toEqual(['Confirm & save expense', 'Confirm & save expense']);
});

test('F-01 a 750 versus 450 receipt blocks ordinary Save and requires a written, auditable exception', async ({ page }) => {
  const draft = proposal({ items: [{ id: 'p1', name: 'Pringles', amount: 300, members: ['gary'] }, { id: 'p2', name: 'Pringles', amount: 300, members: ['gary'] }, { id: 'milk', name: 'Milk', amount: 150, members: ['gary', 'sam'] }],
    receiptScan: { version: 1, printedCurrency: 'EUR', printedTotal: 450, status: 'matched', warnings: [],
      sourceLines: [{ lineIndex: 3, observedText: 'BOGOF -3.00', amount: -300, kind: 'adjustment', mappedTo: 'unmapped' }] } });
  const state = await fixtures(page, { draft }); await openDraft(page);
  const banner = page.locator('.receipt-difference');
  await expect(banner).toContainText('€3.00');
  await expect(page.locator('.receipt-scan-totals')).toContainText('€4.50');
  await expect(page.locator('.receipt-scan-totals')).toContainText('€7.50');
  await save(page).click(); expect(state.posts).toBe(0);
  const adjustment = page.getByRole('region', { name: 'Confirm when saving' });
  await expect(adjustment).toContainText('BOGOF -3.00');
  await adjustment.getByRole('button', { name: 'Not part of this bill' }).click();
  await save(page).click(); expect(state.posts).toBe(0);
  await banner.getByText('Save anyway with a written reason', { exact: true }).click();
  const accept = banner.getByRole('button', { name: 'Accept this difference with my reason', exact: true });
  await expect(accept).toBeDisabled();
  await page.getByRole('textbox', { name: 'Reason for the receipt difference', exact: true }).fill('Qualifying promotion is being disputed with the shop.');
  await accept.click(); await expect(banner).toContainText('remains unreconciled');
  await save(page).click(); await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses[0].receiptScan?.calculatedTotal).toBe(750);
  expect(state.trip.expenses[0].receiptScan?.status).toBe('needs-review');
  expect(state.trip.expenses[0].receiptScan?.acknowledgement?.reason).toBe('Qualifying promotion is being disputed with the shop.');
});

for (const labels of [
  { language: 'es', printed: 'Total impreso del recibo', total: 'Total desglosado', blocked: 'No podrás guardar hasta cuadrar la diferencia o registrar una excepción.', disclosure: 'Guardar de todos modos con un motivo escrito', reason: 'Motivo de la diferencia del recibo', accept: 'Aceptar esta diferencia con mi motivo', remains: 'Este recibo sigue sin cuadrar.', save: 'Guardar gasto' },
  { language: 'fr', printed: 'Total imprimé du reçu', total: 'Total détaillé', blocked: 'L’enregistrement est bloqué tant que vous n’avez pas rapproché l’écart ou enregistré une exception.', disclosure: 'Enregistrer quand même avec un motif écrit', reason: 'Motif de l’écart du reçu', accept: 'Accepter cet écart avec mon motif', remains: 'Ce reçu reste non rapproché.', save: 'Enregistrer la dépense' },
  { language: 'de', printed: 'Gedruckte Belegsumme', total: 'Summe der Einzelposten', blocked: 'Das Speichern ist gesperrt, bis du die Differenz abgeglichen oder eine Ausnahme erfasst hast.', disclosure: 'Trotzdem mit schriftlicher Begründung speichern', reason: 'Grund für die Belegdifferenz', accept: 'Diese Differenz mit meiner Begründung akzeptieren', remains: 'Dieser Beleg ist weiterhin nicht abgeglichen.', save: 'Ausgabe speichern' },
] as const) test(`receipt discrepancy and exception stay understandable and enforced in ${labels.language}`, async ({ page }) => {
  const draft = proposal({ items: [{ id: 'coffee', name: 'Café', amount: 750, members: ['gary'] }],
    receiptScan: { version: 1, printedCurrency: 'EUR', printedTotal: 450, status: 'matched', warnings: [] } });
  const state = await fixtures(page, { draft, language: labels.language });
  await openDraft(page);
  await expect(page.locator('html')).toHaveAttribute('lang', labels.language);
  const totals = page.locator('.receipt-scan-totals'), banner = page.locator('.receipt-difference');
  const money = (amount: number) => new Intl.NumberFormat(labels.language, {style:'currency', currency:'EUR'}).format(amount);
  await expect(totals.getByText(labels.printed, { exact: true })).toBeVisible();
  await expect(totals.getByText(labels.total, { exact: true })).toBeVisible();
  await expect(totals).toContainText(money(4.5));
  await expect(totals).toContainText(money(7.5));
  await expect(banner).toContainText(labels.blocked);
  await expect(banner).toContainText(money(3));
  const action = page.locator('.editor-footer').getByRole('button', { name: labels.save, exact: true });
  await action.click();
  expect(state.posts).toBe(0);
  await banner.getByText(labels.disclosure, { exact: true }).click();
  const accept = banner.getByRole('button', { name: labels.accept, exact: true });
  await expect(accept).toBeDisabled();
  const reason = 'Synthetic receipt exception';
  await banner.getByRole('textbox', { name: labels.reason, exact: true }).fill(reason);
  await accept.click();
  await expect(banner).toContainText(labels.remains);
  await expect(banner).toContainText(reason);
  await action.click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses[0].receiptScan?.calculatedTotal).toBe(750);
  expect(state.trip.expenses[0].receiptScan?.status).toBe('needs-review');
  expect(state.trip.expenses[0].receiptScan?.acknowledgement?.reason).toBe(reason);
});

test('processing names only the ongoing read and cannot post incomplete incoming values', async ({ page }) => {
  const hold = deferred(); const state = await fixtures(page, { holdScan: hold.promise });
  await page.goto('/expenses'); await scan(page); await expect.poll(() => state.scans).toBe(1);
  await expect(page.locator('.save-checklist')).toHaveText(/^Reading the receipt…$/);
  await save(page).click(); await expect(page.locator('.save-checklist')).toHaveAttribute('role', 'group');
  await expect(page.locator('.expense-save-announcement')).toContainText('Reading the receipt…');
  await expect(page.locator('.save-checklist')).not.toContainText('Add at least one item');
  await expect(page.locator('.save-checklist')).not.toContainText('Choose the receipt currency'); expect(state.posts).toBe(0);
  hold.resolve(); await expect(page.getByRole('textbox', { name: 'Item 1 name', exact: true })).toHaveValue('Coffee');
});

test('all hard blockers are revealed together and never accepted by confirmation', async ({ page }) => {
  const state = await fixtures(page, { draft: proposal({ receiptScan: { version: 1, printedTotal: null, printedCurrency: 'GBP', status: 'incomplete', warnings: [{ code: 'ambiguous-currency' }] },
    items: [{ id: 'coffee', name: '', amount: null, members: [] }] }) });
  await openDraft(page); await save(page).click(); const list = page.locator('.save-checklist');
  for (const message of ['Enter 1 unreadable price', 'Name 1 item', 'Match the currency']) await expect(list).toContainText(message);
  await expect(list).toHaveAttribute('role', 'group');
  await expect(page.locator('.expense-save-announcement')).toContainText('Enter 1 unreadable price'); await expect(page.getByRole('textbox', { name: 'Amount', exact: true })).toBeFocused();
  expect(state.posts).toBe(0); await expect(save(page)).toHaveText('Save expense');
  await list.getByRole('button', { name: /Match the currency/ }).click();
  await expect(page.getByRole('combobox', { name: 'Currency', exact: true })).toBeFocused();
  await list.getByRole('button', { name: /Name 1 item/ }).click();
  await expect(page.getByRole('textbox', { name: 'Item 1 name', exact: true })).toBeFocused();
});

test('rapid repeated confirmation posts once and success waits for server acceptance', async ({ page }) => {
  const hold = deferred(); const state = await fixtures(page, { holdSave: hold.promise, draft: proposal({ items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: ['gary'] }] }) });
  await openDraft(page); await save(page).evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect.poll(() => state.posts).toBe(1); await expect(page.locator('.saved-banner')).toHaveCount(0);
  await expect(page.locator('.editor-footer .primary')).toBeDisabled(); hold.resolve();
  await expect(page.locator('.editor')).toHaveCount(0); await expect(page.locator('.saved-banner')).toContainText('Saved'); expect(state.posts).toBe(1);
});

test('server rejection retains the editor without a success notice', async ({ page }) => {
  const state = await fixtures(page, { rejectSave: true, draft: proposal({ items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: ['gary'] }] }) });
  await openDraft(page); await save(page).click(); await expect(page.locator('.editor .error')).toContainText('The server could not accept this expense');
  await expect(page.locator('.editor')).toBeVisible(); await expect(page.locator('.saved-banner')).toHaveCount(0); expect(state.posts).toBe(1); expect(state.trip.expenses).toHaveLength(0);
});

test('cancelled and replaced uploads cannot open their old photos or start extra scans', async ({ page }) => {
  const first = deferred(), second = deferred();
  const state = await fixtures(page, { holdUpload: index => index === 1 ? first.promise : index === 2 ? second.promise : Promise.resolve() });
  await page.goto('/receipts'); await page.getByRole('button', { name: 'Add receipt', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a receipt' }), input = dialog.locator('input[type=file]').last();
  await dialog.getByRole('textbox', { name: /Who bought what/ }).fill('Gary had the coffee');
  await input.setInputFiles(photo); await expect.poll(() => state.uploads).toBe(1);
  await dialog.getByRole('button', { name: 'Cancel upload', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: /Who bought what/ })).toHaveValue('Gary had the coffee');
  // Cancellation retires the exact photo checkpoint asynchronously. A real
  // picker cannot select while disabled; wait for its authorised next state.
  await expect(input).toBeEnabled();
  await input.setInputFiles(photo); await expect.poll(() => state.uploads).toBe(2);
  await expect(input).toBeEnabled();
  await input.setInputFiles(photo); await expect.poll(() => state.uploads).toBe(3);
  first.resolve(); second.resolve();
  await expect(dialog).toBeHidden(); await expect(page.getByRole('textbox', { name: 'Item 1 name', exact: true })).toHaveValue('Coffee');
  expect(state.scans).toBe(1); expect(state.posts).toBe(0); expect(state.trip.drafts).toHaveLength(1); expect(state.trip.drafts[0].receiptId).toBe(photoId(3));
});

test('suspicious manual FX appears before Save and confirmation needs no modal', async ({ page }) => {
  const state = await fixtures(page); await page.goto('/expenses'); await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Taxi'); await page.getByRole('textbox', { name: 'Amount', exact: true }).fill('10');
  await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('GBP');
  await expect(page.locator('.rate-result')).toContainText('Daily reference rate');
  await page.locator('.manual-rate summary').click(); await page.getByRole('textbox', { name: /1 GBP in EUR/ }).fill('0.98');
  await expect(page.locator('.fx-panel')).toContainText('Manual rate differs from reference by 14%');
  await expect(page.getByRole('region', { name: 'Confirm when saving' })).toContainText('Manual rate differs from reference by 14%');
  await page.locator('.manual-rate summary').click();
  const fxUrl=page.url(), fxHistory=await page.evaluate(()=>history.length);
  await page.getByRole('region',{name:'Confirm when saving'}).getByRole('button',{name:'Check rate',exact:true}).click();
  await expect(page.getByRole('textbox',{name:/1 GBP in EUR/})).toBeFocused();
  expect(page.url()).toBe(fxUrl); expect(await page.evaluate(()=>history.length)).toBe(fxHistory);
  await expect(save(page)).toHaveText('Confirm & save expense'); await save(page).click();
  await expect(page.getByRole('region', { name: 'Confirm when saving' }).getByRole('heading')).toBeFocused();
  expect(state.posts).toBe(0);
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0); await expect(page.getByRole('dialog', { name: 'Check manual exchange rate' })).toHaveCount(0); expect(state.posts).toBe(1);
});


test('after the photo upload the draft save locks cancel, close, Escape and replacement', async ({ page }) => {
  const hold = deferred(), state = await fixtures(page, {holdDraftSave:hold.promise});
  await page.goto('/receipts'); await page.getByRole('button',{name:'Add receipt',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add a receipt'}), input=dialog.locator('input[type=file]').last();
  await input.setInputFiles(photo); await expect.poll(()=>state.draftPosts).toBe(1);
  await expect(dialog.getByRole('status').filter({hasText:'Saving receipt…'})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Cancel upload',exact:true})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'Close receipt upload',exact:true})).toBeDisabled();
  for(const fileInput of await dialog.locator('input[type=file]').all()) await expect(fileInput).toBeDisabled();
  await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
  // A picker result queued before the controls locked must also be ignored by the handler.
  await input.setInputFiles(photo);
  hold.resolve(); await expect(dialog).toBeHidden();
  await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Coffee');
  expect(state.uploads).toBe(1); expect(state.draftPosts).toBe(1); expect(state.scans).toBe(1); expect(state.posts).toBe(0);
  expect(state.trip.drafts).toHaveLength(1); expect(state.trip.drafts[0].receiptId).toBe(photoId(1));
});

test('a failed draft save unlocks the retained photo and notes for retry', async ({ page }) => {
  const state=await fixtures(page,{rejectDraftSave:true}); await page.goto('/receipts');
  await page.getByRole('button',{name:'Add receipt',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add a receipt'}), input=dialog.locator('input[type=file]').last();
  await dialog.getByRole('textbox',{name:/Who bought what/}).fill('Gary had the coffee');
  await input.setInputFiles(photo); await expect(dialog.getByRole('button',{name:'Retry upload',exact:true})).toBeEnabled();
  await expect(dialog.getByRole('textbox',{name:/Who bought what/})).toHaveValue('Gary had the coffee');
  await expect(input).toBeDisabled(); await expect(dialog.getByRole('button',{name:'Close receipt upload',exact:true})).toBeEnabled();
  expect(state.trip.drafts).toHaveLength(0); expect(state.scans).toBe(0);
  state.recoverDraftSave(); await dialog.getByRole('button',{name:'Retry upload',exact:true}).click();
  await expect(dialog).toBeHidden(); await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Coffee');
  expect(state.trip.drafts).toHaveLength(1); expect(state.scans).toBe(1); expect(state.posts).toBe(0);
  expect(state.trip.drafts[0].conversation?.[0].text).toBe('Gary had the coffee');
  expect(state.uploads).toBe(1); expect(state.uniqueUploads).toBe(1);
});

test('item evidence jumps focus the field without adding a history entry, and photo access is shared', async ({ page }) => {
  const state=await fixtures(page,{draft:proposal({receiptScan:{version:1,printedTotal:null,printedCurrency:'EUR',status:'incomplete',warnings:[{code:'ambiguous-currency'}]},items:[{id:'coffee',name:'Coffee',amount:4210,members:['gary'],scanSource:{confidence:'low'}}]})});
  await openDraft(page); const summary=page.getByRole('region',{name:'Confirm when saving'});
  // One photo affordance: the receipt's thumbnail opens the zoomable photo.
  await expect(page.getByRole('button',{name:'View receipt photo',exact:true})).toHaveCount(1);
  await expect(summary.getByRole('link')).toHaveCount(0);
  const before={url:page.url(),history:await page.evaluate(()=>history.length)};
  await summary.getByRole('button',{name:'Check Coffee',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toBeFocused();
  expect(page.url()).toBe(before.url); expect(await page.evaluate(()=>history.length)).toBe(before.history); expect(state.posts).toBe(0);
});

test('a blocked Save announces once per press, while field edits leave the announcement untouched', async ({ page }) => {
  await fixtures(page); await page.goto('/expenses'); await page.getByRole('button',{name:'Add expense',exact:true}).click();
  await expect(page.locator('.save-checklist')).toHaveCount(0);
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('T');
  await expect(page.locator('.save-checklist')).toHaveCount(0);
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('');
  await save(page).click();
  const announcement=page.locator('.expense-save-announcement'); await expect(announcement).toContainText('Add an expense name');
  await page.evaluate(()=>{
    const root=document.querySelector('.expense-save-announcement')!;
    const changes:number[]=[]; Object.defineProperty(window,'__saveAnnouncements',{value:changes});
    new MutationObserver(()=>changes.push(changes.length+1)).observe(root,{subtree:true,childList:true,characterData:true});
  });
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('Taxi');
  await expect(page.locator('.save-checklist')).not.toContainText('Add an expense name');
  await expect(page.locator('.save-checklist')).toHaveAttribute('role','group');
  expect(await page.evaluate(()=>(window as unknown as {__saveAnnouncements:number[]}).__saveAnnouncements.length)).toBe(0);
  await save(page).click(); await expect(announcement).toHaveText('Enter the amount');
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {__saveAnnouncements:number[]}).__saveAnnouncements.length)).toBe(1);
});

test('offline is explanatory text and a Save press leaves focus at Save', async ({ page }) => {
  const state=await fixtures(page); await page.goto('/expenses'); await page.getByRole('button',{name:'Add expense',exact:true}).click();
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('Taxi'); await page.getByRole('textbox',{name:'Amount',exact:true}).fill('12');
  await page.context().setOffline(true);
  await expect(page.locator('.save-checklist')).toContainText('You’re offline. Reconnect to save');
  await expect(page.locator('.save-checklist').getByRole('button',{name:/offline/})).toHaveCount(0);
  await save(page).evaluate(button=>{(button as HTMLButtonElement).focus();(button as HTMLButtonElement).click();});
  await expect(save(page)).toBeFocused(); await expect(page.locator('.expense-save-announcement')).toContainText('You’re offline');
  expect(state.posts).toBe(0); await page.context().setOffline(false);
});

test('F-07: a name typed before the photo survives reading, items fill in without a review tap, and the keyboard stays down', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Scan receipt', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Expense name', exact: true });
  await expect(name).toHaveAttribute('placeholder', 'Name (optional)');
  await expect(name).not.toBeFocused();
  await scan(page, 'Snacks for the train');
  await expect.poll(() => state.scans).toBe(1);
  await expect(page.locator('.receipt-scan-totals')).toContainText('€42.10');
  await expect(name).toHaveValue('Snacks for the train');
  await expect(name).not.toBeFocused();
  await expect(page.getByRole('button', { name: 'Review processed receipt', exact: true })).toHaveCount(0);
  await expect(page.locator('.editor')).not.toContainText('Add an expense name');
});

test('F-07: with no typed name the merchant fills it in', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await scan(page);
  await expect.poll(() => state.scans).toBe(1);
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Coffee and cake');
});

test('F-11: after a reload mid-reading the draft row says Reading receipt…, then fills in by itself', async ({ page }) => {
  const hold = deferred();
  const state = await fixtures(page, { holdScan: hold.promise });
  await page.goto('/expenses');
  await scan(page);
  await expect.poll(() => state.scans).toBe(1);
  // The phone locks or the page reloads while the server is still reading.
  await page.goto('/receipts');
  const row = page.locator('.draft').first();
  await expect(row).toContainText('Reading receipt…');
  hold.resolve();
  // The stored proposal arrives with the next background refresh.
  await expect(row).toContainText('Ready to review', { timeout: 15_000 });
  expect(state.scans).toBe(1);
});

test('F-11: a reading that never stored a proposal says so after the time limit', async ({ page }) => {
  const state = await fixtures(page, { holdScan: new Promise(() => {}) });
  await page.goto('/expenses');
  await scan(page);
  await expect.poll(() => state.scans).toBe(1);
  // Jump past the server's limit: the saved start time is moved back.
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter(value => value.startsWith('triptab:reading:'))) {
      const entries = JSON.parse(localStorage.getItem(key)!) as Record<string, { startedAt: number }>;
      for (const entry of Object.values(entries)) entry.startedAt -= 10 * 60_000;
      localStorage.setItem(key, JSON.stringify(entries));
    }
  });
  await page.goto('/receipts');
  await expect(page.locator('.draft').first()).toContainText('Reading didn’t finish · open it to read again');
});

// F-07 (audit reconciliation): all four ways to start a scan begin with an
// optional name, and a typed name survives reading.
test('F-07: in a bill, Scan receipt also starts with an optional name, which survives reading', async ({ page }) => {
  const state = await fixtures(page, { trip: { ...structuredClone(base), kind: 'bill', name: 'Dinner' } as Trip });
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Scan receipt', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Expense name', exact: true });
  await expect(name).toHaveAttribute('placeholder', 'Name (optional)');
  await expect(name).not.toBeFocused();
  await name.fill('Team lunch');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.editor .receipt-capture-action').filter({ hasText: 'Scan receipt' }).click();
  await (await chooser).setFiles(photo);
  await expect.poll(() => state.scans).toBe(1);
  await expect(page.locator('.receipt-scan-totals')).toContainText('€42.10');
  await expect(name).toHaveValue('Team lunch');
  await expect(page.getByRole('button', { name: 'Review processed receipt', exact: true })).toHaveCount(0);
});

test('F-07: the receipt inbox asks for an optional name before the photo; a typed name is saved as the person\'s and survives reading', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/receipts');
  await page.getByRole('button', { name: 'Add receipt', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a receipt', exact: true });
  const name = dialog.getByRole('textbox', { name: /Expense name/ });
  await expect(name).toHaveAttribute('placeholder', 'Name (optional)');
  await name.fill('Team lunch');
  await dialog.getByLabel('Choose image').setInputFiles(photo);
  await expect.poll(() => state.trip.drafts.length).toBe(1);
  expect([state.trip.drafts[0].title, state.trip.drafts[0].fieldSources?.title]).toEqual(['Team lunch', 'user']);
  await expect.poll(() => state.scans).toBe(1);
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Team lunch');
  expect(state.trip.drafts[0].title).toBe('Team lunch');
});

test('F-07: the receipt inbox without a typed name lets the merchant name it', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/receipts');
  await page.getByRole('button', { name: 'Add receipt', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add a receipt', exact: true }).getByLabel('Choose image').setInputFiles(photo);
  await expect.poll(() => state.scans).toBe(1);
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Coffee and cake');
});

// The fourth entry point, Split a bill → (More options) Name → Scan receipt, is
// covered in bill.spec.ts "[P4] explicit name and settlement currency survive the
// first foreign-currency scan" (typed name kept, stored as the person's).

test('a tip added after the receipt was printed saves without changing the photographed total', async ({ page }) => {
  const state = await fixtures(page, { draft: proposal({ items: [{ id: 'coffee', name: 'Coffee', amount: 4210, members: ['gary', 'sam'] }] }) });
  await openDraft(page);
  await page.getByRole('button', { name: 'Tip, tax or discount', exact: true }).click();
  await page.locator('#expense-adjustments').getByRole('textbox', { name: 'tip', exact: true }).fill('5.00');
  await expect(page.locator('.receipt-difference')).toHaveCount(0);
  await expect(page.getByText(/Tip added separately/).first()).toBeAttached();
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(1);
  const saved = state.trip.expenses[0];
  expect(saved.tip).toBe(500);
  expect(saved.receiptScan).toMatchObject({ printedTotal: 4210, calculatedTotal: 4210, status: 'matched' });
});

test('a matched receipt shows the proposed cross-buyer discount before posting', async ({ page }) => {
  const draft = proposal({
    receiptScan: { version: 1, status: 'matched', printedCurrency: 'EUR', printedTotal: 400, warnings: [] },
    items: [{ id: 'bread', name: 'Bread', amount: 300, members: ['gary'] },
      { id: 'milk', name: 'Milk', amount: 300, members: ['sam'] }],
    adjustments: [{ id: 'offer', label: 'Basket discount', kind: 'discount', amount: 200,
      scope: { type: 'items', itemIds: ['bread', 'milk'] }, source: 'receipt' }],
  });
  // The real reading persists its proposal through writeLedger before review.
  // Mirror validation and rule stamping instead of serving raw proposal JSON.
  const [storedTrip] = validateLedger({ trips: [{ ...base, drafts: [draft] }] },
    { source: 'web', previous: { trips: [base] } }).trips;
  const state = await fixtures(page, { trip: storedTrip });
  await openDraft(page);
  const summary = page.getByRole('region', { name: 'Confirm when saving' });
  await expect(summary).toContainText('Basket discount');
  await expect(summary).toContainText('Bread, Milk');
  await save(page).click();
  await expect(summary.getByRole('heading')).toBeFocused();
  expect(state.posts).toBe(0);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/ledger') && r.request().method() === 'POST'),
    save(page).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.trip.drafts).toHaveLength(0);
  expect(state.trip.expenses[0].receiptScan?.status).toBe('matched');
  expect(expenseShares(state.trip.expenses[0], state.trip.members, 'EUR')).toEqual([200, 200]);
});

test('reload after a lost receipt upload response offers explicit same-byte recovery',async({page})=>{
  const state=await fixtures(page,{loseUploadResponse:true});
  await page.goto('/receipts');await page.getByRole('button',{name:'Add receipt',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add a receipt'});
  await dialog.getByRole('textbox',{name:'Expense name',exact:false}).fill('Named coffee');
  await dialog.getByRole('textbox',{name:/Who bought what/}).fill('Gary had the coffee');
  await dialog.locator('input[type=file]').last().setInputFiles(photo);
  await expect(dialog.getByRole('button',{name:'Retry upload',exact:true})).toBeEnabled();
  expect(state.uploads).toBe(1);expect(state.draftPosts).toBe(0);
  await page.reload();
  const resume=page.getByRole('button',{name:'Resume receipt upload',exact:true});
  await expect(resume).toBeVisible();
  expect(state.uploads).toBe(1);expect(state.draftPosts).toBe(0);expect(state.scans).toBe(0);
  await resume.click();await expect(page.locator('.editor')).toBeVisible();
  await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Coffee');
  expect(state.uploads).toBe(2);expect(state.uniqueUploads).toBe(1);expect(new Set(state.uploadKeys).size).toBe(1);
  expect(state.draftPosts).toBe(1);expect(state.scans).toBe(1);expect(state.posts).toBe(0);
  expect(state.trip.drafts[0].title).toBe('Named coffee');
  expect(state.trip.drafts[0].conversation?.[0].text).toBe('Gary had the coffee');
  await page.reload();await expect(resume).toHaveCount(0);
});

test('a committed draft with a lost acknowledgement is never uploaded or created again',async({page})=>{
  const state=await fixtures(page,{loseDraftResponse:true});
  await page.goto('/receipts');await page.getByRole('button',{name:'Add receipt',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add a receipt'});
  await dialog.locator('input[type=file]').last().setInputFiles(photo);
  await expect(dialog.getByRole('button',{name:'Retry upload',exact:true})).toBeEnabled();
  expect(state.draftPosts).toBe(1);expect(state.uploads).toBe(1);expect(state.trip.drafts).toHaveLength(1);
  const saved=state.trip.drafts[0].id;
  state.restoreLedgerRead();await page.reload();
  const resume=page.getByRole('button',{name:'Resume receipt upload',exact:true});
  await expect(resume).toBeVisible();await resume.click();
  await expect(page.locator('.editor')).toBeVisible();
  expect(state.trip.drafts.map(draft=>draft.id)).toEqual([saved]);
  expect(state.uploads).toBe(1);expect(state.draftPosts).toBe(1);expect(state.scans).toBe(0);expect(state.posts).toBe(0);
  await page.reload();await expect(resume).toHaveCount(0);
});

test('another tab cannot discard or resume an inbox photo while the original upload holds the lock',async({page,context})=>{
  const hold=deferred(),state=await fixtures(page,{holdUpload:()=>hold.promise});
  const other=await context.newPage(); await fixtures(other);
  await page.goto('/receipts');await page.getByRole('button',{name:'Add receipt',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add a receipt'});
  await dialog.locator('input[type=file]').last().setInputFiles(photo);await expect.poll(()=>state.uploads).toBe(1);
  await other.goto('/receipts');
  const resume=other.getByRole('button',{name:'Resume receipt upload',exact:true});
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(other.getByRole('alert').filter({hasText:'Another tab is handling this receipt upload'})).toBeVisible();
  const banner=resume.locator('..');
  await banner.getByRole('button',{name:'Discard',exact:true}).click();
  await other.getByRole('dialog',{name:'Discard saved draft?'}).getByRole('button',{name:'Discard draft',exact:true}).click();
  await expect(other.getByRole('alert').filter({hasText:'Another tab is handling this receipt upload'})).toBeVisible();
  hold.resolve();await expect(page.locator('.editor')).toBeVisible();
  expect(state.uploads).toBe(1);expect(state.draftPosts).toBe(1);expect(state.trip.drafts).toHaveLength(1);
  await other.reload();await expect(resume).toHaveCount(0);
  await other.close();
});

for(const language of ['es','fr','de'] as const) test(`receipt capture and asynchronous reading states are translated in ${language}`,async({page})=>{
  const holdPhoto=deferred(),holdScan=deferred();
  const state=await fixtures(page,{language,holdUpload:()=>holdPhoto.promise,holdScan:holdScan.promise});
  const t=(key:string)=>getUiCatalog(language)[key] || key;
  await page.goto('/receipts');await expect(page.locator('html')).toHaveAttribute('lang',language);
  await page.getByRole('button',{name:t('Add receipt'),exact:true}).click();
  const dialog=page.getByRole('dialog',{name:t('Add a receipt')});
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(t('Choose image'),{exact:true})).toBeVisible();
  await dialog.locator('summary').click();
  await expect(dialog.getByPlaceholder(t('City or venue · otherwise read from receipt'))).toBeVisible();
  await dialog.locator('input[type=file]').last().setInputFiles(photo);
  await expect.poll(()=>state.uploads).toBe(1);
  await expect(dialog.getByRole('button',{name:t('Cancel upload'),exact:true})).toBeVisible();
  await expect(dialog.getByRole('status').filter({hasText:t('Uploading photo…')})).toBeVisible();
  holdPhoto.resolve();
  await expect.poll(()=>state.scans).toBe(1);
  await expect(page.locator('.receipt-capture-status').filter({hasText:t('Reading receipt with AI…')}).first()).toBeVisible();
  expect(state.posts).toBe(0);
  holdScan.resolve();
  await expect(page.locator('.editor')).toBeVisible();
  await expect.poll(()=>state.trip.drafts[0]?.status).toBe('review');
});

test('explicit pending photo discard unlocks a new capture without reusing the discarded attempt',async({page})=>{
 const state=await fixtures(page,{loseUploadResponse:true});
 await page.goto('/receipts');await page.getByRole('button',{name:'Add receipt',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Add a receipt'});
 await dialog.locator('input[type=file]').last().setInputFiles(photo);
 await expect(dialog.getByRole('button',{name:'Retry upload',exact:true})).toBeEnabled();
 await dialog.getByRole('button',{name:'Close receipt upload',exact:true}).click();
 const resume=page.getByRole('button',{name:'Resume receipt upload',exact:true});
 await expect(resume).toBeVisible();
 await resume.locator('..').getByRole('button',{name:'Discard',exact:true}).click();
 await page.getByRole('dialog',{name:'Discard saved draft?'}).getByRole('button',{name:'Discard draft',exact:true}).click();
 await expect(resume).toHaveCount(0);
 await page.getByRole('button',{name:'Add receipt',exact:true}).click();
 const next=page.getByRole('dialog',{name:'Add a receipt'}).locator('input[type=file]').last();
 await expect(next).toBeEnabled();await next.setInputFiles(photo);
 await expect(page.locator('.editor')).toBeVisible();
 expect(state.uploads).toBe(2);expect(state.uniqueUploads).toBe(2);expect(state.draftPosts).toBe(1);
});

test('editor photo and its existing manual form survive reload with the same upload attempt',async({page})=>{
  const holdScan=deferred(),state=await fixtures(page,{loseUploadResponse:true,holdScan:holdScan.promise});
  await page.goto('/expenses');await page.getByRole('button',{name:'Add expense',exact:true}).click();
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('Train coffee');
  await page.getByRole('textbox',{name:'Amount',exact:true}).fill('3.75');
  await page.locator('.editor input[type=file]').last().setInputFiles(photo);
  // The recovery banner is published before dispatch; wait for the lost
  // response and completion of the first attempt, not merely its visibility.
  await expect.poll(()=>state.uploads).toBe(1);
  await expect(page.getByRole('button',{name:'Resume receipt upload',exact:true})).toBeEnabled();
  expect(state.draftPosts).toBe(0);expect(state.posts).toBe(0);
  page.once('dialog',dialog=>void dialog.accept());await page.reload();
  const open=page.getByRole('button',{name:'Open receipt form',exact:true});
  await expect(open).toBeVisible();expect(state.uploads).toBe(1);
  await open.click();await expect(page.getByRole('textbox',{name:'Expense name',exact:true})).toHaveValue('Train coffee');
  await expect(page.getByRole('textbox',{name:'Amount',exact:true})).toHaveValue('3.75');
  const resume=page.getByRole('button',{name:'Resume receipt upload',exact:true});
  await expect(resume).toBeVisible();expect(state.uploads).toBe(1);
  await resume.click();await expect.poll(()=>state.draftPosts).toBe(1);
  await expect.poll(()=>state.scans).toBe(1);
  expect(state.uploads).toBe(2);expect(state.uniqueUploads).toBe(1);expect(new Set(state.uploadKeys).size).toBe(1);
  expect(state.trip.drafts[0].title).toBe('Train coffee');expect(state.trip.drafts[0].items[0].amount).toBe(375);expect(state.posts).toBe(0);
  holdScan.resolve();
  await expect.poll(()=>state.trip.drafts[0].status).toBe('review');
});

test('committed editor receipt draft after lost acknowledgement opens its canonical photo without another write',async({page})=>{
  const state=await fixtures(page,{loseDraftResponse:true});
  await page.goto('/expenses');await page.getByRole('button',{name:'Add expense',exact:true}).click();
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('Saved coffee');
  await page.getByRole('textbox',{name:'Amount',exact:true}).fill('3.75');
  await page.locator('.editor input[type=file]').last().setInputFiles(photo);
  await expect(page.getByRole('button',{name:'Resume receipt upload',exact:true})).toBeVisible();
  await expect.poll(()=>state.draftPosts).toBe(1);
  const saved=state.trip.drafts[0].id;
  // Do not restore the ledger read until the first upload has finished all
  // its acknowledgement checks. Otherwise the test may successfully
  // confirm and clear the pending photo before the reload it is testing.
  await expect(page.getByRole('button',{name:'Resume receipt upload',exact:true})).toBeEnabled();
  state.restoreLedgerRead();page.once('dialog',dialog=>void dialog.accept());await page.reload();
  await page.getByRole('button',{name:'Open receipt form',exact:true}).click();
  const resume=page.getByRole('button',{name:'Resume receipt upload',exact:true});
  await expect(resume).toBeVisible();await resume.click();
  await expect(resume).toHaveCount(0);
  expect(state.trip.drafts.map(value=>value.id)).toEqual([saved]);
  expect(state.uploads).toBe(1);expect(state.draftPosts).toBe(1);expect(state.posts).toBe(0);
  await expect(page.getByRole('textbox',{name:'Expense name',exact:true})).toHaveValue('Saved coffee');
});


test('the first automatically filled scan keeps edits through a reload without submitting or rescanning', async ({page}) => {
  const state=await fixtures(page);
  await page.goto('/expenses');await scan(page);
  const title=page.getByRole('textbox',{name:'Expense name',exact:true});
  await expect(title).toHaveValue('Coffee and cake');
  await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Coffee');
  await title.fill('My corrected café');
  await page.getByRole('textbox',{name:'Amount',exact:true}).fill('43.50');
  const id=state.trip.drafts[0].id;
  await expect.poll(()=>page.evaluate(async id=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const op=indexedDB.open('triptab-manual-recovery',1);op.onsuccess=()=>resolve(op.result);op.onerror=()=>reject(op.error);});
    try{return await new Promise<unknown>((resolve,reject)=>{
      const tx=db.transaction('drafts');const request=tx.objectStore('drafts').get('triptab:unsaved-entry:typed:v1:'+JSON.stringify(['owner','confirm-trip','receipt',id]));
      request.onsuccess=()=>resolve(request.result?.draft?.entry?.fields);request.onerror=()=>reject(request.error);
    });}finally{db.close();}
  },id)).toMatchObject({text:{title:'My corrected café'},money:{items:[{id:'coffee',amount:4350}]}});
  await page.goto('/receipts');
  await page.getByRole('button',{name:'Review',exact:true}).click();
  await expect(title).toHaveValue('Coffee and cake');
  await page.locator('.saved-expense-recovery').filter({hasText:'Unsaved receipt names'}).getByRole('button',{name:'Resume',exact:true}).click();
  await expect(title).toHaveValue('My corrected café');
  await expect(page.getByRole('textbox',{name:'Amount',exact:true})).toHaveValue('43.50');
  await expect(save(page)).toBeDisabled(); // monetary recovery requires explicit fresh verification
  expect(state.scans).toBe(1);expect(state.posts).toBe(0);
});

test('an expense name entered during the first scan is recovered against the saved proposal', async ({page}) => {
  const hold = deferred(), state = await fixtures(page,{holdScan:hold.promise});
  await page.goto('/expenses');await scan(page);
  await expect.poll(()=>state.scans).toBe(1);
  const title=page.getByRole('textbox',{name:'Expense name',exact:true});
  await title.fill('Personally named after upload');
  expect(state.trip.drafts[0].title).not.toBe('Personally named after upload');
  hold.resolve();
  await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Coffee');
  await expect(title).toHaveValue('Personally named after upload');
  const id=state.trip.drafts[0].id;
  await expect.poll(()=>page.evaluate(async id=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const op=indexedDB.open('triptab-manual-recovery',1);op.onsuccess=()=>resolve(op.result);op.onerror=()=>reject(op.error);});
    try{return await new Promise<unknown>((resolve,reject)=>{
      const tx=db.transaction('drafts');const request=tx.objectStore('drafts').get('triptab:unsaved-entry:typed:v1:'+JSON.stringify(['owner','confirm-trip','receipt',id]));
      request.onsuccess=()=>resolve(request.result?.draft?.entry?.fields);request.onerror=()=>reject(request.error);
    });}finally{db.close();}
  },id)).toMatchObject({text:{title:'Personally named after upload'}});
  await page.goto('/receipts');await page.getByRole('button',{name:'Review',exact:true}).click();
  await expect(title).toHaveValue('Coffee and cake');
  await page.locator('.saved-expense-recovery').getByRole('button',{name:'Resume',exact:true}).click();
  await expect(title).toHaveValue('Personally named after upload');
  expect(state.scans).toBe(1);expect(state.posts).toBe(0);
});
