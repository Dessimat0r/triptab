import { decodeJsonBody } from '@/lib/request-body';
import { z } from 'zod';
import { ensureProfile, failure, readBoundedBody, RequestError, sameOrigin } from '@/lib/store';
import { browserPushCookie, ownsSubscription, pushConfiguration, subscribe, subscriptionCount, unsubscribe } from '@/lib/notifications';

export const dynamic = 'force-dynamic';
const bodySchema = z.object({ mode: z.enum(['subscribe', 'unsubscribe', 'status']), endpoint: z.string().max(2048) }).strict();
const headers = { 'Cache-Control': 'private, no-store' };
const accountHeader = 'X-TripTab-Account';
function requireExpectedAccount(expected: string | null, actor: string) {
  if (expected !== actor) throw new RequestError('Your account changed. Reopen settings and try again.', 409);
}
function actorHeaders(actor: string) {
  return { ...headers, [accountHeader]: actor };
}

export async function GET(request: Request) {
  try {
    const profile = await ensureProfile(request);
    requireExpectedAccount(request.headers.get(accountHeader), profile.id);
    return Response.json({ ...pushConfiguration(), subscriptions: await subscriptionCount(profile.id) }, { headers: actorHeaders(profile.id) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const profile = await ensureProfile(request);
    const expected = request.headers.get(accountHeader);
    if (expected !== null) requireExpectedAccount(expected, profile.id);
    const bytes = await readBoundedBody(request, 8192);
    const json = decodeJsonBody(bytes, 'Invalid notification settings.');
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) throw new RequestError('Invalid notification settings.');
    if (parsed.data.mode === 'status') {
      const owned = await ownsSubscription(profile.id, parsed.data.endpoint);
      // The worker has no rendered account. It needs only the cookie actor's
      // ownership boolean; never bind a cookie or expose configuration here.
      if (expected === null) return Response.json({ ownsSubscription: owned }, { headers });
      // Existing subscriptions from before browser binding cookies remain
      // enabled only for their owner, and gain the same logout protection.
      return Response.json({ ...pushConfiguration(), ownsSubscription: owned }, { headers: { ...actorHeaders(profile.id), 'Set-Cookie': await browserPushCookie(request, owned ? parsed.data.endpoint : undefined) } });
    }
    requireExpectedAccount(expected, profile.id);
    if (parsed.data.mode === 'subscribe') await subscribe(profile.id, parsed.data.endpoint);
    else await unsubscribe(profile.id, parsed.data.endpoint);
    return Response.json({ ok: true, subscriptions: await subscriptionCount(profile.id) }, { headers: { ...actorHeaders(profile.id), 'Set-Cookie': await browserPushCookie(request, parsed.data.mode === 'subscribe' ? parsed.data.endpoint : undefined) } });
  } catch (error) {
    return failure(error);
  }
}
