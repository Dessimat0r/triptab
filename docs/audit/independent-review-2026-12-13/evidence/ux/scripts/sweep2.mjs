// Compact visual sweep incl. the expense editor (quick form + itemised existing entry). Real seeded data; Chromium only.
import { launch, newContext, open, probe, SCRATCH, BASE, writeLog } from './lib.mjs';
import { getLedger } from '../../scripts/api.mjs';
import fs from 'node:fs';
const seed = JSON.parse(fs.readFileSync(`${SCRATCH}/big-owner.json`, 'utf8'));
const accountId = (await getLedger({ cookie: seed.cookie })).body.data.trips[0].ownerId;
const variants = [['320', 320, 568, ''], ['390', 390, 844, ''], ['768', 768, 1024, ''], ['1440', 1440, 900, ''], ['landscape', 844, 390, ''], ['390-text200', 390, 844, '200%']];
const out = []; const log = s => { out.push(s); console.log(s.slice(0, 900)); };
const browser = await launch();
const inDialog = (rows) => rows;
for (const [name, w, h, font] of variants) {
  const ctx = await newContext(browser, { width: w, height: h, dsf: 2, cookie: seed.cookie, mobile: w < 1000 });
  await ctx.addInitScript(([k, v]) => { if (!sessionStorage.getItem('s')) { localStorage.setItem(k, v); sessionStorage.setItem('s', '1'); } }, [`triptab:selected:${accountId}`, seed.trips.big]);
  const page = await ctx.newPage();
  const big = async () => { if (font) { await page.evaluate(f => { document.documentElement.style.fontSize = f; }, font); await page.waitForTimeout(400); } };
  const check = async (screen) => {
    const r = { overflow: (await probe(page, 'overflow')), nav: await probe(page, 'navOverlap', 'nav.tabs'), wraps: await probe(page, 'amountWraps'), small: await probe(page, 'smallTargets'), clipped: (await probe(page, 'clipped')).filter(c => !/Kyoto, Osaka & Lake/.test(c.text) && c.cls !== 'sr-only') };
    log(`${name} ${screen}: overflowPx=${r.overflow.docScrollWidth - r.overflow.clientWidth} navOverlap=${JSON.stringify(r.nav).slice(0, 300)} wraps=${JSON.stringify(r.wraps.map(x => x.text + '/' + x.lines + '/' + x.parentCls))} small=${JSON.stringify(r.small.slice(0, 5))} clipped=${JSON.stringify(r.clipped.slice(0, 6).map(c => [c.tag, c.cls, c.text.slice(0, 30), c.sw, c.cw]))}`);
    await page.screenshot({ path: `${SCRATCH}/s2-${name}-${screen}.png` });
  };
  const tabOcclusion = async (screen) => {
    const res = []; for (let i = 0; i < 30; i++) { await page.keyboard.press('Tab'); await page.waitForTimeout(60); res.push(await probe(page, 'focusOccluded')); }
    const bad = res.filter(x => x.focus !== 'body' && (!x.inViewport || !x.hitIsSelf));
    log(`${name} ${screen} keyboard Tab x30: occluded-or-offscreen focus=${bad.length} ${JSON.stringify(bad.slice(0, 5))}`);
  };
  for (const [screen, path] of [['home', '/expenses'], ['balances', '/balances'], ['travellers', '/travellers']]) { await open(page, path, 2500); await big(); await check(screen); }
  await open(page, '/expenses', 2500); await big();
  await page.getByRole('button', { name: /Add expense/ }).first().click(); await page.waitForTimeout(900); await big();
  await page.getByPlaceholder('What was it?').fill('Okonomiyaki lunch at Chibo, Dōtonbori branch');
  await page.getByPlaceholder('0.00').first().fill('18450');
  await page.getByRole('dialog').getByRole('combobox', { name: /Currency/ }).first().selectOption('JPY').catch(e => log('currency select failed ' + e));
  await page.waitForTimeout(700); await check('editor-quick-jpy');
  const foot = await page.evaluate(() => { const d = document.querySelector('[role=dialog]'); const f = [...d.querySelectorAll('*')].filter(e => ['sticky', 'fixed'].includes(getComputedStyle(e).position)).map(e => ({ cls: String(e.className).slice(0, 30), h: Math.round(e.getBoundingClientRect().height) })); return { stickyInEditor: f, vh: innerHeight }; });
  log(`${name} editor sticky parts: ${JSON.stringify(foot)}`);
  await tabOcclusion('editor-quick-jpy');
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  const discard = page.getByRole('button', { name: /Discard changes/ }); if (await discard.count()) await discard.click();
  await page.waitForTimeout(500);
  await page.getByRole('searchbox').first().fill('Dishoom'); await page.waitForTimeout(700);
  await page.locator('.expense-open').first().click(); await page.waitForTimeout(1500); await big();
  await check('editor-itemised-dishoom');
  await tabOcclusion('editor-itemised-dishoom');
  await ctx.close();
}
writeLog('sweep2-compact.log', out.join('\n'));
await browser.close();
