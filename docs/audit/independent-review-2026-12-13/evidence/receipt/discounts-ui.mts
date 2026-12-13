// D3, D5, D2 (UI aspect), D1 and D4 (presentation only), in the built UI.
// No recognition is involved: all records are seeded through the real ledger route
// (lib/store.ts validation) or entered through the editor.
import { withHarness, Counter, saveButton, logger } from './harness.mts';
import { expenseShares } from '../../../../../lib/model.ts';

const which = process.argv[2] || 'all';
const log = logger(`discounts-${which}`);
const item = (id: string, name: string, amount: number, member: string) => ({ id, name, amount, members: [member] });
const exactToAlice = (id: string) => ({ id, kind: 'discount', label: 'Named coupon', amount: 400, memberSplit: { mode: 'exact', amounts: { alice: 400 } }, scope: { type: 'receipt' } });
const base = (id: string, items: unknown[], extra: Record<string, unknown> = {}) => ({ id, title: id, date: '2026-12-01', time: '12:00', timezone: 'Europe/London', payer: 'alice', currency: 'GBP', tax: 0, tip: 0, discount: 0, items, ...extra });

await withHarness(async h => {
  await h.mutateTrip(t => {
    t.expenses = [
      base('D3 edit', [item('d3a', 'Ada meal', 1000, 'alice'), item('d3b', 'Ben meal', 1000, 'bob')], { adjustments: [exactToAlice('c3')] }),
      base('D2 percent', [item('d2a', 'Ada meal', 1000, 'alice'), item('d2b', 'Ben meal', 1000, 'bob')], { adjustments: [exactToAlice('c2')], percentages: { alice: 50, bob: 50 } }),
      base('D1 custom', [item('m0', 'Meal 10', 1000, 'alice'), item('m1', 'Meal 8', 800, 'bob'), item('m2', 'Meal 6', 600, 'cara'), item('m3', 'Meal 0.50', 50, 'dan')]),
      base('D4 grouped', [item('g1', 'Line 1', 1000, 'alice'), item('g2', 'Line 2', 1000, 'bob'), item('g3', 'Line 3', 1000, 'cara')], { adjustments: [
        { id: 'coupon', kind: 'discount', label: 'Coupon', amount: 300, group: 'A', scope: { type: 'items', itemIds: ['g1', 'g2'] }, source: 'user' },
        { id: 'loyalty', kind: 'discount', label: 'Loyalty', amount: 300, group: 'A', stacking: true, allocation: { g1: 300, g2: 0 }, scope: { type: 'items', itemIds: ['g1', 'g2'] }, source: 'user' }] }),
    ];
  });
  const a = h.alice;
  const t0 = await h.trip();
  for (const e of t0.expenses) log('seeded', e.title, 'shares', expenseShares(e, t0.members, 'GBP'), 'rule', e.adjustmentAllocation);
  const open = async (title: string) => {
    await a.goto('/expenses', { waitUntil: 'load' });
    await a.locator(`[data-entry-id="${t0.expenses.find((e: any) => e.title === title).id}"]`).getByText(title, { exact: true }).first().click();
    await a.locator('.editor').waitFor();
    await a.waitForTimeout(500);
  };
  const centre = async (selector: string) => { await a.locator(selector).first().evaluate(`el => el.scrollIntoView({ block: 'center' })`).catch(() => {}); await a.waitForTimeout(300); };

  if (which === 'all' || which === 'D3') {
    await open('D3 edit');
    const first = a.locator('.items > .item').first();
    await first.locator('.item-edit > summary').click();
    await a.getByRole('textbox', { name: 'Item 1 total', exact: true }).fill('1.00');
    await a.waitForTimeout(400);
    log('D3 checklist before save', await a.locator('.save-checklist').innerText().catch(() => '(no checklist)'));
    log('D3 discount row', await a.locator('.adjustment-list').innerText().then(s => s.replace(/\n+/g, ' / ')));
    log('D3 share summary text', await a.locator('.expense-step').nth(1).innerText().then(s => s.replace(/\n+/g, ' / ').slice(0, 400)).catch(() => ''));
    await centre('.adjustment-row');
    await h.shot(a, 'D3-before-save');
    const posts = h.calls.filter(x => x.path === '/api/ledger' && x.method === 'POST').length;
    await saveButton(a).click();
    await a.waitForTimeout(2500);
    log('D3 ledger POST statuses', h.calls.filter(x => x.path === '/api/ledger' && x.method === 'POST').slice(posts).map(x => x.status));
    const err = await a.evaluate(`(() => { const e = [...document.querySelectorAll('.editor .error, .editor [role=alert]')].filter(x => x.innerText.trim()); const f = document.querySelector('.editor-footer').getBoundingClientRect();
      return e.map(x => { const r = x.getBoundingClientRect(); return { text: x.innerText.slice(0, 120), top: Math.round(r.top), bottom: Math.round(r.bottom), footerTop: Math.round(f.top), coveredByFooter: r.bottom > f.top, offscreen: r.bottom < 0 || r.top > innerHeight }; }); })()`);
    log('D3 error elements after save', err);
    await h.shot(a, 'D3-after-save');
    log('D3 stored item 1', (await h.trip()).expenses.find((e: any) => e.title === 'D3 edit').items[0].amount);
  }

  if (which === 'all' || which === 'D2') {
    await open('D2 percent');
    await centre('.split-scope');
    log('D2 split text', await a.locator('.expense-step').nth(1).innerText().then(s => s.replace(/\n+/g, ' / ').slice(0, 700)));
    log('D2 discount rows', await a.locator('.adjustment-list').innerText().then(s => s.replace(/\n+/g, ' / ')));
    await h.shot(a, 'D2-whole-bill');
    const t = await h.trip();
    const e = t.expenses.find((x: any) => x.title === 'D2 percent');
    log('D2 ledger shares', expenseShares(e, t.members, 'GBP'));
    await a.keyboard.press('Escape');
  }

  if (which === 'all' || which === 'D1') {
    await open('D1 custom');
    const c = new Counter();
    await a.getByRole('button', { name: 'Add discount', exact: true }).click(); c.tap('Add discount');
    const form = a.locator('.adjustment-form');
    await form.getByRole('radio', { name: 'Offer rule' }).check(); c.tap('Offer rule');
    log('D1 offer rule select default', await form.getByRole('combobox', { name: 'Offer rule' }).inputValue(), 'options', await form.getByRole('combobox', { name: 'Offer rule' }).locator('option').allInnerTexts());
    await centre('.adjustment-form');
    await h.shot(a, 'D1-offer-rule-default');
    // A person building "buy 2, cheapest at £1" by hand in the default Custom rule.
    await form.getByLabel('Portions per offer').fill('2'); c.fill('Portions per offer 2');
    await form.getByLabel('Cheapest portions discounted').fill('1'); c.fill('Cheapest 1');
    await form.getByLabel('Saving type').selectOption('price'); c.tap('Saving type: Set price');
    await form.getByLabel('Offer price').fill('1'); c.fill('Offer price 1');
    for (const box of await form.locator('.adjustment-items input[type=checkbox]').all()) { await box.check(); c.tap('check item'); }
    await a.waitForTimeout(300);
    log('D1 preview (default split: follow item shares)', await form.locator('.adjustment-preview, p[role=status]').first().innerText());
    await form.getByText('Change split', { exact: true }).click(); c.tap('Change split');
    await form.getByLabel('Split method').selectOption('cheapest'); c.tap('Give saving to discounted portions');
    await a.waitForTimeout(300);
    log('D1 preview (saving to discounted portions)', await form.locator('.adjustment-preview, p[role=status]').first().innerText());
    log('D1 form shows per-item results before Add?', await form.innerText().then(s => /→/.test(s)));
    await centre('.adjustment-preview');
    await h.shot(a, 'D1-preview');
    await form.getByRole('button', { name: 'Add', exact: true }).click(); c.tap('Add');
    await a.waitForTimeout(300);
    log('D1 applied row', await a.locator('.adjustment-list li').first().innerText().then(s => s.replace(/\n+/g, ' / ')));
    await centre('.adjustment-list li');
    await h.shot(a, 'D1-applied');
    log('D1 interactions to configure+apply', c.summary());
    // Same items, preset BOGOF-style "Buy one, get one for a set price" for comparison of what the person sees.
    await a.getByRole('button', { name: /Remove/ }).first().click();
    await a.getByRole('button', { name: 'Add discount', exact: true }).click();
    await form.getByRole('radio', { name: 'Offer rule' }).check();
    await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('secondPrice');
    await form.getByLabel('Offer price').fill('1');
    for (const box of await form.locator('.adjustment-items input[type=checkbox]').all()) await box.check();
    await a.waitForTimeout(300);
    log('D1 preset secondPrice preview', await form.locator('.adjustment-preview, p[role=status]').first().innerText());
    await form.getByRole('button', { name: 'Add', exact: true }).click();
    log('D1 preset applied row', await a.locator('.adjustment-list li').first().innerText().then(s => s.replace(/\n+/g, ' / ')));
  }

  if (which === 'all' || which === 'D4') {
    await open('D4 grouped');
    log('D4 rows', await a.locator('.adjustment-list').innerText().then(s => s.replace(/\n+/g, ' / ')));
    await a.getByRole('button', { name: 'Edit Coupon', exact: true }).click();
    const form = a.locator('.adjustment-form');
    await form.locator('.adjustment-items label').filter({ hasText: 'Line 3' }).getByRole('checkbox').check();
    await a.waitForTimeout(300);
    log('D4 preview after adding Line 3 to the coupon', await form.locator('.adjustment-preview, p[role=status]').first().innerText());
    log('D4 form mentions the Loyalty allocation?', await form.innerText().then(s => /Loyalty/.test(s)), 'group select', await form.getByLabel('Group').inputValue().catch(() => '(none)'));
    await centre('.adjustment-preview');
    await h.shot(a, 'D4-preview');
    await form.getByRole('button', { name: 'Save changes', exact: true }).click();
    await a.waitForTimeout(300);
    log('D4 rows after', await a.locator('.adjustment-list').innerText().then(s => s.replace(/\n+/g, ' / ')));
    await saveButton(a).click();
    await a.locator('.editor').waitFor({ state: 'detached', timeout: 10000 }).catch(() => log('D4 editor still open'));
    const t = await h.trip();
    const e = t.expenses.find((x: any) => x.title === 'D4 grouped');
    log('D4 stored adjustments', e.adjustments, 'shares', expenseShares(e, t.members, 'GBP'));
  }

  if (which === 'all' || which === 'D5') {
    const c = new Counter();
    await a.goto('/expenses', { waitUntil: 'load' });
    await a.getByRole('button', { name: 'Add expense', exact: true }).first().click(); c.tap('Add expense');
    await a.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Dinner'); c.fill('name');
    await a.locator('#expense-quick-amount').fill('10.00'); c.fill('amount');
    await a.getByRole('button', { name: 'Tip, tax or discount', exact: true }).click(); c.tap('Tip, tax or discount');
    await a.waitForTimeout(300);
    log('D5 controls visible after reveal', await a.locator('#expense-adjustments label, #expense-discounts button').allInnerTexts().then(x => x.map(s => s.trim())));
    await a.getByRole('textbox', { name: 'discount', exact: true }).fill('2.00'); c.fill('Discount field 2.00');
    await a.getByRole('button', { name: 'Add discount', exact: true }).click(); c.tap('Add discount');
    const form = a.locator('.adjustment-form');
    await form.getByRole('textbox', { name: 'Discount amount' }).fill('2.00'); c.fill('Discount amount 2.00');
    await form.getByRole('radio', { name: 'Whole receipt' }).check(); c.tap('Whole receipt');
    await a.waitForTimeout(300);
    log('D5 preview', await form.locator('.adjustment-preview, p[role=status]').first().innerText());
    await form.getByRole('button', { name: 'Add', exact: true }).click(); c.tap('Add');
    await a.waitForTimeout(300);
    await centre('#expense-discounts');
    await h.shot(a, 'D5-two-discounts');
    log('D5 footer total', await a.locator('.editor-footer-total').innerText().then(s => s.replace(/\n+/g, ' ')), 'any warning?', await a.locator('.editor .warning, .editor [role=alert]').allInnerTexts());
    await saveButton(a).click(); c.tap('Save');
    await a.locator('.editor').waitFor({ state: 'detached', timeout: 10000 }).catch(() => log('D5 editor still open'));
    const t = await h.trip();
    const e = t.expenses.find((x: any) => x.title === 'Dinner');
    log('D5 stored', { discount: e?.discount, adjustments: e?.adjustments?.map((x: any) => [x.kind, x.amount, x.scope.type]) }, 'shares', e && expenseShares(e, t.members, 'GBP'));
  }
}, { members: [{ id: 'cara', name: 'Cara' }, { id: 'dan', name: 'Dan' }] });
