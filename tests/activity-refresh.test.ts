import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createSourceFile, isCallExpression, isFunctionDeclaration, isIdentifier, isJsxAttribute, isJsxSelfClosingElement, isVariableStatement, ModuleKind, ScriptKind, ScriptTarget, transpileModule } from 'typescript';
import { ledgerEtag } from '../lib/ledger-freshness';
import type { Ledger } from '../lib/model';
import { FINANCIAL_FORMAT, FINANCIAL_FORMAT_HEADER, FINANCIAL_FORMAT_REFUSAL, FINANCIAL_FORMAT_STATUS } from '../lib/financial-format';

import { bindSavedExpenseDraftSession, purgeUnavailableExpenseEdits, savedExpenseDraftSessionIsCurrent } from '../lib/unsaved-entry';

const source = await readFile(new URL('../components/trip-app.tsx', import.meta.url), 'utf8');
const syntax = createSourceFile('page.tsx', source, ScriptTarget.Latest, true, ScriptKind.TSX);
const home = syntax.statements.find(statement => isFunctionDeclaration(statement) && statement.name?.text === 'Home');
assert(home && isFunctionDeclaration(home) && home.body);
const callbacks = ['applySnapshot', 'refuseFinancialFormat', 'load'].map(name => {
  const statement = home.body!.statements.find(statement => isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => isIdentifier(declaration.name) && declaration.name.text === name));
  assert(statement && isVariableStatement(statement));
  const declaration = statement.declarationList.declarations.find(declaration => isIdentifier(declaration.name) && declaration.name.text === name)!;
  assert(declaration.initializer && isCallExpression(declaration.initializer));
  return `const ${name} = ${declaration.initializer.arguments[0].getText(syntax)};`;
}).join('\n');
const accountAuthenticated = home.body.statements.find(statement => isFunctionDeclaration(statement) && statement.name?.text === 'accountAuthenticated');
assert(accountAuthenticated && isFunctionDeclaration(accountAuthenticated));
const panelKeys: string[] = [];
function findPanel(node: import('typescript').Node) {
  if (isJsxSelfClosingElement(node) && node.tagName.getText(syntax) === 'ActivityPanel') {
    const property = node.attributes.properties.find(property => isJsxAttribute(property) && property.name.getText(syntax) === 'refreshKey');
    assert(property && isJsxAttribute(property));
    panelKeys.push(property.initializer!.getText(syntax).slice(1, -1));
  }
  node.forEachChild(findPanel);
}
findPanel(syntax);
assert(panelKeys.length);
const controllerSource = `return function controller(fetch, draftHelpers) {
  const { bindSavedExpenseDraftSession, purgeUnavailableExpenseEdits, savedExpenseDraftSessionIsCurrent } = draftHelpers;
  const draftLedgerAccount = {current:''}, savedExpenseDraftSession = {current:null}, savedExpenseWrite = {current:null};
  const savedExpenseOpened = {current:null}, resumedExpense = {current:null}, activeReceiptEditor = {current:null};
  let savedExpenseRecoveryUnavailable = false;
  const setSavedExpenseRecoveryUnavailable = next => {savedExpenseRecoveryUnavailable=next};
  const hasLedgerSnapshot = {current:false}, formatBlocked = {current:false};
  let initialLoadFailed = false;
  const setInitialLoadFailed = next => {initialLoadFailed=next};
  // These extracted handlers run without a browser; exercise the real helpers' unavailable-storage contract.
  const safeStorage = () => undefined;
  let ledger = {trips: []}, revision = 0, activityRefreshKey = 0, loading = false, error = '', refreshError = '', auth = false, profile = {id: 'current-account'};
  let editing = {id:'private-receipt'}, receiptAI = {connected:true}, receiptResets = 0, captureNotes='Private upload guidance',uploadOpen=true;
  const invite = '';
  let inviteHandoff = { token: 'previous-invite', accountId: 'current-account' };
  const setInviteHandoff = next => { inviteHandoff = next; };
  const setCaptureNotes=next=>{captureNotes=next},setUploadOpen=next=>{uploadOpen=next};
  const receiptSessionScope = {current:{accountId:'current-account'}}, profileReadRequest = {current:0}, activeProfile = {current:profile};
  const signals = [], dispatchLiveRefresh = accountId => {signals.push(accountId)}, setPaymentEditor = () => {};
  const profileRefreshes = [], initialProfileRead = {current:accountId=>{profileRefreshes.push(accountId);}};
  const latestSnapshot = {current: {data: ledger, revision}}, savedEtag = {current: ''}, loadRequest = {current: 0}, inFlightLoad = {current: null}, editorBaseline = {current: null};
  const setLedger = next => {ledger = next}, setRevision = next => {revision = next}, setActivityRefreshKey = next => {activityRefreshKey = next};
  const setLoading = next => {loading = next}, setError = next => {error = next}, setRefreshError = next => {refreshError = next};
  const setLastRefreshed = () => {}, setAuth = next => {auth = next}, setProfile = next => {profile = next;activeProfile.current=next;receiptSessionScope.current.accountId=next?.id||''}, setEditorConflict = () => {};
  const tripRevisions = {current: new WeakMap()}, setFormatRefused = () => {};
  const FINANCIAL_FORMAT_REFUSAL = ${JSON.stringify(FINANCIAL_FORMAT_REFUSAL)};
  const financialFormatHeaders = (headers = {}) => ({...headers, ${JSON.stringify(FINANCIAL_FORMAT_HEADER)}: ${JSON.stringify(String(FINANCIAL_FORMAT))}});
  const refusedFinancialFormat = response => response.status === ${FINANCIAL_FORMAT_STATUS};
  const resetReceiptReview = () => {receiptResets++}, setEditing = next => {editing=next}, setReceiptAI = next => {receiptAI=next};
  ${callbacks}
  ${accountAuthenticated.getText(syntax)}
  return {load,applySnapshot,accountAuthenticated,setError,get revision(){return revision},get ledger(){return ledger},get refreshKey(){return ${panelKeys[0]}},get panelKeys(){return [${panelKeys.join(',')}]},get loading(){return loading},get error(){return error},get refreshError(){return refreshError},get initialLoadFailed(){return initialLoadFailed},get auth(){return auth},get profile(){return profile},get editing(){return editing},get receiptAI(){return receiptAI},get receiptResets(){return receiptResets},get inviteHandoff(){return inviteHandoff},get captureNotes(){return captureNotes},get uploadOpen(){return uploadOpen},get signals(){return signals},get profileRefreshes(){return profileRefreshes}};
}`;
const compiled = transpileModule(controllerSource, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText;
type Snapshot = {data: Ledger; revision: number};
type Controller = {load(options?: {background?: boolean;fresh?:boolean}): Promise<unknown>; applySnapshot(snapshot: Snapshot, etag?: string, invalidateRefresh?: boolean): boolean; accountAuthenticated(profile: object): Promise<void>; setError(message: string): void; revision: number; ledger: Ledger; refreshKey: string | number; panelKeys: (string | number)[]; loading: boolean; error: string; refreshError:string; initialLoadFailed:boolean; auth: boolean; profile: {id: string} | null; editing:object|null;receiptAI:object|null;receiptResets:number;inviteHandoff:{token:string;accountId:string}|null;captureNotes:string;uploadOpen:boolean;signals:string[];profileRefreshes:string[]};
const draftHelpers = { bindSavedExpenseDraftSession, purgeUnavailableExpenseEdits, savedExpenseDraftSessionIsCurrent };
const createController = new Function(compiled)() as (fetch: (url: string, options: RequestInit) => Promise<Response>, helpers: typeof draftHelpers) => Controller;
const controller = (fetch: Parameters<typeof createController>[0]) => createController(fetch, draftHelpers);

test('an invitation event refreshes the History panel with no ledger revision change', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec("CREATE TABLE trip_archives(user_id TEXT,trip_id TEXT,archived_at TEXT,PRIMARY KEY(user_id,trip_id)); CREATE TABLE trips(id TEXT PRIMARY KEY,owner TEXT,receipt_link_version INTEGER NOT NULL DEFAULT 0); CREATE TABLE memberships(trip_id TEXT,user_id TEXT,member_id TEXT); CREATE TABLE profiles(id TEXT PRIMARY KEY,email TEXT); CREATE TABLE sync_state(id INTEGER PRIMARY KEY,revision INTEGER); CREATE TABLE activity_events(sequence INTEGER PRIMARY KEY,trip_id TEXT); INSERT INTO trips(id,owner) VALUES('holiday','alice'); INSERT INTO memberships VALUES('holiday','bob','bob-traveller'); INSERT INTO profiles VALUES('bob','bob@example.test'); INSERT INTO sync_state VALUES(1,5); INSERT INTO activity_events VALUES(1,'holiday');");
    function statement(sql: string, values: string[] = []) {
      return {bind(...next: string[]) {return statement(sql, next);}, async all() {return {results: sqlite.prepare(sql).all(...values)};}};
    }
    const database = {prepare: statement, async batch(statements: ReturnType<typeof statement>[]) {
      sqlite.exec('BEGIN');
      try {const results = await Promise.all(statements.map(query => query.all())); sqlite.exec('COMMIT'); return results;}
      catch (error) {sqlite.exec('ROLLBACK'); throw error;}
    }} as unknown as D1Database;
    const snapshot: Snapshot = {data: {trips: []}, revision: 5};
    const editor = controller(async () => Response.json(snapshot, {headers: {ETag: await ledgerEtag(database, 'bob')}}));
    await editor.load();
    const before = editor.refreshKey;
    sqlite.prepare('INSERT INTO activity_events VALUES(?,?)').run(2, 'holiday');
    await editor.load();
    assert.equal(editor.revision, 5);
    assert.notEqual(editor.refreshKey, before, 'the actual panel prop must follow the new invitation audit event');
    assert.equal(editor.refreshKey, await ledgerEtag(database, 'bob'));
    assert(editor.panelKeys.every(key => key === editor.refreshKey), 'holiday and receipt history must share the accepted freshness token');
    assert.deepEqual(editor.ledger, snapshot.data);
    assert.equal(editor.error, '');
  } finally {sqlite.close();}
});

test('a superseded equal-revision refresh cannot roll History back to an older ETag', async () => {
  let finish!: (response: Response) => void;
  const editor = controller(() => new Promise(resolve => {finish = resolve;}));
  const slow = editor.load();
  assert.equal(editor.applySnapshot({data: {trips: []}, revision: 5}, '"new-invitation"', true), true);
  finish(Response.json({data: {trips: []}, revision: 5}, {headers: {ETag: '"old-invitation"'}}));
  await slow;
  assert.equal(editor.refreshKey, '"new-invitation"');
  assert.equal(editor.revision, 5);
});

test('older revisions cannot change History freshness and headerless saves retain revision refresh', () => {
  const editor = controller(async () => {throw Error('unexpected fetch');});
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"new"');
  assert.equal(editor.applySnapshot({data: {trips: []}, revision: 4}, '"old"'), false);
  assert.equal(editor.refreshKey, '"new"');
  editor.applySnapshot({data: {trips: []}, revision: 6}, '', true);
  assert.equal(editor.refreshKey, 6);
});

test('an unchanged conditional refresh preserves the ledger identity and advances only the shared save token', async () => {
  const unchanged = new Response(null, {status: 304, headers: {ETag: '"saved"', 'X-Ledger-Revision': '8'}});
  unchanged.json = async () => {throw Error('304 has no JSON body');};
  const editor = controller(async (_url, options) => {
    assert.equal(new Headers(options.headers).get('If-None-Match'), '"saved"');
    return unchanged;
  });
  const saved: Ledger = {trips: []};
  editor.applySnapshot({data: saved, revision: 5}, '"saved"');
  const result = await editor.load({background: true}) as Snapshot;
  assert.equal(editor.ledger, saved, 'unchanged refresh must not replace the data or invalidate render caches');
  assert.equal(result.data, saved);
  assert.equal(result.revision, 8);
  assert.equal(editor.revision, 8);
  assert.equal(editor.refreshKey, '"saved"');
  assert.equal(editor.error, '');
});

test('a delayed 304 cannot replace a newer accepted save token or History freshness', async () => {
  let finish!: (response: Response) => void;
  const editor = controller(() => new Promise(resolve => {finish = resolve;}));
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"old"');
  const pending = editor.load();
  const newer: Ledger = {trips: []};
  editor.applySnapshot({data: newer, revision: 7}, '"new"', true);
  finish(new Response(null, {status: 304, headers: {ETag: '"old"', 'X-Ledger-Revision': '9'}}));
  await pending;
  assert.equal(editor.ledger, newer);
  assert.equal(editor.revision, 7);
  assert.equal(editor.refreshKey, '"new"');
});

test('a 304 cannot advance the token from a malformed, older or mismatched response', async () => {
  for (const header of ['', '-1', '1.5', 'Infinity', '9007199254740992', '4']) {
    const editor = controller(async () => new Response(null, {status: 304, headers: {ETag: '"saved"', 'X-Ledger-Revision': header}}));
    editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
    await editor.load();
    assert.equal(editor.revision, 5, header);
    assert.equal(editor.error, '', header);
  }
  const editor = controller(async () => new Response(null, {status: 304, headers: {ETag: '"other"', 'X-Ledger-Revision': '8'}}));
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
  await editor.load();
  assert.equal(editor.revision, 5);
  assert.match(editor.error, /inconsistent version/);
});

test('a superseding account-expiry response prevents an older 304 from reviving its ledger', async () => {
  let finish!: (response: Response) => void;
  let requests = 0;
  const editor = controller(async () => ++requests === 1 ? new Promise(resolve => {finish = resolve;}) : Response.json({error: 'Sign in'}, {status: 401}));
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
  const pending = editor.load();
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"', true);
  await editor.load();
  finish(new Response(null, {status: 304, headers: {ETag: '"saved"', 'X-Ledger-Revision': '9'}}));
  await pending;
  assert.equal(editor.revision, 0);
  assert.equal(editor.refreshKey, 0);
  assert.deepEqual(editor.ledger, {trips: []});
});

test('a focus refresh coalesces with the awaited financial refresh and cannot return an older held snapshot', async () => {
  let finish!: (response: Response) => void;
  let requests = 0;
  const editor = controller(async () => {
    requests++;
    return new Promise(resolve => {finish = resolve;});
  });
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
  const foreground = editor.load();
  const background = editor.load({background: true});
  assert.equal(requests, 1, 'the focus refresh shares the pending ledger request');
  finish(Response.json({data: {trips: []}, revision: 6}, {headers: {ETag: '"new-payment"'}}));
  const [financial, focus] = await Promise.all([foreground, background]) as Snapshot[];
  assert.equal(financial.revision, 6);
  assert.equal(focus.revision, 6);
  assert.equal(editor.revision, 6);
  assert.equal(editor.refreshKey, '"new-payment"');
});

test('account authentication starts its own refresh epoch and never reuses the previous account request', async () => {
  let finish!: (response: Response) => void;
  let requests = 0;
  const editor = controller(async (url, options) => {
    requests++;
    if (requests === 1) return new Promise(resolve => {finish = resolve;});
    if (url === '/api/profile') return Response.json({id: 'second-account'});
    assert.equal(new Headers(options.headers).get('If-None-Match'), null, 'an account switch clears the old ETag');
    return Response.json({data: {trips: []}, revision: 1}, {headers: {ETag: '"second-account"'}});
  });
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"first-account"');
  const previous = editor.load();
  await editor.accountAuthenticated({id: 'second-account'});
  finish(new Response(null, {status: 304, headers: {ETag: '"first-account"', 'X-Ledger-Revision': '9'}}));
  await previous;
  assert.equal(editor.revision, 1);
  assert.equal(editor.refreshKey, '"second-account"');
  assert.equal(requests, 3);
  assert.equal(editor.receiptResets,1,'the account transition invalidates outstanding receipt work');
  assert.equal(editor.editing,null);assert.equal(editor.receiptAI,null,'AI access belongs to the account that loaded it');
  assert.equal(editor.captureNotes,'');assert.equal(editor.uploadOpen,false,'upload guidance belongs to the account that typed it');
  assert.equal(editor.inviteHandoff, null, 'ordinary authentication clears a previous invitation handoff');
});

test('a foreground financial action starts a fresh read after an earlier background snapshot', async () => {
  const replies: ((response: Response) => void)[] = [];
  const editor = controller(async () => new Promise(resolve => {replies.push(resolve);}));
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
  const poll = editor.load({background: true});
  let finished = false;
  const financial = editor.load().then(result => {finished = true; return result;});
  assert.equal(replies.length, 2, 'financial review needs a read started after the action');
  replies[0](Response.json({data: {trips: []}, revision: 6}, {headers: {ETag: '"earlier-poll"'}}));
  await poll;
  assert.equal(finished, false, 'an earlier background response cannot resolve the fresh financial check');
  replies[1](Response.json({data: {trips: []}, revision: 7}, {headers: {ETag: '"fresh-payment"'}}));
  const result = await financial as Snapshot;
  assert.equal(result.revision, 7);
  assert.equal(editor.revision, 7);
});

test('a failed request clears the shared promise so a later refresh can retry', async () => {
  let requests = 0;
  const editor = controller(() => {
    if (++requests === 1) throw Error('Network disconnected');
    return Promise.resolve(Response.json({data: {trips: []}, revision: 1}));
  });
  await editor.load();
  assert.equal(editor.initialLoadFailed, true);
  assert.equal(editor.error, '');
  await editor.load();
  assert.equal(requests, 2);
  assert.equal(editor.revision, 1);
});

test('a failed background refresh followed by an unchanged success leaves no stale error banner', async () => {
  let requests = 0;
  const editor = controller(async () => {
    if (++requests === 1) throw TypeError('Failed to fetch');
    return new Response(null, {status: 304, headers: {ETag: '"saved"', 'X-Ledger-Revision': '6'}});
  });
  const saved: Ledger = {trips: []};
  editor.applySnapshot({data: saved, revision: 5}, '"saved"');
  await editor.load({background: true});
  assert.equal(editor.error, '');
  assert.equal(editor.ledger, saved);
  assert.equal(editor.revision, 5);
  assert.equal(editor.loading, false);
  await editor.load({background: true});
  assert.equal(requests, 2);
  assert.equal(editor.error, '');
  assert.equal(editor.ledger, saved);
  assert.equal(editor.revision, 6);
});

test('background server failures and later success preserve an existing editor validation message', async () => {
  for (const failure of [Response.json({error: 'Temporary upstream failure'}, {status: 503}), new Response('<h1>Bad Gateway</h1>', {status: 502})]) {
    let requests = 0;
    const editor = controller(async () => ++requests === 1 ? failure
      : Response.json({data: {trips: []}, revision: 6}, {headers: {ETag: '"new"'}}));
    editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
    const message = 'Choose at least one person for receipt adjustments.';
    editor.setError(message);
    await editor.load({background: true});
    assert.equal(editor.error, message);
    assert.equal(editor.revision, 5);
    assert.equal(editor.auth, false);
    await editor.load({background: true});
    assert.equal(editor.error, message, 'a successful refresh must not clear unrelated local validation');
    assert.equal(editor.revision, 6);
  }
});

test('a foreground request still reports its failure when a background refresh joins it', async () => {
  let reject!: (error: Error) => void;
  const editor = controller(() => new Promise((_resolve, failed) => {reject = failed;}));
  editor.applySnapshot({data: {trips: []}, revision: 5}, '"saved"');
  const manual = editor.load();
  const focus = editor.load({background: true});
  reject(Error('Manual refresh could not connect'));
  await Promise.all([manual, focus]);
  assert.equal(editor.error, 'Manual refresh could not connect');
  assert.equal(editor.loading, false);
});

test('a background 401 clears saved account data even if its response body is empty or invalid', async () => {
  const saved: Ledger = {trips: [{
    id: 'private-holiday', name: 'Private holiday', currency: 'GBP',
    members: [{id: 'traveller', name: 'Alice', userId: 'current-account'}], drafts: [], payments: [],
    expenses: [{id: 'private-expense', title: 'Private receipt', date: '2026-10-04', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'traveller', receiptId: 'private-photo',
      items: [{id: 'private-item', name: 'Lunch', amount: 1000, members: ['traveller']}], tax: 0, tip: 0, discount: 0}],
  }]};
  for (const response of [Response.json({error: 'Sign in'}, {status: 401}), new Response(null, {status: 401}), new Response('Sign in', {status: 401})]) {
    const editor = controller(async () => response);
    editor.applySnapshot({data: saved, revision: 5}, '"saved"');
    assert.equal(editor.ledger.trips[0].expenses[0].receiptId, 'private-photo');
    editor.setError('My unsaved receipt still needs review');
    await editor.load({background: true});
    assert.equal(editor.auth, true);
    assert.equal(editor.profile, null);
    assert.deepEqual(editor.ledger, {trips: []});
    assert.equal(editor.revision, 0);
    assert.equal(editor.refreshKey, 0);
    assert.equal(editor.error, 'My unsaved receipt still needs review');
    assert.equal(editor.loading, false);
  }
});

test('a post-change refresh supersedes an older foreground snapshot as well as background reads', async () => {
  const replies: ((response: Response) => void)[] = [];
  const editor = controller(async () => new Promise(resolve => replies.push(resolve)));
  const old = editor.load();
  const afterJoin = editor.load({fresh:true});
  assert.equal(replies.length,2);
  replies[0](Response.json({data:{trips:[]},revision:1}));
  await old; assert.equal(editor.revision,0);
  replies[1](Response.json({data:{trips:[]},revision:2},{headers:{ETag:'"joined"'}}));
  await afterJoin; assert.equal(editor.revision,2); assert.equal(editor.refreshKey,'"joined"');
});

test('background refresh failures show a separate stale-data message and success clears it', async () => {
  let fail = true;
  const editor = controller(async () => {
    if (fail) throw Error('offline');
    return Response.json({data:{trips:[]},revision:2});
  });
  editor.applySnapshot({data:{trips:[]},revision:1});
  editor.setError('Finish these item shares');
  await editor.load({background:true});
  assert.match(editor.refreshError,/last loaded amounts/);
  assert.equal(editor.error,'Finish these item shares');
  fail=false; await editor.load({background:true});
  assert.equal(editor.refreshError,''); assert.equal(editor.error,'Finish these item shares');
});

 test('unchanged background ledger checks wake private mounted data without replacing the ledger', async () => {
  const editor=controller(async()=>new Response(null,{status:304,headers:{ETag:'"saved"','X-Ledger-Revision':'5'}}));
  const data:Ledger={trips:[]};editor.applySnapshot({data,revision:5},'"saved"');
  await editor.load({background:true});assert.deepEqual(editor.signals,['current-account']);
  assert.equal(editor.ledger,data);assert.equal(editor.loading,false);
});
 test('failed or superseded checks never wake private resources', async () => {
  const editor=controller(async()=>new Response('Unavailable',{status:503}));
  await editor.load({background:true});assert.deepEqual(editor.signals,[]);
});

test('a cross-tab session change reconciles the profile before accepting another account ledger', async () => {
  for (const status of [200, 304]) {
    const response = status === 304
      ? new Response(null, { status, headers: { ETag: '"saved"', 'X-Ledger-Revision': '9', 'X-TripTab-Account': 'other-account' } })
      : Response.json({ data: { trips: [{ id: 'other-private-holiday' }] }, revision: 9 }, { headers: { ETag: '"other"', 'X-TripTab-Account': 'other-account' } });
    const app = controller(async () => response);
    const current: Ledger = { trips: [] };
    app.applySnapshot({ data: current, revision: 5 }, '"saved"');
    const result = await app.load({ background: true });
    assert.equal(result, undefined);
    assert.equal(app.ledger, current);
    assert.equal(app.revision, 5);
    assert.deepEqual(app.signals, []);
    assert.deepEqual(app.profileRefreshes, ['current-account']);
    assert.equal(app.profile?.id, 'current-account');
  }
});

test('a ledger carrying the authenticated account identity still updates inline', async () => {
  const app = controller(async () => Response.json({ data: { trips: [] }, revision: 9 }, { headers: { ETag: '"next"', 'X-TripTab-Account': 'current-account' } }));
  await app.load({ background: true });
  assert.equal(app.revision, 9);
  assert.deepEqual(app.signals, ['current-account']);
  assert.deepEqual(app.profileRefreshes, []);
});

test('initial failure is separate from a stale refresh and clears on retry', async () => {
  let calls = 0;
  const subject = controller(async () => {
    calls++;
    if (calls === 1) return Response.json({error:'Temporary failure'}, {status:503});
    return Response.json({data:{trips:[]},revision:1});
  });
  await subject.load();
  assert.equal(subject.initialLoadFailed, true);
  assert.equal(subject.refreshError, '');
  await subject.load();
  assert.equal(subject.initialLoadFailed, false);
  assert.equal(calls, 2);
});

test('a financial format refusal fences delayed snapshots and subsequent refreshes until reload', async () => {
  let reads = 0;
  const editor = controller(async () => {
    reads++;
    return new Response(null, { status: FINANCIAL_FORMAT_STATUS });
  });
  await editor.load();
  assert.equal(editor.error, FINANCIAL_FORMAT_REFUSAL);
  assert.equal(editor.applySnapshot({ data: { trips: [] }, revision: 42 }, 'old', true), false);
  await editor.load({ background: true, fresh: true });
  assert.equal(reads, 1);
  assert.equal(editor.revision, 0);
  assert.equal(editor.error, FINANCIAL_FORMAT_REFUSAL);
});
