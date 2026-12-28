import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

test.use({ timezoneId: 'UTC' });
const members = [
  { id: 'm-alex', name: 'Alex', userId: 'audit-owner', email: 'alex@example.invalid' },
  { id: 'm-sam', name: 'Sam', userId: 'audit-sam', email: 'sam.longer-address@example.invalid' },
  { id: 'm-jordan', name: 'Jordan' },
  { id: 'm-max', name: 'Maximiliana Konstantinopoulou' },
  { id: 'm-priya', name: 'Priya' },
  { id: 'm-lee', name: 'Lee' },
];
const ids = members.map(m => m.id);
const titles = ['Dinner by the harbour', 'Taxi from the airport', 'Pastéis de Belém', 'Groceries for the flat',
  'Sintra day trip train tickets', 'Fado night', 'Sunscreen', 'Museum of Ancient Art (Museu Nacional de Arte Antiga) entry',
  'Coffee', 'Tram 28', 'Beach umbrellas', 'Seafood lunch at Cervejaria Ramiro', 'Wine shop', 'Boat tour', 'Pharmacy',
  'Ice cream', 'Breakfast', 'Cascais bus', 'Souvenirs', 'Late-night snacks', 'Laundry', 'Bike hire', 'Rooftop bar', 'Farewell dinner'];
const pad = (n: number) => String(n).padStart(2, '0');
const expenses = titles.map((title, i) => {
  const foreign = i % 4 === 1, share = ids.filter((_, j) => (i + j) % 3 !== 0);
  return {
    id: `e-${i}`, title, date: `2026-07-${pad(28 - i)}`, time: `${pad(9 + (i % 12))}:${pad((i * 7) % 60)}`,
    timezone: 'Europe/Lisbon', currency: foreign ? 'USD' : 'EUR', payer: ids[i % ids.length], tax: 0, tip: 0, discount: 0,
    ...(i % 5 === 0 ? { source: 'ai' } : {}),
    ...(foreign ? { fx: { rate: 0.92, asOf: '2026-07-20', source: i % 8 === 1 ? 'manual' : 'reference' } } : {}),
    items: i % 3 === 0
      ? [{ id: `e-${i}-a`, name: 'Main', amount: 1800 + i * 137, members: share },
         { id: `e-${i}-b`, name: 'Extra', amount: 600 + i * 31, members: [ids[0], ids[1]] }]
      : [{ id: `e-${i}-a`, name: title, amount: 950 + i * 411, members: share }],
  };
});
const payments = Array.from({ length: 9 }, (_, i) => {
  const from = ids[(i + 2) % ids.length];
  return { id: `p-${i}`, from, to: from === ids[0] ? ids[1] : ids[0], amount: 2500 + i * 730,
    date: `2026-07-${pad(10 + i)}`, method: i % 2 ? 'Bank transfer' : 'Revolut',
    ...(i === 3 ? { note: 'For the boat tour and the two dinners we split on Tuesday' } : {}) };
});
const drafts = ['Pingo Doce', 'Restaurante O Tasco do Chico — late supper', 'Continente', 'Farmácia', 'Uber', 'A Vida Portuguesa']
  .map((title, i) => ({ id: `d-${i}`, receiptId: `r-${i}`, title, status: i % 2 ? 'review' : 'pending', currency: 'EUR',
    date: '2026-07-20', time: '12:00', timezone: 'Europe/Lisbon', payer: 'm-alex', tax: 0, tip: 0, discount: 0,
    items: Array.from({ length: 2 + i }, (_, j) => ({ id: `d-${i}-${j}`, name: `Item ${j + 1}`, amount: 300 + j * 120, members: [] })) }));
const trip = { id: 'audit-trip', ownerId: 'audit-owner', name: 'A week in Lisbon', currency: 'EUR', receiptLanguage: 'pt',
  startDate: '2026-07-04', endDate: '2026-07-28', members, expenses, payments, drafts };

const activity = Array.from({ length: 40 }, (_, i) => ({
  id: `event-${i}`, sequence: 200 - i, tripId: trip.id, actorId: 'audit-owner', actorName: 'Alex',
  createdAt: new Date(Date.UTC(2026, 6, 28, 18 - i)).toISOString(), revision: 1, source: 'web',
  entityType: 'expense', entityId: expenses[i % expenses.length].id, action: 'create', before: null,
  after: expenses[i % expenses.length],
}));
async function fixtures(page: Page, value = trip) {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = path === '/api/ledger' ? { data: { trips: [value, { ...trip, id: 'empty-trip', name: 'Weekend in Porto', expenses: [] }] }, revision: 1 }
      : path === '/api/profile' ? { id: 'audit-owner', displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'password' }
      : path === '/api/invite' ? { invitations: [{ id: 'inv-1', memberId: 'm-jordan', memberName: 'Jordan', email: 'jordan@example.invalid', createdAt: '2026-07-28T00:00:00Z', expiresAt: '2026-08-04T00:00:00Z', status: 'pending' }], hasMore: false }
      : path === '/api/activity' ? { events: new URL(route.request().url()).searchParams.has('before') ? activity.slice(20) : activity.slice(0, 20), nextCursor: new URL(route.request().url()).searchParams.has('before') ? null : 180 }
      : path === '/api/trip-language' ? { accountId: 'audit-owner', tripId: trip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], nextCursor: null, notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': 'audit-owner' } : {} });
  });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}
test('a failed initial ledger read shows Retry, not empty-account onboarding', async ({ page }) => {
  await fixtures(page);
  let available = false;
  await page.route('**/api/ledger', route => available
    ? route.fulfill({ json: { data: { trips: [] }, revision: 1 }, headers: { 'X-TripTab-Account': 'audit-owner' } })
    : route.fulfill({ status: 503, json: { error: 'Synthetic read failure' } }));
  await page.goto('/expenses');
  const retry = page.getByRole('button', { name: 'Retry updates', exact: true });
  const onboarding = page.getByRole('button', { name: 'Create your first holiday', exact: true });
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to open your holiday ledger.' })).toBeVisible();
  await expect(onboarding).toHaveCount(0);
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(retry).toBeEnabled();
  await expect(retry).toBeFocused();
  available = true;
  await page.keyboard.press('Enter');
  await expect(onboarding).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(retry).toHaveCount(0);
});

test('loading or an empty ledger never advertises a nonexistent local receipt upload', async ({page}) => {
  await fixtures(page);
  let release!:()=>void;
  const hold = new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/profile',async route=>{
    await hold;
    return route.fulfill({json:{id:'audit-owner',displayName:'Alex',email:'alex@example.invalid',authMethod:'password'}});
  });
  await page.route('**/api/ledger',route=>route.fulfill({json:{data:{trips:[]},revision:1},headers:{'X-TripTab-Account':'audit-owner'}}));
  const pending=page.getByRole('button',{name:'Resume receipt upload',exact:true});
  try {
    await page.goto('/expenses',{waitUntil:'domcontentloaded'});
    await expect(page.getByRole('heading',{name:'Opening your holiday ledger…'})).toBeVisible();
    await expect(pending).toHaveCount(0);
    release();
    await expect(page.getByRole('button',{name:'Create your first holiday',exact:true})).toBeVisible();
    await expect(pending).toHaveCount(0);
  } finally { release(); }
});

for (const width of [320, 375, 390, 430, 768, 820, 901, 1024, 1440]) {
  test(`main layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixtures(page);
    await page.goto('/expenses');
    await expect(page.locator('.expense')).toHaveCount(20);
    await noOverflow(page);
    if (width <= 700) {
      const boxes = await page.locator('.expense-entry-actions button').evaluateAll(buttons => buttons.map(button => {
        const box = button.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, right: box.right };
      }));
      expect(Math.abs(boxes[0].width - boxes[1].width)).toBeLessThanOrEqual(1);
      if (width < 360) expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
      else expect(boxes[1].y).toBe(boxes[0].y);
      // Row height depends on the fallback font: CI's WebKit rows match DejaVu Sans, which wraps
      // more than Inter or Liberation Sans (320px average 151px, against 137-139px). So the row
      // layout is checked structurally, which holds in every font and fails on the old rows at
      // every phone width; only 320px keeps a height budget, between the fixed rows (at most
      // 152px) and the old ones (at least 171px).
      const rows = await page.locator('.expense').evaluateAll(rows => rows.map(row => {
        const title = row.querySelector('.expense-details b')!.getBoundingClientRect();
        const amount = row.querySelector('.expense-amount b')!.getBoundingClientRect();
        const hintShown = Array.from(row.querySelectorAll('.expense-amount small'))
          .some(small => small.textContent?.trim() === 'Edit split' && small.getClientRects().length > 0);
        return { height: row.getBoundingClientRect().height, titleWidth: title.width, sameLine: Math.abs(amount.top - title.top),
          foreign: /original/.test(row.querySelector('.expense-amount')!.textContent || ''), hintShown };
      }));
      for (const row of rows) {
        expect(row.sameLine).toBeLessThanOrEqual(2);
        expect(row.hintShown).toBe(false);
      }
      if (width === 320) {
        expect(Math.min(...rows.filter(row => !row.foreign).map(row => row.titleWidth))).toBeGreaterThanOrEqual(125);
        expect(rows.reduce((sum, row) => sum + row.height, 0) / rows.length).toBeLessThanOrEqual(160);
      }
    }
    for (const path of ['/balances', '/receipts', '/travellers', '/history']) {
      await page.goto(path);
      await expect(page.locator('.tabs')).toBeVisible();
      await noOverflow(page);
      if (path === '/balances') {
        const hideRail = width <= 815 || (width >= 901 && width <= 1015);
        if (hideRail) { await expect(page.locator('.right-rail')).toBeHidden(); await expect(page.locator('.balance-card--inline')).toBeVisible(); }
        else { await expect(page.locator('.right-rail')).toBeVisible(); await expect(page.locator('.balance-card--inline')).toBeHidden(); }
        await expect(page.locator('.payment')).toHaveCount(5);
        await expect(page.locator('.payment').first()).toHaveAttribute('data-entry-id', 'p-8');
      }
      if (path === '/receipts') {
        await expect(page.locator('.draft')).toHaveCount(6);
        if (width <= 480) expect(await page.locator('.draft > div:not(.draft-visual)').first().evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(120);
      }
      if (path === '/travellers') {
        expect(await page.locator('.personal-language-settings').evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))).toBeGreaterThanOrEqual(20);
        await expect(page.getByRole('button', { name: /^Save traveller/ })).toHaveCount(0);
      }
    }
  });
}
test('expense rows only describe an FX source when one is recorded', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const foreign = expenses[1];
  const bySource = [
    { ...foreign, id: 'missing-rate', fx: undefined },
    { ...foreign, id: 'manual-rate', fx: { rate: 0.92, asOf: '2026-07-20', source: 'manual' } },
    { ...foreign, id: 'reference-rate', fx: { rate: 0.92, asOf: '2026-07-20', source: 'reference' } },
    { ...foreign, id: 'bank-charge', bankAmount: 1900, fx: undefined },
    expenses[0],
  ];
  await fixtures(page, { ...trip, expenses: bySource, payments: [] });
  await page.goto('/expenses');
  const source = (id: string) => page.locator(`.expense[data-entry-id="${id}"] .expense-details small`);
  await expect(source('missing-rate')).toContainText('Needs review');
  await expect(source('missing-rate')).not.toContainText('Reference estimate');
  await expect(source('manual-rate')).toContainText('Manual rate');
  await expect(source('reference-rate')).toContainText('Reference estimate');
  await expect(source('bank-charge')).toContainText('Bank charge');
  await expect(source(expenses[0].id)).not.toContainText(/Paid|reference|rate|charge/i);
  await expect(source(expenses[0].id).locator('..').locator('span')).toContainText(/paid ·/);
});

test('pagination preserves tab counts, resets holiday scope and focuses the new row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page); await page.goto('/expenses');
  const more = page.getByRole('button', { name: 'Show 4 more' });
  await more.scrollIntoViewIfNeeded(); await more.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.expense')).toHaveCount(24);
  await expect(page.locator('[data-entry-id="e-20"] .expense-open')).toBeFocused();
  await page.getByRole('link', { name: 'Balances' }).click();
  await page.getByRole('link', { name: 'Expenses' }).click();
  await expect(page.locator('.expense')).toHaveCount(24);
  await page.getByRole('button', { name: 'Open holidays' }).click();
  await page.getByRole('button', { name: /^Weekend in Porto/ }).click();
  await page.getByRole('button', { name: 'Open holidays' }).click();
  await page.getByRole('button', { name: /^A week in Lisbon/ }).click();
  await expect(page.locator('.expense')).toHaveCount(20);
});
test('drawer traps focus, closes on Escape and restores the opener', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 }); await fixtures(page); await page.goto('/expenses');
  const open = page.getByRole('button', { name: 'Open holidays' }); await open.click();
  await expect(page.locator('.workspace')).toHaveAttribute('inert', '');
  for (let i = 0; i < 15; i++) { await page.keyboard.press('Tab'); expect(await page.locator('#holiday-sidebar').evaluate(el => el.contains(document.activeElement))).toBe(true); }
  await page.keyboard.press('Escape'); await expect(open).toBeFocused(); await expect(page.locator('.sidebar-backdrop')).toHaveCount(0);
});
for (const theme of ['light', 'dark'] as const) {
  test(`enlarged text stays within the page in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: theme }); await fixtures(page);
    for (const path of ['/expenses', '/receipts', '/balances', '/travellers', '/history']) {
      await page.goto(path); await page.locator('.tabs').waitFor();
      await page.addStyleTag({ content: 'html { font-size: 200%; }' }); await noOverflow(page);
    }
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`outstanding total uses the neutral summary style in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await fixtures(page);
    await page.goto('/expenses');
    const spend = page.locator('.stat').filter({ hasText: 'Total trip spend' });
    const outstanding = page.locator('.stat').filter({ hasText: 'Still to settle' });
    await expect(outstanding.locator('strong')).toBeVisible();
    await expect(outstanding.locator('small')).toContainText(/suggested payments?/);
    const colors = (card: typeof spend) => card.evaluate(element => {
      const style = getComputedStyle(element);
      const label = element.querySelector('span')!;
      return [style.backgroundColor, style.borderColor, getComputedStyle(label).color];
    });
    expect(await colors(outstanding)).toEqual(await colors(spend));
  });
}
const accessibilityScreens = [
  { path: '/expenses', ready: '.expense' },
  { path: '/receipts', ready: '.draft' },
  { path: '/balances', ready: '.payment' },
  { path: '/travellers', ready: '.member-identity' },
  { path: '/history', ready: '.activity-event' },
] as const;

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`WCAG A/AA in ${colorScheme} mode`, () => {
    test.use({ colorScheme });
    for (const { path, ready } of accessibilityScreens) {
      test(`axe audits the loaded ${path} screen`, async ({ page }, testInfo) => {
        await fixtures(page);
        await page.goto(path);
        await expect(page.locator('.tabs')).toBeVisible();
        await expect(page.locator(ready).first()).toBeVisible();
        expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark');

        const result = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        expect(result.passes.length, 'axe must exercise rules on the loaded page').toBeGreaterThan(0);
        if (result.violations.length || result.incomplete.length) {
          await testInfo.attach('axe-findings', {
            body: JSON.stringify({ violations: result.violations, manualReview: result.incomplete }, null, 2),
            contentType: 'application/json',
          });
        }
        expect(result.violations.map(rule => ({
          id: rule.id,
          targets: rule.nodes.map(node => node.target),
        }))).toEqual([]);
      });
    }
  });
}

for (const theme of ['light', 'dark'] as const) for (const viewport of [320, 1440]) {
  test(`readable words and text contrast across tabs in ${theme} at ${viewport}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport, height: 900 });
    await page.emulateMedia({ colorScheme: theme }); await fixtures(page);
    for (const path of ['/expenses', '/receipts', '/balances', '/travellers', '/history']) {
      await page.goto(path); await page.locator('.tabs').waitFor();
      if (path === '/history') await expect(page.locator('.activity-event')).toHaveCount(20);
      const splits = await page.locator('.expense-details b, .draft > div:not(.draft-visual), .member-identity b, .statement-link > span:first-child, .payment-summary, .payment-meta').evaluateAll(elements => {
        const failures: string[] = [];
        for (const element of elements) {
          if (!element.getClientRects().length) continue;
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          const width = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            for (const match of node.textContent!.matchAll(/[^\s-]+/g)) {
              const range = document.createRange(); range.setStart(node, match.index!); range.setEnd(node, match.index! + match[0].length);
              const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
              if (new Set(rects.map(rect => Math.round(rect.y))).size > 1 && rects.reduce((sum, rect) => sum + rect.width, 0) <= width) failures.push(match[0]);
            }
          }
        }
        return failures;
      });
      expect(splits, path).toEqual([]);
      const contrast = await page.locator('main *, .tabs *, .topbar *').evaluateAll(elements => {
        const rgba = (value: string) => (value.match(/[\d.]+/g) || []).map(Number);
        const luminance = (color: number[]) => color.slice(0, 3).map(value => { const v = value / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
        const failures: { text: string; ratio: number; selector: string }[] = [];
        for (const element of elements) {
          if (!element.getClientRects().length || element.closest(':disabled, [aria-hidden="true"], .sr-only') || getComputedStyle(element).visibility === 'hidden') continue;
          const text = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim();
          if (!text) continue;
          const style = getComputedStyle(element), foreground = rgba(style.color);
          let background: number[] = [255, 255, 255];
          for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
            const color = rgba(getComputedStyle(ancestor).backgroundColor);
            if (color.length === 3 || color[3] === 1) { background = color; break; }
          }
          const light = luminance(foreground), dark = luminance(background), ratio = (Math.max(light, dark) + .05) / (Math.min(light, dark) + .05);
          const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
          if (ratio < (large ? 3 : 4.5) - .01) failures.push({ text: text.slice(0, 70), ratio, selector: element.className });
        }
        return failures;
      });
      expect(contrast, path).toEqual([]);
    }
  });
}

test('both traveller lists and the inline balance are bounded with 50 travellers', async ({ page }) => {
  const large = { ...trip, members: [...trip.members, ...Array.from({ length: 44 }, (_, i) => ({ id: `extra-${i}`, name: `Traveller ${i + 7}` }))] };
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page, { ...large, payments: [], expenses: large.expenses.map(expense => ({ ...expense, items: expense.items.map(item => ({ ...item, members: large.members.map(member => member.id) })) })) }); await page.goto('/travellers');
  await expect(page.locator('.members .member')).toHaveCount(10);
  await expect(page.locator('.traveller-name-form')).toHaveCount(10);
  const more = page.locator('.trip-traveller-names').getByRole('button', { name: 'Show 10 more' });
  await more.click(); await expect(page.locator('.traveller-name-form')).toHaveCount(20);
  await expect(page.getByRole('textbox', { name: 'Traveller 11 name', exact: true })).toBeFocused();
  await page.getByRole('link', { name: 'Balances' }).click();
  await expect(page.locator('.balance-card--inline .balance-row')).toHaveCount(8);
  await expect(page.locator('.statement-link')).toHaveCount(10);
  await expect(page.locator('.settlement')).toHaveCount(10);
});
for (const width of [320, 390]) {
  test(`payment footer stays visible and statements page at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 }); await fixtures(page); await page.goto('/balances');
    await page.getByRole('button', { name: 'Record payment', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const action = dialog.getByRole('button', { name: 'Review payment', exact: true });
    const box = await action.boundingBox(); expect(box!.y + box!.height).toBeLessThanOrEqual(568);
    await page.getByRole('button', { name: 'Close payment editor' }).click();
    await page.locator('.statement-link').first().click();
    await expect(page.locator('.statement-section').first().locator('.statement-entry')).toHaveCount(10);
    await page.locator('.statement-section').first().getByRole('button', { name: /^Show \d+ more$/ }).click();
    expect(await page.locator('.statement-section').first().locator('.statement-entry').count()).toBeGreaterThan(10);
    expect(await page.locator('.statement-section').first().locator('.statement-entry').nth(10).evaluate(el => el === document.activeElement)).toBe(true);
  });
}

test('receipt text and card padding use the available phone width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 }); await fixtures(page); await page.goto('/receipts');
  await expect(page.locator('.draft')).toHaveCount(6);
  expect(await page.locator('.draft > div:not(.draft-visual)').first().evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(120);
  await page.getByRole('link', { name: 'Travellers' }).click();
  expect(await page.locator('.personal-language-settings').evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))).toBe(20);
});

// Compare the tokenized rules with their exact literal expansions. Both are
// injected in the same cascade position, isolating token substitution from the
// intentional row and pagination changes above.
test('exact token substitutions preserve geometry in both themes and at 200% text', async ({ page }) => {
  test.setTimeout(120_000);
  const { readFile } = await import('node:fs/promises');
  const css = (await readFile(new URL('../../app/globals.css', import.meta.url), 'utf8')).replace(/^@import[^;]+;\s*/gm, '');
  const values: Record<string, string> = { '--space-1': '4px', '--space-2': '8px', '--space-3': '12px', '--space-4': '16px', '--space-5': '24px', '--space-6': '32px', '--radius-s': '8px', '--radius-m': '12px', '--text-xs': '0.8rem', '--text-s': '0.875rem', '--text-m': '1rem', '--text-l': '1.25rem', '--text-xl': '1.5rem' };
  const literal = css.replace(/var\((--(?:space-\d|radius-[sm]|text-(?:xs|s|m|l|xl)))\)/g, (match, name: string) => values[name] ?? match);
  await fixtures(page); await page.goto('/expenses'); await expect(page.locator('.expense')).toHaveCount(20);
  const snapshot = () => page.locator('.topbar, .page-heading, .stats, .tabs, .content-grid').evaluateAll(roots => roots.flatMap(root => [root, ...root.querySelectorAll('*')]).filter(el => el.getClientRects().length).map(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
  for (const width of [320, 390, 768, 1440]) for (const theme of ['light', 'dark'] as const) for (const scale of [100, 200]) {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: theme });
    const style = await page.addStyleTag({ content: literal + `\nhtml { font-size: ${scale}%; }` });
    const before = await snapshot();
    await style.evaluate((el, text) => { el.textContent = text; }, css + `\nhtml { font-size: ${scale}%; }`);
    const after = await snapshot();
    expect(after.length).toBe(before.length);
    const movement = Math.max(0, ...after.flatMap((box, index) => box.map((value, dimension) => Math.abs(value - before[index][dimension]))));
    expect(movement, `${width}px ${theme} ${scale}%`).toBeLessThanOrEqual(1);
    await style.evaluate(el => (el as HTMLStyleElement).remove());
  }
});

test('history groups local days and retains server pagination', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page); await page.goto('/history');
  await expect(page.locator('.activity-event')).toHaveCount(20);
  await expect(page.locator('.activity-day').first()).toHaveText('Tue, 28 Jul 2026');
  await expect(page.locator('.activity-event time').first()).toHaveText('18:00');
  await page.getByRole('button', { name: 'Load older changes' }).click();
  await expect(page.locator('.activity-event')).toHaveCount(40);
  await expect(page.getByRole('button', { name: 'Load older changes' })).toHaveCount(0);
});

test('editing a draft icon preserves saved ledger order while rendering recently added first', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page); await page.goto('/receipts');
  await expect(page.locator('.draft').first()).toHaveAttribute('data-entry-id', 'd-5');
  await page.locator('.draft').first().locator('.expense-icon-trigger').click();
  await page.getByRole('dialog', { name: 'Choose an icon', exact: true }).locator('.icon-color').first().click();
  const posted = page.waitForRequest(request => new URL(request.url()).pathname === '/api/ledger' && request.method() === 'POST');
  await page.getByRole('button', { name: 'Use icon', exact: true }).click();
  const body = (await posted).postDataJSON();
  expect(body.data.trips.find((entry: { id: string }) => entry.id === trip.id).drafts.map((entry: { id: string }) => entry.id)).toEqual(trip.drafts.map(entry => entry.id));
});

test('whole-unit payments have whole-yen defaults and matching review amounts', async ({ page }) => {
  const yenTrip = {
    ...trip, currency: 'JPY', startDate: '2026-07-26', endDate: '2026-07-28',
    expenses: [{ ...expenses[0], currency: 'JPY', items: [{ id: 'jpy-item', name: 'Lunch', amount: 70000, members: [ids[1]] }] }],
    payments: [],
  };
  await fixtures(page, yenTrip);
  await page.goto('/balances');
  const average = page.locator('.stat').filter({ hasText: 'Average per traveller' }).locator('strong');
  const wholeYen = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'JPY' });
  await expect(average).toHaveText(wholeYen.format(117));
  await expect(page.locator('.budget-card .budget-figures > div').filter({ hasText: 'Per day' }).locator('strong')).toHaveText(wholeYen.format(233));
  const suggestedAmount = page.locator('.settlement b').first();
  await expect(suggestedAmount).toHaveText(wholeYen.format(700));
  await page.getByRole('button', { name: 'Record paid', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'Amount (JPY)', exact: true })).toHaveValue('700');
  await dialog.getByRole('button', { name: 'Review payment', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: wholeYen.format(700), exact: true })).toBeVisible();
});

test('payment review and focused Note remain reachable above a simulated phone keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page); await page.goto('/balances');
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Paid by', exact: true }).selectOption('m-jordan');
  await dialog.getByRole('combobox', { name: 'Paid to', exact: true }).selectOption('m-alex');
  await dialog.getByRole('textbox', { name: 'Amount (EUR)', exact: true }).fill('12.34');
  const note = dialog.getByRole('textbox', { name: 'Note (optional)', exact: true }); await note.fill('The airport taxi'); await note.focus();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => innerHeight - 396 });
    viewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => note.evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.payment-editor')!.querySelector('.payment-actions')!.getBoundingClientRect().top - 1)).toBe(true);
  await page.evaluate(() => { delete (window.visualViewport as unknown as Record<string, unknown>).height; window.visualViewport!.dispatchEvent(new Event('resize')); });
  await dialog.getByRole('button', { name: 'Review payment', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Review payment', exact: true })).toBeVisible();
  const confirm = await dialog.getByRole('button', { name: 'Confirm payment', exact: true }).boundingBox();
  expect(confirm!.y + confirm!.height).toBeLessThanOrEqual(844);
});

test('drawer starts on the current holiday and returns to its opener however it closes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page); await page.goto('/expenses');
  const open = page.getByRole('button', { name: 'Open holidays' });
  const current = page.locator('#holiday-sidebar .tripnav button.active');
  await open.click(); await expect(current).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  expect(await page.locator('#holiday-sidebar').evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.getByRole('button', { name: 'Close holiday menu' }).click(); await expect(open).toBeFocused();
  // Safari does not focus a tapped button, so open without focusing it: focus must still come back.
  await open.evaluate(button => { (document.activeElement as HTMLElement | null)?.blur(); (button as HTMLButtonElement).click(); });
  await expect(current).toBeFocused();
  await page.locator('.sidebar-backdrop').click({ position: { x: 370, y: 400 } }); await expect(open).toBeFocused();
});

test('paged rows keep their row borders and lists contain only list items', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page);
  await page.goto('/travellers');
  const names = page.locator('.trip-traveller-names .traveller-name-form');
  await expect(names).toHaveCount(6);
  expect(await names.evaluateAll(forms => forms.map(form => getComputedStyle(form).borderBottomWidth))).toEqual(['1px', '1px', '1px', '1px', '1px', '0px']);
  await page.goto('/balances');
  expect(await page.locator('.statement-link').last().evaluate(link => getComputedStyle(link).borderBottomWidth)).toBe('0px');
  // 5 of 9 payments show: the last row's border and the Show more footer's border are one line.
  expect(await page.locator('.payment').last().evaluate(row =>
    Math.round(row.closest('.paged-list')!.querySelector('.list-more')!.getBoundingClientRect().top - row.getBoundingClientRect().bottom))).toBe(-1);
  expect(await page.locator('.payment-meta').first().evaluate(meta => getComputedStyle(meta).marginTop)).toBe('0px');
  await page.locator('.statement-link').first().click();
  const roles = await page.getByRole('dialog').getByRole('list').first().evaluate(list => Array.from(list.children, child => child.getAttribute('role')));
  expect(roles.length).toBe(10);
  expect(new Set(roles)).toEqual(new Set(['listitem']));
  await page.keyboard.press('Escape');
  await page.goto('/history'); await expect(page.locator('.activity-event')).toHaveCount(20);
  await expect(page.locator('#panel-history').getByText(/updates automatically/i)).toHaveCount(1);
});

test('saving a traveller name keeps focus in its row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page);
  let data = { trips: [structuredClone(trip)] }, revision = 1, posts = 0;
  // This fixture must acknowledge the actual saved name, rather than reply
  // with the original Sam and accidentally test a successful-looking revert.
  await page.route('**/api/ledger', route => {
    if (route.request().method() === 'POST') {
      data = route.request().postDataJSON().data; revision++; posts++;
    }
    return route.fulfill({ json: { data, revision }, headers: { 'X-TripTab-Account': 'audit-owner' } });
  });
  await page.goto('/travellers');
  const input = page.getByRole('textbox', { name: 'Traveller 2 name', exact: true });
  await input.fill('Samuel');
  await page.getByRole('button', { name: 'Save traveller 2 name', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Save traveller 2 name', exact: true })).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Samuel');
  expect(data.trips[0].members[1].name).toBe('Samuel');
  expect(posts).toBe(1);
});

test('closing a dialog with the phone keyboard open returns focus to its opener', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await fixtures(page); await page.goto('/expenses');
  const opener = page.getByRole('button', { name: 'Add expense', exact: true });
  await opener.click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).focus();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => innerHeight - 396 });
    viewport.dispatchEvent(new Event('resize'));
  });
  await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', '');
  // The page is hidden while the keyboard is open; it must be shown again before focus returns to it.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('the first Tab shows the skip link and Enter focuses the main landmark', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page);
  await page.goto('/expenses');
  await expect(page.locator('.expenses-list, .expense').first()).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  const box = await skip.boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page).toHaveURL(/\/expenses$/);
});

test('bill tabs use the full mobile navigation width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page, { ...trip, kind: 'bill' } as typeof trip);
  await page.goto('/expenses');
  const navigation = page.getByRole('navigation', { name: 'Bill sections' });
  await expect(navigation.getByRole('link')).toHaveCount(2);
  const boxes = await navigation.getByRole('link').evaluateAll(links => links.map(link => link.getBoundingClientRect().width));
  expect(Math.min(...boxes)).toBeGreaterThan(165);
  expect(Math.abs(boxes[0] - boxes[1])).toBeLessThanOrEqual(1);
});

for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }]) {
  test(`secondary headings and section links fit the first phone screen at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await fixtures(page);
    for (const [path, title] of [
      ['/balances', 'Spending'], ['/receipts', 'Receipt inbox'],
      ['/travellers', 'Your travellers'], ['/history', 'Activity'],
    ]) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      const heading = page.getByRole('heading', { name: title, exact: true });
      const navigation = page.locator('.tabs');
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(navigation).toBeInViewport({ ratio: 1 });
      const selected = navigation.locator('[aria-current="page"]');
      await expect(selected).toHaveCount(1);
      await expect(selected).toBeInViewport({ ratio: 1 });
      if (viewport.width <= 700) {
        const head = (await heading.boundingBox())!;
        const nav = (await navigation.boundingBox())!;
        expect(head.y + head.height).toBeLessThanOrEqual(nav.y);
      }
      await noOverflow(page);
    }
    await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Total trip spend', { exact: true })).toBeVisible();
  });
}

test('desktop section navigation stays reachable after scrolling the expense list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await fixtures(page);
  await page.goto('/expenses');
  await expect(page.locator('.expense')).toHaveCount(20);
  const navigation = page.locator('#trip-main > .tabs');
  const balances = navigation.getByRole('link', { name: 'Balances' });
  await expect(balances).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(700);
  await expect(balances).toBeInViewport({ ratio: 1 });
  const linkIsClickable = await balances.evaluate(link => {
    const box = link.getBoundingClientRect();
    return link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(linkIsClickable).toBe(true);
  await balances.click();
  await expect(page).toHaveURL(/\/balances$/);
  await expect(navigation.locator('[aria-current="page"]')).toHaveAccessibleName('Balances');
});

test('phone section labels remain readable and tappable at 200% text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await fixtures(page);
  await page.goto('/expenses');
  const navigation = page.locator('#trip-main > .tabs');
  const links = navigation.getByRole('link');
  await expect(links).toHaveCount(5);

  // Scale the label text only, not the viewport or touch targets. This is a
  // deterministic text-resize check, separate from OS/device font settings.
  await page.addStyleTag({ content: '#trip-main > .tabs a > span:not(.badge) { font-size: 200%; }' });
  const measurements = await links.evaluateAll(anchors => anchors.map(anchor => {
    const label = anchor.querySelector('span:not(.badge)')!;
    const range = document.createRange();
    range.selectNodeContents(label);
    const box = anchor.getBoundingClientRect();
    const nav = anchor.closest('nav')!.getBoundingClientRect();
    return {
      label: label.textContent,
      scale: parseFloat(getComputedStyle(label).fontSize) / parseFloat(getComputedStyle(anchor).fontSize),
      fits: Array.from(range.getClientRects()).every(rect =>
        rect.width > 0 && rect.left >= Math.max(0, box.left, nav.left) - 1 &&
        rect.right <= Math.min(innerWidth, box.right, nav.right) + 1 &&
        rect.top >= Math.max(0, box.top, nav.top) - 1 &&
        rect.bottom <= Math.min(innerHeight, box.bottom, nav.bottom) + 1
      ),
      reachable: anchor.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
    };
  }));
  for (const measurement of measurements) {
    expect(measurement.scale, measurement.label ?? '').toBeCloseTo(2);
    expect(measurement.fits, measurement.label ?? '').toBe(true);
    expect(measurement.reachable, measurement.label ?? '').toBe(true);
  }
  await noOverflow(page);
  await navigation.getByRole('link', { name: 'Balances', exact: true }).click();
  await expect(page).toHaveURL(/\/balances$/);
  await expect(navigation.locator('[aria-current="page"]')).toHaveAccessibleName('Balances');
});
test('a rejected expense save announces the error above the sticky footer and preserves edits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await fixtures(page);
  const message = 'The server could not save this expense. Your edits are still here.';
  let attempts = 0;
  await page.route('**/api/ledger', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts++;
    await route.fulfill({ status: 422, json: { error: message } });
  });
  await page.goto('/expenses');
  await page.locator('[data-entry-id="e-0"] .expense-open').click();
  const editor = page.getByRole('dialog');
  const name = editor.getByRole('textbox', { name: 'Expense name' });
  await name.fill('Dinner by the harbour, corrected');
  const alert = editor.locator('.expense-editor-error');
  await expect(alert).toHaveAttribute('role', 'alert');
  await expect(alert).toHaveAttribute('aria-atomic', 'true');
  await expect(alert).toHaveText('');
  await editor.getByRole('button', { name: 'Save expense', exact: true }).click();
  await expect(alert).toHaveText(message);
  await expect.poll(() => alert.evaluate(element => {
    const dialog = element.closest('.editor')!;
    const footer = dialog.querySelector('.editor-footer')!;
    const box = element.getBoundingClientRect();
    return box.height > 0 && box.top >= Math.max(0, dialog.getBoundingClientRect().top)
      && box.bottom <= Math.min(window.innerHeight, footer.getBoundingClientRect().top) + 1;
  })).toBe(true);
  await expect(name).toHaveValue('Dinner by the harbour, corrected');
  await expect(editor.getByRole('button', { name: 'Save expense', exact: true })).toBeEnabled();
  expect(attempts).toBe(1);
});
for (const locale of ['en', 'fr', 'de'] as const) {
  for (const width of [320, 375, 390, 430]) {
    test(`trip summary keeps full amounts readable in ${locale} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(language => localStorage.setItem('triptab.ui-language', language), locale);
      await fixtures(page, {
        ...trip,
        expenses: [{
          ...expenses[0],
          items: [{ id: 'large-total', name: 'Group accommodation', amount: 1250098, members: ids }],
        }],
        payments: [],
      });
      await page.goto('/expenses');
      const expected = new Intl.NumberFormat(locale === 'en' ? 'en-GB' : locale, {
        style: 'currency', currency: 'EUR',
      }).format(12500.98);
      const total = page.locator('.stats .stat').first().locator('strong');
      await expect(total).toHaveText(expected);
      const fontScale = await page.addStyleTag({ content: 'html { font-size: 100%; }' });
      for (const scale of [100, 200]) {
        await fontScale.evaluate((style, percent) => { style.textContent = `html { font-size: ${percent}%; }`; }, scale);
        const amounts = await page.locator('.stats .stat:visible strong').evaluateAll(elements => elements.map(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return { lineCount: range.getClientRects().length, overflow: el.scrollWidth - el.clientWidth };
        }));
        expect(amounts.length).toBeGreaterThanOrEqual(2);
        for (const amount of amounts) {
          expect(amount.lineCount).toBe(1);
          expect(amount.overflow).toBeLessThanOrEqual(1);
        }
        await noOverflow(page);
      }
    });
  }
}
test('blank holiday and traveller names are announced and focus their input without a write', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page);
  let posts = 0;
  await page.route('**/api/ledger', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts++;
    return route.fulfill({status: 422, json:{error:'Unexpected save'}});
  });
  await page.goto('/travellers');
  for (const [name, action, message] of [
    ['New traveller name', 'Add', 'Enter a traveller name between 1 and 50 characters.'],
    ['Traveller 2 name', 'Save traveller 2 name', 'Enter a traveller name between 1 and 50 characters.'],
    ['Holiday name', 'Save holiday details', 'Enter a holiday name between 1 and 100 characters.'],
  ]) {
    const input = page.getByRole('textbox', {name, exact:true});
    await input.fill('   ');
    await page.getByRole('button', {name:action, exact:true}).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-invalid','true');
    await expect(input).toHaveAccessibleDescription(new RegExp(message.replace('.', '\\.')));
    await expect(page.getByRole('alert').filter({hasText:message})).toBeVisible();
    await input.fill('Valid name');
    await expect(input).not.toHaveAttribute('aria-invalid','true');
  }
  expect(posts).toBe(0);
});

for (const [locale, total, heading, close] of [
  ['es', 'Gasto total del viaje', 'Editar gasto', 'Cerrar editor'],
  ['fr', 'Dépenses totales du voyage', 'Modifier la dépense', 'Fermer l’éditeur'],
  ['de', 'Gesamtausgaben der Reise', 'Ausgabe bearbeiten', 'Editor schließen'],
] as const) {
  test(`translated expense headings and close control preserve literal input in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(language => localStorage.setItem('triptab.ui-language', language), locale);
    const title = 'A week in Lisbon {title}';
    await fixtures(page, { ...trip, expenses: [{ ...expenses[0], title }], payments: [], drafts: [] });
    await page.goto('/expenses');
    await expect(page.locator('.stats')).toContainText(total);
    const opener = page.locator('[data-entry-id="e-0"] .expense-open');
    await expect(opener).toContainText(title);
    await opener.click();
    await expect(page.locator('#expense-title')).toHaveText(heading);
    await page.getByRole('button', { name: close, exact: true }).click();
    await expect(page.locator('.editor')).toHaveCount(0);
  });
}
