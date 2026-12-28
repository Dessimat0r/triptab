import { expect, test } from '@playwright/test';

const token = 'synthetic-invitation';
const profile = { id: 'guest', displayName: 'Guest', email: 'guest@example.invalid', authMethod: 'password' };
const invitation = {
  tripId: 'synthetic-holiday', tripName: 'Test holiday', memberName: 'Guest',
  history: { available: true, currency: 'GBP', expenseCount: 0, paymentCount: 0, costShare: 0, paidUpfront: 0, paymentsSent: 0, paymentsReceived: 0, netBalance: 0 },
  historySnapshot: 'synthetic-snapshot',
};

for (const [width, height] of [[390, 844], [320, 568], [844, 390]]) {
  for (const motion of ['standard', 'reduced']) {
    test(`TT-04: ${motion} motion sign-in returns to the pending invitation at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      if (motion === 'reduced') await page.emulateMedia({ reducedMotion: 'reduce' });
      let authenticated = false;
      let inviteWrites = 0, authCalls = 0;
      let tripName = invitation.tripName;
      await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === '/api/auth' && request.method() === 'POST') {
          authCalls++;expect(request.postDataJSON().action).toBe('chatgpt_login');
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
      await page.getByRole('button', { name: 'Sign in to join' }).click();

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
      expect(inviteWrites).toBe(0);expect(authCalls).toBe(1);
    });
  }
}

test('private invitation sign-in refuses an unapproved ChatGPT identity without registration or joining',async({page})=>{
  let authCalls=0,inviteWrites=0;
  await page.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.pathname==='/api/auth'&&request.method()==='POST'){
      expect(request.postDataJSON().action).toBe('chatgpt_login');authCalls++;
      return route.fulfill({json:{chatgptAvailable:true}});
    }
    if(url.pathname==='/api/invite'){
      if(request.method()!=='GET')inviteWrites++;
      return route.fulfill({status:401,json:{error:'Sign in to see this invitation.'}});
    }
    return route.fulfill({status:401,json:{}});
  });
  await page.goto('/?invite='+token);
  const panel=page.locator('.join-panel');
  await panel.getByRole('button',{name:'Sign in to join',exact:true}).click();
  await expect(panel.getByRole('alert').filter({hasText:'This ChatGPT account does not have access to this private Site.'})).toBeVisible();
  await expect(panel.getByRole('button',{name:'Sign in to join',exact:true})).toBeEnabled();
  await expect(page.getByRole('button',{name:/Create account|Register/})).toHaveCount(0);
  expect(authCalls).toBe(1);expect(inviteWrites).toBe(0);
  expect(new URL(page.url()).searchParams.get('invite')).toBe(token);
});

test('private invitation redirects to existing ChatGPT sign-in with the original invitation return path',async({page})=>{
  let authCalls=0;
  await page.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.pathname==='/api/auth'&&request.method()==='POST'){
      expect(request.postDataJSON().action).toBe('chatgpt_login');authCalls++;
      return route.fulfill({json:{chatgptAvailable:false}});
    }
    return route.fulfill({status:401,json:{error:'Sign in to see this invitation.'}});
  });
  await page.route('**/signin-with-chatgpt?*',route=>route.fulfill({status:200,contentType:'text/html',body:'Synthetic existing-account sign-in'}));
  await page.goto('/?invite='+token);
  await page.getByRole('button',{name:'Sign in to join',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/signin-with-chatgpt');
  expect(new URL(page.url()).searchParams.get('return_to')).toBe('/?invite='+token);
  expect(authCalls).toBe(1);
});
