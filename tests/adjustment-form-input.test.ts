import test from 'node:test';
import assert from 'node:assert/strict';
import { explicitAdjustmentAmounts, parseOfferPortionCount } from '../lib/adjustment-form-input';
import { adjustmentSchema } from '../lib/adjustments';
import { previewAdjustment } from '../lib/adjustment-preview';
import type { ReceiptEditor } from '../lib/receipt-processing';

test('unfinished or excessive manual shares are not silently converted to an explicit zero', () => {
  const ids = ['a', 'b'];
  const entry: ReceiptEditor = { id: 'entry', title: 'Lunch', currency: 'GBP', payer: 'a', date: '2026-12-28', time: '12:00', timezone: 'Europe/London', tax: 0, tip: 0, discount: 0, items: [{ id: 'one', name: 'Lunch', amount: 750, members: ids }] };
  const members = ids.map(id => ({ id, name: id }));
  for (const text of ['', '.', 'not money', '1,2.3', '1000001.00']) {
    const split = explicitAdjustmentAmounts(ids, { a: '3.00', b: text });
    assert.equal(split.amounts, undefined);
    assert.equal(split.problem, text === '1000001.00' ? 'limit' : 'unfinished');
    // Previously the form created a schema-valid, apparently balanced split
    // by substituting 0 for the unreadable text. It was not a confirmed split.
    const coerced = adjustmentSchema.parse({ id: 'charge', kind: 'charge', amount: 300, scope: { type: 'receipt' },
      memberSplit: { mode: 'exact', amounts: { a: 300, b: 0 } } });
    const preview = previewAdjustment(entry, members, coerced, undefined, 'GBP');
    assert.equal(preview.outcome?.total, 1050);
    assert.deepEqual(preview.outcome?.changes, [{ id: 'a', change: 300 }]);
  }
  assert.deepEqual(explicitAdjustmentAmounts(ids, { a: '3,00', b: '0.00' }), { amounts: { a: 300, b: 0 }, problem: null });
  assert.equal(explicitAdjustmentAmounts(ids, { a: '3.00' }).problem, 'unfinished');
  assert.equal(explicitAdjustmentAmounts(ids, { a: '.', b: '1000001' }).problem, 'limit');
  assert.deepEqual(explicitAdjustmentAmounts(['a'], { a: '3.00', b: '1000001' }), { amounts: { a: 300 }, problem: null });
});

test('offer count inputs preserve raw invalid values without substituting a quantity', () => {
  for (const text of ['', '.', '2e-', '-1', '0', '0x10', '2.5', '201', '1e999']) assert.equal(parseOfferPortionCount(text),undefined);
  for (const [text,count] of [['2',2],['02',2],['2.0',2],['2e0',2],['200',200]] as const) assert.equal(parseOfferPortionCount(text),count);
  assert.equal(parseOfferPortionCount('3',2),undefined);
});
