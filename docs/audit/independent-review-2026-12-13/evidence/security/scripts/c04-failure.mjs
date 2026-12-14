// C04: bundle the real lib/store.ts with 'cloudflare:workers' replaced by an empty env (no D1/R2 bindings),
// then pass storage-style errors to the real failure() mapper. Messages marked (simulated) are synthetic.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
const out = '/tmp/claude-0/s/551615784971/scratchpad/c04-store-bundle.mjs';
await build({ entryPoints: ['/home/user/triptab/lib/store.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
  plugins: [{ name: 'cfw', setup(b) {
    b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cfw', namespace: 'cfw' }));
    b.onLoad({ filter: /.*/, namespace: 'cfw' }, () => ({ contents: 'export const env = {}; export const waitUntil = () => {};', loader: 'js' }));
  } }] });
const store = await import(out);
const lines = [];
const show = async (label, e) => { const r = store.failure(e); lines.push(`${label.padEnd(60)} -> HTTP ${r.status} ${await r.text()}`); };
for (const [label, fn] of [['db() with no D1 binding (real code path)', () => store.db()], ['bucket() with no R2 binding (real code path)', () => store.bucket()]]) {
  try { fn(); lines.push(label + ' did not throw'); } catch (e) { await show(label, e); }
}
for (const m of ['D1_ERROR: database is locked: SQLITE_BUSY (simulated)', 'Network connection lost. (simulated)', 'D1_ERROR: Exceeded maximum DB size (simulated)', 'R2 put failed: 503 (simulated)']) await show(m, new Error(m));
await show('TypeError programming bug (simulated)', new TypeError("Cannot read properties of undefined (reading 'x')"));
console.log(lines.join('\n'));
writeFileSync(new URL('../logs/c04-failure.log', import.meta.url), lines.join('\n') + '\n');
