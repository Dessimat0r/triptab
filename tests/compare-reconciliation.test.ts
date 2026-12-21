import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareReconciliationCaptures } from '../scripts/compare-reconciliation';

function pair(run: (capture: (name: string, shares?: number[] | null, options?: {date?: string; revision?: number; checksum?: string}) => string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'triptab-compare-'));
  try {
    run((name, shares = [250, 250], options = {}) => {
      const path = join(dir, name);
      const ids = ['synthetic-a', 'synthetic-b'];
      const records = [
        {type:'baseline', version:1, asOf:'2026-12-18T10:00:00.000Z', calculationCommit:name === 'left' ? 'a'.repeat(40) : 'b'.repeat(40), interpretation:'current-as-of', amounts:'currency hundredths'},
        {type:'trip', id:'synthetic-trip', revision: options.revision ?? 3, currency:'GBP', roster:ids.map(id => ({id})), entries: [
          {inputs:{id:'synthetic-expense', payer:ids[0], date:options.date ?? '2026-12-17'}, current:shares && {total:500, shares:shares.map((amount, i) => ({memberId:ids[i], amount}))}},
        ]},
      ].map(x => JSON.stringify(x)).join('\n') + '\n';
      const sha256 = options.checksum ?? createHash('sha256').update(records).digest('hex');
      writeFileSync(path, records + JSON.stringify({type:'complete', trips:1, entries:1, currentResultUnavailable: shares ? 0 : 1, sha256}) + '\n', {mode:0o600});
      return path;
    });
  } finally { rmSync(dir, {recursive:true,force:true}); }
}

test('same per-person allocation matches across calculation commits', () => pair(capture => {
  const result = compareReconciliationCaptures(capture('left'),capture('right'));
  assert.equal(result.match,true);
  assert.equal(result.comparableEntries,1);
}));

test('same total with a penny shifted between people does not match', () => pair(capture => {
  const result = compareReconciliationCaptures(capture('left'),capture('right',[249,251]));
  assert.equal(result.match,false);
  assert.equal(result.changedAmounts,0);
  assert.equal(result.changedMemberShares,1);
}));

test('changed inputs or unknown allocations cannot certify a match', () => pair(capture => {
  const left = capture('left');
  assert.equal(compareReconciliationCaptures(left,capture('changed-entry', [250,250], {date:'2026-12-18'})).differentEntryInputs,1);
  assert.equal(compareReconciliationCaptures(left,capture('changed-trip', [250,250], {revision:4})).differentTripInputs,1);
  const unavailable = compareReconciliationCaptures(left,capture('unavailable',null));
  assert.equal(unavailable.unavailableEntries,1);
  assert.equal(unavailable.match,false);
}));

test('fails closed on corrupt or nonconserving data even if checksum matches', () => pair(capture => {
  const left = capture('left');
  assert.throws(() => compareReconciliationCaptures(left,capture('unsigned',[250,250],{checksum:'0'.repeat(64)})), /checksum/);
  assert.throws(() => compareReconciliationCaptures(left,capture('nonconserving',[249,250])), /Invalid member allocation/);
}));
