import { decodeJsonBody, jsonObject, RequestError } from '@/lib/request-body';
import { sitePolicy } from '@/lib/site-access';
import { PAYMENT_LOGOUT_ACCOUNT_HEADER } from '@/lib/payment-logout-account';
import { env } from 'cloudflare:workers';
import { AuthError, authFailure, performAuthAction, readAuthState, resolveIdentity, signedOutAuthResult } from '@/lib/auth';
import { configuredMailer } from '@/lib/email';
import { db, readBoundedBody } from '@/lib/store';
import { browserPushCookie, revokeBrowserPush } from '@/lib/notifications';

export const dynamic = 'force-dynamic';
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  try { return Response.json(await readAuthState(request, db(), sitePolicy), { headers: PRIVATE_HEADERS }); }
  catch (error) { return authFailure(error); }
}
export async function POST(request: Request) {
  let logoutRequest = false;
  let logoutAdmitted = false;
  try {
    if (request.headers.get('origin') !== new URL(request.url).origin) throw new AuthError('This account request must come from TripTab.', 403);
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new AuthError('Send valid account details.', 415);
    const details = jsonObject(decodeJsonBody(await readBoundedBody(request, 4_096), 'Send valid account details.'), 'Send valid account details.');
    logoutRequest = details.action === 'logout';
    let previousActor: string | undefined;
    // Each of these can replace the browser's signed-in account.
    const signsIn = ['login', 'register', 'reset_password'].includes(String(details.action));
    if (logoutRequest || signsIn) {
      try { previousActor = (await resolveIdentity(request, sitePolicy, db())).id; }
      catch (error) {
        if (!(error instanceof Error) || error.message !== 'UNAUTHORIZED') throw error;
      }
    }
    if (logoutRequest) {
      // The only current browser caller supplies its rendered account. Older
      // authenticated clients must reload rather than sign out a new actor in
      // another tab. Unresolved/expired tokens remain eligible for idempotent
      // sign-out, but cannot acknowledge an account's local cleanup.
      if (previousActor && previousActor !== request.headers.get(PAYMENT_LOGOUT_ACCOUNT_HEADER)) {
        throw new AuthError('Your account changed. Reopen settings and try again.', 409);
      }
      logoutAdmitted = true;
    }
    if (logoutRequest && previousActor) {
      try { await revokeBrowserPush(request, previousActor); }
      catch { console.warn('TripTab could not revoke this browser’s notifications during logout.'); }
    }
    const result = await performAuthAction(request, details, db(), { ...sitePolicy, mailer: configuredMailer(env as unknown as Record<string, string | undefined>, request) });
    const nextActor = result.state.authenticated ? result.state.profile?.id : undefined;
    const switched = signsIn && previousActor && nextActor && previousActor !== nextActor;
    // Revoke only the old actor's hash-bound browser after the new credentials
    // succeed. Failed attempts and same-account logins preserve notifications.
    if (switched) await revokeBrowserPush(request, previousActor!);
    const headers = new Headers(PRIVATE_HEADERS);
    if (result.cookie) headers.append('Set-Cookie', result.cookie);
    // Acknowledge only the caller's expected actor, never disclose a different identity.
    if (logoutRequest && previousActor && previousActor === request.headers.get(PAYMENT_LOGOUT_ACCOUNT_HEADER)) {
      headers.set(PAYMENT_LOGOUT_ACCOUNT_HEADER, previousActor);
    }
    for (const value of result.additionalCookies || []) headers.append('Set-Cookie', value);
    if (details.action === 'logout' || switched) headers.append('Set-Cookie', await browserPushCookie(request));
    return Response.json(result.notice ? { ...result.state, notice: result.notice } : result.state, { headers });
  } catch (error) {
    const response = authFailure(error instanceof RequestError ? new AuthError(error.message, error.status) : error);
    if (logoutAdmitted) {
      // Preserve a failed revocation's error response while removing browser
      // credentials and disabling provider fallback on this device.
      const result = signedOutAuthResult(request);
      response.headers.append('Set-Cookie', result.cookie);
      for (const value of result.additionalCookies) response.headers.append('Set-Cookie', value);
      response.headers.append('Set-Cookie', await browserPushCookie(request));
    }
    return response;
  }
}
