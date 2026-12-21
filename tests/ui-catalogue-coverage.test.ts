import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { getUiCatalog } from '../lib/ui-language';

const core = [
  'trip-app', 'expense-item-row', 'adjustment-editor', 'receipt-scan-review',
  'trip-details', 'auth-panel', 'payment-editor',
];
const languages = ['es', 'fr', 'de'] as const;
const human = (text: string) => /\p{L}/u.test(text);
const attributes = new Set(['aria-label', 'placeholder', 'title', 'alt']);
const catalogue = Object.fromEntries(languages.map(language => [language, getUiCatalog(language)])) as Record<typeof languages[number], Readonly<Record<string, string>>>;

// Use syntax nodes, not a string regex, so placeholders, escaped quotes and
// multiline copy are read as the compiler sees them. Runtime/dynamic copy
// still needs linguistic review; this test deliberately covers static copy.
function scan(): string[] {
  const issues = new Set<string>();
  for (const file of core) {
    const path = `components/${file}.tsx`;
    const src = ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function raw(text: string) {
      const compact = text.trim().replace(/\s+/g, ' ');
      if (human(compact)) issues.add(`${path} · raw · ${compact}`);
    }
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'uiText') {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteralLike(arg)) {
          const key = arg.text.trim();
          const missing = human(key) ? languages.filter(language =>
            !Object.hasOwn(catalogue[language], key) || !catalogue[language][key].trim()
          ) : [];
          if (missing.length) issues.add(`${path} · ${missing.join('/')} · ${key}`);
        }
      }
      if (ts.isJsxText(node)) raw(node.getText());
      if (ts.isJsxAttribute(node) && attributes.has(node.name.getText())) {
        const value = node.initializer;
        if (value && ts.isStringLiteral(value)) raw(value.text);
        if (value && ts.isJsxExpression(value) && value.expression && ts.isStringLiteralLike(value.expression)) raw(value.expression.text);
      }
      node.forEachChild(visit);
    }
    visit(src);
  }
  return [...issues].sort();
}

const current = scan();
if (process.argv.includes('--print-current-debt')) {
  process.stdout.write(JSON.stringify(current, null, 2) + '\n');
} else {
  test('core screens do not regress their beta translation coverage', () => {
    const known = JSON.parse(readFileSync(new URL('./fixtures/ui-catalogue-debt.json', import.meta.url), 'utf8')) as string[];
    assert.deepEqual(known, [...new Set(known)].sort(), 'Keep the known debt sorted and unique');
    function entries(rows: string[]) {
      return new Set(rows.flatMap(row => {
        const [path, scopes, ...parts] = row.split(' · ');
        const copy = parts.join(' · ');
        return scopes.split('/').map(scope => `${path} · ${scope} · ${copy}`);
      }));
    }
    const expected = entries(known), reported = entries(current);
    assert.deepEqual([...reported].filter(issue => !expected.has(issue)), [], 'Translate new or changed UI copy in es/fr/de; do not baseline it');
    assert.deepEqual([...expected].filter(issue => !reported.has(issue)), [], 'Remove retired entries from the debt fixture when copy is translated or removed');
  });
}
