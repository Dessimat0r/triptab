import assert from 'node:assert/strict';
import test from 'node:test';
import { accountIdSchema, bankDetailsProblem, hasPaymentDetails, payToEndorsementSchema, visibleHiddenText, normalisePaymentHandle, PAYMENT_METHODS, paymentDetailsSummary, paymentLinks, payToSchema, type PaymentMethodKey } from '../lib/payment-links';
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
    ['monzo', 'monzo.me'], ['wise', 'wise.com/pay/r/abc'], ['monzo', 'alice/../bob'], ['monzo', 'ftp://monzo.me/alice'],
  ] as const) assert.equal(normalisePaymentHandle(key, input), null, `${key}: ${input}`);
  // The same policy applies to stored values on the server and to presentation.
  assert.match(paymentHandleProblem('monzo', 'revolut.me')!, /another site or payment service/);
  assert.equal(paymentHandleProblem('revolut', 'alice.smith'), null);
  assert.deepEqual(paymentLinks({ monzo: 'revolut.me', revolut: 'carol.r' }, 500, 'GBP', 'x').map(link => link.href), ['https://revolut.me/carol.r']);
  assert.match(payToProblem({ bank: 'Sort code 12‮34' })!, /hidden or direction-changing/);
  assert.match(payToProblem({ bank: 'IBAN​GB00' })!, /hidden/);
  assert.equal(payToProblem({ bank: 'Carol Example\nGB00 TEST 0000' }), null);
});

test('review finding 4: each provider link is parsed by an explicit grammar; ambiguous or rewritten recipients are refused', () => {
  const refused: [PaymentMethodKey, string][] = [
    // Unsupported paths and extra segments.
    ['monzo', 'monzo.me/alice/extra'], ['monzo', 'monzo.me/alice/12.50/more'], ['revolut', 'revolut.me/alice/10'],
    ['wise', 'wise.com/pay/alice'], ['wise', 'wise.com/pay/me'], ['wise', 'wise.com/alice'], ['paypal', 'paypal.com/alice'],
    ['paypal', 'paypal.com/paypalme'], ['monzo', 'monzo.me/'], ['monzo', 'https://monzo.me'], ['monzo', 'monzo.me?d=x'],
    // Dot segments and traversal, which a URL parser would resolve to another recipient.
    ['monzo', 'monzo.me/..'], ['monzo', 'monzo.me/.'], ['monzo', 'monzo.me/eve/../alice'], ['monzo', 'monzo.me/./alice'], ['wise', 'wise.com/pay/me/../../x'],
    ['monzo', '..'], ['monzo', '.'], ['revolut', '...'],
    // Encoded separators, encoded dots and other encodings that normalise differently.
    ['monzo', 'monzo.me/alice%2Fbob'], ['monzo', 'monzo.me/%2e%2e'], ['monzo', 'monzo.me/al%69ce'], ['monzo', 'alice%2F'], ['monzo', 'monzo.me\\alice'],
    // Empty segments, credentials, ports and host substitutions.
    ['monzo', 'monzo.me//alice'], ['monzo', 'https://alice@monzo.me/bob'], ['monzo', 'https://monzo.me@evil.example/alice'], ['monzo', 'monzo.me:443/alice'],
    ['monzo', 'monzo.me./alice'], ['monzo', 'https://evil.example?monzo.me/alice'], ['monzo', '//monzo.me/alice'], ['monzo', 'xmonzo.me/alice'],
    ['monzo', 'https://mоnzo.me/alice'], ['monzo', 'monzo.me/ａlice'], ['monzo', 'monzo.me/al ice'], ['monzo', 'https:monzo.me/alice'],
  ];
  for (const [key, input] of refused) assert.equal(normalisePaymentHandle(key, input), null, `${key}: ${input}`);
  // Documented link shapes, with amount, reference and share suffixes that never name the recipient.
  const accepted: [PaymentMethodKey, string, string][] = [
    ['paypal', 'https://www.paypal.com/paypalme/AliceSmith/10', 'AliceSmith'], ['paypal', 'paypal.me/alice/12.50EUR', 'alice'],
    ['paypal', 'https://PayPal.Me/alice/', 'alice'], ['monzo', 'https://monzo.me/alice/12.50?d=Dinner', 'alice'],
    ['monzo', 'monzo.me/alice?h=abc#x', 'alice'], ['revolut', 'https://revolut.me/alice.s', 'alice.s'], ['revolut', 'revolut.me/alice?utm_source=share', 'alice'],
    ['wise', 'WISE.COM/pay/me/alices', 'alices'], ['wise', 'https://wise.com/pay/me/alices/', 'alices'],
    ['revolut', '@alice_s', 'alice_s'], ['monzo', 'alice', 'alice'],
    // Review finding 4: a username that merely looks like a domain stays allowed;
    // its link stays on the provider's own host and names that same username.
    ['monzo', 'pay.example.com', 'pay.example.com'], ['revolut', 'carol.me', 'carol.me'], ['wise', 'alice.co.uk', 'alice.co.uk'],
  ];
  for (const [key, input, handle] of accepted) assert.equal(normalisePaymentHandle(key, input), handle, `${key}: ${input}`);
  // Stored handle, displayed recipient and generated link agree for every provider.
  for (const [key, , handle] of accepted) {
    const link = paymentLinks({ [key]: handle }, 1250, 'GBP', 'Dinner')[0];
    const url = new URL(link.href);
    const method = PAYMENT_METHODS.find(value => value.key === key)!;
    assert.equal(url.hostname, method.links[0].host, link.href);
    assert.equal(url.username + url.password + url.port, '', link.href);
    assert.equal(url.pathname.split('/')[1 + method.links[0].prefix.length], handle, link.href);
  }
  // A legacy stored dot segment is never turned into a link (monzo.me/.. would open monzo.me).
  assert.deepEqual(paymentLinks({ monzo: '..', revolut: 'abc' }, 100, 'GBP', 'x').map(link => link.href), ['https://revolut.me/abc']);
});

test('C01: each provider accepts its own link shapes, so valid existing details keep working', () => {
  for (const payTo of [{ paypal: 'alice' }, { monzo: 'alice-1' }, { revolut: 'alice.s' }, { wise: 'alices' }, { bank: 'GB00 TEST' }]) {
    assert.equal(payToSchema.safeParse(payTo).success, true, JSON.stringify(payTo));
  }
  assert.equal(paymentLinks({ paypal: 'alice', monzo: 'alice', revolut: 'alice.s', wise: 'alices' }, 100, 'GBP', 'x').length, 4);
});

test('review findings 2 and 5: attribution is shown as recorded and endorsement belongs to the linked account', async () => {
  const { paymentSourceText, paymentDetailsEndorsed, paymentDetailsLeftByTraveller } = await import('../lib/payment-links');
  const at = '2026-12-15T10:00:00.000Z', later = '2026-12-16T09:00:00.000Z';
  const carol = { id: 'c', name: 'Carol', payTo: { monzo: 'c' } };
  assert.equal(paymentSourceText(carol), 'Added before TripTab recorded who sets payment details');
  // The supplier's name as recorded, even after they were renamed or removed.
  assert.equal(paymentSourceText({ ...carol, payToSource: { by: 'm', name: 'Mallory', at, role: 'member' } }), 'Added for Carol by Mallory on 2026-12-15');
  assert.equal(paymentSourceText({ ...carol, payToSource: { by: 'a', name: 'Alice', at, role: 'owner' } }), 'Added for Carol by Alice (organiser) on 2026-12-15');
  // Linked but not confirmed by this account: never presented as personally endorsed.
  const entered = { ...carol, userId: 'acct-carol', payToSource: { by: 'm', name: 'Mallory', at, role: 'member' as const } };
  assert.equal(paymentSourceText(entered), 'Added for Carol by Mallory on 2026-12-15 · Not yet confirmed by Carol');
  assert.equal(paymentDetailsEndorsed(entered), false);
  const confirmed = { ...entered, payToEndorsement: { account: 'acct-carol', name: 'Carol', at: later } };
  assert.equal(paymentDetailsEndorsed(confirmed), true);
  assert.equal(paymentSourceText(confirmed), 'Added for Carol by Mallory on 2026-12-15 · Confirmed by Carol on 2026-12-16');
  // An endorsement by another account does not carry over to whoever is linked now.
  const replaced = { ...confirmed, userId: 'acct-someone-else' };
  assert.equal(paymentDetailsEndorsed(replaced), false);
  assert.match(paymentSourceText(replaced), /Not yet confirmed by Carol$/);
  // Departed: the endorsement stays (and freezes the details), with the name as recorded.
  const departed = { ...confirmed, userId: undefined, name: 'Carol (renamed)' };
  assert.equal(paymentDetailsLeftByTraveller(departed), true);
  assert.equal(paymentSourceText(departed), 'Added for Carol (renamed) by Mallory on 2026-12-15 · Confirmed by Carol on 2026-12-16');
  // Saved by the traveller's own account: one line, not a separate confirmation.
  assert.equal(paymentSourceText({ ...carol, userId: 'acct-carol', payToSource: { by: 'c', name: 'Carol', at, role: 'self' }, payToEndorsement: { account: 'acct-carol', name: 'Carol', at } }), 'Added by Carol on 2026-12-15');
  assert.equal(paymentSourceText({ id: 'c', name: 'Carol' }), '');
});

test('re-review: bank text refuses every invisible or default-ignorable character, and review rendering reveals exactly the same set', () => {
  const refused = ['‮', '​', '͏', '️', '︀', '᠋', '⁦', '­', 'ㅤ', 'ﾠ', '؜', '﻿', ' ', '\t', '\r', '\u0085', '\u{E0041}', '\u{1D173}'];
  for (const character of refused) {
    const text = `Sort code 12${character}34`;
    assert.ok(bankDetailsProblem(text), `U+${character.codePointAt(0)!.toString(16)} is refused`);
    assert.match(visibleHiddenText(text), /\[U\+[0-9A-F]{4,6}\]/, 'and shown as its code point');
  }
  for (const text of ['Sort code 12-34-56\nAccount 12345678', 'IBAN GB29 NWBK 6016 1331 9268 19', 'Zoë Müller, Crédit Agricole, €/£', 'Bank Ålesund — Øst'])
    assert.equal(bankDetailsProblem(text), null, text);
  // One definition: validation and the visible rendering agree on every code point in the BMP and the tag block.
  const mismatches: string[] = [];
  const check = (code: number) => {
    if (code >= 0xd800 && code <= 0xdfff) return;
    const character = String.fromCodePoint(code);
    if ((bankDetailsProblem(character) !== null) !== (visibleHiddenText(character) !== character)) mismatches.push(code.toString(16));
  };
  for (let code = 0; code <= 0xffff; code++) check(code);
  for (let code = 0xe0000; code <= 0xe0fff; code++) check(code);
  assert.deepEqual(mismatches, []);
});

test('re-review: an endorsement accepts every account ID the app accepts, up to 512 characters', () => {
  const at = new Date().toISOString();
  assert.equal(payToEndorsementSchema.safeParse({ account: 'a'.repeat(512), name: 'Carol', at }).success, true);
  assert.equal(payToEndorsementSchema.safeParse({ account: 'a'.repeat(513), name: 'Carol', at }).success, false);
  assert.equal(accountIdSchema.safeParse('a'.repeat(512)).success, true);
});
