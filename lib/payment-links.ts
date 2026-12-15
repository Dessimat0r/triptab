import { z } from 'zod';

/**
 * An account ID as the rest of the app accepts it (provider identities and
 * memberships allow up to 512 characters). Shared so a stored reference to an
 * account can never be narrower than the accounts that exist (re-review).
 */
export const accountIdSchema = z.string().min(1).max(512);

// Handles only: TripTab builds every payment URL itself, so a saved value can
// never redirect a payer to an arbitrary site.
//
// C01 / package 1.8 (review finding 4): each provider has an explicit grammar.
// A pasted link is parsed from its raw text, before any URL normalisation, and
// accepted only when its host is that provider's own payment-link host and its
// path has exactly that provider's documented shape: the recipient segment,
// optionally followed (where the provider supports it) by an amount segment.
// Query strings and fragments never name the recipient, so they are discarded.
// Anything else (another host or provider, credentials, a port, an encoded
// character, a dot segment, an empty segment or an extra path) is refused
// rather than guessed, on the client and again on the server.
export const PAYMENT_METHODS = [
  { key: 'paypal', label: 'PayPal', host: 'paypal.me/', pattern: /^[A-Za-z0-9]{1,20}$/, example: 'paypal.me/yourname',
    links: [{ host: 'paypal.me', prefix: [] }, { host: 'paypal.com', prefix: ['paypalme'] }], amountSegment: true },
  { key: 'monzo', label: 'Monzo', host: 'monzo.me/', pattern: /^[A-Za-z0-9._-]{1,40}$/, example: 'monzo.me/yourname',
    links: [{ host: 'monzo.me', prefix: [] }], amountSegment: true },
  { key: 'revolut', label: 'Revolut', host: 'revolut.me/', pattern: /^[A-Za-z0-9._-]{3,40}$/, example: 'revolut.me/yourname',
    links: [{ host: 'revolut.me', prefix: [] }], amountSegment: false },
  { key: 'wise', label: 'Wise', host: 'wise.com/pay/me/', pattern: /^[A-Za-z0-9._-]{1,40}$/, example: 'wise.com/pay/me/yourname',
    links: [{ host: 'wise.com', prefix: ['pay', 'me'] }], amountSegment: false },
] as const satisfies readonly { key: string; label: string; host: string; pattern: RegExp; example: string;
  links: readonly { host: string; prefix: readonly string[] }[]; amountSegment: boolean }[];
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
// in the Monzo field would otherwise become monzo.me/revolut.me (C01). Other
// names that merely look like domains are legitimate usernames and stay
// allowed: the link TripTab builds always stays on the provider's own host.
const PROVIDER_ADDRESS = /(?:^|[._-])(?:paypal|monzo|revolut|wise|transferwise)\.(?:me|com|co)(?:$|[._-])/i;
// "." and ".." are URL dot segments: monzo.me/.. would open monzo.me itself.
const DOT_SEGMENT = /^\.+$/;

/** Why a stored handle is not a valid destination for this provider, or null when it is. */
export function paymentHandleProblem(key: PaymentMethodKey, handle: string): string | null {
  const method = PAYMENT_METHODS.find(value => value.key === key);
  if (!method) return 'Choose a supported payment service.';
  if (!method.pattern.test(handle) || DOT_SEGMENT.test(handle)) return `Enter a ${method.label} username, such as ${method.example}.`;
  if (PROVIDER_ADDRESS.test(handle)) return `Enter only your ${method.label} username, such as ${method.example}. A link for another site or payment service can’t be used here.`;
  return null;
}
export const isPaymentHandle = (key: PaymentMethodKey, handle: string) => paymentHandleProblem(key, handle) === null;

// An amount suffix, as in paypal.me/name/12.50EUR or monzo.me/name/12.50. It is
// discarded: TripTab adds the amount owed itself, and it never names the recipient.
const AMOUNT_SEGMENT = /^\d{1,7}(?:[.,]\d{1,2})?(?:[A-Za-z]{3})?$/;
// scheme? authority path query? fragment?, split on the raw text with no decoding.
const RAW_LINK = /^(?:(https?):\/\/)?([^/?#]*)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

/** The recipient a pasted link names for this provider, or null when it is not one of its documented link shapes. */
function linkRecipient(method: typeof PAYMENT_METHODS[number], value: string): string | null {
  const parts = RAW_LINK.exec(value);
  if (!parts || !parts[3]) return null;
  const authority = parts[2].toLowerCase();
  // Exactly the provider's host: no credentials, port, trailing dot or other host.
  const link = method.links.find(candidate => authority === candidate.host || authority === `www.${candidate.host}`);
  if (!link) return null;
  const segments = parts[3].slice(1).split('/');
  if (segments.length > 1 && segments.at(-1) === '') segments.pop();
  if (segments.some(segment => segment === '' || DOT_SEGMENT.test(segment))) return null;
  for (const expected of link.prefix) if (segments.shift()?.toLowerCase() !== expected) return null;
  const recipient = segments.shift();
  if (!recipient) return null;
  if (segments.length && !(method.amountSegment && segments.length === 1 && AMOUNT_SEGMENT.test(segments[0]))) return null;
  return recipient;
}

/**
 * Accepts what people paste: a bare username, "@name" or one of the field's own
 * provider's documented payment links. Returns the bare handle, "" for an empty
 * field, or null when it is not valid, including any link to another provider
 * or website and any link whose recipient is ambiguous.
 */
export function normalisePaymentHandle(key: PaymentMethodKey, input: string): string | null {
  const method = PAYMENT_METHODS.find(value => value.key === key)!;
  const value = input.trim();
  if (!value) return '';
  // Printable ASCII only, with no percent-encoding or backslash: nothing may
  // decode or normalise into a different recipient after this check.
  if (/[^\x21-\x7e]|[%\\]/.test(value)) return null;
  const bare = /^@?([^@/?#:]+)$/.exec(value);
  const recipient = bare ? bare[1] : linkRecipient(method, value);
  if (!recipient) return null;
  return paymentHandleProblem(key, recipient) === null ? recipient : null;
}

/**
 * The one definition of characters that can make bank text read differently
 * from what is copied (package 1.8 re-review): every control character except
 * a new line, every format character (bidirectional overrides, zero-width
 * joiners, interlinear annotations), every Unicode default-ignorable code point
 * (combining grapheme joiner U+034F, variation selectors such as U+FE0F, Hangul
 * fillers, tag characters) and the line and paragraph separators. Validation
 * and the visible review rendering both use it.
 */
const HIDDEN_TEXT_SOURCE = String.raw`(?!\n)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]`;
const HIDDEN_TEXT = new RegExp(HIDDEN_TEXT_SOURCE, 'u');

/**
 * Review finding 6: the same characters made visible as code points ([U+202E])
 * instead of acting, for review. The stored text is never rewritten.
 */
export function visibleHiddenText(text: string): string {
  return text.replace(new RegExp(HIDDEN_TEXT_SOURCE, 'gu'),
    character => `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`);
}

/**
 * Why bank text cannot be used as shown, or null. Package 1.8 review finding 6:
 * text saved before this check stays stored as it was (never rewritten), but it
 * is not offered for copying or confirmation until someone allowed replaces it.
 */
export function bankDetailsProblem(bank: string | undefined): string | null {
  return bank !== undefined && HIDDEN_TEXT.test(bank)
    ? 'Bank details can’t contain hidden or direction-changing characters. Type them again without copying formatting.' : null;
}

/** Server and client check for new or changed details. Stored legacy values stay readable. */
export function payToProblem(payTo: PayTo | undefined): string | null {
  if (!payTo) return null;
  for (const method of PAYMENT_METHODS) {
    const handle = payTo[method.key];
    if (handle === undefined) continue;
    const problem = paymentHandleProblem(method.key, handle);
    if (problem) return problem;
  }
  return bankDetailsProblem(payTo.bank);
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
    // The built link must name exactly the stored recipient after the URL
    // parser's own normalisation, or it is not offered (review finding 4).
    const builtRecipient = (href: string) => { const url = new URL(href); return url.pathname.split('/')[1 + method.links[0].prefix.length]; };
    if (builtRecipient(`https://${method.links[0].host}/${method.links[0].prefix.map(part => `${part}/`).join('')}${path}`) !== path) continue;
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
 * OPUS-06: who supplied a traveller's payment details and when. Historical
 * attribution only: the server stamps it when the details change and ignores
 * any value a client sends. `name` is the supplier's traveller name at that
 * moment and is shown as recorded, so a later rename, removal or membership
 * change never rewrites it (review finding 5). It names the traveller on this
 * trip (never an account ID or email). Details saved before this was recorded
 * have no source and are labelled as such, never guessed.
 * - self: entered by the traveller's own linked account;
 * - owner / member: entered by the trip owner or another member for this traveller;
 * - confirmed: written only by an earlier draft of this package; read for compatibility.
 */
export const payToSourceSchema = z.object({
  // The supplier's traveller ID on this trip; absent only for an organiser with no traveller.
  by: z.string().min(1).max(100).optional(),
  name: z.string().min(1).max(80),
  at: z.string().datetime(),
  role: z.enum(['self', 'confirmed', 'owner', 'member']),
});
export type PayToSource = z.infer<typeof payToSourceSchema>;

/**
 * Package 1.8 review finding 2: the account that supplied or confirmed exactly
 * these details. Endorsement belongs to that account, not to the traveller ID:
 * it is current only while that same account is linked to the traveller, and
 * the server removes it whenever the details change or a different account is
 * connected. `name` is the traveller name when it was given, kept as recorded.
 */
export const payToEndorsementSchema = z.object({
  account: accountIdSchema,
  name: z.string().min(1).max(80),
  at: z.string().datetime(),
});
export type PayToEndorsement = z.infer<typeof payToEndorsementSchema>;

type SourceMember = { id: string; name: string; userId?: string; payTo?: PayTo; payToSource?: PayToSource; payToEndorsement?: PayToEndorsement };

/** True while the account linked to this traveller is the one that supplied or confirmed these details. */
export const paymentDetailsEndorsed = (member: SourceMember) => hasPaymentDetails(member.payTo) && !!member.userId
  && member.payToEndorsement?.account === member.userId;
/** True when the traveller's own account supplied or confirmed these details and has since left: they stay frozen. */
export const paymentDetailsLeftByTraveller = (member: SourceMember) => hasPaymentDetails(member.payTo) && !member.userId && !!member.payToEndorsement;

type Translate = (text: string, values?: Record<string, string>) => string;
const english: Translate = (text, values = {}) => text.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);

/**
 * Plain-language provenance for a traveller's payment details, shown wherever
 * they are: who supplied them (as recorded) and, separately, whether the
 * traveller's current account has confirmed them.
 */
export function paymentSourceText(member: SourceMember, formatDate: (iso: string) => string = iso => iso.slice(0, 10), translate: Translate = english): string {
  if (!hasPaymentDetails(member.payTo)) return '';
  const source = member.payToSource;
  const parts: string[] = [];
  if (!source) parts.push(translate('Added before TripTab recorded who sets payment details'));
  else {
    const values = { value0: source.name, value1: formatDate(source.at), value2: member.name };
    if (source.role === 'self') parts.push(translate('Added by {value0} on {value1}', values));
    else if (source.role === 'confirmed') parts.push(translate('Confirmed by {value0} when joining on {value1}', values));
    else if (source.role === 'owner') parts.push(translate('Added for {value2} by {value0} (organiser) on {value1}', values));
    else parts.push(translate('Added for {value2} by {value0} on {value1}', values));
  }
  const endorsement = member.payToEndorsement;
  const current = paymentDetailsEndorsed(member) || paymentDetailsLeftByTraveller(member);
  if (current && endorsement && !(source?.role === 'self' && source.at === endorsement.at)) {
    parts.push(translate('Confirmed by {value0} on {value1}', { value0: endorsement.name, value1: formatDate(endorsement.at) }));
  } else if (member.userId && !current) {
    parts.push(translate('Not yet confirmed by {value0}', { value0: member.name }));
  }
  return parts.join(' · ');
}
