// Session-handling checks against the LOCAL Worker only (synthetic @example.test account).
import { appendFileSync, writeFileSync } from 'node:fs';
import { BASE, api } from '../../scripts/api.mjs';
const LOG = new URL('../logs/session-checks.log', import.meta.url);
writeFileSync(LOG, `# session checks against ${BASE} ${new Date().toISOString()}\n`);
const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); console.log(s); appendFileSync(LOG, s + '\n'); };
for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 1000)); }
const PW = 'synthetic passphrase 42', PW2 = 'synthetic passphrase 43 new';
const email = `sess-${Date.now()}@example.test`;
async function auth(body, cookie = '', origin = BASE, ctype = 'application/json') {
  const res = await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': ctype, origin, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const raw = res.headers.getSetCookie();
  const tt = raw.find(c => c.startsWith('tt_session=')) || '';
  return { status: res.status, raw, cookie: tt.split(';')[0], text: (await res.text()).slice(0, 140) };
}
const probe = async (label, cookie, expect) => { const r = await api({ cookie }, '/api/ledger'); log(label.padEnd(66), r.status, r.status === expect ? 'as expected' : '*** UNEXPECTED ***'); };
const reg = await auth({ action: 'register', displayName: 'Sess User', email, password: PW });
log('register', reg.status, 'Set-Cookie:', reg.raw.map(c => c.replace(/=[^;]+/, '=<redacted>')));
if (reg.status !== 200) { log('register failed', reg.text); process.exit(1); }
const c1 = reg.cookie;
await probe('browser1 session after register', c1, 200);
const l2 = await auth({ action: 'login', email, password: PW }); const c2 = l2.cookie; log('login from browser2 (no cookie)', l2.status);
await probe('browser1 still valid after a login in browser2', c1, 200);
const l3 = await auth({ action: 'login', email, password: PW }, c1); const c3 = l3.cookie;
log('re-login in browser1 presenting its old cookie', l3.status, 'new token differs:', c3 !== c1);
await probe('old browser1 token after same-browser re-login', c1, 401);
const lo = await auth({ action: 'logout' }, c3); log('logout browser1', lo.status, lo.raw.map(c => c.replace(/=[^;]*/, '=<v>')));
await probe('browser1 token replayed after logout', c3, 401);
await probe('browser2 unaffected by browser1 logout', c2, 200);
const l4 = await auth({ action: 'login', email, password: PW }); const c4 = l4.cookie; log('login from browser3', l4.status);
const sp = await auth({ action: 'set_password', currentPassword: PW, password: PW2 }, c2); const c5 = sp.cookie;
log('set_password from browser2', sp.status, 'new cookie issued:', Boolean(c5));
await probe('browser2 old token after password change', c2, 401);
await probe('browser3 token after password change elsewhere', c4, 401);
await probe('token issued by set_password', c5, 200);
log('login with OLD password after change', (await auth({ action: 'login', email, password: PW })).status, '(expect 401)');
log('login with NEW password', (await auth({ action: 'login', email, password: PW2 })).status, '(expect 200)');
log('login with Origin http://evil.example', (await auth({ action: 'login', email, password: PW2 }, '', 'http://evil.example')).status, '(expect 403)');
log('login with content-type text/plain', (await auth({ action: 'login', email, password: PW2 }, '', BASE, 'text/plain')).status, '(expect 4xx)');
const st = []; for (let i = 0; i < 10; i++) st.push((await auth({ action: 'login', email, password: 'wrong ' + i })).status);
log('10 wrong-password logins for one address ->', st.join(','));
log('correct password immediately afterwards ->', (await auth({ action: 'login', email, password: PW2 })).status);
