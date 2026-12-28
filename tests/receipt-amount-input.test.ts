import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as React from 'react';
import * as runtime from 'react/jsx-runtime';
import { t } from '../lib/ui-language';
import { amountLimitMessage } from '../lib/amount-limit';
import { formatMoneyInput } from '../lib/money-format';
import { createSourceFile, isFunctionDeclaration, JsxEmit, ModuleKind, ScriptKind, ScriptTarget, transpileModule } from 'typescript';
const source = await readFile(new URL('../components/trip-app.tsx', import.meta.url), 'utf8');
const syntax = createSourceFile('trip-app.tsx', source, ScriptTarget.Latest, true, ScriptKind.TSX);
const declaration = syntax.statements.find(statement => isFunctionDeclaration(statement) && statement.name?.text === 'Amount');
// The parser is shared from lib so the discount editor uses the same rules.
const parserSource = (await readFile(new URL('../lib/amount-text.ts', import.meta.url), 'utf8')).replace(/export (function|const)/g, '$1');
assert(declaration);
const compiled = transpileModule(parserSource + '\n' + declaration.getText(syntax) + '\nmodule.exports = Amount; module.exports.parseAmountText = parseAmountText;', {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, jsx: JsxEmit.ReactJSX}}).outputText;
function control(initial: number | null, nullable: boolean, currency = 'GBP') {
  let value = initial, hookIndex = 0;
  const states: unknown[] = [];
  const changes: (number | null)[] = [];
  const hooks = {useEffect() {}, useId() {return 'test';}, useContext() {return null;}, useRef(initial: unknown) {return {current: initial};}, useState(next: unknown) {const slot = hookIndex++; if (slot >= states.length) states[slot] = next; return [states[slot], (next: unknown) => {states[slot] = typeof next === "function" ? next(states[slot]) : next;}];}};
  const loaded = {exports: {} as (props: {value: number | null; nullable: boolean; label: string; currency?: string; onChange(value: number | null): void}) => React.ReactElement<Record<string, unknown>>};
  new Function('require', 'module', 'exports', 'useState', 'useEffect', 'useId', 'useContext', 'useRef', 'AmountDrafts', 'amountLimitMessage', 'uiText', 'formatMoneyInput', compiled)(() => runtime, loaded, loaded.exports, hooks.useState, hooks.useEffect, hooks.useId, hooks.useContext, hooks.useRef, null, amountLimitMessage, t, formatMoneyInput);
  const parts = () => {
    hookIndex = 0;
    const rendered = loaded.exports({value, nullable, label: 'Full line total', currency, onChange(next) {value = next; changes.push(next);}});
    return (rendered.type === React.Fragment ? React.Children.toArray(rendered.props.children as React.ReactNode) : [rendered]) as React.ReactElement<Record<string, unknown>>[];
  };
  const input = () => parts()[0];
  return {change(next: string) {(input().props.onChange as (event: unknown) => void)({target: {value: next}});}, blur() {(input().props.onBlur as () => void)();},
    get placeholder() {return input().props.placeholder;}, get value() {return value;}, get text() {return input().props.value;}, get invalid() {return input().props['aria-invalid'];},
    get message() {return parts()[1]?.props.children as string | undefined;}, get describedBy() {return input().props['aria-describedby'];}, changes};
}

test('unreadable price stays unknown through empty and bare decimal input and blur', () => {
  const amount = control(null, true); assert.equal(amount.text, '');
  amount.change('.'); assert.equal(amount.value, null); amount.blur(); assert.equal(amount.text, '');
  amount.change(''); amount.blur(); assert.equal(amount.value, null);
  assert(amount.changes.every(value => value === null), 'unknown cannot be silently converted to a zero-priced receipt line');
});

test('a genuine zero line remains distinct from an unreadable price', () => {
  const amount = control(null, true); amount.change('0'); amount.blur();
  assert.equal(amount.value, 0); assert.equal(amount.text, '0.00');
});

test('malformed or nonfinite paste is refused without poisoning reconciliation', () => {
  const amount = control(1200, true);
  for (const text of ['NaN', 'Infinity', '-1.00']) amount.change(text);
  assert.equal(amount.value, 1200); assert.equal(amount.text, '12.00'); assert.deepEqual(amount.changes, []);
  amount.change('1000000.00'); assert.equal(amount.value, 100000000);
});

test('an amount above the limit keeps the typed text, is marked invalid and names the limit in its currency', () => {
  const amount = control(null, false, 'VND');
  amount.change('1500000');
  assert.equal(amount.text, '1500000', 'every typed digit stays visible');
  assert.equal(amount.invalid, true);
  assert.match(String(amount.message), /₫1,000,000/);
  assert.equal(amount.message, amountLimitMessage('VND'));
  assert(amount.describedBy, 'the message is attached to the field for assistive technology');
  assert.deepEqual(amount.changes, [], 'no different amount is sent to the editor');
  amount.blur();
  assert.equal(amount.text, '1500000', 'leaving the field does not revert it');
  assert.equal(amount.invalid, true);
  assert.deepEqual(amount.changes, []);
});

test('the limit is exact: the maximum is accepted and one hundredth above it is not', () => {
  const at = control(0, false, 'GBP'); at.change('1000000.00');
  assert.equal(at.value, 100000000); assert.equal(at.invalid, false); assert.equal(at.message, undefined);
  const above = control(0, false, 'GBP'); above.change('1000000.01');
  assert.equal(above.text, '1000000.01'); assert.equal(above.invalid, true); assert.equal(above.value, 0); assert.deepEqual(above.changes, []);
  assert.match(String(above.message), /£1,000,000\.00/);
  // One whole unit above, in a currency with no minor unit.
  const whole = control(0, false, 'VND'); whole.change('1000000'); assert.equal(whole.value, 100000000); assert.equal(whole.invalid, false);
  const over = control(0, false, 'VND'); over.change('1000001'); assert.equal(over.invalid, true); assert.equal(over.text, '1000001');
  assert.equal(control(0, false, 'EUR').message, undefined);
});

test('large pasted values are kept whole and never wrap to a smaller amount', () => {
  for (const pasted of ['9'.repeat(400), '99999999999999999999', '1000000000000000.00', '100000000000', '1000000,01']) {
    const amount = control(1200, false, 'EUR'); amount.change(pasted);
    assert.equal(amount.text, pasted); assert.equal(amount.invalid, true); assert.equal(amount.value, 1200); assert.deepEqual(amount.changes, []);
  }
});

test('correcting an over-limit entry restores a normal field and sends only the corrected amount', () => {
  const amount = control(1200, false, 'VND');
  amount.change('1500000'); assert.equal(amount.invalid, true);
  amount.change('150000'); assert.equal(amount.invalid, false); assert.equal(amount.message, undefined);
  assert.equal(amount.value, 15000000); assert.deepEqual(amount.changes, [15000000]);
  amount.blur(); assert.equal(amount.text, '150000');
});

test('editing a valid amount into an invalid one keeps what was typed rather than the stored value', () => {
  const amount = control(2500, false, 'GBP');
  assert.equal(amount.text, '25.00');
  amount.change('25000000'); // a stray extra digit: 250,000.00 becomes 25,000,000
  assert.equal(amount.text, '25000000'); assert.equal(amount.invalid, true);
  assert.equal(amount.value, 2500, 'the earlier value is untouched, so the editor must refuse to save it');
  assert.deepEqual(amount.changes, []);
  amount.change(''); assert.equal(amount.invalid, false); assert.equal(amount.value, 0);
});

test('whole-unit and two-decimal currencies share one limit of 1,000,000 whole units', () => {
  for (const currency of ['VND', 'JPY', 'KRW', 'ISK', 'CLP', 'GBP', 'EUR', 'USD']) {
    const amount = control(0, false, currency);
    amount.change('1000000'); assert.equal(amount.invalid, false, currency);
    amount.change('1000000.01'); assert.equal(amount.invalid, true, currency);
    assert.equal(amount.message, amountLimitMessage(currency));
  }
});

test('unfinished adjustment decimal retains its earlier finite value on blur', () => {
  const amount = control(250, false); amount.change('.'); amount.blur();
  assert.equal(amount.value, 250); assert.equal(amount.text, '2.50');
  assert(amount.changes.every(value => value === null || Number.isSafeInteger(value)));
});

test('focus, blur and equivalent decimal formatting never manufacture human confirmation', () => {
  const amount=control(1200,true); amount.blur(); amount.change('12.0'); amount.blur();
  assert.deepEqual(amount.changes,[]);
  amount.change('12.01'); amount.blur();
  assert.deepEqual(amount.changes,[1201]);
});

test('a decimal comma is a decimal separator, typed or pasted, and never a silent factor of 100', () => {
  const typed = control(0, false);
  for (const text of ['1', '12', '12,', '12,5', '12,50']) typed.change(text);
  assert.equal(typed.value, 1250); typed.blur(); assert.equal(typed.text, '12.50');
  const pasted = control(0, false); pasted.change('12,50'); assert.equal(pasted.value, 1250);
  const dotted = control(0, false); dotted.change('12.50'); assert.equal(dotted.value, 1250);
});

test('ambiguous grouped or signed amounts are refused rather than reinterpreted', () => {
  const amount = control(1250, false);
  for (const text of ['1,234.56', '1.234,56', '12,5,0', '12,505', '-12,50', '12 50']) amount.change(text);
  assert.equal(amount.value, 1250); assert.equal(amount.text, '12.50'); assert.deepEqual(amount.changes, []);
});

test('a required amount of zero shows an empty field so typing starts a new number', () => {
  const amount = control(0, false); assert.equal(amount.text, '');
  amount.change('7'); assert.equal(amount.value, 700);
  amount.change(''); assert.equal(amount.value, 0); amount.blur(); assert.equal(amount.text, '');
});

test('whole-unit expense controls show exact whole-unit entry text without rounding historical fractions', () => {
  const yen = control(70000, false, 'JPY');
  assert.equal(yen.text, '700');
  assert.equal(yen.placeholder, '0');
  yen.blur(); assert.equal(yen.text, '700'); assert.deepEqual(yen.changes, []);
  const legacy = control(70001, false, 'JPY');
  assert.equal(legacy.text, '700.01');
  legacy.blur(); assert.equal(legacy.text, '700.01'); assert.deepEqual(legacy.changes, []);
  assert.equal(control(0, false, 'GBP').placeholder, '0.00');
});
