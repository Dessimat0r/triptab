import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { parseLedgerStructure } from '../lib/model';
import { CLASSES, loadClass } from './oracle/corpus';

// Frozen from the actual locked Zod 3.25.76 candidate baseline with the
// complete committed synthetic corpus, not from the new parser. All 13,350
// fixtures were accepted on both versions and deep-equal record by record.
// This guards stored fields, defaults, array order and exact money values.
test('the stored ledger parser retains the Zod 3 synthetic corpus exactly',()=>{
  const hash=createHash('sha256');
  let records=0;
  for(const cls of CLASSES)for(const fixture of loadClass(cls)){
    const value=parseLedgerStructure({trips:[fixture.trip]});
    hash.update(JSON.stringify({ok:true,value})+'\n');
    records++;
  }
  assert.equal(records,13350);
  assert.equal(hash.digest('hex'),'c0c5f9502d01a11d43097e0945cfc797f7ce71baae715f6fd42b7c6eda10d533',
    'Review any deliberate stored-format change against the independently frozen baseline before replacing this digest');
});
