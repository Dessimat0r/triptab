// Reproduction for package 1.5: type 1500000 into a VND Amount field one keystroke at a time.
// Usage: npx tsx f5-amount-trace.mts <checkout root>
import { readFile } from 'node:fs/promises';
import * as runtime from 'react/jsx-runtime';
import { t } from '../../../../../lib/ui-language';
import { createSourceFile, isFunctionDeclaration, JsxEmit, ModuleKind, ScriptKind, ScriptTarget, transpileModule } from 'typescript';
const root = process.argv[2];
const source = await readFile(`${root}/components/trip-app.tsx`, 'utf8');
const syntax = createSourceFile('x.tsx', source, ScriptTarget.Latest, true, ScriptKind.TSX);
const decl: any = syntax.statements.find(s => isFunctionDeclaration(s) && s.name?.text === 'Amount');
const parser = (await readFile(`${root}/lib/amount-text.ts`, 'utf8')).replace(/export (function|const)/g, '$1');
const js = transpileModule(parser + '\n' + decl.getText(syntax) + '\nmodule.exports = Amount;', {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, jsx: JsxEmit.ReactJSX}}).outputText;
let value: number | null = 0, text: any; const sent: any[] = [];
const loaded: any = {exports: {}};
new Function('require','module','exports','useState','useEffect','useId','useContext','AmountProblems','amountLimitMessage','uiText', js)(() => runtime, loaded, loaded.exports,
  (n: any) => { if (text === undefined) text = n; return [text, (x: any) => { text = x; }]; }, () => {}, () => 'x', () => null, null, () => '', t);
const input = () => { const r = loaded.exports({value, nullable: false, label: 'Amount', currency: 'VND', onChange(n: any) { value = n; sent.push(n); }}); return r.type?.toString().includes('Fragment') || r.props.children?.length ? [].concat(r.props.children)[0] : r; };
let typed = '';
for (const ch of '1500000') { typed += ch; input().props.onChange({target: {value: typed}}); console.log(`typed ${typed.padEnd(8)} -> field shows ${JSON.stringify(input().props.value).padEnd(10)} stored amount ${value} hundredths`); }
input().props.onBlur({target: {}}); console.log(`after blur -> field shows ${JSON.stringify(input().props.value)}, stored amount ${value} hundredths (₫${(value as number) / 100})`);
