// R04 reproduction. Provider output is SIMULATED: the reader keeps a printed
// "BOGOF -3.00" line as evidence but does not map it (mappedTo unmapped), and
// emits NO explicit provider warning. Any warning seen comes from TripTab itself.
// Variant "warn": the provider also emits an explicit unmapped-adjustment warning.
import { withHarness, transcription, Counter, scanFromExpenses, saveButton, geometry, logger } from './harness.mts';
import { expenseShares } from '../../../../../lib/model.ts';

const variant = process.argv[2] || 'nowarn';
const log = logger(`r04-${variant}`);
const output = transcription({ title: 'Corner shop', items: [['Crisps A', 300], ['Crisps B', 300], ['Milk', 150]], printedTotal: 450,
  sourceLines: [{ lineIndex: 3, observedText: 'BOGOF CRISPS -3.00', confidence: 'high', kind: 'adjustment', amount: -300, mappedTo: 'unmapped' }],
  warnings: variant === 'warn' ? [{ code: 'unmapped-adjustment', lineIndex: 3, observedText: 'BOGOF CRISPS -3.00' }] : [] });

await withHarness(async h => {
  await h.setProvider(output);
  const c = new Counter();
  await scanFromExpenses(h, 'bogof.png', c);
  const a = h.alice;
  await a.locator('.items > .item').first().waitFor({ timeout: 20000 });
  await a.waitForTimeout(800);
  const draft = (await h.trip()).drafts[0];
  log('stored draft warnings after processing (server-generated)', draft.receiptScan.warnings);
  log('geometry', await geometry(a));
  await saveButton(a).click(); c.tap('Footer: Save (blocked)');
  await a.waitForTimeout(600);
  log('after first save attempt: checklist', await a.locator('.save-checklist').innerText().catch(() => '(none)'));
  await a.getByRole('button', { name: 'Apply as discount', exact: true }).scrollIntoViewIfNeeded();
  await h.shot(a, 'R04-before-apply');
  await a.getByRole('button', { name: 'Apply as discount', exact: true }).click(); c.tap('Apply as discount');
  const form = a.locator('.adjustment-form');
  await form.waitFor();
  for (const name of ['Crisps A', 'Crisps B']) {
    await form.locator('.adjustment-items label').filter({ hasText: name }).getByRole('checkbox').check(); c.tap(`check ${name}`);
  }
  log('preview', await form.locator('.adjustment-preview, .footnote[role=status]').first().innerText().catch(() => '(none)'));
  await form.getByRole('button', { name: 'Add', exact: true }).click(); c.tap('Add');
  await a.waitForTimeout(600);
  const summary = await a.locator('.receipt-review-summary').innerText().catch(() => '(no summary)');
  log('Confirm-when-saving list after the discount was added', summary.replace(/\n+/g, ' / '));
  const stillOffered = await a.getByRole('button', { name: 'Apply as discount', exact: true }).count();
  log('"Apply as discount" buttons still offered for the applied line', stillOffered);
  log('difference box present', await a.locator('#expense-receipt-difference').count());
  log('footer label', await saveButton(a).innerText());
  await a.locator('.receipt-review-summary').scrollIntoViewIfNeeded().catch(() => {});
  await h.shot(a, `R04-${variant}-after-apply`);
  if (stillOffered) {
    // What happens if the person follows the invitation again?
    await a.getByRole('button', { name: 'Apply as discount', exact: true }).click();
    const again = a.locator('.adjustment-form');
    await again.waitFor();
    for (const name of ['Crisps A', 'Crisps B']) await again.locator('.adjustment-items label').filter({ hasText: name }).getByRole('checkbox').check();
    await a.waitForTimeout(300);
    log('second apply: Add disabled?', await again.getByRole('button', { name: 'Add', exact: true }).isDisabled(), 'problem text', await again.locator('.footnote[role=status]').first().innerText().catch(() => '(none)'));
    await h.shot(a, `R04-${variant}-second-apply`);
    await again.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await saveButton(a).click(); c.tap('Footer: Confirm & save');
  await a.locator('.editor').waitFor({ state: 'detached', timeout: 15000 }).catch(() => log('editor still open'));
  const t = await h.trip();
  const e = t.expenses[0];
  log('posted adjustments', e?.adjustments?.map((x: any) => ({ label: x.label, amount: x.amount, sourceLineIndex: x.sourceLineIndex, scope: x.scope.type, items: x.scope.itemIds?.length })));
  log('posted warnings', e?.receiptScan?.warnings, 'status', e?.receiptScan?.status, 'sourceLines', e?.receiptScan?.sourceLines);
  log('shares alice,bob', e && expenseShares(e, t.members, 'GBP'));
  log('interactions', c.summary());
});
