// C01: provider x pasted-input matrix through the same functions the UI uses
// (components/payment-details.tsx save() -> normalisePaymentHandle -> payToSchema on the server -> paymentLinks).
import { normalisePaymentHandle, paymentLinks, payToSchema, PAYMENT_METHODS } from '../../../../../../lib/payment-links.ts';
const inputs = [
  'alice123', '@alice123', 'https://paypal.me/alice123', 'https://www.paypal.me/alice123/10', 'paypal.me/alice123',
  'https://monzo.me/alice123', 'https://monzo.me/alice123/42.10?d=x', 'https://revolut.me/alice123', 'https://revolut.me/@alice123',
  'https://wise.com/pay/me/alice123', 'https://www.paypal.com/paypalme/alice123', 'https://evil.example/alice123',
  'https://monzo.me.evil.example/alice123', 'monzo.me', 'https://pay.example/alice?x=1', 'alice.smith',
];
const rows: string[] = [];
for (const method of PAYMENT_METHODS) for (const input of inputs) {
  const handle = normalisePaymentHandle(method.key, input);
  const server = handle ? payToSchema.safeParse({ [method.key]: handle }).success : null;
  const href = handle ? paymentLinks({ [method.key]: handle } as never, 4210, 'GBP', 'Lisbon')[0]?.href : '';
  const host = (() => { try { return new URL(/^https?:/i.test(input) ? input : 'https://' + input).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  const looksLikeUrl = /^https?:\/\//i.test(input) || input.includes('/');
  const foreignUrl = looksLikeUrl && !input.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').startsWith(method.host);
  const verdict = handle === null ? 'rejected' : handle === '' ? 'empty' : foreignUrl ? (handle.toLowerCase() === host ? 'FOREIGN URL -> HOSTNAME AS HANDLE' : 'FOREIGN URL -> path dropped') : (handle.includes('.') ? 'ok (dotted bare handle accepted)' : 'ok');
  rows.push(`${method.key.padEnd(8)} ${JSON.stringify(input).padEnd(46)} -> ${JSON.stringify(handle).padEnd(14)} server=${String(server).padEnd(5)} ${verdict.padEnd(34)} ${href}`);
}
console.log(rows.join('\n'));
