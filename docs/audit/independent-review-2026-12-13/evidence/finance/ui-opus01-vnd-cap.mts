// OPUS-01 in the browser: what a person sees when a 1,500,000 VND group dinner is saved in a VND holiday
// (local Worker on 127.0.0.1:8787, synthetic account; Chromium 390x844, touch). No application code is changed.
import { chromium } from 'playwright';
import { register, getLedger, postLedger, uid } from '../scripts/api.mjs';

const out = new URL('./screens/', import.meta.url).pathname;
const BASE = 'http://127.0.0.1:8787';
const s = await register('Linh', `opus-o1ui-${Date.now()}@example.test`);
const ids = [uid(), uid(), uid()];
const trip = { id: uid(), name: 'Hanoi & Ha Long', currency: 'VND', members: [{ id: ids[0], name: 'Linh' }, { id: ids[1], name: 'Minh' }, { id: ids[2], name: 'Sam' }],
  expenses: [], payments: [], drafts: [] };
const r = (await getLedger(s)).body;
console.log('seed VND trip', (await postLedger(s, { trips: [...r.data.trips, trip] }, r.revision)).status);

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await context.addCookies(s.cookie.split('; ').map((pair: string) => { const [name, ...rest] = pair.split('='); return { name, value: rest.join('='), url: BASE }; }));
const page = await context.newPage();
const posts: string[] = [];
page.on('response', async res => { if (res.request().method() === 'POST' && res.url().includes('/api/ledger')) posts.push(`${res.status()} ${(await res.text().catch(() => '')).slice(0, 160)}`); });
await page.goto(BASE + '/', { waitUntil: 'load' }); await page.waitForTimeout(2500);
await page.getByRole('button', { name: /Add expense/ }).first().click(); await page.waitForTimeout(800);
await page.getByPlaceholder('What was it?').fill('Group dinner, Old Quarter');
const amount = page.getByRole('textbox', { name: /^Amount/ }).first();
console.log('amount inputs found:', await page.getByRole('textbox', { name: /^Amount/ }).count(), '| attributes:', JSON.stringify(await amount.evaluate(el => ({ placeholder: (el as HTMLInputElement).placeholder, inputmode: el.getAttribute('inputmode'), max: el.getAttribute('max'), maxLength: (el as HTMLInputElement).maxLength }))));
await amount.click();
await amount.pressSequentially('1500000', { delay: 20 });
console.log('amount field value after typing 1500000:', await amount.inputValue(), '| validationMessage:', JSON.stringify(await amount.evaluate(el => (el as HTMLInputElement).validationMessage)));
await page.waitForTimeout(400);
await page.screenshot({ path: out + 'opus01-vnd-dinner-before-save.png' });
const save = page.getByRole('button', { name: /Save expense/ }).last();
const saveBox = await save.boundingBox();
await save.click(); await page.waitForTimeout(2000);
await page.screenshot({ path: out + 'opus01-vnd-dinner-after-save.png' });
const errors = await page.locator('.editor .error, .editor [role=alert]').evaluateAll(nodes => nodes.map(n => {
  const r = (n as HTMLElement).getBoundingClientRect(); return { text: (n as HTMLElement).innerText.trim().slice(0, 200), top: Math.round(r.top), bottom: Math.round(r.bottom) };
}).filter(n => n.text));
const editorOpen = await page.locator('.editor-footer').count();
const footer = editorOpen ? await page.locator('.editor-footer').first().boundingBox() : null;
console.log('editor still open after Save:', editorOpen > 0);
console.log('ledger POSTs:', JSON.stringify(posts));
console.log('save button box:', JSON.stringify(saveBox), 'footer top after save:', footer && Math.round(footer.y), 'viewport height: 844');
console.log('visible error/alert nodes in the editor:', JSON.stringify(errors));
const checklist = await page.locator('.editor').first().innerText().catch(() => '');
console.log('editor mentions the limit:', /1,000,000|out of range|less than or equal/i.test(checklist));
const stored = (await getLedger(s)).body.data.trips.find((t: { id: string }) => t.id === trip.id);
console.log('stored expenses after attempt:', JSON.stringify(stored.expenses.map((e: { title: string; currency: string; items: { amount: number }[] }) => ({ title: e.title, currency: e.currency, storedHundredths: e.items.map(i => i.amount), units: e.items.reduce((a, i) => a + i.amount, 0) / 100 }))));
await browser.close();
