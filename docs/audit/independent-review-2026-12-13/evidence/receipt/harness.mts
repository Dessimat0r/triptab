// Independent receipt-workflow harness (second-pass audit, area "receipt").
//
// What is real: the production upload, processing, ledger, profile and
// ai-status routes (via the repository's own test helper
// tests/helpers/receipt-operation-worker.ts, imported read-only), Miniflare D1
// and R2 with every migration, the built UI served by our own local Worker on
// 127.0.0.1:8791, system Chromium (/opt/pw-browsers/chromium).
//
// What is SIMULATED: the OpenAI provider. The helper's workers-shim answers
// https://api.openai.com/ with whatever structured transcription we set via
// /__test/provider. No provider key exists in this container, so nothing here
// measures recognition quality. Every provider output in these scripts is a
// hand-written, labelled simulation of imperfect recognition.
import { createReceiptOperationWorker } from '../../../../../tests/helpers/receipt-operation-worker.ts';
import { chromium, type Browser, type BrowserContext, type Page } from '/home/user/triptab/node_modules/playwright/index.mjs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';

export const EVIDENCE = '/home/user/triptab/docs/audit/independent-review-2026-12-13/evidence/receipt';
export const SHOTS = path.join(EVIDENCE, 'shots');
mkdirSync(SHOTS, { recursive: true });
export const APP = process.env.TRIPTAB_URL || 'http://127.0.0.1:8791';
export const IMAGES = '/home/user/triptab/tests/fixtures/receipts/v1/images';
export type Fixture = Awaited<ReturnType<typeof createReceiptOperationWorker>>;
export type HttpCall = { t: number; method: string; path: string; status: number };

export function logger(name: string) {
  const file = path.join(EVIDENCE, 'logs', `${name}.log`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `# ${name} — ${new Date().toISOString()} — provider output is SIMULATED (no AI key)\n`);
  return (...values: unknown[]) => {
    const line = values.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ');
    appendFileSync(file, line + '\n');
    console.log(`[${name}]`, line);
  };
}

/** Counts deliberate user actions: one per tap/click or field fill. File choice is counted separately. */
export class Counter {
  taps = 0; fills = 0; files = 0; steps: string[] = [];
  tap(label: string) { this.taps++; this.steps.push(`tap:${label}`); }
  fill(label: string) { this.fills++; this.steps.push(`fill:${label}`); }
  file(label: string) { this.files++; this.steps.push(`file:${label}`); }
  get total() { return this.taps + this.fills; }
  summary() { return { actions: this.total, taps: this.taps, fills: this.fills, filePicks: this.files, steps: this.steps }; }
}

export type Harness = {
  f: Fixture; alice: Page; bob: Page; origin: string; calls: HttpCall[];
  setProvider: (output: unknown, extra?: Record<string, unknown>) => Promise<unknown>;
  provider: () => Promise<{ calls: number }>;
  trip: () => Promise<any>;
  mutateTrip: (change: (trip: any) => void) => Promise<void>;
  shot: (page: Page, name: string, options?: { fullPage?: boolean }) => Promise<string>;
};

export async function withHarness(run: (h: Harness) => Promise<void>, options: { members?: { id: string; name: string }[]; keepSeedDraft?: boolean } = {}) {
  const f = await createReceiptOperationWorker();
  const calls: HttpCall[] = [];
  const started = Date.now();
  const inflight = new Set<Promise<unknown>>();
  let closing = false;
  const proxy = http.createServer((req, res) => {
    if (closing) { res.statusCode = 503; res.end('closing'); return; }
    const work = (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const url = req.url!, headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value && !['host', 'content-length', 'connection', 'accept-encoding'].includes(key)) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const api = url.startsWith('/api/');
      if (api && headers.has('origin')) headers.set('origin', f.origin);
      const init = { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) };
      const response = api ? await f.worker.dispatchFetch(f.origin + url, init as never) : await fetch(APP + url, init as RequestInit);
      if (api) calls.push({ t: Date.now() - started, method: req.method!, path: url.split('?')[0], status: response.status });
      // Auxiliary routes not bundled in the helper worker answer an empty JSON shape.
      if (api && response.status === 404 && (await response.clone().text()) === 'Not found') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ events: [], notifications: [], items: [], trips: [], people: [], invitations: [], nextCursor: null }));
        return;
      }
      res.statusCode = response.status;
      for (const [key, value] of response.headers) if (!['content-length', 'transfer-encoding', 'content-encoding', 'connection'].includes(key)) res.setHeader(key, value);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!res.destroyed) res.end(bytes);
    })();
    inflight.add(work);
    void work.catch(error => { console.error('proxy failure', String(error)); if (!res.destroyed) { res.statusCode = 500; res.end('proxy failed'); } })
      .finally(() => inflight.delete(work));
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  let browser: Browser | undefined;
  const contexts: BrowserContext[] = [];
  try {
    const bob = await f.createAccount({ id: 'browser-bob', name: 'Bob', email: 'browser-bob@example.test', session: true });
    await f.database.prepare('INSERT INTO memberships(trip_id,user_id,member_id) VALUES(?,?,?)').bind(f.tripId, 'browser-bob', 'bob').run();
    const snapshot = await f.readLedger();
    const t = snapshot.data.trips.find((value: any) => value.id === f.tripId)!;
    if (!options.keepSeedDraft) t.drafts = [];
    if (options.members) t.members = [...t.members, ...options.members.filter(m => !t.members.some((x: any) => x.id === m.id))];
    await f.saveLedger(snapshot.data, snapshot.revision);
    browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
    for (const token of [f.sessionToken, bob.sessionToken]) {
      const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
        hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'en-GB', timezoneId: 'Europe/London' });
      await context.addCookies([{ name: 'tt_session', value: token!, url: origin }]);
      contexts.push(context);
    }
    const alice = await contexts[0].newPage(), bobPage = await contexts[1].newPage();
    alice.setDefaultTimeout(15000); bobPage.setDefaultTimeout(15000);
    const h: Harness = {
      f, alice, bob: bobPage, origin, calls,
      setProvider: (output, extra = {}) => f.control('/__test/provider', { output, ...extra } as never),
      provider: () => f.control('/__test/provider') as never,
      trip: async () => JSON.parse((await f.tripRow()).data),
      mutateTrip: async change => {
        const s = await f.readLedger();
        change(s.data.trips.find((value: any) => value.id === f.tripId));
        await f.saveLedger(s.data, s.revision);
      },
      shot: async (page, name, opts = {}) => {
        const file = path.join(SHOTS, `${name}.png`);
        await page.waitForTimeout(250);
        await page.screenshot({ path: file, fullPage: opts.fullPage ?? false });
        return file;
      },
    };
    await run(h);
  } finally {
    await f.control('/__test/provider', { release: true } as never).catch(() => {});
    await f.control('/__test/hooks', { proceed: true, releaseSpend: true } as never).catch(() => {});
    closing = true;
    for (const context of contexts) await context.close().catch(() => {});
    await browser?.close().catch(() => {});
    while (inflight.size) await Promise.allSettled([...inflight]);
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await f.dispose();
  }
}

/** A simulated provider transcription (strict schema of lib/receipt-ai.ts). */
export function transcription(input: {
  title?: string | null; currency?: string | null; items: [string | null, number | null, ('high' | 'medium' | 'low')?, number?][];
  printedTotal: number | null; printedSubtotal?: number | null; tax?: number | null; tip?: number | null; discount?: number | null;
  warnings?: { code: string; lineIndex: number | null; observedText: string | null }[];
  sourceLines?: { lineIndex: number | null; observedText: string | null; confidence: string | null; kind: string; amount: number | null; mappedTo: string | null }[];
  adjustments?: unknown[]; changes?: unknown; ids?: (string | null)[]; summary?: string;
}) {
  return {
    title: input.title === undefined ? 'Simulated merchant' : input.title, currency: input.currency === undefined ? 'GBP' : input.currency,
    date: '2026-11-07', time: '12:00',
    items: input.items.map(([name, amount, confidence = 'high', lineIndex], index) => ({ id: input.ids?.[index] ?? null, name, amount,
      scanSource: { lineIndex: lineIndex ?? index, observedText: name ? `${name} ${amount === null ? '?.??' : (amount / 100).toFixed(2)}` : null, confidence } })),
    tax: input.tax === undefined ? 0 : input.tax, tip: input.tip === undefined ? 0 : input.tip, discount: input.discount === undefined ? 0 : input.discount,
    printedTotal: input.printedTotal, ...(input.printedSubtotal !== undefined ? { printedSubtotal: input.printedSubtotal } : {}),
    warnings: input.warnings ?? [], sourceLines: input.sourceLines ?? [], adjustments: input.adjustments ?? [],
    ...(input.changes !== undefined ? { changes: input.changes } : {}),
    summary: input.summary ?? 'SIMULATED provider output for an independent audit.',
  };
}

export const saveButton = (page: Page) => page.locator('.editor-footer').getByRole('button', { name: /^(Confirm & save expense|Save expense|Saving…)$/ });

/** From Expenses: Scan receipt -> (editor) Scan receipt -> file. Returns when the editor shows items or an error. */
export async function scanFromExpenses(h: Harness, image: string, counter: Counter, options: { name?: string } = {}) {
  const page = h.alice;
  await page.goto('/expenses', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Scan receipt', exact: true }).first().click(); counter.tap('Expenses: Scan receipt');
  if (options.name) { await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill(options.name); counter.fill('Expense name'); }
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.editor .receipt-capture-action').filter({ hasText: 'Scan receipt' }).click(); counter.tap('Editor: Scan receipt (camera)');
  await (await chooser).setFiles(path.join(IMAGES, image)); counter.file(image);
}

/** Viewport geometry of the review surfaces, to establish what a phone user could see without scrolling. */
export async function geometry(page: Page) {
  // String body: tsx would inject a __name helper into a compiled callback.
  return page.evaluate(`(() => {
    const editor = document.querySelector('.editor');
    const box = selector => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
    const primary = document.querySelector('.editor-footer button.primary');
    return { viewport: innerHeight, scrollTop: editor ? editor.scrollTop : null, scrollHeight: editor ? editor.scrollHeight : null,
      nodes: editor ? editor.querySelectorAll('*').length : 0,
      reviewTop: box('.receipt-scan-review'), confirmList: box('.receipt-review-summary'), difference: box('#expense-receipt-difference'),
      footer: box('.editor-footer'), saveLabel: primary ? primary.innerText : null };
  })()`) as Promise<any>;
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
