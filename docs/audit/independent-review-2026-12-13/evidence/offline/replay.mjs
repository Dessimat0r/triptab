// Part B(1), offline queue: /api/offline-expenses COMMITS but the response is lost (SIMULATED: route.fetch() then abort).
// Then: (a) plain replay of an unedited entry, (b) replay after the user edited the pending entry. Real Worker otherwise.
import * as L from './lib.mjs';
const log = L.logger('replay');
const a = await L.accountWithTrip('Alice', { others: ['Bob'] });
let { context, page, dir } = await L.launch();
await context.addCookies(L.cookiesFor(a.session));
await L.gotoApp(page, '/travellers');
await page.getByRole('button', { name: 'Enable on this device', exact: true }).click();
await page.getByRole('link', { name: 'Open capture form' }).waitFor();
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
await L.goOffline(context);
await page.goto(L.BASE + '/expenses').catch(() => {});
await page.locator('#offline-expense').waitFor();
for (const [t, v] of [['Ferry', '31'], ['Tram', '4.20']]) {
  await page.fill('#capture-title', t); await page.fill('#capture-amount', v);
  await page.locator('#offline-expense button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('#capture-title').value === '');
}
log('queued offline', (await L.queue(page)).map(q => q.title));
await context.close();
({ context, page } = await L.launch(dir));
L.traffic(page, log);
let lose = 1;
await page.route('**/api/offline-expenses', async route => {
  if (lose <= 0) return route.continue();
  lose--;
  const r = await route.fetch();
  log(`SIMULATED: server answered ${r.status()} to the replay, response dropped`);
  await route.abort('connectionreset');
});
const server = async () => (await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => `${e.title}:${e.items[0].amount}`);
const panel = page.locator('.offline-capture');
await L.gotoApp(page, '/travellers'); await page.waitForTimeout(3000);
log('after lost ack: panel', (await panel.innerText()).replace(/\n+/g, ' | '), '| queue', (await L.queue(page)).map(q => q.title), '| server', await server());
const committed = (await server())[0]?.split(':')[0];
// (b) The user "corrects" the entry the server already has.
await panel.locator('summary', { hasText: 'Review pending entries' }).click();
await panel.locator('li', { hasText: committed }).getByRole('button', { name: 'Edit pending' }).click();
const ed = page.getByRole('dialog', { name: 'Edit pending expense' });
await ed.getByRole('textbox', { name: 'Amount' }).fill('35');
await ed.getByRole('button', { name: 'Save pending changes' }).click();
await page.waitForTimeout(800);
lose = 0;
await panel.getByRole('button', { name: 'Sync pending expenses' }).click();
await page.waitForTimeout(3500);
log('after replay (edited committed entry + unedited other): panel', (await panel.innerText()).replace(/\n+/g, ' | '), '| queue', (await L.queue(page)).map(q => `${q.title}:${q.amount}`), '| server', await server());
await L.shot(page, 'replay-blocked-after-edit');
// (a) Plain replay check: the edited one stays blocked; does a second sync change anything?
await panel.getByRole('button', { name: 'Sync pending expenses' }).click().catch(() => {});
await page.waitForTimeout(2500);
log('second sync: queue', (await L.queue(page)).map(q => `${q.title}:${q.amount}`), '| server', await server());
await context.close();
log('done');
