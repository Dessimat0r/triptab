import assert from 'node:assert/strict';
import test from 'node:test';
import { watchEditorBack, withoutEditorHistoryMarker } from '../lib/editor-history';
import { navigateTripTab } from '../lib/trip-navigation';

type Entry = { url: string; state: unknown };
class HistoryBrowser extends EventTarget {
  entries: Entry[] = [
    { url: 'https://triptab.test/balances', state: { framework: 'same' } },
    { url: 'https://triptab.test/expenses', state: { framework: 'same' } },
  ];
  index = 1;
  get location() { return new URL(this.entries[this.index].url); }
  scrollTo() {}
  history = {
    state: this.entries[this.index].state,
    pushState: (state: unknown, _: string, url: string) => {
      this.entries.splice(this.index + 1, this.entries.length, { url: new URL(url, this.location).href, state });
      this.index++;
      this.history.state = state;
    },
    replaceState: (state: unknown, _: string, url: string) => {
      this.entries[this.index] = { url: new URL(url, this.location).href, state };
      this.history.state = state;
    },
    back: () => this.traverse(-1),
    forward: () => this.traverse(1),
  };
  traverse(direction: number) {
    if (!this.entries[this.index + direction]) return;
    this.index += direction;
    this.history.state = this.entries[this.index].state;
    this.dispatchEvent(new Event('popstate'));
  }
}
let browser: HistoryBrowser;
async function fixture(run: () => Promise<void> | void) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  browser = new HistoryBrowser();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  try { await run(); }
  finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}
const flush = () => Promise.resolve();

test('Back requests close without changing section; keeping the editor open consumes no genuine history', async () => fixture(async () => {
  let calls = 0;
  const stop = watchEditorBack(() => calls++);
  assert.equal(browser.index, 2);
  assert.deepEqual(withoutEditorHistoryMarker(browser.history.state), { framework: 'same' });
  browser.history.back();
  assert.equal(calls, 1);
  assert.equal(browser.location.pathname, '/expenses');
  assert.equal(browser.index, 2);
  browser.history.back();
  assert.equal(calls, 2);
  assert.equal(browser.entries.length, 3);
  stop();
  await flush();
  assert.equal(browser.index, 1);
  browser.history.back();
  assert.equal(browser.location.pathname, '/balances');
  browser.history.forward();
  assert.equal(browser.location.pathname, '/expenses');
  assert.equal(calls, 2, 'Forward does not reopen the editor');
}));

test('closing then replacing an editor before history cleanup shares one entry', async () => fixture(async () => {
  const stop = watchEditorBack(() => assert.fail('closed handler must not run'));
  stop();
  let calls = 0;
  const stopReplacement = watchEditorBack(() => calls++);
  await flush();
  assert.equal(browser.index, 2);
  assert.equal(browser.entries.length, 3);
  browser.history.back();
  assert.equal(calls, 1);
  stopReplacement();
  await flush();
  assert.equal(browser.index, 1);
}));

test('a committed section change cannot copy the editor marker or navigate on editor cleanup', async () => fixture(async () => {
  const stop = watchEditorBack(() => assert.fail('different route is not the editor guard'));
  assert.equal(navigateTripTab('/receipts'), true);
  assert.deepEqual(browser.history.state, { framework: 'same' });
  stop();
  await flush();
  assert.equal(browser.location.pathname, '/receipts');
  assert.equal(browser.entries.length, 3);
  browser.history.back();
  assert.equal(browser.location.pathname, '/expenses');
  browser.history.back();
  assert.equal(browser.location.pathname, '/balances');
}));

test('a stale marker from a previous document is replaced before opening a new editor', async () => fixture(async () => {
  browser.history.pushState({ framework: 'same', __triptabEditorBack: { documentId: 'previous-document', id: '1', url: '/expenses' } }, '', '/expenses');
  const stop = watchEditorBack(() => assert.fail('unexpected close'));
  assert.equal(browser.index, 3);
  assert.deepEqual(browser.entries[2].state, { framework: 'same' });
  stop();
  await flush();
  assert.equal(browser.index, 2);
  assert.equal(browser.location.pathname, '/expenses');
}));

test('a context refusing history writes leaves ordinary close controls usable', async () => fixture(async () => {
  browser.history.pushState = () => { throw Error('History unavailable'); };
  const stop = watchEditorBack(() => assert.fail('unexpected close'));
  stop();
  await flush();
  assert.equal(browser.index, 1);
}));

test('an asynchronous close traversal cannot close a replacement editor', async () => fixture(async () => {
  const stop = watchEditorBack(() => assert.fail('closed editor must not be called'));
  const realBack = browser.history.back;
  let completeBack: (() => void) | undefined;
  browser.history.back = () => { completeBack = realBack; };
  stop();
  await flush();
  assert.ok(completeBack);
  let closes = 0;
  const stopReplacement = watchEditorBack(() => closes++);
  completeBack();
  assert.equal(closes, 0);
  assert.equal(browser.index, 2);
  browser.history.back = realBack;
  browser.history.back();
  assert.equal(closes, 1);
  stopReplacement();
  await flush();
  assert.equal(browser.index, 1);
}));
