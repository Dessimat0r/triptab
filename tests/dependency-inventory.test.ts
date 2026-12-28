import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bundleDependencyInventory, modulePackage } from '../build/dependency-inventory';

test('module identifiers resolve the actual nested or scoped dependency without recording source paths', () => {
  assert.equal(modulePackage('/private/checkout/node_modules/zod/v3/index.js'), 'zod');
  assert.equal(modulePackage('/private/checkout/node_modules/foo/node_modules/@scope/bar/index.js?commonjs'), '@scope/bar');
  assert.equal(modulePackage('/repo/node_modules/.pnpm/zod@3/node_modules/zod/index.js'), 'zod');
  assert.equal(modulePackage('C:\\work\\node_modules\\next\\index.js'), 'next');
  assert.equal(modulePackage('/repo/node_modules/.vite/deps/chunk.js'), undefined);
  assert.equal(modulePackage('/repo/lib/money.ts'), undefined);
});

test('inventory separates rendered, zero-length and external package edges without exposing paths or source', () => {
  const report = bundleDependencyInventory({
    'entry.js': { type: 'chunk', modules: {
      '/private/node_modules/zod/index.js': { renderedLength: 700 },
      '/private/node_modules/zod/helpers.js': { renderedLength: 0 },
      '/private/node_modules/sharp/index.js': { renderedLength: 0 },
      '/private/node_modules/.vite/deps/virtual.js': { renderedLength: 100 },
      '/private/lib/receipt.ts': { renderedLength: 50 },
    }, imports: ['chunk.js', 'node:crypto', '@runtime/provider/subpath', '/private/settings.js', 'https://private.example/script'], dynamicImports: ['next/server'] },
    'chunk.js': { type: 'chunk', modules: { '/private/node_modules/react/index.js': { renderedLength: 20 } } },
    'index.html': { type: 'asset' },
  });
  assert.deepEqual(report, {
    chunks: 2, renderedPackages: ['react', 'zod'], zeroLengthPackages: ['sharp'],
    externalImports: ['@runtime/provider', 'next', 'node:crypto'], generatedAssetImports: [], renderedZodFamilies:['root'], externalZodFamilies:[], unclassifiedDependencyModules: 1, unclassifiedExternalImports: 2,
  });
  assert.doesNotMatch(JSON.stringify(report), /private|checkout|\.js/);
});

test('React and RSC are locked together outside the affected 19.2 releases', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  const react = lock.packages['node_modules/react'].version;
  assert(react);
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!/(?:^|\/)node_modules\/(?:react|react-dom|react-server-dom-webpack)$/.test(path)) continue;
    assert.equal(entry.version, react, `React runtime mismatch: ${path}`);
  }
  assert.equal(lock.packages['node_modules/react-dom'].version, react);
  assert.equal(lock.packages['node_modules/react-server-dom-webpack'].version, react);
  const parsed = /^19\.(\d+)\.(\d+)$/.exec(react);
  assert(parsed, 'Review advisory applicability explicitly when changing the React major or prerelease');
  const [, minor, patch] = parsed.map(Number);
  assert((minor === 2 && patch >= 9) || (minor === 3 && patch >= 1) || minor > 3,
    'GHSA-xqc2-xf4c-x3h3 / GHSA-h3gv-c5rc-p453 require 19.2.9 or fixed later releases');
});

test('Next and Sharp lock entries are outside the reviewed affected versions', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  const next = lock.packages['node_modules/next'].version;
  const sharp = lock.packages['node_modules/sharp'].version;
  assert(next && sharp);
  const nextVersion = /^16\.(\d+)\.(\d+)$/.exec(next);
  const sharpVersion = /^0\.(\d+)\.(\d+)$/.exec(sharp);
  assert(nextVersion && (Number(nextVersion[1]) > 4 || Number(nextVersion[1]) === 4 && Number(nextVersion[2]) >= 5),
    'Review Next advisories before selecting a different major or version earlier than 16.4.5');
  assert(sharpVersion && (Number(sharpVersion[1]) > 35 || Number(sharpVersion[1]) === 35 && Number(sharpVersion[2]) >= 5),
    'Review Sharp advisories before selecting a different major or version earlier than 0.35.5');
  assert.equal(lock.packages['node_modules/eslint-config-next'].version, next);
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path.endsWith('/node_modules/next') || path === 'node_modules/next') assert.equal(entry.version, next);
    if (path.endsWith('/node_modules/sharp') || path === 'node_modules/sharp') assert.equal(entry.version, sharp);
  }
});

test('the reviewed build tooling advisories cannot recur through nested locked versions', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  const minimum = { vite: [8, 1, 7], 'cross-spawn': [7, 1, 1], 'source-map-js': [1, 2, 2], 'fast-uri': [3, 1, 9] };
  for (const [name, [major, minor, patch]] of Object.entries(minimum)) {
    const entries = Object.entries(lock.packages).filter(([path]) =>
      path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`));
    assert(entries.length, `Expected reviewed dependency ${name}`);
    for (const [path, entry] of entries) {
      const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(entry.version ?? '');
      assert(version, `Review non-release dependency version: ${path}`);
      const [, installedMajor, installedMinor, installedPatch] = version.map(Number);
      assert(installedMajor === major && (installedMinor > minor || installedMinor === minor && installedPatch >= patch),
        `Review advisory applicability before installing ${path}@${entry.version}`);
    }
  }
});

test('compatible security updates stay at the reviewed floor in every locked major', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  const minimum: Record<string, Record<number, readonly [number, number]>> = {
    '@babel/core': { 7: [29, 6] }, 'baseline-browser-mapping': { 2: [11, 0] },
    'brace-expansion': { 1: [1, 21], 5: [0, 12] }, browserslist: { 4: [28, 7] },
    'es-toolkit': { 1: [53, 1] }, fflate: { 0: [7, 5] },
    'js-yaml': { 4: [3, 2] }, semver: { 6: [3, 2], 7: [8, 6] }, terser: { 5: [51, 3] },
  };
  for (const [name, majors] of Object.entries(minimum)) {
    const entries = Object.entries(lock.packages).filter(([path]) =>
      path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`));
    assert(entries.length, `Expected reviewed dependency ${name}`);
    for (const [path, entry] of entries) {
      const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(entry.version ?? '');
      assert(match, `Review release applicability: ${path}`);
      const [, major, minor, patch] = match.map(Number);
      const floor = majors[major];
      assert(floor && (minor > floor[0] || minor === floor[0] && patch >= floor[1]),
        `Review advisory applicability before installing ${path}@${entry.version}`);
    }
  }
});

test('only explicitly reviewed generated manifest identifiers are separated from unknown external imports', () => {
  const report = bundleDependencyInventory({
    'entry.js': { type: 'chunk', imports: [
      'virtual:vite-rsc/assets-manifest', './vinext-client-assets.js',
      './other.js', '../vinext-client-assets.js', 'virtual:vite-rsc/unrecognised-manifest',
      '/private/vinext-client-assets.js', 'https://external.invalid/vinext-client-assets.js',
    ] },
  });
  assert.deepEqual(report.generatedAssetImports, ['./vinext-client-assets.js', 'virtual:vite-rsc/assets-manifest']);
  assert.equal(report.unclassifiedExternalImports, 5);
  assert.deepEqual(report.externalImports, []);
  assert.doesNotMatch(JSON.stringify(report), /private|external\.invalid|unrecognised|other\.js/);
});

test('Zod evidence distinguishes rendered compatibility APIs and external subpaths without recording paths',()=>{
  const report=bundleDependencyInventory({'entry.js':{type:'chunk',modules:{
    '/private/node_modules/zod/v3/types.js':{renderedLength:200},
    '/private/node_modules/zod/v4/core/schemas.js':{renderedLength:150},
    '/private/node_modules/zod/v4-mini/index.js':{renderedLength:0},
    '/private/node_modules/zod/unknown.js':{renderedLength:1},
  },imports:['zod/v3','zod/v4/core','zod']}});
  assert.deepEqual(report.renderedZodFamilies,['other','v3','v4']);
  assert.deepEqual(report.externalZodFamilies,['root','v3','v4']);
  assert.doesNotMatch(JSON.stringify(report),/private|types\.js|unknown\.js/);
});
test('all locked Zod versions are the reviewed fixed v4 release',()=>{
  const lock=JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url),'utf8')) as {packages:Record<string,{version?:string}>};
  const entries=Object.entries(lock.packages).filter(([path])=>/(?:^|\/)node_modules\/zod$/.test(path));
  assert.ok(entries.length);
  for(const [path,entry] of entries)assert.equal(entry.version,'4.6.6',`Review advisory and parser-budget contract before changing ${path}`);
});

test('the current-build gate rejects v3, external Zod, missing graphs, unknown edges and stale lock evidence',async()=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {verifyZodFamilies}=await import('../scripts/verify-zod-api-families.mjs');
  const dir=mkdtempSync(join(tmpdir(),'zod-build-evidence-'));
  const lock='a'.repeat(64);
  const names=['client-1','rsc-1','rsc-2','ssr-1','ssr-2'];
  const reports=names.map(name=>({environment:name.split('-')[0],lockfileSha256:lock,
    renderedZodFamilies:name.endsWith('-1')?['v4']:[],externalZodFamilies:[],
    unclassifiedDependencyModules:0,unclassifiedExternalImports:0}));
  const write=(index:number,report:unknown)=>writeFileSync(join(dir,names[index]+'.json'),JSON.stringify(report));
  try{
    reports.forEach((report,index)=>write(index,report));
    assert.deepEqual(verifyZodFamilies(dir,lock),{reports:5,renderedEnvironments:['client','rsc','ssr'],apiFamily:'v4'});
    for(const patch of [
      {renderedZodFamilies:['v3','v4']},{externalZodFamilies:['root']},{lockfileSha256:'b'.repeat(64)},
      {unclassifiedExternalImports:1},{unclassifiedDependencyModules:1},{renderedZodFamilies:['other']},
    ]){write(0,{...reports[0],...patch});assert.throws(()=>verifyZodFamilies(dir,lock));}
    write(0,reports[0]);rmSync(join(dir,names[4]+'.json'));assert.throws(()=>verifyZodFamilies(dir,lock),/Missing required/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
