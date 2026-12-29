import { prepareOfferReview, replayOfferReview } from "../lib/offer-review-candidate";
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { confirmedOfferCandidateShares, namedConfirmedOfferCandidateShares } from '../lib/allocation-candidate';
import type { Expense } from '../lib/model';

const people = [{id:'a'}, {id:'b'}];
const receipt: Expense = { id:'confirmed-offer', title:'Dinner', date:'2026-12-01', time:'12:00', timezone:'Europe/London',
  currency:'GBP', payer:'a', tax:0, tip:0, discount:0, adjustmentAllocation:'receipt-offers', percentages:{a:50,b:50},
  items:[{id:'large',name:'Large',amount:1000,members:['a']},{id:'middle',name:'Middle',amount:800,members:['b']},
    {id:'small',name:'Small',amount:600,members:['a']},{id:'tiny',name:'Tiny',amount:50,members:['b']}],
  adjustments:[
    {id:'offer',kind:'discount',scope:{type:'items',itemIds:['large','middle','small','tiny']},rewardOnly:true,
      rule:{version:1,buy:2,cheapest:1,benefit:'price',value:100}},
    {id:'named',kind:'discount',amount:100,scope:{type:'receipt'},memberSplit:{mode:'exact',amounts:{a:100}}}
  ]};
const refs=receipt.items.map(item=>({itemId:item.id,unit:0}));
const confirmations=[{adjustmentId:'offer', prices:refs.map((ref,index)=>({...ref,amount:receipt.items[index].amount!})),
  groups:[{portions:[refs[0],refs[1]]},{portions:[refs[2],refs[3]]}]}];

test('confirmed per-use savings feed the dormant single-rounding named allocation without redistributing the historical offer',async()=>{
  const before=structuredClone(receipt);
  // Gross 24.50, confirmed £7 off only the £8 item (tiny already under £1).
  // Split £17.50 equally, then apply Alice's named £1 credit: £7.75 and £8.75.
  assert.deepEqual(await namedConfirmedOfferCandidateShares(receipt,people,'GBP',confirmations,1650),[775,875]);
  // Same receipt in EUR, 0.83 rate => £13.70 total; exact proportional
  // quotas 643.48... and 726.51... give 643 and 727 minor units.
  const foreign: Expense={...receipt,currency:'EUR',fx:{rate:0.83,asOf:'2026-12-01',source:'manual'}};
  assert.deepEqual(await namedConfirmedOfferCandidateShares(foreign,people,'GBP',confirmations,1650),[643,727]);
  // Neither traveller ordering, independently confirmed group order nor an
  // unrelated traveller can alter the result by identity.
  const reversed=confirmations.map(c=>({...c,prices:[...c.prices].reverse(),groups:[...c.groups].reverse()}));
  assert.deepEqual(await namedConfirmedOfferCandidateShares(foreign,[people[1],{id:'extra'},people[0]],'GBP',reversed,1650),[727,0,643]);
  assert.deepEqual(receipt,before);
});

test('dormant combined rehearsal refuses missing, stale, overlapping and discrepant evidence',async()=>{
  await assert.rejects(namedConfirmedOfferCandidateShares(receipt,people,'GBP',[],1650));
  await assert.rejects(namedConfirmedOfferCandidateShares(receipt,people,'GBP',[...confirmations,...confirmations],1650));
  await assert.rejects(namedConfirmedOfferCandidateShares(receipt,people,'GBP',confirmations,1651));
  await assert.rejects(namedConfirmedOfferCandidateShares({...receipt,items:receipt.items.map((item,index)=>index===0?{...item,amount:1001}:item)},people,'GBP',confirmations,1651));
  const overlapping: Expense={...receipt,adjustments:[...receipt.adjustments!,
    {id:'extra-item',kind:'discount',amount:10,scope:{type:'items',itemIds:['middle']},allocation:{middle:10}}]};
  await assert.rejects(namedConfirmedOfferCandidateShares(overlapping,people,'GBP',confirmations,1640));
  const stacked: Expense={...receipt,adjustments:receipt.adjustments!.map(row=>row.id==='offer'?{...row,stacking:true}:row)};
  await assert.rejects(namedConfirmedOfferCandidateShares(stacked,people,'GBP',confirmations,1650));
});

test('combined offers and named credits match independent integer shares through foreign conversions',async()=>{
  let compared=0;
  const rank=(expense:string,id:string)=>createHash('sha256').update(JSON.stringify(['triptab-tie-v1',expense,id]),'utf8').digest('hex');
  for(const rate of [100,83,129])for(let i=0;i<30;i++){
    const amounts=[1000+i*3,800+i*2,600+i*7,50+i*3],credit=100+i;
    const base=amounts.reduce((sum,amount)=>sum+amount,0)
      - Math.max(Math.min(amounts[0],amounts[1])-100,0)
      - Math.max(Math.min(amounts[2],amounts[3])-100,0);
    const total=base-credit;
    const entry:Expense={...receipt,id:'combined-'+rate+'-'+i,currency:rate===100?'GBP':'EUR',
      fx:rate===100?undefined:{rate:rate/100,asOf:'2026-12-01',source:'manual'},
      items:receipt.items.map((item,index)=>({...item,amount:amounts[index]})),
      adjustments:receipt.adjustments!.map(row=>row.id==='named'?{...row,amount:credit,memberSplit:{mode:'exact',amounts:{a:credit}}}:row)};
    const evidence=confirmations.map(c=>({...c,prices:c.prices.map((price,index)=>({...price,amount:amounts[index]}))}));
    // Independently calculate exact 50/50 base and Alice credit on a
    // doubled integer denominator (base can contain an odd receipt penny).
    const weights=[BigInt(base-2*credit),BigInt(base)],denominator=BigInt(2*total);
    const converted=(BigInt(total)*BigInt(rate)+BigInt(50))/BigInt(100);
    const floors=weights.map(weight=>Number(converted*weight/denominator));
    const rem=weights.map(weight=>converted*weight%denominator);
    if(floors[0]+floors[1]<Number(converted)){
      const winner=rem[0]>rem[1]?0:rem[0]<rem[1]?1:rank(entry.id,'a')<rank(entry.id,'b')?0:1;
      floors[winner]++;
    }
    assert.deepEqual(await namedConfirmedOfferCandidateShares(entry,people,'GBP',evidence,total),floors);
    compared++;
  }
  assert.equal(compared,90);
});

test('explicit repeated offers preserve itemised entitlements through shared portions, named credits and conversion', async () => {
  const members = [...people, { id: 'c' }];
  const rank = (expense: string, id: string) => createHash('sha256')
    .update(JSON.stringify(['triptab-tie-v1', expense, id]), 'utf8').digest('hex');
  let compared = 0;
  for (const rate of [100, 83, 129]) for (let i = 0; i < 30; i++) {
    const amounts = [1001 + i * 3, 800 + i * 2, 600 + i * 7, 50 + i * 3];
    const credit = 100 + i;
    const netMiddle = Math.min(amounts[1], 100);
    const netTiny = Math.min(amounts[3], 100);
    const receiptTotal = amounts[0] + netMiddle + amounts[2] + netTiny - credit;
    const entry: Expense = {
      ...receipt, id: 'itemised-' + rate + '-' + i, percentages: undefined,
      currency: rate === 100 ? 'GBP' : 'EUR',
      fx: rate === 100 ? undefined : { rate: rate / 100, asOf: '2026-12-01', source: 'manual' },
      items: receipt.items.map((item, index) => ({
        ...item, amount: amounts[index], members: index === 0 ? ['a', 'b', 'c'] : item.members
      })),
      adjustments: receipt.adjustments!.map(row => row.id === 'named'
        ? { ...row, amount: credit, memberSplit: { mode: 'exact', amounts: { a: credit } } } : row)
    };
    const evidence = confirmations.map(c => ({ ...c,
      prices: c.prices.map((price, index) => ({ ...price, amount: amounts[index] }))
    }));
    // Independent oracle: three people share the full-priced large item.
    // A keeps the small paid item and named credit; B keeps the two reduced
    // items. Keep the exact thirds until final foreign/native allocation.
    const parts = [
      BigInt(amounts[0] + 3 * (amounts[2] - credit)),
      BigInt(amounts[0] + 3 * (netMiddle + netTiny)),
      BigInt(amounts[0])
    ];
    const denominator = BigInt(3 * receiptTotal);
    const converted = (BigInt(receiptTotal) * BigInt(rate) + BigInt(50)) / BigInt(100);
    const expected = parts.map(part => Number(converted * part / denominator));
    const remainders = parts.map(part => converted * part % denominator);
    const ranks = members.map(member => rank(entry.id, member.id));
    const order = [0, 1, 2].sort((a, b) => remainders[a] === remainders[b]
      ? ranks[a] < ranks[b] ? -1 : ranks[a] > ranks[b] ? 1 : a - b
      : remainders[a] > remainders[b] ? -1 : 1);
    const remaining = Number(converted) - expected.reduce((sum, share) => sum + share, 0);
    for (let j = 0; j < remaining; j++) expected[order[j]]++;
    assert.deepEqual(await namedConfirmedOfferCandidateShares(entry, members, 'GBP', evidence, receiptTotal), expected);
    const permuted = { ...entry, items: [...entry.items].reverse().map(item => ({ ...item, members: [...item.members].reverse() })) };
    assert.deepEqual(await namedConfirmedOfferCandidateShares(permuted, [members[2], { id: 'unrelated' }, members[0], members[1]], 'GBP', evidence, receiptTotal),
      [expected[2], 0, expected[0], expected[1]]);
    compared++;
  }
  assert.equal(compared, 90);
});

test('D1-only confirmed offers reproduce standalone audit examples without a synthetic named credit', async () => {
  const purchase: Expense = { ...receipt, percentages: undefined, adjustments: [receipt.adjustments![0]] };
  // The £8 item is £1 and the cheaper 50p item remains 50p. The £7
  // saving belongs only to the first use, not across both reward lines.
  assert.deepEqual(await confirmedOfferCandidateShares(purchase, people, 'GBP', confirmations, 1750), [1600, 150]);
  assert.deepEqual(await confirmedOfferCandidateShares({ ...purchase, percentages: { a: 50, b: 50 } }, people, 'GBP', confirmations, 1750), [875, 875]);
  await assert.rejects(confirmedOfferCandidateShares({ ...purchase, percentages: { a: 50, outsider: 50 } }, people, 'GBP', confirmations, 1750));
  const bankCharge: Expense = { ...purchase, currency: 'EUR', bankAmount: 1301 };
  assert.deepEqual(await confirmedOfferCandidateShares(bankCharge, people, 'GBP', confirmations, 1750), [1189, 112]);
  // £1 off the cheaper item of each £10/£8 and £6/£2 pairing.
  const fixed: Expense = {
    ...purchase, items: purchase.items.map((item, i) => i === 3 ? { ...item, amount: 200 } : item),
    adjustments: [{ ...purchase.adjustments![0], rule: { version: 1, buy: 2, cheapest: 1, benefit: 'amount', value: 100 } }]
  };
  const fixedEvidence = confirmations.map(c => ({ ...c, prices: c.prices.map((p, i) => i === 3 ? { ...p, amount: 200 } : p) }));
  assert.deepEqual(await confirmedOfferCandidateShares(fixed, people, 'GBP', fixedEvidence, 2400), [1600, 800]);
  // Confirm separately £3.50 + £3 and £2.80 + £2.50 at £5 per use.
  const prices = [350, 300, 280, 250];
  const bundle: Expense = {
    ...purchase, items: purchase.items.map((item, i) => ({ ...item, amount: prices[i], members: [i < 2 ? 'a' : 'b'] })),
    adjustments: [{ ...purchase.adjustments![0], rewardOnly: false, rule: { version: 1, buy: 2, benefit: 'price', value: 500 } }]
  };
  const bundleEvidence = confirmations.map(c => ({ ...c, prices: c.prices.map((p, i) => ({ ...p, amount: prices[i] })) }));
  assert.deepEqual(await confirmedOfferCandidateShares(bundle, people, 'GBP', bundleEvidence, 1000), [500, 500]);
  await assert.rejects(confirmedOfferCandidateShares(bundle, people, 'GBP', bundleEvidence, 1001));
  await assert.rejects(confirmedOfferCandidateShares(bundle, [people[0]], 'GBP', bundleEvidence, 1000));
  // Existing named-only API still refuses a receipt with no named split.
  await assert.rejects(namedConfirmedOfferCandidateShares(purchase, people, 'GBP', confirmations, 1750));
});

test('D1-only allocation uses exact shared item fractions and one final conversion', async () => {
  const people3 = [...people, { id: 'c' }];
  const rank = (expense: string, id: string) => createHash('sha256')
    .update(JSON.stringify(['triptab-tie-v1', expense, id]), 'utf8').digest('hex');
  let compared = 0;
  for (const rate of [100, 83, 129]) for (let i = 0; i < 30; i++) {
    const gross = [1001 + i * 3, 800 + i * 2, 600 + i * 7, 50 + i * 3];
    const netB = Math.min(gross[1], 100) + Math.min(gross[3], 100);
    const total = gross[0] + gross[2] + netB;
    const entry: Expense = {
      ...receipt, id: 'standalone-' + rate + '-' + i, percentages: undefined,
      currency: rate === 100 ? 'GBP' : 'EUR',
      fx: rate === 100 ? undefined : { rate: rate / 100, asOf: '2026-12-01', source: 'manual' },
      items: receipt.items.map((item, k) => ({
        ...item, amount: gross[k], members: k === 0 ? ['a', 'b', 'c'] : item.members
      })),
      adjustments: [receipt.adjustments![0]]
    };
    const evidence = confirmations.map(c => ({ ...c, prices: c.prices.map((p, k) => ({ ...p, amount: gross[k] })) }));
    const parts = [BigInt(gross[0] + 3 * gross[2]), BigInt(gross[0] + 3 * netB), BigInt(gross[0])];
    const denominator = BigInt(3 * total);
    const converted = (BigInt(total) * BigInt(rate) + BigInt(50)) / BigInt(100);
    const expected = parts.map(part => Number(converted * part / denominator));
    const remainders = parts.map(part => converted * part % denominator);
    const ranks = people3.map(person => rank(entry.id, person.id));
    const order = [0, 1, 2].sort((a, b) => remainders[a] === remainders[b]
      ? ranks[a] < ranks[b] ? -1 : ranks[a] > ranks[b] ? 1 : a - b
      : remainders[a] > remainders[b] ? -1 : 1);
    const remaining = Number(converted) - expected.reduce((sum, share) => sum + share, 0);
    for (let j = 0; j < remaining; j++) expected[order[j]]++;
    assert.equal(expected.reduce((sum, share) => sum + share, 0), Number(converted));
    assert.deepEqual(await confirmedOfferCandidateShares(entry, people3, 'GBP', evidence, total), expected);
    const permuted = { ...entry, items: [...entry.items].reverse().map(item => ({ ...item, members: [...item.members].reverse() })) };
    assert.deepEqual(await confirmedOfferCandidateShares(permuted, [people3[2], { id: 'outside' }, people3[0], people3[1]], 'GBP', evidence, total),
      [expected[2], 0, expected[0], expected[1]]);
    compared++;
  }
  assert.equal(compared, 90);
});

test('replaying the reviewed groups preserves the named sibling and refuses stale or substituted evidence', async () => {
  const trip = { id: 'trip', currency: 'GBP' as const, members: people.map(({ id }) => ({ id, name: 'private-' + id })) };
  const context = { trip, expense: receipt };
  const saved = await prepareOfferReview(context, 1650, confirmations);
  assert.deepEqual(saved.shares, new Map([['a',775],['b',875]]));
  assert.doesNotMatch(saved.content, /private-|Large|Dinner|Europe/);
  const restored = await replayOfferReview({ trip: { ...trip, members: [...trip.members].reverse() },
    expense: { ...receipt, title: 'Renamed' } }, saved.content, saved.digest);
  assert.deepEqual(restored.shares, saved.shares);
  assert.deepEqual(restored.evidence, confirmations);
  const other = { ...receipt, adjustments: [receipt.adjustments![0], { ...receipt.adjustments![1],
    memberSplit: { mode: 'exact' as const, amounts: { b: 100 } } }] };
  // Same receipt total, different person credited. A total-only check would pass.
  await assert.rejects(replayOfferReview({ trip, expense: other }, saved.content, saved.digest), /receipt changed/);
  await assert.rejects(replayOfferReview({ trip: { ...trip, id: 'another' }, expense: receipt }, saved.content, saved.digest));
  await assert.rejects(replayOfferReview(context, saved.content.replace('1650', '1651'), saved.digest));
  await assert.rejects(prepareOfferReview(context, 1650, [{ ...confirmations[0], unexpected: 'value' }]));
  await assert.rejects(prepareOfferReview(context, 1650, Array(21).fill(confirmations[0])));
});

test('equally priced rewards with the same savings remain bound to the confirmed portion across storage', async () => {
  const trip = { id: 'trip', currency: 'GBP' as const, members: people.map(({ id }) => ({ id, name: id })) };
  const expense = { ...receipt, percentages: undefined, adjustments: [receipt.adjustments![0]],
    items: receipt.items.map(item => ({ ...item, amount: 500 })) };
  const context = { trip, expense };
  const confirm = (pick: number) => [{ adjustmentId: 'offer', prices: refs.map(ref => ({ ...ref, amount: 500 })),
    groups: [0, 2].map(i => ({ portions: refs.slice(i, i + 2), rewardPortions: [refs[i + pick]] })) }];
  const a = await prepareOfferReview(context, 1200, confirm(0));
  const b = await prepareOfferReview(context, 1200, confirm(1));
  // Four £5 lines, with two reduced to £1. The chosen pair determines who benefits.
  assert.deepEqual(a.shares, new Map([['a',200],['b',1000]]));
  assert.deepEqual(b.shares, new Map([['a',1000],['b',200]]));
  assert.notEqual(a.digest, b.digest);
  await assert.rejects(replayOfferReview(context, b.content, a.digest));
  const recovered = await replayOfferReview(context, a.content, a.digest);
  assert.deepEqual(recovered.evidence, confirm(0));
  assert.deepEqual(recovered.shares, a.shares);
});
