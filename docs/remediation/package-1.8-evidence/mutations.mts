/**
 * Package 1.8 review finding 8: each protection is removed in turn (a
 * "mutation"), the test that should catch it is run, and the run must fail.
 * The source file is restored after every mutation, whatever the outcome.
 *
 *   npx tsx docs/remediation/package-1.8-evidence/mutations.mts
 *
 * Synthetic data only: every test uses an isolated in-memory or Miniflare D1
 * database. Prints one line per mutation and exits non-zero if any survived.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

type Edit = { file: string; find: string; replace: string };
/**
 * `layered` marks a backstop that sits behind another guard: removing it alone
 * is an equivalent mutant (expected to survive), so a companion mutation
 * removes both guards and must be detected.
 */
type Mutation = { id: string; finding: string; file: string; find: string; replace: string; test: string; pattern: string; also?: Edit[]; layered?: string };
const mutations: Mutation[] = [
  { id: 'M1', finding: '8', file: 'app/api/invite/route.ts', find: '          AND t.data = ?\n', replace: '          AND (t.data = ? OR 1)\n',
    test: 'tests/payment-destinations.test.ts', pattern: 'review finding 8' },
  { id: 'M2', finding: '1', file: 'app/api/invite/route.ts', find: 'verified.mailbox_verified_at IS NOT NULL', replace: 'verified.email_verified_at IS NOT NULL',
    test: 'tests/invite.test.ts', pattern: 'ChatGPT-vouched address' },
  { id: 'M3', finding: '1', file: 'app/api/invite/route.ts', find: 'verified.mailbox_verified_at IS NOT NULL', replace: 'verified.email_verified_at IS NOT NULL',
    test: 'tests/payment-destinations.test.ts', pattern: 'address-restricted invitation needs' },
  { id: 'M4', finding: '1', file: 'lib/auth.ts', find: 'WHERE user_id = ? AND email = ? AND mailbox_verified_at IS NULL AND changes() > 0`)', replace: 'WHERE user_id = ? AND email = ? AND email_verified_at IS NULL AND changes() > 0`)',
    test: 'tests/invite.test.ts', pattern: 'ChatGPT-vouched address' },
  { id: 'M5', finding: '2', file: 'lib/trip-lifecycle.ts', find: 'if (linked.payToEndorsement?.account !== rawAccountId) delete linked.payToEndorsement;',
    replace: 'if (false) delete linked.payToEndorsement;', test: 'tests/payment-destinations.test.ts', pattern: 'connected person’s endorsement belongs' },
  { id: 'M6', finding: '2', file: 'lib/payment-links.ts', find: '&& member.payToEndorsement?.account === member.userId;', replace: '&& !!member.payToEndorsement;',
    test: 'tests/payment-links.test.ts', pattern: 'endorsement belongs to the linked account' },
  { id: 'M7', finding: '2', file: 'app/api/invite/route.ts', find: "else if (inherited) next.payToEndorsement = { account: profile.id, name: value.name.slice(0, 80), at: joinedAt };",
    replace: "else if (inherited) { next.payToEndorsement = { account: profile.id, name: value.name.slice(0, 80), at: joinedAt }; next.payToSource = { by: value.id, name: value.name, at: joinedAt, role: 'confirmed' }; }",
    test: 'tests/payment-destinations.test.ts', pattern: 'keeping inherited details' },
  { id: 'M8', finding: '2/8', file: 'lib/trip-lifecycle.ts', find: "advanceRevision(database, actor, marker, `EXISTS (SELECT 1 FROM trips t WHERE t.id = ? AND t.data = ? AND ${access})",
    replace: "advanceRevision(database, actor, marker, `EXISTS (SELECT 1 FROM trips t WHERE t.id = ? AND (t.data = ? OR 1) AND ${access})",
    test: 'tests/payment-destinations.test.ts', pattern: 'endorsement and membership change together' },
  { id: 'M9', finding: '3/8', file: 'lib/trip-lifecycle.ts', find: "      WHERE t.id = ? AND t.data = ? AND m.user_id = ? AND m.member_id = ?)`, [id, row.data, actor.id, member.id]),",
    replace: "      WHERE t.id = ? AND (t.data = ? OR 1) AND m.user_id = ? AND m.member_id = ?)`, [id, row.data, actor.id, member.id]),",
    test: 'tests/payment-destinations.test.ts', pattern: 'review finding 8' },
  { id: 'M10', finding: '3', file: 'lib/trip-lifecycle.ts', find: 'canonicalJson(member.payTo) !== canonicalJson(shown.data)', replace: 'false',
    test: 'tests/payment-destinations.test.ts', pattern: 'only exactly as shown' },
  { id: 'M11', finding: '4', file: 'lib/payment-links.ts', find: "if (/[^\\x21-\\x7e]|[%\\\\]/.test(value)) return null;", replace: "if (/[^\\x21-\\x7e]/.test(value)) return null;",
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar', layered: 'each provider’s username characters also exclude % and \\; see M11b' },
  { id: 'M11b', finding: '4', file: 'lib/payment-links.ts', find: "if (/[^\\x21-\\x7e]|[%\\\\]/.test(value)) return null;", replace: "if (/[^\\x21-\\x7e]/.test(value)) return null;",
    also: [{ file: 'lib/payment-links.ts', find: "pattern: /^[A-Za-z0-9._-]{1,40}$/, example: 'monzo.me/yourname'", replace: "pattern: /^[A-Za-z0-9._%-]{1,40}$/, example: 'monzo.me/yourname'" }],
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar' },
  { id: 'M12', finding: '4', file: 'lib/payment-links.ts', find: 'if (!method.pattern.test(handle) || DOT_SEGMENT.test(handle))', replace: 'if (!method.pattern.test(handle))',
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar' },
  { id: 'M13', finding: '4', file: 'lib/payment-links.ts', find: 'authority === candidate.host || authority === `www.${candidate.host}`', replace: 'authority.endsWith(candidate.host)',
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar' },
  { id: 'M14', finding: '4', file: 'lib/payment-links.ts', find: '!(method.amountSegment && segments.length === 1 && AMOUNT_SEGMENT.test(segments[0]))', replace: '!(segments.length === 1)',
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar' },
  { id: 'M15', finding: '4', file: 'lib/payment-links.ts', find: 'if (builtRecipient(', replace: 'if (false && builtRecipient(',
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar', layered: 'the dot-segment handle check runs first; see M15b' },
  { id: 'M15b', finding: '4', file: 'lib/payment-links.ts', find: 'if (builtRecipient(', replace: 'if (false && builtRecipient(',
    also: [{ file: 'lib/payment-links.ts', find: 'if (!method.pattern.test(handle) || DOT_SEGMENT.test(handle))', replace: 'if (!method.pattern.test(handle))' }],
    test: 'tests/payment-links.test.ts', pattern: 'explicit grammar' },
  { id: 'M16', finding: '5', file: 'lib/payment-links.ts', find: 'const values = { value0: source.name,', replace: "const values = { value0: source.name + ' (current)',",
    test: 'tests/payment-links.test.ts', pattern: 'attribution is shown as recorded' },
  { id: 'M17', finding: '6', file: 'lib/trip-lifecycle.ts', find: 'if (problem) throw new TripLifecycleError(`These payment details can’t be kept as they are.',
    replace: 'if (false && problem) throw new TripLifecycleError(`These payment details can’t be kept as they are.',
    test: 'tests/payment-destinations.test.ts', pattern: 'unsafe legacy bank text' },
  { id: 'M18', finding: '6', file: 'app/api/invite/route.ts', find: "if (unsafe && body.paymentDetails === 'keep') {", replace: "if (false && unsafe && body.paymentDetails === 'keep') {",
    test: 'tests/payment-destinations.test.ts', pattern: 'unsafe legacy bank text' },
  // Re-review of ed09ed5.
  { id: 'M19', finding: 're-review: account ID length', file: 'lib/payment-links.ts', find: '  account: accountIdSchema,', replace: '  account: z.string().min(1).max(200),',
    test: 'tests/payment-destinations.test.ts', pattern: 'longest supported ID' },
  { id: 'M20', finding: 're-review: History attribution', file: 'components/activity-panel.tsx', find: 'return `${source.name}${source.by ?', replace: 'return `${source.by ? traveller(source.by, names) : source.name}${source.by ?',
    test: 'tests/activity-renderer.test.ts', pattern: 'History shows the payment-details supplier' },
  { id: 'M21', finding: 're-review: History endorsement', file: 'components/activity-panel.tsx', find: 'add("payToEndorsement", "Payment details confirmed by"', replace: 'add("payToEndorsementRemoved", "Payment details confirmed by"',
    test: 'tests/activity-renderer.test.ts', pattern: 'History shows the payment-details supplier' },
  { id: 'M22', finding: 're-review: invisible characters', file: 'lib/payment-links.ts', find: String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}`, replace: String.raw`\p{Cf}`,
    test: 'tests/payment-links.test.ts', pattern: 'invisible or default-ignorable' },
];

let survived = 0;
for (const mutation of mutations) {
  const edits: Edit[] = [{ file: mutation.file, find: mutation.find, replace: mutation.replace }, ...(mutation.also ?? [])];
  const originals = new Map(edits.map(edit => [edit.file, readFileSync(edit.file, 'utf8')]));
  try {
    const current = new Map(originals);
    for (const edit of edits) {
      const text = current.get(edit.file)!;
      if (text.split(edit.find).length !== 2) throw new Error(`target not found exactly once in ${edit.file}: ${edit.find}`);
      current.set(edit.file, text.replace(edit.find, edit.replace));
    }
    for (const [file, text] of current) writeFileSync(file, text);
    const run = spawnSync('npx', ['tsx', '--test', `--test-name-pattern=${mutation.pattern}`, mutation.test], { encoding: 'utf8', timeout: 600_000 });
    const failed = (run.stdout.match(/^ℹ fail (\d+)/m)?.[1] ?? '0') !== '0' || run.status !== 0;
    const ran = Number(run.stdout.match(/^ℹ tests (\d+)/m)?.[1] ?? 0);
    const killed = failed && ran > 0;
    const verdict = killed ? 'KILLED' : mutation.layered ? `SURVIVED as expected (layered: ${mutation.layered})` : 'SURVIVED';
    if (!killed && !mutation.layered) survived++;
    console.log(`${mutation.id} finding ${mutation.finding} ${edits.map(edit => edit.file).join(' + ')}: ${verdict} (${ran} test${ran === 1 ? '' : 's'} run, ${mutation.test} › ${mutation.pattern})`);
  } catch (error) {
    survived++;
    console.log(`${mutation.id} SETUP ERROR: ${(error as Error).message}`);
  } finally {
    for (const [file, text] of originals) writeFileSync(file, text);
  }
}
console.log(survived ? `${survived} mutation(s) survived` : `All ${mutations.length} mutations were detected or are documented layered backstops.`);
process.exit(survived ? 1 : 0);
