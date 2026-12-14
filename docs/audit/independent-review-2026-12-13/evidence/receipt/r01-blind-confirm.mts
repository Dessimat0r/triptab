// R01 reproduction + extension. Provider output is SIMULATED.
// Variant A (Astra's case): partial photo, 2 lines, no printed total, incomplete-image warning.
// Variant B (financial consequence): same, plus a printed "RETURN" line the reader could not map,
//   so the itemised amount omits a −£2.00 credit. Measures whether one tap posts it.
import { withHarness, transcription, Counter, scanFromExpenses, saveButton, geometry, logger } from './harness.mts';
import { expenseShares } from '../../../../../lib/model.ts';

const variant = process.argv[2] || 'A';
const log = logger(`r01-${variant}`);
const sourceLines = variant === 'B' ? [{ lineIndex: 2, observedText: 'RETURN MILK -2.00', confidence: 'medium', kind: 'adjustment', amount: -200, mappedTo: 'unmapped' }] : [];
const output = transcription({ title: 'Mini mart', items: [['Bread', 500], ['Milk', 200]], printedTotal: null,
  warnings: [{ code: 'image-may-be-incomplete', lineIndex: null, observedText: 'Bottom of receipt cut off' },
    ...(variant === 'B' ? [{ code: 'unmapped-adjustment', lineIndex: 2, observedText: 'RETURN MILK -2.00' }] : [])],
  sourceLines });

await withHarness(async h => {
  await h.setProvider(output);
  const c = new Counter();
  await scanFromExpenses(h, 'cropped-receipt.png', c);
  const a = h.alice;
  await a.locator('.items > .item').first().waitFor({ timeout: 20000 });
  await a.waitForTimeout(800);
  const g = await geometry(a);
  log('initial geometry', g);
  log('first viewport text', (await a.locator('.editor').innerText()).slice(0, 900).replace(/\n+/g, ' | '));
  await h.shot(a, `R01-${variant}-first-viewport`);
  const label = await saveButton(a).innerText();
  log('footer primary label', label);
  // Is any of the confirmable points rendered in the first viewport?
  const visible = await a.evaluate(`(() => {
    const list = document.querySelector('.receipt-review-summary');
    if (!list) return { listPresent: false };
    const r = list.getBoundingClientRect();
    const footer = document.querySelector('.editor-footer').getBoundingClientRect();
    return { listPresent: true, listTop: Math.round(r.top), footerTop: Math.round(footer.top), inViewAboveFooter: r.top < footer.top && r.bottom > 0,
      items: [...list.querySelectorAll('li')].map(li => li.innerText.replace(/\\n/g, ' / ')) };
  })()`);
  log('confirm list', visible);
  const ledgerPostsBefore = h.calls.filter(x => x.method === 'POST' && x.path === '/api/ledger').length;
  await saveButton(a).click(); c.tap(`Footer: ${label}`);
  await a.locator('.editor').waitFor({ state: 'detached', timeout: 15000 }).catch(() => log('editor still open after tap'));
  const t = await h.trip();
  log('ledger POSTs caused by the one tap', h.calls.filter(x => x.method === 'POST' && x.path === '/api/ledger').length - ledgerPostsBefore);
  log('expenses', t.expenses.length);
  if (t.expenses[0]) {
    const e = t.expenses[0];
    log('posted items', e.items.map((i: any) => [i.name, i.amount]));
    log('adjustments', e.adjustments ?? []);
    log('receiptScan.status', e.receiptScan?.status, 'warnings', e.receiptScan?.warnings, 'missingTotalAcknowledgement', !!e.receiptScan?.missingTotalAcknowledgement, 'acknowledgement', e.receiptScan?.acknowledgement ?? null);
    log('shares (pence) alice,bob', expenseShares(e, t.members, 'GBP'));
  }
  log('interactions', c.summary());
  await h.bob.goto('/balances', { waitUntil: 'load' });
  await h.bob.waitForTimeout(1500);
  log('bob balances text', (await h.bob.locator('main').innerText()).slice(0, 400).replace(/\n+/g, ' | '));
});
