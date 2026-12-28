import assert from 'node:assert/strict';
import test from 'node:test';
import { isUiLanguage, setUiLanguage, t } from '../lib/ui-language';
import { SPANISH_UI } from '../lib/ui-spanish';
import { FRENCH_UI } from '../lib/ui-french';
import { GERMAN_UI } from '../lib/ui-german';
import { getUiCatalog, getUiLocale, translateUi } from '../lib/ui-language';
import copy from '../lib/ui-copy.json' with { type: 'json' };
import { formatMoney } from '../lib/money-format';
import { formatCalendarDate, localTimestamp } from '../lib/dates';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('all three translated interfaces cover the same labels and preserve spacing and unknown names', (context) => {
  context.after(() => setUiLanguage('en'));
  for (const [language, catalog, expense] of [
    ['es', SPANISH_UI, 'Añadir gasto'],
    ['fr', FRENCH_UI, 'Ajouter une dépense'],
    ['de', GERMAN_UI, 'Ausgabe hinzufügen'],
  ] as const) {
    assert.deepEqual(
      Object.keys(catalog).sort(),
      Object.keys(SPANISH_UI).sort(),
    );
    setUiLanguage(language);
    assert.equal(t('Add expense'), expense);
    assert.equal(t(' Add expense '), ` ${expense} `);
    assert.equal(t('Dinner at the river'), 'Dinner at the river');
    assert.equal(t('Alice'), 'Alice');
  }
  assert.ok(isUiLanguage('fr'));
  assert.ok(isUiLanguage('de'));
  assert.equal(isUiLanguage('unsupported'), false);
});

test('translated templates keep names and literal placeholder text intact', () => {
  const name = 'Alice {count} $&';
  assert.equal(translateUi('{count} expenses waiting to sync for {name}.', 'fr', { count: 3, name }), `3 dépenses en attente de synchronisation pour ${name}.`);
  assert.equal(translateUi('  Add expense  ', 'de'), '  Ausgabe hinzufügen  ');
  assert.equal(translateUi('Dinner at the river', 'es'), 'Dinner at the river');
  assert.equal(translateUi('constructor', 'de'), 'constructor');
  assert.equal(translateUi('This holiday has room for 7 more expenses.', 'de'), 'Diese Reise bietet Platz für 7 weitere Ausgaben.');
});

test('every extended translation retains the same parameter slots as its source', () => {
  const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  const seen = new Set<string>();
  for (const [source, ...translations] of copy) {
    assert(!seen.has(source), `Duplicate interface copy: ${source}`);
    seen.add(source);
    assert.equal(translations.length, 3);
    for (const translated of translations) {
      assert(translated.trim());
      assert.deepEqual(slots(translated), slots(source), source);
    }
  }
});

test('display formatting follows the interface language while transaction timestamps retain their saved form', context => {
  context.after(() => setUiLanguage('en'));
  for (const language of ['es', 'fr', 'de'] as const) {
    setUiLanguage(language);
    assert.equal(getUiLocale(), language);
    assert.equal(formatMoney(12345, 'EUR'), new Intl.NumberFormat(language, { style: 'currency', currency: 'EUR' }).format(123.45));
    assert.equal(formatCalendarDate('2026-10-09'), new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date('2026-10-09T00:00:00Z')));
    assert.equal(localTimestamp(new Date('2026-10-09T12:34:00Z'), 'UTC'), '2026-10-09T12:34');
  }
});

test('the public offline form shares translations and preserves interpolated account names', () => {
  const script = readFileSync(new URL('../public/offline-language.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../public/offline.html', import.meta.url), 'utf8');
  for (const language of ['es', 'fr', 'de'] as const) {
    const elements = [...html.matchAll(/data-ui="([^"]+)"/g)].map(match => ({ dataset: { ui: match[1] }, textContent: '' }));
    const context = vm.createContext({ document: { documentElement: { lang: '' }, querySelectorAll: () => elements }, localStorage: { getItem: () => language } });
    vm.runInContext(script, context);
    const catalog = getUiCatalog(language);
    for (const element of elements) assert.equal(element.textContent, catalog[element.dataset.ui]);
    assert.equal(context.document.documentElement.lang, language);
    assert.equal(context.TripTabUi.t('{count} expenses waiting to sync for {name}.', { count: 2, name: 'Alice {count}' }), translateUi('{count} expenses waiting to sync for {name}.', language, { count: 2, name: 'Alice {count}' }));
  }
});

test('all dedicated bill interface strings exist in Spanish, French and German', () => {
  const sources = new Set<string>();
  for (const file of ['bill-start.tsx', 'bill-view.tsx', 'bill-people.tsx']) {
    const source = readFileSync(new URL(`../components/${file}`, import.meta.url), 'utf8');
    for (const match of source.matchAll(/uiText\((["'])(.*?)\1/g)) sources.add(match[2].trim());
  }
  for (const text of ['Open bill', 'Confirm history & join bill', 'Shared bill ledger, saved securely.', 'Bill activity', 'This person is no longer on the bill.', 'Enter a bill name between 1 and 100 characters.', 'Only the bill owner can delete it.', 'The bill owner can invite people to join this bill.']) sources.add(text);
  for (const language of ['es', 'fr', 'de'] as const) {
    const catalog = getUiCatalog(language);
    for (const source of sources) {
      assert.ok(Object.hasOwn(catalog, source), `${language}: ${source}`);
      assert.ok(catalog[source].trim(), `${language}: ${source}`);
    }
  }
});

test('summary payment counts translate singular and plural without interpolating English nouns', () => {
  for (const [language, one, many] of [
    ['es', '1 pago sugerido', '3 pagos sugeridos'],
    ['fr', '1 paiement suggéré', '3 paiements suggérés'],
    ['de', '1 vorgeschlagene Zahlung', '3 vorgeschlagene Zahlungen'],
    ['en', '1 suggested payment', '3 suggested payments'],
  ] as const) {
    assert.equal(translateUi('{count} suggested payment', language, { count: 1 }), one);
    assert.equal(translateUi('{count} suggested payments', language, { count: 3 }), many);
  }
});

test('receipt review localises warnings and missing-price counts without interpreting receipt values', () => {
  for (const [language, currency, one, many] of [
    ['es', 'Moneda leída como EUR', '· falta 1 precio', '· faltan 2 precios'],
    ['fr', 'Devise lue : EUR', '· 1 prix manquant', '· 2 prix manquants'],
    ['de', 'Erkannte Währung: EUR', '· 1 fehlender Preis', '· 2 fehlende Preise'],
  ] as const) {
    assert.equal(translateUi('Currency read as {value0}', language, { value0: 'EUR' }), currency);
    assert.equal(translateUi('· {value0} missing price', language, { value0: 1 }), one);
    assert.equal(translateUi('· {value0} missing prices', language, { value0: 2 }), many);
    const catalog = getUiCatalog(language);
    for (const warning of ['Item price is unreadable', 'Possible duplicate receipt lines', 'Unresolved discount, refund or charge', 'Tax may already be included', 'Receipt image may be incomplete', 'Receipt detail needs checking', 'Original currency needs confirmation', 'The itemised total differs from the printed total. Saving is blocked until you reconcile the difference or record an exception.']) {
      assert.ok(catalog[warning] && catalog[warning] !== warning, `${language}: ${warning}`);
    }
    const literal = 'Café {value0} 7,50 €';
    const summary = translateUi('Printed total not readable — saving the itemised {value0}', language, { value0: literal });
    assert.ok(summary.includes(literal));
  }
});

test('dynamic receipt states, location hints and image warnings have actual translated catalogue entries',()=>{
  const keys=[
    'Reading receipt with AI…','Reading receipt with ChatGPT…','You can leave this screen; the items appear when ready.',
    'Cancel upload','Receipt location','Use current location','Your position is unavailable. Enter a place or leave it to the receipt.',
    'This photo has little detail. Check that small receipt prices are readable, or take a closer photo.',
    'This large photo needed substantial resizing. Check the stored image for readable text before processing it.',
    'This photo looks almost blank or has very little contrast. Check that it shows the complete receipt.',
    'Save holiday details','Shared holiday ledger, saved securely.',
  ];
  for(const language of ['es','fr','de'] as const){
    const catalogue=getUiCatalog(language);
    for(const key of keys) {
      assert.ok(catalogue[key]?.trim(),`Missing ${language}: ${key}`);
      assert.notEqual(catalogue[key],key);
    }
  }
});

test('receipt language tools localise complete messages, including singular and plural actions',()=>{
  for(const [locale,language,one,many,name] of [
    ['es','inglés','Traducir el nombre que falta al inglés','Traducir los 3 nombres que faltan al inglés','Nombre del artículo 2 en inglés'],
    ['fr','anglais','Traduire le nom manquant en anglais','Traduire les 3 noms manquants en anglais','Nom de l’article 2 en anglais'],
    ['de','Englisch','Fehlenden Namen ins Englisch übersetzen','3 fehlende Namen ins Englisch übersetzen','Name von Posten 2 (Englisch)'],
  ] as const){
    assert.equal(translateUi('Translate missing name to {language}',locale,{language}),one);
    assert.equal(translateUi('Translate {count} missing names to {language}',locale,{count:3,language}),many);
    assert.equal(translateUi('Item {index} {language} name',locale,{index:2,language}),name);
    assert.notEqual(translateUi('Unable to translate this name.',locale),'Unable to translate this name.');
  }
  const name='English {index}';
  assert.equal(translateUi('Item {index} {language} name','en',{index:2,language:name}),'Item 2 English {index} name');
});

test('sign-out warning translates all local draft and offline inspection safety messages',()=>{
  const warning='Signing out removes local payment and receipt drafts, pending receipt uploads, and edits to saved expenses for this account, including copies in other tabs. Save or sync anything you want to keep first.';
  for(const locale of ['es','fr','de'] as const){
    for(const key of [warning,'Pending offline expenses and photos could not be checked. They may remain on this device.',
      'Some local recovery copies could not be checked and may remain on this device.','Verified unsaved manual expense drafts on this device will also be removed. Older or other-tab copies that cannot be verified may remain.','Continue signing out?',
      'Your account changed before signing out. Reopen settings and try again.']){
      assert.notEqual(translateUi(key,locale),key);
    }
    const count=translateUi('Unsynced offline expenses, drafts or photos on this device: {count}.',locale,{count:3});
    assert.match(count,/3/);assert.doesNotMatch(count,/Unsynced|\{count\}/);
  }
});

test('financial confirmation templates preserve participant names, dates and amounts literally', () => {
  const name = 'Sam {to}', other = 'Gary $&', amount = '6,20 £', date = '2026-11-06';
  const remove = 'Remove the recorded payment of {amount} from {from} to {to}? It will remain in activity history.';
  const compare = 'The saved payment changed to {oldFrom} paid {oldTo} {oldAmount} on {oldDate}. Your version records {from} paid {to} {amount} on {date}. Replace the saved payment with your version?';
  for (const language of ['es', 'fr', 'de'] as const) {
    const text = translateUi(remove, language, { amount, from: name, to: other });
    assert.ok(text.includes(name) && text.includes(other) && text.includes(amount));
    assert.doesNotMatch(text, /Remove the recorded payment/);
    const difference = translateUi(compare, language, { oldFrom: name, oldTo: other, oldAmount: amount, oldDate: date,
      from: other, to: name, amount: '7,30 £', date: '2026-11-07' });
    for (const literal of [name, other, amount, '7,30 £', date, '2026-11-07']) assert.ok(difference.includes(literal), language);
    assert.doesNotMatch(difference, /The saved payment changed/);
  }
});
