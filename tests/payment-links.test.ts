import assert from 'node:assert/strict';
import test from 'node:test';
import { hasPaymentDetails, normalisePaymentHandle, paymentDetailsSummary, paymentLinks, payToSchema } from '../lib/payment-links';
import { validateLedger, type Trip } from '../lib/model';

test('pasted links, @handles and bare usernames normalise to one handle', () => {
  assert.equal(normalisePaymentHandle('paypal', 'https://www.paypal.me/AliceSmith/25'), 'AliceSmith');
  assert.equal(normalisePaymentHandle('paypal', 'paypal.me/alice'), 'alice');
  assert.equal(normalisePaymentHandle('revolut', '@alice.smith'), 'alice.smith');
  assert.equal(normalisePaymentHandle('monzo', ' monzo.me/alice?d=x '), 'alice');
  assert.equal(normalisePaymentHandle('wise', 'https://wise.com/pay/me/alices'), 'alices');
  assert.equal(normalisePaymentHandle('monzo', ''), '');
  assert.equal(normalisePaymentHandle('paypal', 'alice smith'), null);
  assert.equal(normalisePaymentHandle('paypal', 'evil.example'), null, 'PayPal usernames are letters and digits');
  assert.equal(normalisePaymentHandle('revolut', 'ab'), null);
});

test('links carry the amount and currency where the service supports it', () => {
  const payTo = { paypal: 'alice', monzo: 'alice', revolut: 'alice.s', wise: 'alices', bank: 'GB00 TEST' };
  assert.deepEqual(paymentLinks(payTo, 4210, 'GBP', 'TripTab: Lisbon & Porto').map(link => [link.label, link.href, link.withAmount]), [
    ['PayPal', 'https://paypal.me/alice/42.10GBP', true],
    ['Monzo', 'https://monzo.me/alice/42.10?d=TripTab%3A%20Lisbon%20%26%20Porto', true],
    ['Revolut', 'https://revolut.me/alice.s', false],
    ['Wise', 'https://wise.com/pay/me/alices', false],
  ]);
  // Monzo.me requests are in pounds only.
  assert.deepEqual(paymentLinks({ monzo: 'alice' }, 500, 'EUR', 'x'), [{ key: 'monzo', label: 'Monzo', withAmount: false, href: 'https://monzo.me/alice' }]);
  assert.deepEqual(paymentLinks(undefined, 500, 'EUR', 'x'), []);
  assert.deepEqual(paymentLinks({ paypal: 'bad/../path' }, 500, 'EUR', 'x'), [], 'invalid saved handles never become links');
});

test('the schema accepts handles only and summarises saved details', () => {
  assert.equal(payToSchema.safeParse({ paypal: 'alice', bank: '  IBAN  ' }).data?.bank, 'IBAN');
  assert.equal(payToSchema.safeParse({ paypal: 'https://evil.example' }).success, false);
  assert.equal(payToSchema.safeParse({ venmo: 'alice' }).success, false);
  assert.equal(payToSchema.safeParse({ bank: 'x'.repeat(201) }).success, false);
  assert.equal(hasPaymentDetails({}), false);
  assert.equal(hasPaymentDetails({ bank: 'IBAN' }), true);
  assert.equal(paymentDetailsSummary({ paypal: 'alice', bank: 'IBAN' }), 'PayPal: alice\nBank: IBAN');
  assert.equal(paymentDetailsSummary(undefined), 'No payment details');
});

test('saved travellers keep payment details through ledger validation', () => {
  const trip: Trip = { id: 't', name: 'Lisbon', currency: 'EUR', expenses: [], drafts: [], payments: [],
    members: [{ id: 'a', name: 'Alice', payTo: { revolut: 'alice.s' } }, { id: 'b', name: 'Bob' }] };
  assert.deepEqual(validateLedger({ trips: [trip] }).trips[0].members[0].payTo, { revolut: 'alice.s' });
  assert.throws(() => validateLedger({ trips: [{ ...trip, members: [{ id: 'a', name: 'Alice', payTo: { revolut: 'http://x' } }] }] }));
});

test('C01: a link or address for another provider or website is refused in every field, never reinterpreted', async () => {
  const { paymentHandleProblem, payToProblem } = await import('../lib/payment-links');
  // The audited case: a Revolut link pasted into the Monzo field used to become monzo.me/revolut.me.
  for (const input of ['https://revolut.me/carol', 'revolut.me/carol', 'revolut.me', 'www.revolut.me/carol', '@revolut.me']) {
    assert.equal(normalisePaymentHandle('monzo', input), null, input);
  }
  for (const [key, input] of [
    ['paypal', 'https://monzo.me/alice'], ['revolut', 'https://paypal.me/alice'], ['wise', 'https://revolut.me/alice'],
    ['monzo', 'https://evil.example/monzo.me/alice'], ['monzo', 'http://monzo.me.evil.example/alice'], ['monzo', 'javascript:alert(1)'],
    ['monzo', 'monzo.me'], ['revolut', 'pay.example.com'], ['wise', 'wise.com/pay/r/abc'], ['monzo', 'alice/../bob'], ['monzo', 'ftp://monzo.me/alice'],
  ] as const) assert.equal(normalisePaymentHandle(key, input), null, `${key}: ${input}`);
  // The same policy applies to stored values on the server and to presentation.
  assert.match(paymentHandleProblem('monzo', 'revolut.me')!, /another site or payment service/);
  assert.equal(paymentHandleProblem('revolut', 'alice.smith'), null);
  assert.deepEqual(paymentLinks({ monzo: 'revolut.me', revolut: 'carol.r' }, 500, 'GBP', 'x').map(link => link.href), ['https://revolut.me/carol.r']);
  assert.match(payToProblem({ bank: 'Sort code 12‮34' })!, /hidden or direction-changing/);
  assert.match(payToProblem({ bank: 'IBAN​GB00' })!, /hidden/);
  assert.equal(payToProblem({ bank: 'Carol Example\nGB00 TEST 0000' }), null);
});

test('C01: each provider accepts its own link shapes, so valid existing details keep working', () => {
  assert.equal(normalisePaymentHandle('paypal', 'https://www.paypal.com/paypalme/AliceSmith/10'), 'AliceSmith');
  assert.equal(normalisePaymentHandle('monzo', 'https://monzo.me/alice/12.50?d=Dinner'), 'alice');
  assert.equal(normalisePaymentHandle('revolut', 'https://revolut.me/alice.s'), 'alice.s');
  assert.equal(normalisePaymentHandle('revolut', '@alice_s'), 'alice_s');
  assert.equal(normalisePaymentHandle('wise', 'WISE.COM/pay/me/alices'), 'alices');
  for (const payTo of [{ paypal: 'alice' }, { monzo: 'alice-1' }, { revolut: 'alice.s' }, { wise: 'alices' }, { bank: 'GB00 TEST' }]) {
    assert.equal(payToSchema.safeParse(payTo).success, true, JSON.stringify(payTo));
  }
  assert.equal(paymentLinks({ paypal: 'alice', monzo: 'alice', revolut: 'alice.s', wise: 'alices' }, 100, 'GBP', 'x').length, 4);
});

test('OPUS-06: provenance text names who entered details and never invents an author for older ones', async () => {
  const { paymentSourceText, paymentDetailsOwnChoice } = await import('../lib/payment-links');
  const members = [{ id: 'a', name: 'Alice' }, { id: 'm', name: 'Mallory (renamed)' }];
  const at = '2026-12-15T10:00:00.000Z';
  assert.equal(paymentSourceText({ id: 'c', name: 'Carol', payTo: { monzo: 'c' } }, members), 'Added before TripTab recorded who sets payment details');
  assert.equal(paymentSourceText({ id: 'c', name: 'Carol', payTo: { monzo: 'c' }, payToSource: { by: 'm', name: 'Mallory', at, role: 'member' } }, members), 'Added for Carol by Mallory (renamed) on 2026-12-15');
  assert.equal(paymentSourceText({ id: 'c', name: 'Carol', payTo: { monzo: 'c' }, payToSource: { by: 'a', name: 'Alice', at, role: 'owner' } }, members), 'Added for Carol by Alice (organiser) on 2026-12-15');
  assert.equal(paymentSourceText({ id: 'c', name: 'Carol', payTo: { monzo: 'c' }, payToSource: { by: 'c', name: 'Carol', at, role: 'confirmed' } }, members), 'Confirmed by Carol when joining on 2026-12-15');
  assert.equal(paymentSourceText({ id: 'c', name: 'Carol' }, members), '');
  assert.equal(paymentDetailsOwnChoice({ id: 'c', name: 'Carol', payToSource: { by: 'c', name: 'Carol', at, role: 'self' } }), true);
  assert.equal(paymentDetailsOwnChoice({ id: 'c', name: 'Carol', payToSource: { by: 'm', name: 'Mallory', at, role: 'self' } }), false);
  assert.equal(paymentDetailsOwnChoice({ id: 'c', name: 'Carol' }), false);
});
