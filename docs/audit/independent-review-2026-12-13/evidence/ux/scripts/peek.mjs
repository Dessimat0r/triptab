// Quick look: open a section of a seeded trip at a given size, print text + save a full-page screenshot to scratch.
// Usage: node peek.mjs <section> <width> <height> [tripKey=big] [fullPage=1] [extra js to eval]
import { launch, newContext, open, SCRATCH, BASE } from './lib.mjs';
import fs from 'node:fs';
const [section = 'expenses', w = '390', h = '844', tripKey = 'big', full = '1', evalJs = ''] = process.argv.slice(2);
const seed = JSON.parse(fs.readFileSync(`${SCRATCH}/big-owner.json`, 'utf8'));
const browser = await launch();
const ctx = await newContext(browser, { width: +w, height: +h, dsf: 1, cookie: seed.cookie, mobile: +w < 1000 });
const accountId = (await (await fetch(BASE + '/api/ledger', { headers: { cookie: seed.cookie, 'X-TripTab-Financial-Format': '5' } })).json()).data.trips[0].ownerId;
await ctx.addInitScript(([k, v]) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, [`triptab:selected:${accountId}`, seed.trips[tripKey]]);
const page = await ctx.newPage();
await open(page, '/' + section, 2500);
if (evalJs) console.log(await page.evaluate(evalJs));
const file = `${SCRATCH}/peek-${section}-${w}x${h}-${tripKey}.png`;
await page.screenshot({ path: file, fullPage: full === '1' });
console.log('scrollHeight', await page.evaluate(() => document.documentElement.scrollHeight), file);
console.log((await page.locator('main').innerText()).slice(0, 3000));
await browser.close();
