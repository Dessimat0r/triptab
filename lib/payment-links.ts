import { z } from 'zod';

// Handles only: TripTab builds every payment URL itself, so a saved value can
// never redirect a payer to an arbitrary site.
//
// C01 / package 1.8: each provider has an explicit policy. A pasted link is
// accepted only when its host is that provider's own payment-link host (for
// example a Monzo field accepts monzo.me/<name>, never revolut.me/<name>), and
// a handle may never itself be a web address. Anything else is refused rather
// than guessed, on the client and again on the server.
export const PAYMENT_METHODS = [
  { key: 'paypal', label: 'PayPal', host: 'paypal.me/', hosts: ['paypal.me/', 'paypal.com/paypalme/'], pattern: /^[A-Za-z0-9]{1,20}$/, example: 'paypal.me/yourname' },
  { key: 'monzo', label: 'Monzo', host: 'monzo.me/', hosts: ['monzo.me/'], pattern: /^[A-Za-z0-9._-]{1,40}$/, example: 'monzo.me/yourname' },
  { key: 'revolut', label: 'Revolut', host: 'revolut.me/', hosts: ['revolut.me/'], pattern: /^[A-Za-z0-9._-]{3,40}$/, example: 'revolut.me/yourname' },
  { key: 'wise', label: 'Wise', host: 'wise.com/pay/me/', hosts: ['wise.com/pay/me/'], pattern: /^[A-Za-z0-9._-]{1,40}$/, example: 'wise.com/pay/me/yourname' },
] as const;
export type PaymentMethodKey = typeof PAYMENT_METHODS[number]['key'];
export const MAX_BANK_DETAILS = 200;

const handle = (method: typeof PAYMENT_METHODS[number]) => z.string().regex(method.pattern, `Enter a valid ${method.label} username`).optional();
export const payToSchema = z.object({
  paypal: handle(PAYMENT_METHODS[0]),
  monzo: handle(PAYMENT_METHODS[1]),
  revolut: handle(PAYMENT_METHODS[2]),
  wise: handle(PAYMENT_METHODS[3]),
  bank: z.string().trim().min(1).max(MAX_BANK_DETAILS).optional(),
}).strict();
export type PayTo = z.infer<typeof payToSchema>;

// A payment provider's own address must never be saved as a handle: "revolut.me"
// in the Monzo field would otherwise become monzo.me/revolut.me (C01).
const PROVIDER_ADDRESS = /(?:^|[._-])(?:paypal|monzo|revolut|wise|transferwise)\.(?:me|com|co)(?:$|[._-])/i;
// A handle whose last dot-separated part is a common top-level domain is a web
// address, not a username (for example "pay.example.com" or "evil.me").
const WEB_ADDRESS = /\.(?:me|com|net|org|io|co|uk|app|link|ly|page|to|info|biz|xyz)$/i;

/** Why a stored handle is not a valid destination for this provider, or null when it is. */
export function paymentHandleProblem(key: PaymentMethodKey, handle: string): string | null {
  const method = PAYMENT_METHODS.find(value => value.key === key);
  if (!method) return 'Choose a supported payment service.';
  if (!method.pattern.test(handle)) return `Enter a ${method.label} username, such as ${method.example}.`;
  if (WEB_ADDRESS.test(handle) || PROVIDER_ADDRESS.test(handle)) return `Enter only your ${method.label} username, such as ${method.example}. A link for another site or payment service can’t be used here.`;
  return null;
}
export const isPaymentHandle = (key: PaymentMethodKey, handle: string) => paymentHandleProblem(key, handle) === null;

/**
 * Accepts what people paste: a bare username, "@name" or a payment link on the
 * field's own provider. Returns the bare handle, "" for an empty field, or null
 * when it is not valid, including any link to another provider or website.
 */
export function normalisePaymentHandle(key: PaymentMethodKey, input: string): string | null {
  const method = PAYMENT_METHODS.find(value => value.key === key)!;
  let value = input.trim();
  if (!value) return '';
  if (/\s/.test(value)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  if (scheme && !/^https?:\/\//i.test(value)) return null;
  const link = !!scheme;
  value = value.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  const host = method.hosts.find(prefix => value.toLowerCase().startsWith(prefix));
  if (host) {
    // A link on the provider's own host: keep only its first path segment.
    value = value.slice(host.length).replace(/[?#].*$/, '').split('/')[0];
  } else {
    // Not this provider's link: any other link or path is refused, never reinterpreted.
    if (link || /[/?#\\]/.test(value)) return null;
    value = value.replace(/^@/, '');
  }
  if (!value) return null;
  return paymentHandleProblem(key, value) === null ? value : null;
}

// Bidirectional overrides, zero-width characters and other invisible controls
// can make bank text read differently from what is copied.
const HIDDEN_TEXT = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;

/** Server and client check for new or changed details. Stored legacy values stay readable. */
export function payToProblem(payTo: PayTo | undefined): string | null {
  if (!payTo) return null;
  for (const method of PAYMENT_METHODS) {
    const handle = payTo[method.key];
    if (handle === undefined) continue;
    const problem = paymentHandleProblem(method.key, handle);
    if (problem) return problem;
  }
  if (payTo.bank !== undefined && HIDDEN_TEXT.test(payTo.bank)) return 'Bank details can’t contain hidden or direction-changing characters. Type them again without copying formatting.';
  return null;
}

export function hasPaymentDetails(payTo?: PayTo): payTo is PayTo {
  return !!payTo && (PAYMENT_METHODS.some(method => !!payTo[method.key]) || !!payTo.bank);
}

export type PaymentLink = { key: PaymentMethodKey; label: string; href: string; withAmount: boolean };

/** Links that open the payee's own payment page; TripTab never moves money. */
export function paymentLinks(payTo: PayTo | undefined, amount: number, currency: string, reference: string): PaymentLink[] {
  if (!payTo) return [];
  const value = (amount / 100).toFixed(2);
  const links: PaymentLink[] = [];
  for (const method of PAYMENT_METHODS) {
    const name = payTo[method.key];
    if (!name || !isPaymentHandle(method.key, name)) continue;
    const path = encodeURIComponent(name);
    if (method.key === 'paypal') links.push({ key: method.key, label: method.label, withAmount: true, href: `https://paypal.me/${path}/${value}${currency}` });
    else if (method.key === 'monzo') links.push(currency === 'GBP'
      ? { key: method.key, label: method.label, withAmount: true, href: `https://monzo.me/${path}/${value}?d=${encodeURIComponent(reference.slice(0, 60))}` }
      : { key: method.key, label: method.label, withAmount: false, href: `https://monzo.me/${path}` });
    else if (method.key === 'revolut') links.push({ key: method.key, label: method.label, withAmount: false, href: `https://revolut.me/${path}` });
    else links.push({ key: method.key, label: method.label, withAmount: false, href: `https://wise.com/pay/me/${path}` });
  }
  return links;
}

export function paymentDetailsSummary(payTo?: PayTo): string {
  if (!hasPaymentDetails(payTo)) return 'No payment details';
  return [...PAYMENT_METHODS.filter(method => payTo[method.key]).map(method => `${method.label}: ${payTo[method.key]}`),
    ...(payTo.bank ? [`Bank: ${payTo.bank}`] : [])].join('\n');
}

/**
 * OPUS-06: who supplied a traveller's payment details and when. The server
 * stamps it on every change and ignores any value a client sends. It names the
 * traveller on this trip (never an account ID or email). Details saved before
 * this was recorded have no source and are labelled as such, never guessed.
 * - self: entered by the traveller's own linked account;
 * - confirmed: recorded before the traveller joined, then kept by them when joining;
 * - owner / member: entered by the trip owner or another member for this traveller.
 */
export const payToSourceSchema = z.object({
  // The supplier's traveller ID on this trip; absent only for an organiser with no traveller.
  by: z.string().min(1).max(100).optional(),
  name: z.string().min(1).max(80),
  at: z.string().datetime(),
  role: z.enum(['self', 'confirmed', 'owner', 'member']),
});
export type PayToSource = z.infer<typeof payToSourceSchema>;

type SourceMember = { id: string; name: string; payTo?: PayTo; payToSource?: PayToSource };

type Translate = (text: string, values?: Record<string, string>) => string;
const english: Translate = (text, values = {}) => text.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);

/** Plain-language provenance for a traveller's payment details, shown wherever they are. */
export function paymentSourceText(member: SourceMember, members: readonly { id: string; name: string }[],
  formatDate: (iso: string) => string = iso => iso.slice(0, 10), translate: Translate = english): string {
  if (!hasPaymentDetails(member.payTo)) return '';
  const source = member.payToSource;
  if (!source) return translate('Added before TripTab recorded who sets payment details');
  const values = { value0: (source.by && members.find(value => value.id === source.by)?.name) || source.name, value1: formatDate(source.at), value2: member.name };
  if (source.role === 'self') return translate('Added by {value0} on {value1}', values);
  if (source.role === 'confirmed') return translate('Confirmed by {value0} when joining on {value1}', values);
  if (source.role === 'owner') return translate('Added for {value2} by {value0} (organiser) on {value1}', values);
  return translate('Added for {value2} by {value0} on {value1}', values);
}

/** True when the details were entered or confirmed by the traveller's own account. */
export const paymentDetailsOwnChoice = (member: SourceMember) => !!member.payToSource && member.payToSource.by === member.id
  && (member.payToSource.role === 'self' || member.payToSource.role === 'confirmed');
