import { expect, test } from '@playwright/test';

test('an ambiguous CSV cell requires an allocation choice and explicit traveller creation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const submitted: { trip: { members: { name: string }[] } }[] = [];
  const current = { id: 'old-trip', ownerId: 'owner', name: 'Before import', currency: 'GBP',
    members: [{ id: 'owner-member', name: 'Alice', userId: 'owner' }], expenses: [], payments: [], drafts: [] };
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/import') {
      submitted.push(route.request().postDataJSON());
      return route.fulfill({ status: 400, json: { error: 'Synthetic request received' } });
    }
    if (pathname === '/api/ledger') return route.fulfill({ json: { data: { trips: [current] }, revision: 1 }, headers: { 'X-TripTab-Account': 'owner' } });
    if (pathname === '/api/profile') return route.fulfill({ json: { id: 'owner', email: 'alice@example.invalid', displayName: 'Alice', authMethod: 'password' } });
    return route.fulfill({ json: { items: [], events: [] } });
  });
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Open holidays', exact: true }).click();
  await page.getByRole('button', { name: 'More holiday options' }).click();
  await page.getByRole('button', { name: 'Import holiday', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import a holiday' });
  await dialog.getByLabel('Import file').setInputFiles({ name: 'receipt.csv', mimeType: 'text/csv', buffer: Buffer.from(
    'Date,Description,Amount,Currency,Paid by,Shared by\n2026-10-10,Dinner,10.01,GBP,Alice,"Alice,Bob"\n2026-10-11,Tea,2.00,GBP,Alice,Ceri\n2026-10-12,Bus,3.00,GBP,Bob,alice\n2026-10-13,Bread,8.00,GBP,Bob,alice;Bob',
  ) });
  const mapping = dialog.getByRole('combobox', { name: /Shared by on row 2/ });
  await expect(mapping).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Preview these allocations' })).toBeDisabled();
  await mapping.selectOption('separate');
  await expect(dialog.getByRole('button', { name: 'Preview these allocations' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: /Shared by on row 3/ }).selectOption('one');
  const alias = dialog.getByRole('combobox', { name: /Shared by on row 4/ });
  await expect(alias.getByRole('option', { name: 'Split into separate travellers' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Preview these allocations' })).toBeDisabled();
  await expect(alias.getByRole('option', { name: 'Use this traveller name' })).toHaveCount(0);
  await alias.selectOption({ label: 'Use existing traveller: Alice' });
  await dialog.getByRole('combobox', { name: /Shared by on row 5/ }).selectOption('separate');
  await expect(dialog.getByRole('button', { name: 'Preview these allocations' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Match alice on row 5' }).selectOption({ label: 'Alice' });
  await dialog.getByRole('button', { name: 'Preview these allocations' }).click();
  await dialog.getByText('Review expense shares', { exact: true }).click();
  await expect(dialog.getByText('Alice: £5.01', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Bob: £5.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Ceri: £2.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Alice: £3.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Alice: £4.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Bob: £4.00', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Which traveller are you?' }).selectOption({ label: 'Alice' });
  const create = dialog.getByRole('button', { name: 'Create imported holiday' });
  await expect(create).toBeDisabled();
  expect(submitted).toHaveLength(0);
  await dialog.getByRole('checkbox', { name: 'Create the listed travellers' }).check();
  await create.click();
  await expect(dialog.getByRole('alert')).toContainText('Synthetic request received');
  expect(submitted[0]?.trip.members.map(member => member.name)).toEqual(['Alice', 'Bob', 'Ceri']);
});
