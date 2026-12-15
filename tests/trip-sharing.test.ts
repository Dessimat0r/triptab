import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import type { Trip } from '../lib/model';
import type { Profile } from '../components/account-panel';

const compiled = transpileModule(await readFile(new URL('../components/trip-sharing.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, jsx: JsxEmit.ReactJSX },
}).outputText;
const nodeRequire = createRequire(import.meta.url);
type Element = React.ReactElement<Record<string, unknown>>;
function elements(node: React.ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement(node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as React.ReactNode)];
}
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };
const initialTrip: Trip = {
  id: 'holiday', ownerId: 'owner', name: 'Holiday', currency: 'GBP',
  members: [{ id: 'owner-member', userId: 'owner', name: 'Organiser' }, { id: 'bob', name: 'Bob' }, { id: 'carol', name: 'Carol' }],
  expenses: [], payments: [], drafts: [],
};
const owner: Profile = { id: 'owner', email: 'owner@example.test', displayName: 'Organiser' };
type Invitation = { id: string; memberId: string; memberName: string; email: string | null; expiresAt: string };

function controller(initialInvitations: Invitation[] = []) {
  const values: unknown[] = [], dependencies: (unknown[] | undefined)[] = [];
  const callbacks: unknown[] = [], effects: (() => void)[] = [], cleanups: ((() => void) | undefined)[] = [];
  const calls: { url: string; options?: RequestInit }[] = [];
  const createdFor = new Map<string, string>();
  let scope: { tripId: string; accountId: string } | null = null;
  let deferredCreate: { promise: Promise<void>; finish: () => void } | null = null;
  const confirmations: { message: string }[] = [];
  let index = 0, linkNumber = 0;
  let acceptConfirmation = false, invitations = structuredClone(initialInvitations);
  let trip = structuredClone(initialTrip), profile = owner;
  let liveRefresh: (() => unknown) | undefined, failReadStatus = 0;
  let deferredRead: { promise: Promise<Response>; finish: (response: Response) => void } | null = null;
  const changed = (slot: number, next: unknown[] | undefined) => {
    const previous = dependencies[slot];
    return !previous || !next || previous.length !== next.length || next.some((value, at) => !Object.is(value, previous[at]));
  };
  // Like React, run the previous cleanup before an effect whose dependencies changed.
  const scheduleEffect = (slot: number, callback: () => void | (() => void)) => effects.push(() => {
    cleanups[slot]?.();
    const cleanup = callback();
    cleanups[slot] = typeof cleanup === 'function' ? cleanup : undefined;
  });
  const hooks = {
    useRef(initial: unknown) { const slot = index++; if (!(slot in values)) values[slot] = { current: initial }; return values[slot]; },
    useLayoutEffect(callback: () => void | (() => void), next: unknown[]) {
      const slot = index++;
      if (changed(slot, next)) { scheduleEffect(slot, callback); dependencies[slot] = next; }
    },
    useState(initial: unknown) {
      const slot = index++;
      if (!(slot in values)) values[slot] = initial;
      return [values[slot], (next: unknown) => { values[slot] = typeof next === 'function' ? next(values[slot]) : next; }];
    },
    useCallback(callback: unknown, next: unknown[]) {
      const slot = index++;
      if (changed(slot, next)) { callbacks[slot] = callback; dependencies[slot] = next; }
      return callbacks[slot];
    },
    useEffect(callback: () => void | (() => void), next: unknown[]) {
      const slot = index++;
      if (changed(slot, next)) { scheduleEffect(slot, callback); dependencies[slot] = next; }
    },
  };
  const loaded = { exports: {} as { TripSharing(props: { trip: Trip; profile: Profile; currentScope(): { tripId: string; accountId: string } }): React.ReactNode } };
  new Function('require', 'module', 'exports', 'fetch', compiled)((name: string) => {
    if (name === 'react') return hooks;
    if (name === 'lucide-react') return Object.fromEntries(['Link', 'Copy', 'Users', 'Check'].map(icon => [icon, () => React.createElement('svg')]));
    if (name === './use-live-refresh') return { useLiveRefresh: (callback: () => unknown) => { liveRefresh = callback; } };
    if (name === './payment-details') return { PaymentDestinationList: () => null };
    if (name === './confirmation-dialog') return { useConfirmation: () => ({ confirm: async (options: { message: string }) => { confirmations.push(options); return acceptConfirmation; }, dialog: null, confirming: false }) };
    return nodeRequire(name);
  }, loaded, loaded.exports, async (url: string, options?: RequestInit) => {
    calls.push({ url, options });
    if (options?.method === 'POST') {
      const request = JSON.parse(options.body as string) as { mode: string; tripId: string; memberId: string; invitationId: string; email?: string };
      if (request.mode === 'revoke') {
        invitations = invitations.filter(invitation => invitation.id !== request.invitationId);
        return Response.json({});
      }
      const created = deferredCreate; deferredCreate = null;
      if (created) await created.promise;
      linkNumber++;
      createdFor.set(`https://triptab.test/?invite=one-use-${linkNumber}`, request.tripId);
      invitations = [{ id: `invitation-${linkNumber}`, memberId: request.memberId, memberName: trip.members.find(member => member.id === request.memberId)!.name, email: request.email || null, expiresAt: '2026-10-12T12:00:00.000Z' }];
      return Response.json({ url: `https://triptab.test/?invite=one-use-${linkNumber}`, invitationId: `invitation-${linkNumber}` });
    }
    if (deferredRead) { const read = deferredRead; deferredRead = null; return read.promise; }
    if (failReadStatus) { const status = failReadStatus; failReadStatus = 0; return Response.json({ error: "Invitation check unavailable" }, { status }); }
    return Response.json({ invitations, hasMore: false });
  });
  return {
    calls, confirmations, createdFor,
    async refresh() { await liveRefresh?.(); },
    /** The next create request waits until the returned function is called. */
    deferCreate() { let finish!: () => void; const promise = new Promise<void>(resolve => { finish = resolve; }); deferredCreate = { promise, finish }; return finish; },
    /** What the active-trip lookup reports, regardless of this panel's own props. */
    activeScope(next: { tripId: string; accountId: string } | null) { scope = next; },
    unmount() { for (const cleanup of cleanups.splice(0)) cleanup?.(); },
    setRemoteInvitations(next: Invitation[]) { invitations = structuredClone(next); },
    failRead(status = 503) { failReadStatus = status; },
    deferRead() { let finish!: (response: Response) => void; const promise = new Promise<Response>(resolve => { finish = resolve; }); deferredRead = { promise, finish }; return finish; },
    acceptConfirmations() { acceptConfirmation = true; },
    changeTrip(next: Trip) { trip = next; },
    changeProfile(next: Profile) { profile = next; },
    render() {
      index = 0;
      const tree = loaded.exports.TripSharing({ trip, profile, currentScope: () => scope ?? { tripId: trip.id, accountId: profile.id } });
      for (const effect of effects.splice(0)) effect();
      return { html: renderToStaticMarkup(tree), elements: elements(tree) };
    },
  };
}
type Rendered = ReturnType<ReturnType<typeof controller>['render']>;
function invitationValue(rendered: Rendered) {
  return rendered.elements.find(element => element.type === 'input' && element.props['aria-label'] === 'Invitation link')?.props.value;
}
function invitationName(rendered: Rendered) {
  const row = rendered.elements.find(element => element.props.className === 'invite-management-entry');
  assert(row);
  return elements(row).find(element => element.type === 'strong')?.props.children;
}
async function revokeInvitation(rendered: Rendered) {
  const button = rendered.elements.find(element => element.type === 'button' && element.props.children === 'Revoke');
  assert(button);
  await (button.props.onClick as () => Promise<void>)();
}
async function createInvitation(ui: ReturnType<typeof controller>) {
  ui.render(); await settle();
  const form = ui.render().elements.find(element => element.type === 'form');
  assert(form);
  (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} });
  await settle();
  return invitationValue(ui.render());
}

test('renaming either unlinked traveller preserves the newly generated one-time invitation URL and updates its label', async () => {
  const ui = controller();
  const link = await createInvitation(ui);
  assert.equal(link, 'https://triptab.test/?invite=one-use-1');
  for (const memberId of ['bob', 'carol']) {
    const renamed = structuredClone(initialTrip);
    renamed.members.find(member => member.id === memberId)!.name = `Renamed ${memberId}`;
    ui.changeTrip(renamed);
    ui.render(); await settle();
    const rendered = ui.render();
    assert.equal(invitationValue(rendered), link, 'editing a display name cannot destroy an unrepeatable secret URL');
    assert.match(rendered.html, new RegExp(`Renamed ${memberId}`));
  }
  assert.equal(ui.calls.filter(call => call.options?.method === 'POST').length, 1, 'the organiser need not revoke and recreate the link');
});

test('invitation rows and revoke confirmation use the current traveller name while preserving the original one-time link and id', async () => {
  const ui = controller();
  const link = await createInvitation(ui), callsBeforeRename = ui.calls.length;
  const renamed = structuredClone(initialTrip);
  renamed.members.find(member => member.id === 'bob')!.name = 'Robert';
  ui.changeTrip(renamed); ui.render(); await settle();
  const rendered = ui.render();
  assert.equal(invitationName(rendered), 'Robert', 'the stored invitation snapshot still says Bob');
  assert.equal(invitationValue(rendered), link);
  assert.equal(ui.calls.length, callsBeforeRename, 'a display-name edit needs no invitation request');

  await revokeInvitation(rendered);
  assert.equal(ui.confirmations.at(-1)?.message, 'Revoke the invitation for Robert? Its link will stop working.');
  assert.equal(invitationValue(ui.render()), link, 'cancelling revoke preserves the original URL');
  ui.acceptConfirmations();
  await revokeInvitation(ui.render());
  assert.deepEqual(JSON.parse(ui.calls.at(-2)!.options!.body as string), { mode: 'revoke', tripId: 'holiday', invitationId: 'invitation-1' });
  assert.equal(invitationValue(ui.render()), undefined, 'revoking the original invitation clears its URL');
});

test('an invitation for a removed traveller falls back to its saved name in the row and revoke confirmation', async () => {
  const ui = controller([{ id: 'saved-invitation', memberId: 'bob', memberName: 'Saved Bob', email: null, expiresAt: '2026-10-12T12:00:00.000Z' }]);
  ui.render(); await settle();
  assert.equal(invitationName(ui.render()), 'Bob', 'an existing traveller name takes precedence over the snapshot');
  const changed = structuredClone(initialTrip);
  changed.members = changed.members.filter(member => member.id !== 'bob');
  ui.changeTrip(changed); ui.render(); await settle();
  const rendered = ui.render();
  assert.equal(invitationName(rendered), 'Saved Bob');
  await revokeInvitation(rendered);
  assert.equal(ui.confirmations.at(-1)?.message, 'Revoke the invitation for Saved Bob? Its link will stop working.');
});

test('traveller joining or changing the holiday clears a no-longer-applicable invitation URL', async context => {
  for (const reason of ['joined', 'different holiday']) await context.test(reason, async () => {
    const ui = controller(); await createInvitation(ui);
    const changed = structuredClone(initialTrip);
    if (reason === 'joined') changed.members.find(member => member.id === 'bob')!.userId = 'bob-account';
    else changed.id = 'other-holiday';
    ui.changeTrip(changed); ui.render(); await settle();
    assert.equal(invitationValue(ui.render()), undefined);
  });
});

test('switching organiser accounts cannot retain or resurrect a previous account’s invitation URL', async () => {
  const ui = controller(); await createInvitation(ui);
  ui.changeProfile({ ...owner, id: 'other-account' });
  ui.render(); await settle();
  assert.equal(invitationValue(ui.render()), undefined);
  ui.changeProfile(owner); ui.render(); await settle();
  assert.equal(invitationValue(ui.render()), undefined);
});


test('automatic invitation checks preserve a one-use link and form, then clear it after external revocation', async () => {
  const ui = controller(), link = await createInvitation(ui);
  const before = ui.render();
  const email = before.elements.find(element => element.type === 'input' && element.props.type === 'email')!;
  (email.props.onChange as (event: unknown) => void)({ target: { value: 'typed@example.test' } });
  ui.render();
  await ui.refresh();
  assert.equal(invitationValue(ui.render()), link);
  assert.equal(ui.render().elements.find(element => element.type === 'input' && element.props.type === 'email')?.props.value, 'typed@example.test');
  assert.doesNotMatch(ui.render().html, /Refresh invitations/);
  ui.setRemoteInvitations([]); await ui.refresh();
  assert.equal(invitationValue(ui.render()), undefined);
  assert.match(ui.render().html, /No active invitations/);
});

test('a failed live invitation check retains the last list and secret URL for retry', async () => {
  const ui = controller(), link = await createInvitation(ui);
  ui.failRead(); await ui.refresh();
  const after = ui.render();
  assert.equal(invitationValue(after), link);
  assert.equal(invitationName(after), 'Bob');
  assert.match(after.html, /Retry invitations/);
  await ui.refresh(); assert.doesNotMatch(ui.render().html, /Invitation check unavailable/);
});

test('concurrent live list checks coalesce and stale replies cannot cross a holiday switch', async () => {
  const ui = controller(); await createInvitation(ui);
  const finish = ui.deferRead(), before = ui.calls.length;
  const held = ui.refresh(); await ui.refresh();
  assert.equal(ui.calls.length, before + 1);
  ui.changeTrip({ ...initialTrip, id: 'different-holiday' }); ui.render();
  finish(Response.json({ invitations: [{ id: 'late', memberId: 'bob', memberName: 'Late private name', email: 'private@example.test', expiresAt: '2026-10-12' }], hasMore: false }));
  await held; await settle();
  assert.doesNotMatch(ui.render().html, /Late private name|private@example.test/);
});

test('the invitation request names the trip on screen and its one-use link belongs to that trip', async () => {
  const ui = controller(), link = await createInvitation(ui);
  const post = ui.calls.find(call => call.options?.method === 'POST')!;
  assert.equal(JSON.parse(post.options!.body as string).tripId, 'holiday');
  assert.equal(ui.createdFor.get(link as string), 'holiday');
});

test('a panel whose trip or account is no longer the active one refuses to dispatch an invitation', async context => {
  for (const [reason, active] of [
    ['another trip is active', { tripId: 'other-holiday', accountId: 'owner' }],
    ['another account is active', { tripId: 'holiday', accountId: 'other-account' }],
    ['no trip is active', { tripId: '', accountId: 'owner' }],
  ] as const) await context.test(reason, async () => {
    const ui = controller(); ui.render(); await settle();
    ui.activeScope(active);
    const form = ui.render().elements.find(element => element.type === 'form')!;
    (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }); await settle();
    assert.equal(ui.calls.filter(call => call.options?.method === 'POST').length, 0, 'a stale panel must not create an invitation');
    assert.equal(invitationValue(ui.render()), undefined);
    assert.match(ui.render().html, /out of date/);
  });
});

test('a create response that arrives after the holiday changed shows no link and is not listed under the new holiday', async () => {
  const ui = controller(); ui.render(); await settle();
  const finish = ui.deferCreate();
  const form = ui.render().elements.find(element => element.type === 'form')!;
  (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }); await settle();
  assert.equal(ui.calls.filter(call => call.options?.method === 'POST').length, 1);
  ui.changeTrip({ ...initialTrip, id: 'different-holiday' }); ui.render(); await settle();
  const callsBefore = ui.calls.length;
  finish(); await settle(); await settle();
  assert.equal(invitationValue(ui.render()), undefined);
  assert.doesNotMatch(ui.render().html, /one-use-1/);
  assert.equal(ui.calls.slice(callsBefore).filter(call => call.url.includes('tripId=holiday')).length, 0, 'no list read for the previous holiday');
  assert.equal(ui.render().elements.filter(element => element.props.className === 'invite-management-entry').length, 0, 'the previous holiday’s invitation row is not shown');
});

test('a create response that arrives after the account changed shows no link', async () => {
  const ui = controller(); ui.render(); await settle();
  const finish = ui.deferCreate();
  const form = ui.render().elements.find(element => element.type === 'form')!;
  (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }); await settle();
  ui.changeProfile({ ...owner, id: 'other-account' }); ui.activeScope(null); ui.render(); await settle();
  finish(); await settle(); await settle();
  assert.equal(invitationValue(ui.render()), undefined);
});

test('after unmount a late create response and live refreshes start no invitation request', async () => {
  const ui = controller(); ui.render(); await settle();
  const finish = ui.deferCreate();
  const form = ui.render().elements.find(element => element.type === 'form')!;
  (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }); await settle();
  ui.unmount();
  const callsBefore = ui.calls.length;
  finish(); await settle(); await settle();
  await ui.refresh(); await ui.refresh();
  assert.deepEqual(ui.calls.slice(callsBefore), [], 'an unmounted panel must not read or write invitations');
});

function joinController(accountId?: string) {
  const values: unknown[] = [], dependencies: (unknown[] | undefined)[] = [], callbacks: unknown[] = [];
  const effects: (() => void | (() => void))[] = [];
  const timers: (() => void)[] = [];
  let index = 0, liveRefresh!: () => Promise<unknown>, status = 200;
  let info = {
    tripId: 'holiday', tripName: 'Holiday', memberName: 'Bob', historySnapshot: 'first',
    history: { available: true, currency: 'GBP', expenseCount: 1, paymentCount: 0, costShare: 1000, paidUpfront: 0, paymentsSent: 0, paymentsReceived: 0, netBalance: -1000 },
  };
  const changed = (slot: number, next: unknown[]) => !dependencies[slot] || dependencies[slot]!.length !== next.length || next.some((value, at) => !Object.is(value, dependencies[slot]![at]));
  const effect = (callback: () => void | (() => void), next: unknown[]) => { const slot = index++; if (changed(slot, next)) { dependencies[slot] = next; effects.push(callback); } };
  const hooks = {
    useState(initial: unknown) { const slot = index++; if (!(slot in values)) values[slot] = initial; return [values[slot], (next: unknown) => { values[slot] = typeof next === 'function' ? next(values[slot]) : next; }]; },
    useRef(initial: unknown) { const slot = index++; if (!(slot in values)) values[slot] = { current: initial }; return values[slot]; },
    useCallback(callback: unknown, next: unknown[]) { const slot = index++; if (changed(slot, next)) { callbacks[slot] = callback; dependencies[slot] = next; } return callbacks[slot]; },
    useEffect: effect, useLayoutEffect: effect,
  };
  const loaded = { exports: {} as { JoinTrip(props: { token: string; accountId?: string; onJoined: () => void }): React.ReactNode } };
  const listeners = { addEventListener() {}, removeEventListener() {} };
  new Function('require', 'module', 'exports', 'fetch', 'window', 'document', 'navigator', compiled)((name: string) => {
    if (name === 'react') return hooks;
    if (name === './use-live-refresh') return { useLiveRefresh: (callback: typeof liveRefresh) => { liveRefresh = callback; } };
    if (name === 'lucide-react') return Object.fromEntries(['Link', 'Copy', 'Users', 'Check'].map(icon => [icon, () => React.createElement('svg')]));
    if (name === './payment-details') return { PaymentDestinationList: () => null };
    if (name === './confirmation-dialog') return {};
    return nodeRequire(name);
  }, loaded, loaded.exports, async () => status === 200 ? Response.json(info) : Response.json({ error: 'Invitation revoked' }, { status }),
  { ...listeners, setInterval(callback: () => void, interval: number) { assert.equal(interval, 5000); timers.push(callback); return timers.length; }, clearInterval() {} },
  { ...listeners, visibilityState: 'visible' }, { onLine: true });
  return {
    timers,
    changeHistory() { info = { ...info, historySnapshot: 'second', history: { ...info.history, expenseCount: 2, costShare: 1200, netBalance: -1200 } }; },
    revoke() { status = 404; },
    refresh: () => liveRefresh(),
    render() {
      index = 0;
      const tree = loaded.exports.JoinTrip({ token: 'one-use-token', accountId, onJoined() {} });
      for (const effect of effects.splice(0)) effect();
      return { html: renderToStaticMarkup(tree), elements: elements(tree) };
    },
  };
}
function historyCheckbox(rendered: { elements: Element[] }) { return rendered.elements.find(element => element.type === 'input' && element.props.type === 'checkbox'); }

test('live invitation checks retain accepted history until the saved financial snapshot changes', async () => {
  const ui = joinController('signed-in'); ui.render(); await settle();
  const checkbox = historyCheckbox(ui.render())!;
  (checkbox.props.onChange as (event: unknown) => void)({ target: { checked: true } });
  ui.render(); await ui.refresh();
  assert.equal(historyCheckbox(ui.render())?.props.checked, true, 'checking the same receipt totals must not revoke the user’s acceptance');
  assert.equal(ui.timers.length, 0, 'signed-in invitations share the application scheduler');
  ui.changeHistory(); await ui.refresh();
  assert.equal(historyCheckbox(ui.render())?.props.checked, false);
  assert.match(ui.render().html, /2 expenses/);
});

test('an invitation screen before sign-in polls automatically and removes revoked financial details', async () => {
  const ui = joinController(); ui.render(); await settle(); ui.render();
  assert.equal(ui.timers.length, 1);
  ui.revoke(); ui.timers[0](); await settle();
  assert.equal(historyCheckbox(ui.render()), undefined);
  assert.match(ui.render().html, /Invitation revoked/);
  assert.doesNotMatch(ui.render().html, /Bob’s saved financial history|Cost share/);
});
