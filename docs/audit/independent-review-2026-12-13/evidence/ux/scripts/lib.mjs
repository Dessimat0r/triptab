// Shared helpers for the UX area of the independent review (Chromium only; WebKit is unavailable).
// Synthetic local accounts only. Worker: http://127.0.0.1:8789 (isolated D1 state).
import { chromium } from '/home/user/triptab/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const BASE = process.env.TRIPTAB_URL || 'http://127.0.0.1:8789';
process.env.TRIPTAB_URL = BASE;
export const EVID = '/home/user/triptab/docs/audit/independent-review-2026-12-13/evidence/ux';
export const SHOTS = path.join(EVID, 'shots');
export const LOGS = path.join(EVID, 'logs');
export const SCRATCH = '/tmp/claude-0/s/551615784971/scratchpad/ux-area';
fs.mkdirSync(SCRATCH, { recursive: true });

export async function launch() {
  return chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
}

/** Create a context with an optional session cookie (from api.mjs register/login). */
export async function newContext(browser, { width = 390, height = 844, dsf = 1, mobile = true, cookie, colorScheme = 'light', locale = 'en-GB', reducedMotion = 'reduce' } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: dsf, isMobile: mobile, hasTouch: mobile,
    colorScheme, locale, reducedMotion, timezoneId: 'Europe/London',
  });
  if (cookie) {
    const pairs = cookie.split('; ').map(p => { const i = p.indexOf('='); return { name: p.slice(0, i), value: p.slice(i + 1) }; });
    await context.addCookies(pairs.map(p => ({ ...p, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' })));
  }
  return context;
}

export async function open(page, pathName = '/expenses', settle = 1800) {
  await page.goto(BASE + pathName, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(settle);
}

/** Action counter for journeys. kind: tap | fill | select | key | file */
export function counter(log = console.log) {
  const actions = [];
  return {
    actions,
    add(kind, what) { actions.push({ kind, what }); log(`  #${actions.length} ${kind}: ${what}`); },
    get count() { return actions.length; },
    summary() {
      const by = {};
      for (const a of actions) by[a.kind] = (by[a.kind] || 0) + 1;
      return { total: actions.length, by };
    },
  };
}

export function writeLog(name, text) {
  fs.writeFileSync(path.join(LOGS, name), text);
}

/** In-page probes (stringified functions evaluated in the page). */
export const probes = {
  // Horizontal overflow of the document and of any element that is scrollable horizontally or clipped.
  overflow: () => {
    const doc = document.documentElement;
    const out = { docScrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, overflowing: [] };
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (r.right > doc.clientWidth + 1 && cs.position !== 'fixed') {
        // ignore descendants of horizontally scrollable containers
        let p = el.parentElement, inScroller = false;
        while (p) { const pcs = getComputedStyle(p); if (/(auto|scroll)/.test(pcs.overflowX) && p.scrollWidth > p.clientWidth) { inScroller = true; break; } p = p.parentElement; }
        if (!inScroller) out.overflowing.push({ tag: el.tagName, cls: String(el.className).slice(0, 60), text: (el.innerText || '').slice(0, 40), right: Math.round(r.right) });
      }
    }
    out.overflowing = out.overflowing.slice(0, 15);
    return out;
  },
  // Text clipped inside its own box (ellipsis or overflow hidden) for visible text-bearing elements.
  clipped: () => {
    const res = [];
    for (const el of document.querySelectorAll('button, a, label, span, strong, b, small, h1, h2, h3, p, option, select, td, th, div')) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (!own && el.tagName !== 'SELECT') continue;
      const clipsX = (cs.overflowX === 'hidden' || cs.overflow === 'hidden' || cs.textOverflow === 'ellipsis') && el.scrollWidth > el.clientWidth + 1;
      const clipsY = (cs.overflowY === 'hidden' || cs.overflow === 'hidden') && el.scrollHeight > el.clientHeight + 2 && cs.webkitLineClamp === 'none';
      if (clipsX || clipsY) res.push({ tag: el.tagName, cls: String(el.className).slice(0, 50), text: (el.innerText || el.value || '').trim().slice(0, 60), sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight });
    }
    return res.slice(0, 40);
  },
  // Monetary text that wraps across lines: any element whose own text looks like a currency amount and has >1 client rect line.
  amountWraps: () => {
    const money = /^[-−+]?\s*(?:[£$€¥₩₫]|[A-Z]{2,3}\s?|[A-Z]{1,2}\$)?\s?[\d][\d.,   ]*\d(?:\s?(?:€|£|zł|kr|Kč|Ft|lei|₺|CHF|[A-Z]{3}|£GB|\$US|¥))?$/;
    const res = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const t = n.textContent.trim();
      if (!t || t.length > 30 || !/\d/.test(t) || !money.test(t)) continue;
      if (!/[£$€¥₩₫]|[A-Z]{3}|£GB|zł|kr/.test(t)) continue;
      const el = n.parentElement; if (!el) continue;
      const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const range = document.createRange(); range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter(r => r.width > 0.5);
      const lines = new Set(rects.map(r => Math.round(r.top))).size;
      if (lines > 1) res.push({ text: t, lines, tag: el.tagName, cls: String(el.className).slice(0, 40), parentCls: String(el.parentElement?.className || '').slice(0, 40) });
    }
    return res;
  },
  // Overlap between sibling labels inside nav bars, chip rows and button rows.
  navOverlap: (selector) => {
    const res = [];
    for (const container of document.querySelectorAll(selector)) {
      const kids = [...container.querySelectorAll('a, button, [role=tab], .chip, label')].filter(e => e.getClientRects().length);
      const boxes = kids.map(k => {
        const span = k.querySelector('span') || k; const r = span.getBoundingClientRect(); const kr = k.getBoundingClientRect();
        return { text: (k.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 30), l: r.left, r: r.right, t: r.top, b: r.bottom, kl: kr.left, kr: kr.right, clipped: span.scrollWidth > span.clientWidth + 1 };
      });
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l), oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        if (ox > 1 && oy > 1) res.push({ a: a.text, b: b.text, overlapX: Math.round(ox), overlapY: Math.round(oy) });
      }
      for (const b of boxes) {
        if (b.l < b.kl - 1 || b.r > b.kr + 1) res.push({ outsideOwnTarget: b.text, label: [Math.round(b.l), Math.round(b.r)], target: [Math.round(b.kl), Math.round(b.kr)] });
        if (b.l < -1 || b.r > document.documentElement.clientWidth + 1) res.push({ offscreen: b.text, l: Math.round(b.l), r: Math.round(b.r) });
      }
    }
    return res;
  },
  // Small touch targets: visible interactive elements under 24×24 CSS px (WCAG 2.5.8 minimum, ignoring the spacing exception).
  smallTargets: () => {
    const res = [];
    for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch], [role=checkbox], [tabindex]:not([tabindex="-1"])')) {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (el.closest('[aria-hidden=true], [inert]')) continue;
      // Inline text links inside sentences are exempt under 2.5.8.
      const inline = cs.display === 'inline' && el.tagName === 'A';
      if ((r.width < 24 || r.height < 24) && !inline) {
        // Hidden checkbox/radio inside a larger label count as the label's size.
        if ((el.type === 'checkbox' || el.type === 'radio') && el.closest('label')) {
          const lr = el.closest('label').getBoundingClientRect();
          if (lr.width >= 24 && lr.height >= 24) continue;
        }
        res.push({ tag: el.tagName, type: el.type || '', name: (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), cls: String(el.className).slice(0, 40) });
      }
    }
    return res;
  },
  // Is the currently focused element hidden under a fixed/sticky element?
  focusOccluded: () => {
    const el = document.activeElement; if (!el || el === document.body) return { focus: 'body' };
    const r = el.getBoundingClientRect();
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
    const top = document.elementFromPoint(cx, cy);
    const visible = r.bottom > 0 && r.top < innerHeight;
    return { focus: (el.getAttribute('aria-label') || el.innerText || el.name || el.tagName).trim().slice(0, 40), top: Math.round(r.top), bottom: Math.round(r.bottom), inViewport: visible, hitIsSelf: !!top && (top === el || el.contains(top)), hit: top ? (top.className || top.tagName).toString().slice(0, 40) : null };
  },
};

export async function probe(page, name, arg) {
  return page.evaluate(probes[name], arg);
}

/** Build an expense in the API format (equal split over all members unless members given). */
export function equalExpense({ id, title, amount, payer, members, date = '2026-11-02', time = '12:00', currency = 'GBP', fx, bankAmount, tax = 0, tip = 0, discount = 0, icon }) {
  return {
    id, title, date, time, timezone: 'Europe/London', currency, payer,
    items: [{ id: id + '-i', name: title, amount, members }],
    tax, tip, discount, ...(fx ? { fx } : {}), ...(bankAmount ? { bankAmount } : {}), ...(icon ? { icon } : {}),
  };
}

/** Set the account's interface language through the same API the Profile control uses. */
export async function setLanguage(cookie, language) {
  const ledger = await (await fetch(BASE + '/api/ledger', { headers: { cookie, 'X-TripTab-Financial-Format': '5' } })).json();
  const profile = await (await fetch(BASE + '/api/profile', { headers: { cookie } })).json().catch(() => ({}));
  const accountId = profile?.profile?.id || profile?.id || ledger.data.trips[0]?.ownerId;
  const res = await fetch(BASE + '/api/interface-language', { method: 'POST', headers: { cookie, origin: BASE, 'content-type': 'application/json' }, body: JSON.stringify({ language, accountId }) });
  return { status: res.status, body: await res.text(), accountId };
}
