import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

// These exact, pinned framework-generated sidecars are data files, not new
// runtime dependencies. Refuse missing files, executable code and unexpected
// shapes instead of relying on an import name seen during bundle analysis.
// This diagnostic never imports/evaluates generated code or prints file paths.
const sidecars = {
  '__vite_rsc_assets_manifest.js': ['bootstrapScriptContent', 'clientReferenceDeps', 'serverResources'],
  'vinext-client-assets.js': ['appBootstrapPreinitModules', 'lazyChunks', 'dynamicPreloads'],
};

export function verifyGeneratedAssets(dist) {
  const reports = [];
  for (const environment of ['server', 'server/ssr']) {
    for (const [name, keys] of Object.entries(sidecars)) {
      let source;
      try { source = readFileSync(join(dist, environment, name), 'utf8'); }
      catch { throw Error('Missing or unreadable generated asset sidecar: ' + name); }
      const match = /^export default\s+([\s\S]*?);?\s*$/.exec(source);
      if (!match) throw Error('Expected framework-generated JSON sidecar: ' + name);
      let data;
      try { data = JSON.parse(match[1]); } catch { throw Error('Non-JSON generated asset sidecar: ' + name); }
      if (!data || typeof data !== 'object' || Array.isArray(data) || keys.some(key => !Object.hasOwn(data, key)))
        throw Error('Unexpected generated asset sidecar shape: ' + name);
      reports.push({ environment, name, sha256: createHash('sha256').update(source).digest('hex'), fields: Object.keys(data).sort() });
    }
  }
  return reports;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.stdout.write(JSON.stringify(verifyGeneratedAssets(resolve(process.argv[2] ?? 'dist')), null, 2) + '\n');
}
