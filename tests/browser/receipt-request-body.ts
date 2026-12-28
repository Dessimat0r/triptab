import type { Page, Request } from '@playwright/test';

// WebKit's routing protocol can omit Blob POST data. Keep the actual immutable
// body passed to fetch in the page for a byte-for-byte assertion on that engine.
export async function observeReceiptBytes(page: Page) {
  await page.addInitScript(() => {
    const bodies = new Map<string, Blob>();
    Object.defineProperty(window, '__receiptBodies', { value: bodies });
    const send = window.fetch;
    window.fetch = function (input, init) {
      if (init?.method === 'PUT' && init.body instanceof Blob) {
        const attempt = new Headers(init.headers).get('X-TripTab-Receipt-Attempt');
        if (attempt) bodies.set(attempt, init.body);
      }
      return send.call(window, input, init);
    };
  });
}

export async function receiptRequestBytes(request: Request) {
  const direct = request.postDataBuffer();
  if (direct?.length) return direct;
  const encoded = await request.frame().evaluate(async key => {
    const body = (window as Window & { __receiptBodies?: Map<string, Blob> }).__receiptBodies?.get(key);
    if (!body?.size) throw Error('Missing receipt request body');
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(body);
    });
  }, request.headers()['x-triptab-receipt-attempt']);
  return Buffer.from(encoded, 'base64');
}
