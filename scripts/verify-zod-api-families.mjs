import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The currently pinned runtime emits one browser graph and two graphs
// for each server environment. Require complete, same-lock evidence for
// the current build; historical pinned browser clients are not checked.
export function verifyZodFamilies(directory, lockfileSha256) {
  const names=readdirSync(directory).filter(name=>name.endsWith('.json'));
  const reports=names.map(name=>JSON.parse(readFileSync(join(directory,name),'utf8')));
  const counts={client:0,rsc:0,ssr:0}, rendered=new Set();
  for(const report of reports){
    if(!Object.hasOwn(counts,report.environment)||report.lockfileSha256!==lockfileSha256||
      !Array.isArray(report.renderedZodFamilies)||!Array.isArray(report.externalZodFamilies)||
      report.unclassifiedDependencyModules!==0||report.unclassifiedExternalImports!==0)
      throw Error('Incomplete or mismatched Zod build inventory');
    counts[report.environment]++;
    if(report.renderedZodFamilies.some(family=>family!=='v4')||report.externalZodFamilies.length)
      throw Error('Unreviewed Zod API family or external runtime edge');
    if(report.renderedZodFamilies.includes('v4'))rendered.add(report.environment);
  }
  if(counts.client!==1||counts.rsc!==2||counts.ssr!==2||rendered.size!==3)
    throw Error('Missing required Zod build graphs');
  return {reports:reports.length,renderedEnvironments:[...rendered].sort(),apiFamily:'v4'};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const lockfileSha256=createHash('sha256').update(readFileSync(new URL('../package-lock.json',import.meta.url))).digest('hex');
  process.stdout.write(JSON.stringify(verifyZodFamilies(resolve(process.argv[2]),lockfileSha256),null,2)+'\n');
}
