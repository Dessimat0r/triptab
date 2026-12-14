// U4: do headline money amounts break across lines? Real seeded trips (no mocks), Chromium.
// Measures line count of every money text node (Range.getClientRects) in the stats, balance cards, rows and nav.
import { launch, newContext, open, probe, SCRATCH, SHOTS, BASE, writeLog } from './lib.mjs';
import fs from 'node:fs';
const seed = JSON.parse(fs.readFileSync(`${SCRATCH}/big-owner.json`, 'utf8'));
const accountId = (await (await fetch(BASE + '/api/ledger', { headers: { cookie: seed.cookie, 'X-TripTab-Financial-Format': '5' } })).json()).data.trips[0].ownerId;
const out = [];
const browser = await launch();
const cases = [];
for (const trip of ['big', 'hokkaido', 'stress']) for (const lang of ['en', 'fr', 'de']) for (const w of [320, 360, 390]) cases.push({ trip, lang, w, font: '' });
for (const trip of ['big', 'hokkaido']) for (const w of [390, 430]) cases.push({ trip, lang: 'en', w, font: '200%' });
for (const c of cases) {
  const ctx = await newContext(browser, { width: c.w, height: 844, dsf: 2, cookie: seed.cookie });
  await ctx.addInitScript(([k, v, lang]) => { localStorage.setItem(k, v); localStorage.setItem('triptab.ui-language', lang); }, [`triptab:selected:${accountId}`, seed.trips[c.trip], c.lang]);
  const page = await ctx.newPage();
  for (const section of ['/expenses', '/balances']) {
    await open(page, section, 2300);
    if (c.font) { await page.evaluate(f => { document.documentElement.style.fontSize = f; }, c.font); await page.waitForTimeout(400); }
    const wraps = await probe(page, 'amountWraps');
    const statTexts = await page.$$eval('.stat strong', els => els.map(e => e.innerText.replace(/\n/g, '⏎')));
    out.push({ ...c, section, statTexts, wraps });
    const label = `${c.trip} ${c.lang} ${c.w}px${c.font ? ' font ' + c.font : ''} ${section}`;
    console.log(label, 'stats:', statTexts.join(' | '), 'wrapped:', wraps.map(x => `${x.text}(${x.lines} lines, ${x.parentCls || x.cls})`).join('; ') || 'none');
    if (c.trip === 'big' && c.lang === 'en' && c.w === 320 && section === '/expenses' && !c.font) await page.locator('.stats').screenshot({ path: `${SHOTS}/u4-320-realistic-total-splits-digit.png` });
    if (c.trip === 'big' && c.lang === 'fr' && c.w === 360 && section === '/expenses' && !c.font) await page.locator('.stats').screenshot({ path: `${SCRATCH}/u4-360-fr.png` });
    if (c.trip === 'hokkaido' && c.font && c.w === 390 && section === '/balances') await page.screenshot({ path: `${SCRATCH}/u4-390-font200-hok-balances.png` });
  }
  await ctx.close();
}
writeLog('u4-amount-wrap.json', JSON.stringify(out, null, 2));
await browser.close();
