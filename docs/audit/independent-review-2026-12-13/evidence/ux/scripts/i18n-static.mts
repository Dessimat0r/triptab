// Static coverage: every literal uiText("...")/uiText('...') key in components/ vs the es/fr/de catalogues.
// Also counts JSX text literals in components that bypass uiText entirely (heuristic: >Capitalised words< between tags).
import fs from 'node:fs';
import path from 'node:path';
import { getUiCatalog } from '../../../../../../lib/ui-language.ts';
const dir = '/home/user/triptab/components';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.tsx'));
const keys = new Map<string, string[]>();
const raw: { file: string; line: number; text: string }[] = [];
for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  for (const m of src.matchAll(/uiText\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)) {
    const k = m[2].replace(/\\'/g, "'").replace(/\\"/g, '"').trim();
    if (!k || m[1] === '`') continue;
    if (!keys.has(k)) keys.set(k, []);
    const line = src.slice(0, m.index).split('\n').length;
    keys.get(k)!.push(`${f}:${line}`);
  }
  src.split('\n').forEach((l, i) => {
    for (const m of l.matchAll(/>\s*([A-Z][a-z]+(?: [a-z][a-z’']+){1,8}[.?]?)\s*</g)) raw.push({ file: f, line: i + 1, text: m[1] });
  });
}
const report: Record<string, unknown> = { totalKeys: keys.size };
for (const lang of ['es', 'fr', 'de'] as const) {
  const cat = getUiCatalog(lang);
  const missing = [...keys.keys()].filter(k => !Object.hasOwn(cat, k));
  report[lang] = { missing: missing.length, examples: missing.slice(0, 0) };
}
const cat = getUiCatalog('fr');
const missingFr = [...keys.entries()].filter(([k]) => !Object.hasOwn(cat, k));
report.missingInFrenchSample = missingFr.filter(([k]) => /^[A-Z]/.test(k)).slice(0, 60).map(([k, refs]) => `${k}  @ ${refs[0]}`);
report.rawJsxLiteralCount = raw.length;
report.rawJsxSample = raw.slice(0, 40).map(r => `${r.file}:${r.line} ${r.text}`);
console.log(JSON.stringify(report, null, 2));
