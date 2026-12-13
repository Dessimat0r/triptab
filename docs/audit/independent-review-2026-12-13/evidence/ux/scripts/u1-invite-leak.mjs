// U1: do invitation panels accumulate and follow the owner across holidays? Real local account + data (no mocks).
import { launch, newContext, open, SCRATCH, SHOTS, BASE, writeLog } from './lib.mjs';
import { api } from '../../scripts/api.mjs';
import fs from 'node:fs';
const seed = JSON.parse(fs.readFileSync(`${SCRATCH}/big-owner.json`, 'utf8'));
const session = { cookie: seed.cookie };
const accountId = (await (await fetch(BASE + '/api/ledger', { headers: { cookie: seed.cookie, 'X-TripTab-Financial-Format': '5' } })).json()).data.trips[0].ownerId;
const out = []; const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); out.push(s); console.log(s); };
const browser = await launch();
const ctx = await newContext(browser, { width: 390, height: 844, dsf: 2, cookie: seed.cookie });
await ctx.addInitScript(([k, v]) => { if (!sessionStorage.getItem('s')) { localStorage.setItem(k, v); sessionStorage.setItem('s', '1'); } }, [`triptab:selected:${accountId}`, seed.trips.big]);
const page = await ctx.newPage();
const consoleMsgs = []; page.on('console', m => { if (/same key|two children/i.test(m.text())) consoleMsgs.push(m.text().slice(0, 300)); });
const inviteReads = []; page.on('request', r => { if (r.url().includes('/api/invite?mode=list')) inviteReads.push({ t: Date.now(), url: r.url().replace(BASE, '') }); });
const state = async (label) => {
  const s = await page.evaluate(() => {
    const panels = [...document.querySelectorAll('.sharing-panel')];
    const heading = [...document.querySelectorAll('main h2')].map(h => ({ text: h.innerText, y: Math.round(h.getBoundingClientRect().top + scrollY) }));
    return { url: location.pathname, sharingPanels: panels.length, panelY: panels.map(p => Math.round(p.getBoundingClientRect().top + scrollY)),
      emails: panels.map(p => p.querySelector('input[type=email]')?.value), inviteAs: panels.map(p => p.querySelector('select')?.selectedOptions[0]?.text),
      tripHeading: document.querySelector('.page-heading h1')?.innerText, sectionHeadings: heading.slice(0, 4), mainHeight: Math.round(document.querySelector('main').getBoundingClientRect().height),
      tripDetailsForms: document.querySelectorAll('.trip-details, form.trip-details').length };
  });
  log(label, s); return s;
};
await open(page, '/expenses', 2500);
await state('0 start on Expenses');
const nav = (name) => page.locator('nav.tabs').getByRole('link', { name: new RegExp('^\\s*' + name) }).click();
for (let visit = 1; visit <= 3; visit++) {
  await nav('Travellers'); await page.waitForTimeout(900);
  const input = page.locator('.sharing-panel input[type=email]').last();
  await input.fill(`unsent-invitee-${visit}@example.test`);
  await nav('Expenses'); await page.waitForTimeout(900);
  const s = await state(`${visit} after Travellers visit ${visit} -> back to Expenses`);
  if (visit === 3) await page.screenshot({ path: `${SHOTS}/u1-after-3-travellers-visits-expenses-390.png` });
}
// Switch holiday through the holiday menu
await page.getByRole('button', { name: 'Open holidays' }).click(); await page.waitForTimeout(500);
await page.locator('#holiday-sidebar').getByText('Weekend in Porto', { exact: false }).first().click(); await page.waitForTimeout(1800);
const switched = await state('4 after switching to Weekend in Porto (no reload)');
await page.screenshot({ path: `${SCRATCH}/u1-switched-porto.png`, fullPage: true });
// Stale action test: press Create invite link in a stale panel shown under Porto
let staleAction = null;
if (switched.sharingPanels > 0) {
  const before = (await api(session, `/api/invite?mode=list&tripId=${seed.trips.big}`)).body.invitations?.length;
  const beforePorto = (await api(session, `/api/invite?mode=list&tripId=${seed.trips.porto}`)).body.invitations?.length;
  await page.locator('.sharing-panel').first().getByRole('button', { name: /Create invite link/ }).click(); await page.waitForTimeout(2000);
  const after = (await api(session, `/api/invite?mode=list&tripId=${seed.trips.big}`)).body.invitations;
  const afterPorto = (await api(session, `/api/invite?mode=list&tripId=${seed.trips.porto}`)).body.invitations;
  staleAction = { bigBefore: before, bigAfter: after?.length, bigNewest: after?.map(i => ({ member: i.memberName, email: i.email })), portoBefore: beforePorto, portoAfter: afterPorto?.length, headingShown: await page.locator('.page-heading h1').innerText() };
  log('5 STALE ACTION: pressed Create invite link in a stale panel while Porto is shown:', staleAction);
  await page.screenshot({ path: `${SHOTS}/u1-stale-panel-under-porto-created-link-390.png`, fullPage: false });
}
// Idle invitation reads after leaving Travellers
await nav('Expenses'); await page.waitForTimeout(500);
const t0 = Date.now(); const n0 = inviteReads.length;
await page.waitForTimeout(31000);
log('6 invitation list reads during 31 s idle on Expenses (Porto):', inviteReads.length - n0, inviteReads.slice(n0).map(r => r.url.slice(0, 80)));
await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(2500);
await state('7 after reload');
log('React duplicate-key console messages:', consoleMsgs.length, consoleMsgs.slice(0, 2));
// Clean up: revoke the invitation the stale action created is not needed for later steps; leave it, it is local synthetic data.
writeLog('u1-invite-leak.log', out.join('\n'));
await browser.close();
