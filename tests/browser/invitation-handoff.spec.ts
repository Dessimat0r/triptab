import { expect, test } from '@playwright/test';

const token = 'synthetic-invitation';
const profile = { id: 'guest', displayName: 'Guest', email: 'guest@example.invalid', authMethod: 'password' };
const invitation = {
  tripId: 'synthetic-holiday', tripName: 'Test holiday', memberName: 'Guest',
  history: { available: true, currency: 'GBP', expenseCount: 0, paymentCount: 0, costShare: 0, paidUpfront: 0, paymentsSent: 0, paymentsReceived: 0, netBalance: 0 },
  historySnapshot: 'synthetic-snapshot',
};

for (const [width, height] of [[390, 844], [320, 568], [844, 390]]) {
  for (const action of ['login', 'first_password']) {
    test(`TT-04: ${action} returns to the pending invitation at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      if (action === 'first_password') await page.emulateMedia({ reducedMotion: 'reduce' });
      let authenticated = false;
      let inviteWrites = 0;
      let tripName = invitation.tripName;
      await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === '/api/auth' && request.method() === 'POST') {
          expect(request.postDataJSON().action).toBe(action);
          authenticated = true;
          return route.fulfill({ json: { profile } });
        }
        if (url.pathname === '/api/invite') {
          if (request.method() !== 'GET') { inviteWrites++; return route.fulfill({ status: 400, json: {} }); }
          expect(url.searchParams.get('token')).toBe(token);
          return authenticated ? route.fulfill({ json: { ...invitation, tripName } })
            : route.fulfill({ status: 401, json: { error: 'Sign in to see this invitation.' } });
        }
        if (!authenticated && ['/api/profile', '/api/ledger'].includes(url.pathname)) return route.fulfill({ status: 401, json: {} });
        if (url.pathname === '/api/profile') return route.fulfill({ json: profile });
        if (url.pathname === '/api/ledger') return route.fulfill({ headers: { 'X-TripTab-Account': profile.id }, json: { data: { trips: [] }, revision: 1 } });
        return route.fulfill({ json: { items: [], events: [] } });
      });

      await page.goto('/?invite=' + token);
      await page.getByRole('button', { name: 'Sign in to view invitation' }).click();
      const auth = page.locator('.auth-panel');
      await expect(auth.getByRole('button', { name: 'Create an account' })).toHaveCount(0);
      if (action === 'first_password') {
        await auth.getByRole('button', { name: 'I have a setup code', exact: true }).click();
        await auth.getByLabel('Setup code').fill('x'.repeat(43));
      }
      await auth.getByLabel('Email').fill(profile.email);
      await auth.getByLabel(action === 'login' ? 'Password' : 'New password', { exact: true }).fill('test-password-123');
      await auth.getByRole('button', { name: action === 'login' ? 'Sign in' : 'Set password and sign in', exact: true }).click();

      const heading = page.getByRole('heading', { name: 'Join Test holiday' });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
      if (width <= 700) {
        await expect.poll(() => heading.evaluate(el => el.getBoundingClientRect().top -
          document.querySelector('.topbar')!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
      }
      expect(new URL(page.url()).searchParams.get('invite')).toBe(token);
      await expect(page.getByRole('button', { name: 'Confirm history & join holiday' })).toBeDisabled();
      const acknowledgment = page.getByRole('checkbox', { name: /reviewed this history/ });
      await acknowledgment.focus();
      tripName = 'Updated test holiday';
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.getByRole('heading', { name: 'Join Updated test holiday' })).toBeVisible();
      await expect(acknowledgment).toBeFocused();
      expect(inviteWrites).toBe(0);
    });
  }
}
