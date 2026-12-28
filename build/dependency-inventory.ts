import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

const packageName = /^(?:@[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;

type BundleEntry = {
  type: string;
  modules?: Record<string, { renderedLength?: number }>;
  imports?: readonly string[];
  dynamicImports?: readonly string[];
};

// A nested dependency may sit in an npm or pnpm store. The last real
// node_modules segment identifies the package that supplied the module.
export function modulePackage(id: string): string | undefined {
  const path = id.replaceAll('\\', '/').split('?')[0];
  const matches = [...path.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
  return matches.map(match => match[1]).filter(name => packageName.test(name)).at(-1);
}

// Zod 4 still ships a v3 compatibility API in the package. Report only
// known subpath families, never raw module paths; a package-name-only
// inventory cannot establish which API family is actually emitted.
function zodFamily(subpath: string): string {
  if (!subpath || /^index\.[cm]?js$/.test(subpath)) return 'root';
  if (/^v3(?:\/|$)/.test(subpath)) return 'v3';
  if (/^v4(?:\/|$)/.test(subpath)) return 'v4';
  if (/^(?:v4-mini|mini)(?:\/|$)/.test(subpath)) return 'v4-mini';
  return 'other';
}

export function bundleDependencyInventory(bundle: Readonly<Record<string, BundleEntry>>) {
  const rendered = new Set<string>(), zeroLength = new Set<string>(), external = new Set<string>();
  const generated = new Set<string>(), renderedZodFamilies = new Set<string>(), externalZodFamilies = new Set<string>();
  let chunks = 0, unclassifiedDependencyModules = 0, unclassifiedExternalImports = 0;
  for (const entry of Object.values(bundle)) {
    if (entry.type !== 'chunk') continue;
    chunks++;
    for (const [id, module] of Object.entries(entry.modules ?? {})) {
      const name = modulePackage(id);
      if (!name) {
        if (id.replaceAll('\\', '/').includes('/node_modules/')) unclassifiedDependencyModules++;
        continue;
      }
      (module.renderedLength === 0 ? zeroLength : rendered).add(name);
      if (name === 'zod' && module.renderedLength !== 0) {
        const path = id.replaceAll('\\', '/').split('?')[0];
        const marker = 'node_modules/zod/';
        const index = path.lastIndexOf(marker);
        renderedZodFamilies.add(index < 0 ? 'other' : zodFamily(path.slice(index + marker.length)));
      }
    }
    for (const specifier of [...entry.imports ?? [], ...entry.dynamicImports ?? []]) {
      // Chunk names and file URLs are output-internal; bare package names and
      // runtime built-ins are the external edges. Do not record absolute paths.
      if (Object.hasOwn(bundle, specifier)) continue;
      // The two pinned build plugins supply these generated sidecars after
      // analysis. Keep exact identifiers separate, never hide arbitrary
      // relative paths, URLs or other virtual modules.
      if (specifier === 'virtual:vite-rsc/assets-manifest' || specifier === './vinext-client-assets.js') {
        generated.add(specifier);
        continue;
      }
      const name = specifier.match(/^(?:(?:node|cloudflare):[a-zA-Z0-9_-]+|(?:@[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*)(?=\/|$)/)?.[0];
      if (name) {
        external.add(name);
        if (name === 'zod') externalZodFamilies.add(zodFamily(specifier.slice(3).replace(/^\//,'')));
      }
      else unclassifiedExternalImports++;
    }
  }
  return {
    chunks,
    renderedPackages: [...rendered].sort(),
    zeroLengthPackages: [...zeroLength].filter(name => !rendered.has(name)).sort(),
    externalImports: [...external].sort(),
    generatedAssetImports: [...generated].sort(),
    renderedZodFamilies: [...renderedZodFamilies].sort(),
    externalZodFamilies: [...externalZodFamilies].sort(),
    unclassifiedDependencyModules,
    unclassifiedExternalImports,
  };
}

/**
 * Opt-in evidence for the exact build, outside the public bundle. No module
 * paths, code, environment values, credentials or user data are recorded.
 * Presence is not proof of vulnerable-code reachability; absence must also
 * consider external edges and unclassified virtual/prebundled modules.
 */
export function dependencyInventory(directory: string): Plugin {
  const lockfileSha256 = createHash('sha256').update(readFileSync(new URL('../package-lock.json', import.meta.url))).digest('hex');
  return {
    name: 'triptab-dependency-inventory',
    apply: 'build',
    generateBundle(_options, bundle) {
      const environment = this.environment.name;
      const safeEnvironment = environment.replace(/[^a-zA-Z0-9_-]/g, '_');
      const fingerprint = createHash('sha256').update(Object.keys(bundle).sort().join('\n')).digest('hex').slice(0, 12);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${safeEnvironment}-${fingerprint}.json`),
        JSON.stringify({ environment: safeEnvironment, lockfileSha256, ...bundleDependencyInventory(bundle) }, null, 2) + '\n');
    },
  };
}
