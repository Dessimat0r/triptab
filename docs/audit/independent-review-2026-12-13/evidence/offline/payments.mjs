// O5 — payment edits on reload, failed confirm and session loss; OFF-NEW double activation of Review/Confirm.
// Real Worker. The only injected fault is the SIMULATED 500 on POST /api/ledger in scenario B.
// The 401 in scenario C is REAL: the same session is revoked server-side via POST /api/auth {action:'logout'}.
import * as L from './lib.mjs';
const log = L.logger('payments');
const payId = L.uid();
const a = await L.accountWithTrip('Alice', { others: ['Bob'], expenses: [L.expense({ title: 'Breakfast', amount: 1246, payer: 'm-alice', members: ['m-alice', 'm-bob'] })],
  payments: [{ id: payId, from: 'm-bob', to: 'm-alice', amount: 100, date: '2026-12-11', note: 'Original' }] });
let { context, page, dir } = await L.launch();
let dialogs = L.watch(page, log);
L.traffic(page, log);
await context.addCookies(L.cookiesFor(a.session));
const serverPayment = async () => (await L.tripFromServer(a.session, a.tripId)).trip.payments.map(p => `${p.amount}/${p.note ?? ''}`);
const editor = () => page.locator('.payment-editor');
async function openEdit() {
  await L.gotoApp(page, '/balances');
  await page.getByRole('group', { name: 'payments' }).getByRole('button', { name: 'Edit', exact: true }).first().click();
  await editor().waitFor();
}
const values = async () => ({ amount: await editor().getByRole('textbox', { name: /Amount/ }).inputValue(), note: await editor().getByRole('textbox', { name: /Note/ }).inputValue() });

// A: reload before review.
await openEdit();
await editor().getByRole('textbox', { name: /Amount/ }).fill('2.80');
await editor().getByRole('textbox', { name: /Note/ }).fill('Changed before review');
let d = dialogs.length;
await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1500);
log('A reload before review: beforeunload prompts =', dialogs.length - d);
await openEdit();
log('A reopened values', await values(), 'server', await serverPayment());
await editor().getByRole('button', { name: 'Close payment editor' }).click();

// B: Review -> Confirm with a SIMULATED 500, then reload.
await openEdit();
await editor().getByRole('textbox', { name: /Amount/ }).fill('2.80');
await editor().getByRole('textbox', { name: /Note/ }).fill('Changed then failed');
await editor().getByRole('button', { name: 'Review payment' }).click();
await page.route('**/api/ledger', route => route.request().method() === 'POST'
  ? (log('SIMULATED 500 POST /api/ledger'), route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated save failure' }) }))
  : route.continue());
await editor().getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(1200);
log('B after failed confirm: editor visible', await editor().isVisible(), 'error', await editor().locator('.error').textContent().catch(() => ''));
await L.shot(page, 'o5-failed-confirm');
await page.unroute('**/api/ledger');
d = dialogs.length;
await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1500);
log('B reload after failure: beforeunload prompts =', dialogs.length - d);
await openEdit();
log('B reopened values', await values(), 'server', await serverPayment());
await editor().getByRole('button', { name: 'Close payment editor' }).click();

// C: REAL 401 — this browser's session is revoked server-side while the payment editor is dirty.
await openEdit();
await editor().getByRole('textbox', { name: /Note/ }).fill('Typed before session ended');
const out = await L.apiCall(a.session, '/api/auth', { method: 'POST', body: { action: 'logout' } });
log('C server-side logout of the same session ->', out.status);
await page.waitForTimeout(8000); // background refresh runs every 5 s
log('C after background refresh: payment editor visible', await editor().isVisible(), 'auth form visible', await page.getByRole('button', { name: /Sign in|Create account/ }).first().isVisible().catch(() => false));
await L.shot(page, 'o5-after-401');
// Sign in again as the SAME account through the visible form (it defaults to "Create your TripTab account").
log('C auth panel heading', await page.locator('main h2').first().textContent().catch(() => ''));
await page.getByRole('button', { name: 'Sign in', exact: true }).click();
await page.getByRole('textbox', { name: 'Email' }).fill(a.email);
await page.getByLabel('Password', { exact: true }).fill('synthetic passphrase 42');
await page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Email' }) }).locator('button[type=submit], button:not([type])').last().click();
await page.waitForTimeout(4000);
log('C after same-account sign-in: payment editor visible', await editor().isVisible(), 'recovery banners', await page.locator('.unsaved-entry').allInnerTexts());
a.session = await L.login(a.email);
await openEdit();
log('C reopened values', await values(), 'server', await serverPayment());
await editor().getByRole('button', { name: 'Close payment editor' }).click();

// D (comparison for O1): deleting a POSTED expense in the main app.
await L.gotoApp(page, '/expenses');
await page.getByRole('button', { name: /Actions for Breakfast/ }).first().click();
log('D row actions menu', await page.getByRole('menuitem').allInnerTexts().catch(() => []));
await page.getByRole('menuitem', { name: /Delete/ }).first().click();
await page.waitForTimeout(800);
const confirmDlg = page.locator('.confirmation-sheet');
log('D confirmation shown for delete?', await confirmDlg.isVisible().catch(() => false), await confirmDlg.innerText().catch(() => ''));
if (await confirmDlg.isVisible().catch(() => false)) { await confirmDlg.getByRole('button', { name: 'Delete expense' }).click(); await page.waitForTimeout(1500); }
log('D banner after delete', (await page.locator('.saved-banner').allInnerTexts()).join(' | '));
await L.shot(page, 'o1-compare-main-app-delete-undo');
await page.getByRole('button', { name: /Undo/ }).first().click();
await page.waitForTimeout(1500);
log('D after Undo: server expenses', (await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => e.title));

// E: double activation on "Review payment" for a NEW payment.
await L.gotoApp(page, '/balances');
const before = (await L.tripFromServer(a.session, a.tripId)).trip.payments.length;
await page.getByRole('button', { name: 'Record payment', exact: true }).click();
await editor().waitFor();
await editor().getByRole('textbox', { name: /Amount/ }).fill('3.00');
await editor().getByRole('button', { name: 'Review payment' }).dblclick();
await page.waitForTimeout(2000);
const afterDbl = (await L.tripFromServer(a.session, a.tripId)).trip.payments.length;
log('E dblclick on Review payment: payments before', before, 'after', afterDbl, 'editor still open', await editor().isVisible());
if (await editor().isVisible()) { await L.shot(page, 'pay-dblclick-review'); await editor().getByRole('button', { name: 'Close payment editor' }).click().catch(() => {}); }

// F: double activation on "Confirm payment" (after a normal single Review).
await L.gotoApp(page, '/balances');
const b2 = (await L.tripFromServer(a.session, a.tripId)).trip.payments.length;
await page.getByRole('button', { name: 'Record payment', exact: true }).click();
await editor().waitFor();
await editor().getByRole('textbox', { name: /Amount/ }).fill('1.50');
await editor().getByRole('button', { name: 'Review payment' }).click();
await editor().getByRole('button', { name: 'Confirm payment' }).dblclick();
await page.waitForTimeout(2500);
log('F dblclick on Confirm payment: payments before', b2, 'after', (await L.tripFromServer(a.session, a.tripId)).trip.payments.length);

// G: Enter pressed twice quickly in the amount field (implicit submission).
await L.gotoApp(page, '/balances');
const b3 = (await L.tripFromServer(a.session, a.tripId)).trip.payments.length;
await page.getByRole('button', { name: 'Record payment', exact: true }).click();
await editor().waitFor();
await editor().getByRole('textbox', { name: /Amount/ }).fill('0.75');
await editor().getByRole('textbox', { name: /Amount/ }).press('Enter');
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
log('G Enter, Enter in amount field: payments before', b3, 'after', (await L.tripFromServer(a.session, a.tripId)).trip.payments.length, 'editor open', await editor().isVisible());
await context.close();
log('done');
