// Offline only. Keep identifiers and codes out of argv, output and Git.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { normalizeEmail } from '../lib/auth';
import { preparePrivateSetup, privatePair } from '../lib/private-setup';

async function main() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const ids: string[] = [];
  const emails: string[] = [];
  try {
    for (const slot of [1, 2]) {
      ids.push((await prompt.question(`Existing TripTab profile ID ${slot}: `)).trim());
      const address = (await prompt.question(`Independently confirmed email ${slot} (blank if already using a password): `)).trim();
      emails.push(address ? normalizeEmail(address) : '');
    }
  } finally { prompt.close(); }
  const pair = JSON.stringify(ids);
  if (!privatePair(pair) || (emails[0] && emails[0] === emails[1])) throw new Error();
  await mkdir('.sites-runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp('.sites-runtime/private-');
  const save = (name: string, text: string) => writeFile(join(dir, name), text, { mode: 0o600, flag: 'wx' });
  await save('TRIPTAB_PRIVATE_ACCOUNT_IDS', pair);
  const grants = [];
  for (const [index, email] of emails.entries()) {
    if (!email) continue;
    const { grant, code } = await preparePrivateSetup(ids[index], email);
    await save(`code-${index + 1}`, code);
    grants.push(grant);
  }
  if (grants.length) await save('TRIPTAB_PRIVATE_SETUP', JSON.stringify(grants));
  console.log(`Private files saved in ${dir}. No server contacted. Codes expire in one hour.`);
}

main().catch(() => {
  console.error('Setup failed. Check both IDs, distinct addresses and the private directory. Discard any partial output.');
  process.exitCode = 1;
});
