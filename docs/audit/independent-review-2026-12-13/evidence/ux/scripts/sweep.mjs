// Part B layout sweep on REAL seeded data (no mocks). Chromium only.
// For each viewport x section: horizontal overflow, nav label overlap, wrapped money amounts, small targets,
// clipped text, how far down the selected section starts, fixed-chrome share of the viewport, end-of-page reachability.
// Usage: node sweep.mjs [variant=base|dark|font200|es|fr|de] [tripKey=big]
import { launch, newContext, open, probe, SCRATCH, BASE, writeLog, setLanguage } from './lib.mjs';
import fs from 'node:fs';
const variant = process.argv[2] || 'base';
const tripKey = process.argv[3] || 'big';
const seed = JSON.parse(fs.readFileSync(`${SCRATCH}/big-owner.json`, 'utf8'));
const accountId = (await (await fetch(BASE + '/api/ledger', { headers: { cookie: seed.cookie, 'X-TripTab-Financial-Format': '5' } })).json()).data.trips[0].ownerId;
const VIEWPORTS = [[320, 568], [360, 740], [390, 844], [430, 932], [844, 390], [768, 1024], [1280, 800], [1440, 900]];
const SECTIONS = [['expenses', '/expenses'], ['balances', '/balances'], ['receipts', '/receipts'], ['settings', '/travellers'], ['history', '/history']];
const only = process.env.ONLY_VP ? process.env.ONLY_VP.split(',') : null;
if (['es', 'fr', 'de'].includes(variant)) console.log('set language', variant, (await setLanguage(seed.cookie, variant)).status);
const browser = await launch();
const results = [];
for (const [w, h] of VIEWPORTS) {
  if (only && !only.includes(`${w}x${h}`)) continue;
  const touch = w < 1000; // 844x390 landscape is a touch phone
  const ctx = await newContext(browser, { width: w, height: h, dsf: 1, cookie: seed.cookie, mobile: touch, colorScheme: variant === 'dark' ? 'dark' : 'light' });
  const lang = ['es', 'fr', 'de'].includes(variant) ? variant : 'en';
  await ctx.addInitScript(([k, v, lang, font]) => {
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }
    localStorage.setItem('triptab.ui-language', lang);
    if (font) document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = font; });
  }, [`triptab:selected:${accountId}`, seed.trips[tripKey], lang, variant === 'font200' ? '200%' : '']);
  const page = await ctx.newPage();
  for (const [id, path] of SECTIONS) {
    await open(page, path, 2600);
    if (variant === 'font200') await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }), await page.waitForTimeout(400);
    const geometry = await page.evaluate((id) => {
      const section = document.querySelector(`#panel-${id}`) || document.querySelector('section[id^=panel-]');
      const sr = section?.getBoundingClientRect();
      const heading = section?.querySelector('h2, h3');
      const hr = heading?.getBoundingClientRect();
      const fixed = [...document.querySelectorAll('body *')].filter(e => { const p = getComputedStyle(e).position; return (p === 'fixed' || p === 'sticky') && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > innerWidth * 0.5; })
        .map(e => ({ cls: String(e.className).slice(0, 30), top: Math.round(e.getBoundingClientRect().top), h: Math.round(e.getBoundingClientRect().height) }));
      const nav = document.querySelector('nav.tabs'); const nr = nav?.getBoundingClientRect();
      const ncs = nav && getComputedStyle(nav);
      return { scrollHeight: document.documentElement.scrollHeight, sectionTop: sr ? Math.round(sr.top + scrollY) : null, headingTop: hr ? Math.round(hr.top + scrollY) : null, headingText: heading?.innerText?.slice(0, 40),
        nav: nr ? { pos: ncs.position, top: Math.round(nr.top), h: Math.round(nr.height), w: Math.round(nr.width) } : null, fixed };
    }, id);
    const overflow = await probe(page, 'overflow');
    const navOverlap = await probe(page, 'navOverlap', 'nav.tabs');
    const wraps = await probe(page, 'amountWraps');
    const small = await probe(page, 'smallTargets');
    const clipped = (await probe(page, 'clipped')).filter(c => c.tag !== 'SELECT' || c.sw > c.cw + 8);
    // Can the last element of main be scrolled clear of fixed chrome?
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(250);
    const endReach = await page.evaluate(() => {
      const items = [...document.querySelectorAll('main button, main a[href], main footer span')].filter(e => e.getClientRects().length);
      const last = items[items.length - 1]; if (!last) return null;
      const r = last.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 1));
      return { last: (last.innerText || last.getAttribute('aria-label') || '').trim().slice(0, 30), bottom: Math.round(r.bottom), vh: innerHeight, visible: !!hit && (hit === last || last.contains(hit)) };
    });
    const shot = `${SCRATCH}/sweep-${variant}-${tripKey}-${id}-${w}x${h}.png`;
    await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(150);
    await page.screenshot({ path: shot });
    const r = { variant, viewport: `${w}x${h}`, section: id, ...geometry, sectionStartsBelowFold: geometry.headingTop !== null && geometry.headingTop > h,
      overflowPx: overflow.docScrollWidth - overflow.clientWidth, overflowEls: overflow.overflowing.slice(0, 5), navOverlap, amountWraps: wraps, smallTargets: small.slice(0, 12), smallTargetCount: small.length, clipped: clipped.slice(0, 12), endReach };
    results.push(r);
    console.log(`${variant} ${w}x${h} ${id}: H=${geometry.scrollHeight} heading@${geometry.headingTop} overflow=${r.overflowPx} navOverlap=${navOverlap.length} wraps=${wraps.length} small=${small.length} clipped=${clipped.length} endVisible=${endReach?.visible}`);
  }
  await ctx.close();
}
fs.writeFileSync(`${SCRATCH}/sweep-${variant}-${tripKey}.json`, JSON.stringify(results, null, 2));
writeLog(`sweep-${variant}-${tripKey}${only ? '-' + only.join('_') : ''}.json`, JSON.stringify(results, null, 2));
await browser.close();
if (['es', 'fr', 'de'].includes(variant)) console.log('restore language', (await setLanguage(seed.cookie, 'en')).status);
