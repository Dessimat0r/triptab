import { transpileWithSharedImports } from './helpers/transpile';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JsxEmit, ModuleKind, ScriptTarget } from 'typescript';
import type { AuditChange } from '../components/activity-panel';
import type { ActivityEvent } from '../lib/store';

// Execute the actual component module and render its real field component.
// Only CSS loading and import locations are adapted for Node; diff logic and
// descriptions remain the same code used by both history interfaces.
const source = await readFile(new URL('../components/activity-panel.tsx', import.meta.url), 'utf8');
const compiled = transpileWithSharedImports(source + '\nexport { changes, ActivityEventDetails, ActivityDetailBody };', {
  compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022, jsx: JsxEmit.ReactJSX },
  sharedImportOverrides: { "./use-live-refresh": new URL("../components/use-live-refresh.ts", import.meta.url).href },
}).outputText
  .replace('import "./activity-details.css";', '')
  .replace('from "@/lib/money-format"', `from ${JSON.stringify(import.meta.resolve('../lib/money-format.ts'))}`)
  .replace('from "@/lib/receipt-scan"', `from ${JSON.stringify(import.meta.resolve('../lib/receipt-scan.ts'))}`);
const renderer = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')) as {
  auditTimestamp(value: unknown, exact?: boolean): string;
  changes(event: ActivityEvent, currency: 'GBP', names: Record<string, string>, accountNames: Record<string, string>): AuditChange[];
  ActivityChanges: ComponentType<{ fields: AuditChange[]; before: boolean; after: boolean }>;
  ActivityEventDetails: ComponentType<HistoryDetailProps>;
  ActivityDetailBody: ComponentType<HistoryDetailProps>;
};
type HistoryDetailProps = { event: ActivityEvent; currency: 'GBP'; memberNames: Record<string, string>; actorMemberNames: Record<string, string> };
const names = { alice: 'Alice', bob: 'Bob' };

test('oversized history tells the reader snapshots are retained and offers the explicit shared entry download', () => {
  const change = event([], []);
  change.before = null; change.after = null; change.snapshotOmitted = true;
  change.snapshotDownload = '/api/activity-entry?tripId=holiday&eventId=earlier-repair';
  const html = renderToStaticMarkup(createElement(renderer.ActivityDetailBody, { event: change, currency: 'GBP', memberNames: names, actorMemberNames: {} }));
  assert.match(html, /too large for this history page/);
  assert.match(html, /They remain saved/);
  assert.match(html, /Download full shared history entry/);
  assert.match(html, /including shared traveller contacts/);
  assert.match(html, /href="\/api\/activity-entry\?tripId=holiday&amp;eventId=earlier-repair"/);
});

test('receipt history explains unresolved prices, independent totals and participant review without changing snapshots', () => {
  const change = event([], []);
  change.entityType = 'draft';
  change.before = null;
  change.after = {
    id: 'expense', currency: 'EUR',
    items: [{ id: 'dinner', name: '', amount: null, members: [], scanSource: { lineIndex: 3, observedText: '2 x Essen ?', confidence: 'low' }, fieldSources: { amount: 'receipt' } }],
    receiptScan: { version: 1, printedSubtotal: null, printedTotal: 1250, printedCurrency: 'EUR', calculatedTotal: 0, status: 'incomplete',
      warnings: [{ code: 'unreadable-amount', itemId: 'dinner' }, { code: 'included-tax-ambiguous', resolved: true }],
      sourceLines: [{ lineIndex: 4, kind: 'tax-summary', observedText: 'VAT included', amount: 150, mappedTo: 'included' }],
      processor: 'openai-api', processedAt: '2026-10-05T12:00:00Z', imageIds: ['photo-1'] },
    fieldSources: { currency: 'receipt', payer: 'user' },
  };
  const original = structuredClone(change);
  const { fields, html } = render(change);
  const scan = fields.find(field => field.label === 'Receipt scan review')!;
  assert.match(scan.after, /Printed subtotal: Not recorded/);
  assert.match(scan.after, /Printed total:.*12\.50/);
  assert.match(scan.after, /Needs review:.*price|Needs review:.*amount/i);
  assert.match(scan.after, /Reviewed:.*tax/i);
  assert.match(scan.after, /VAT included.*1\.50.*included/);
  assert.match(scan.after, /Source images: photo-1/);
  assert.match(html, /Price needs confirmation/);
  assert.match(html, /line 4.*low confidence/);
  assert.match(html, /Observed text: 2 x Essen/);
  assert.match(html, /Receipt field origins/);
  assert.deepEqual(change, original);
});
const question = { id: 'question', role: 'user', text: 'Was service included?', createdAt: '2026-10-04T12:00:00Z', itemId: 'dinner', authorMemberId: 'bob', authorName: 'Bob' };
const assistant = { id: 'answer', role: 'assistant', text: 'Service is already included.', createdAt: '2026-10-04T12:01:00Z', itemId: 'dinner', replyTo: 'question' };
const snapshot = (conversation: Record<string, unknown>[]) => ({ id: 'expense', currency: 'GBP', items: [{ id: 'dinner', name: 'Dinner', amount: 1000, members: ['alice', 'bob'] }], conversation });
function event(before: Record<string, unknown>[], after: Record<string, unknown>[]): ActivityEvent {
  return { id: 'earlier-repair', sequence: 1, tripId: 'holiday', actorId: 'alice-account', actorName: 'Alice',
    createdAt: '2026-10-04T13:00:00Z', entityType: 'expense', entityId: 'expense', action: 'update',
    before: snapshot(before), after: snapshot(after), revision: 2, source: 'web' };
}
function render(change: ActivityEvent) {
  const fields = renderer.changes(change, 'GBP', names, {});
  return { fields, html: renderToStaticMarkup(createElement(renderer.ActivityChanges, { fields, before: true, after: true })) };
}

test('history names a selected icon and background and explains resetting automatic mode', () => {
  const change = event([], []);
  change.before!.icon={symbol:'Coffee',background:'gold'};
  change.after!.icon={symbol:'Palmtree',background:'pink'};
  const original=structuredClone(change);
  assert.deepEqual(render(change).fields,[{label:'Icon & background',before:'Coffee · Gold',after:'Beach · Pink'}]);
  delete change.after!.icon;
  assert.equal(render(change).fields[0].after,'Automatic suggestion');
  assert.deepEqual(change.before,original.before,'history never mutates the saved choice');
});

test('historical assistant-only attribution repair visibly explains the old label without assigning its reply to a human', () => {
  const change = event([question, { ...assistant, authorMemberId: 'alice', authorName: 'Alice' }], [question, assistant]);
  const original = structuredClone(change);
  const { fields, html } = render(change);
  assert.deepEqual(fields.map(field => field.label), ['Assistant attribution corrected']);
  assert.match(fields[0].before, /Incorrectly stored human attribution\nName: Alice\nTraveller: Alice \(traveller alice\)/);
  assert.match(fields[0].after, /ChatGPT\/Codex assistant; no human attribution/);
  assert.notEqual(fields[0].before, fields[0].after);
  for (const description of [fields[0].before, fields[0].after]) {
    assert.match(description, /Reply by ChatGPT\/Codex/);
    assert.match(description, /Service is already included\./);
    assert.match(description, /2026-10-04T12:01:00\.000Z/);
    assert.match(description, /Dinner/);
    assert.match(description, /replying to message question/);
  }
  assert.match(html, /Assistant attribution corrected/);
  assert.doesNotMatch(html, /Reply by Alice|Reply by Bob/);
  assert.deepEqual(change, original, 'history rendering cannot scrub or mutate either raw snapshot');
});

test('body, item context, reply target and role changes remain ordinary message changes', () => {
  const stamped = { ...assistant, authorMemberId: 'alice', authorName: 'Alice' };
  for (const altered of [
    { ...assistant, text: 'Service is charged separately.' },
    { ...assistant, itemId: 'other-item' },
    { ...assistant, replyTo: 'other-question' },
    { ...assistant, role: 'user' },
    { ...assistant, createdAt: '2026-10-04T12:02:00Z' },
  ]) {
    const { fields } = render(event([question, stamped], [question, altered]));
    assert.deepEqual(fields.map(field => field.label), ['Message changed']);
    assert.notEqual(fields[0].before, fields[0].after);
  }
});

test('assistant attribution corrections do not conceal conversation reorders or human author changes', () => {
  const { fields } = render(event([question, { ...assistant, authorName: 'Alice' }], [assistant, question]));
  assert.deepEqual(fields.map(field => field.label), ['Assistant attribution corrected', 'Conversation order']);
  assert.notEqual(fields[1].before, fields[1].after);
  const human = render(event([question], [{ ...question, authorName: 'Earlier Bob' }]));
  assert.deepEqual(human.fields.map(field => field.label), ['Message changed']);
  assert.match(human.html, /Question by Earlier Bob/);
});

test('the correction label requires absent human stamps after the change and safely escapes the stored label', () => {
  const unchanged = render(event([assistant], [assistant]));
  assert.deepEqual(unchanged.fields, []);
  const stillStamped = render(event([{ ...assistant, authorName: 'Alice' }], [{ ...assistant, authorName: 'Bob' }]));
  assert.deepEqual(stillStamped.fields.map(field => field.label), ['Message changed']);
  const correction = render(event([{ ...assistant, authorName: '<img src=x onerror=alert(1)>' }], [assistant]));
  assert.match(correction.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(correction.html, /<img|Reply by &lt;img/);
});

test('closed history details do not inspect or render receipt snapshots', () => {
  const change = event([], []);
  Object.defineProperty(change, 'before', { get() { throw Error('A closed row must not inspect its receipt snapshot'); } });
  Object.defineProperty(change, 'after', { get() { throw Error('A closed row must not inspect its receipt snapshot'); } });
  const html = renderToStaticMarkup(createElement(renderer.ActivityEventDetails, { event: change, currency: 'GBP', memberNames: names, actorMemberNames: {} }));
  assert.match(html, /<details><summary>View changes<\/summary><\/details>/);
  assert.doesNotMatch(html, /activity-changes|activity-identifiers/);
});

test('expanded history details retain every large receipt item and its complete before and after values', () => {
  const change = event([], []);
  change.before = { id: 'expense', currency: 'GBP', items: Array.from({ length: 200 }, (_, index) => ({ id: 'item-' + index, name: 'Before item ' + index, amount: 1000, members: ['alice', 'bob'] })) };
  change.after = { ...change.before, items: (change.before.items as Record<string, unknown>[]).map(item => ({ ...item, name: String(item.name).replace('Before', 'After'), amount: 1200 })) };
  const original = structuredClone(change);
  const html = renderToStaticMarkup(createElement(renderer.ActivityDetailBody, { event: change, currency: 'GBP', memberNames: names, actorMemberNames: {} }));
  assert.equal((html.match(/<dt>Item changed<\/dt>/g) || []).length, 200);
  assert.match(html, /Before item 199/);
  assert.match(html, /After item 199/);
  assert.match(html, /Full line total: £10\.00/);
  assert.match(html, /Full line total: £12\.00/);
  assert.match(html, /2026-10-04T13:00:00\.000Z \(UTC\)/);
  assert.deepEqual(change, original, 'deferred rendering cannot mutate immutable audit snapshots');
});

test('history distinguishes purchased quantities from cost allocations and escapes source text', () => {
  const change = event([], []);
  const item = { id: 'pizza', name: 'Pizza', amount: 800, members: ['alice', 'bob'],
    quantity: { total: 2, label: 'slices', sourceText: '2 x Stck <script>' },
    units: { total: 2, label: 'slices', allocations: { alice: 1.5, bob: 0.5 } } };
  change.before = { id: 'expense', currency: 'GBP', items: [item] };
  change.after = { ...change.before, items: [{ ...item, quantity: { total: 3, label: 'pieces' } }] };
  const original = structuredClone(change);
  const { fields, html } = render(change);
  assert.deepEqual(fields.map(field => field.label), ['Item changed']);
  assert.match(fields[0].before, /Purchased quantity: 2 slices\nReceipt text: 2 x Stck <script>/);
  assert.match(fields[0].after, /Purchased quantity: 3 pieces/);
  for (const detail of [fields[0].before, fields[0].after]) {
    assert.match(detail, /Full line total: £8\.00/);
    assert.match(detail, /Alice \(traveller alice\): 1\.5 slices/);
    assert.match(detail, /Bob \(traveller bob\): 0\.5 slices/);
  }
  assert.match(html, /2 x Stck &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.deepEqual(change, original);
});

test('receipt translation-only history shows original and changed reading names',()=>{
  const change=event([],[]);
  change.before!.items=[{id:'dinner',name:'Acqua',nameLanguage:'it',amount:1000,members:['alice'],translations:{en:{text:'Water',sourceText:'Acqua',pairedText:'Water',sourceLanguage:'it',provenance:'ai'}}}];
  change.after!.items=[{...(change.before!.items as Record<string,unknown>[])[0],translations:{en:{text:'Sparkling water',sourceText:'Acqua',pairedText:'Water',sourceLanguage:'it',provenance:'user'}}}];
  const {fields,html}=render(change);assert.equal(fields.length,1);assert.match(html,/Original language: Italian/);assert.match(html,/English: Water/);assert.match(html,/English: Sparkling water/);assert.match(html,/Translation origin: user/);
});

test('exact audit timestamps keep their UTC form', () => { assert.equal(renderer.auditTimestamp('2026-07-28T00:30:00Z', true), '2026-07-28T00:30:00.000Z (UTC)'); });

test('re-review: History shows the payment-details supplier as recorded and the endorsement by name, never a later name or an account ID', () => {
  const account = 'acct-private-identifier-123';
  const change: ActivityEvent = { id: 'pay', sequence: 2, tripId: 'holiday', actorId: account, actorName: 'Carol',
    createdAt: '2026-10-04T13:00:00Z', entityType: 'member', entityId: 'carol', action: 'update', revision: 3, source: 'web',
    before: { id: 'carol', name: 'Carol', userId: account },
    after: { id: 'carol', name: 'Carol', userId: account, payTo: { monzo: 'carolm' },
      payToSource: { by: 'supplier', name: 'Original', at: '2026-10-04T12:00:00Z', role: 'member' },
      payToEndorsement: { account, name: 'Carol', at: '2026-10-04T13:00:00Z' } } };
  // The supplier's traveller has since been renamed.
  const fields = renderer.changes(change, 'GBP', { ...names, supplier: 'Renamed', carol: 'Carol' }, {});
  const source = fields.find(field => field.label === 'Payment details added by');
  assert.match(source!.after, /^Original \(traveller supplier\) \(traveller\)/);
  assert.doesNotMatch(source!.after, /Renamed/);
  const endorsement = fields.find(field => field.label === 'Payment details confirmed by');
  assert.ok(endorsement, 'the endorsement has its own explicit row');
  assert.match(endorsement!.after, /^Carol’s own account\n/);
  assert.equal(endorsement!.before, 'Not confirmed');
  const html = renderToStaticMarkup(createElement(renderer.ActivityChanges, { fields, before: true, after: true }));
  assert.doesNotMatch(html, /acct-private-identifier-123/, 'the endorsement never exposes the account ID');
});
