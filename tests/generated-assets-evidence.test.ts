import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyGeneratedAssets } from '../scripts/verify-generated-assets.mjs';

test('generated sidecars are verified as inert data rather than executed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-evidence-'));
  try {
    for (const path of ['server','server/ssr']) {
      mkdirSync(join(dir,path),{recursive:true});
      writeFileSync(join(dir,path,'__vite_rsc_assets_manifest.js'),'export default {"bootstrapScriptContent":"", "clientReferenceDeps":{}, "serverResources":{}};\n');
      writeFileSync(join(dir,path,'vinext-client-assets.js'),'export default {"appBootstrapPreinitModules":[], "lazyChunks":[], "dynamicPreloads":{}};\n');
    }
    const report = verifyGeneratedAssets(dir);
    assert.equal(report.length,4);
    assert.equal(report[0].sha256.length,64);
    assert.ok(!JSON.stringify(report).includes(dir));
    const target=join(dir,'server/ssr/vinext-client-assets.js');
    writeFileSync(target,'export default {"appBootstrapPreinitModules":[], "lazyChunks":[], "dynamicPreloads":{}}; throw new Error("unexpected executable code");');
    assert.throws(()=>verifyGeneratedAssets(dir), /Non-JSON generated asset sidecar/);
    writeFileSync(target,'export default {};');
    assert.throws(()=>verifyGeneratedAssets(dir), /Unexpected generated asset sidecar shape/);
    rmSync(target);
    assert.throws(()=>verifyGeneratedAssets(dir), /Missing or unreadable generated asset sidecar/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
