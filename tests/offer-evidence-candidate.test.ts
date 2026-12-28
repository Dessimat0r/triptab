import assert from 'node:assert/strict';
import test from 'node:test';
import { previewConfirmedUses, previewConfirmedPortionUses } from '../lib/offer-evidence-candidate';
import { applyAdjustments, type Adjustment } from '../lib/adjustments';
import { offerDetail, printedParts } from './oracle/offers';

const lines = [350, 300, 280, 250].map((amount, i) => ({ id: 'item-' + i, amount }));
const ids = lines.map(row => row.id);
const offer: Adjustment = { id: 'multi', kind: 'discount', scope: { type: 'items', itemIds: ids },
  rule: { version: 1, benefit: 'price', value: 500, buy: 2 } };
const groups = [{ items: ids.slice(0, 2) }, { items: ids.slice(2) }];

test('confirmed groups stay independent of price order, even across receipt currencies and exact remainder ties', () => {
  let compared = 0;
  for (const currency of ['GBP', 'JPY'] as const) {
    const scale = currency === 'JPY' ? 100 : 1;
    for (const benefit of ['price', 'amount', 'percent'] as const) {
      for (const rewardOnly of [true, false]) {
        for (let i = 0; i < 50; i++) {
          const items = lines.map(({ id }, j) => ({ id, amount: (500 + j * 53 + i * 17) * scale }));
          const uses = [[ids[0], ids[3]], [ids[1], ids[2]]];
          const adjustment = { ...offer, rewardOnly, rule: { version: 1 as const, buy: 2, benefit,
            cheapest: rewardOnly ? 1 : undefined, value: benefit === 'percent' ? 12.5 : 301 * scale } };
          const reference = offerDetail(adjustment, new Map(items.map(({ id, amount }, position) =>
            [id, { id, position, price: BigInt(amount) }])), uses, BigInt(scale));
          const result = previewConfirmedUses(items, adjustment, currency, uses.map(items => ({ items })));
          assert.deepEqual(result.uses.map(use => BigInt(use.saving)), reference.uses.map(use => use.saving));
          for (const id of ids) assert.equal(result.allocation[id], Number(reference.parts.get(id) ?? 0));
          assert.equal(Object.values(result.allocation).reduce((a, b) => a + b, 0), result.total);
          assert.deepEqual(previewConfirmedUses(items, adjustment, currency,
            uses.map(items => ({ items: [...items].reverse() })).reverse()).allocation, result.allocation);
          compared++;
        }
      }
    }
  }
  assert.equal(compared, 600);
});

test('binding caps and smaller printed totals need per-use evidence and preserve legacy replay', () => {
  const confirmed = [{ ...groups[0], saving: 80 }, { ...groups[1], saving: 20 }];
  for (const candidate of [{ ...offer, printedAmount: 100 }, { ...offer, rule: { ...offer.rule!, cap: 100 } }]) {
    const old = applyAdjustments(lines, [candidate], 'GBP');
    assert.throws(() => previewConfirmedUses(lines, candidate, 'GBP', groups), /Confirm each use/);
    assert.throws(() => previewConfirmedUses(lines, candidate, 'GBP', [confirmed[0], groups[1]]), /Confirm each use/);
    const result = previewConfirmedUses(lines, candidate, 'GBP', confirmed);
    assert.equal(result.total, 100);
    for (const use of confirmed) {
      const targets = lines.filter(line => use.items.includes(line.id));
      const expected = printedParts(BigInt(use.saving), targets.map(({ amount }, position) => ({ position, weight: BigInt(amount) })));
      assert.deepEqual(targets.map(({ id }) => result.allocation[id]), expected.map(Number));
    }
    assert.deepEqual(applyAdjustments(lines, [candidate], 'GBP'), old);
    assert.throws(() => previewConfirmedUses(lines, candidate, 'GBP', [{ ...groups[0], saving: 60 }, { ...groups[1], saving: 40 }]));
  }
});

test('rejects overlapping, unknown, ambiguous and non-native inputs without inferring a grouping', () => {
  for (const invalid of [[], [groups[0]], [groups[0], groups[0]], [groups[0], { items: [ids[2], 'other'] }]]) {
    assert.throws(() => previewConfirmedUses(lines, offer, 'GBP', invalid));
  }
  assert.throws(() => previewConfirmedUses(lines, offer, 'JPY', groups));
  assert.throws(() => previewConfirmedUses(lines, { ...offer, printedAmount: 181 }, 'GBP', groups));
  assert.throws(() => previewConfirmedUses(lines.map(line => ({ ...line, amount: 600 })),
    { ...offer, rewardOnly: true, rule: { ...offer.rule!, cheapest: 1 } }, 'GBP', groups), /tie/);
  assert.throws(() => previewConfirmedUses(lines, { ...offer, rule: { ...offer.rule!, currency: 'EUR' } }, 'GBP', groups));
});

test('equal remainders follow receipt position within each use even when evidence is reversed', () => {
  const items = lines.map(line => ({ ...line, amount: 100 }));
  const candidate = { ...offer, rule: { version: 1 as const, buy: 2, benefit: 'amount' as const, value: 1 } };
  const result = previewConfirmedUses(items, candidate, 'GBP', [{ items: [ids[3], ids[1]] }, { items: [ids[2], ids[0]] }]);
  assert.deepEqual(ids.map(id => result.allocation[id]), [1, 1, 0, 0]);
});

test('a stated reward boundary tie keeps each use and the explicitly discounted item; no guess is accepted', () => {
  const equal = lines.map(line => ({ ...line, amount: 500 }));
  const candidate: Adjustment = { ...offer, rewardOnly: true, rule: { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 0 } };
  const uses = [{ items: [ids[0], ids[1]], rewardItems: [ids[1]] }, { items: [ids[2], ids[3]], rewardItems: [ids[2]] }];
  // Two £5 pairs, with one explicitly identified free item in each.
  const result = previewConfirmedUses(equal, candidate, 'GBP', uses);
  assert.equal(result.total, 1000);
  assert.deepEqual(ids.map(id => result.allocation[id]), [0, 500, 500, 0]);
  assert.deepEqual(previewConfirmedUses(equal, candidate, 'GBP', uses.map(use => ({ ...use, items: [...use.items].reverse() })).reverse()).allocation, result.allocation);
  for (const invalid of [
    [{ ...uses[0], rewardItems: [] }, uses[1]],
    [{ ...uses[0], rewardItems: [ids[0], ids[1]] }, uses[1]],
    [{ ...uses[0], rewardItems: [ids[2]] }, uses[1]],
    [{ ...uses[0], rewardItems: undefined }, uses[1]],
  ]) assert.throws(() => previewConfirmedUses(equal, candidate, 'GBP', invalid));
  const unequal = equal.map((line, index) => ({ ...line, amount: index === 0 ? 400 : 500 }));
  assert.throws(() => previewConfirmedUses(unequal, candidate, 'GBP', uses));
  // Same amount selection across currencies; no fractional whole-unit reward.
  const yen = equal.map(line => ({ ...line, amount: line.amount * 100 }));
  assert.deepEqual(ids.map(id => previewConfirmedUses(yen, candidate, 'JPY', uses).allocation[id]), [0, 50000, 50000, 0]);
});

test('confirmed multi-reward ties cannot omit a strictly cheaper item or duplicate the tied one', () => {
  const items = [200, 500, 500, 300, 700, 700].map((amount, i) => ({id: 'portion-' + i, amount}));
  const candidate: Adjustment = { ...offer, scope: { type: 'items', itemIds: items.map(item => item.id) },
    rewardOnly: true, rule: { version: 1, buy: 3, cheapest: 2, benefit: 'amount', value: 100 } };
  const uses = [{ items: items.slice(0,3).map(item=>item.id), rewardItems: ['portion-0','portion-2'] },
    { items: items.slice(3).map(item=>item.id), rewardItems: ['portion-3','portion-5'] }];
  const result = previewConfirmedUses(items,candidate,'GBP',uses);
  // First use: £1 in a 2:5 ratio => 29p/71p. Second use: 3:7 => 30p/70p.
  assert.deepEqual(items.map(item=>result.allocation[item.id]), [29,0,71,30,0,70]);
  assert.equal(result.total,200);
  assert.throws(()=>previewConfirmedUses(items,candidate,'GBP',[{...uses[0],rewardItems:['portion-1','portion-2']},uses[1]]));
  assert.throws(()=>previewConfirmedUses(items,candidate,'GBP',[{...uses[0],rewardItems:['portion-0','portion-0']},uses[1]]));
});

test('explicit partial quantities reconcile full line prices and apply each use only to its selected units', () => {
  const items = [{id:'a',amount:900,quantity:{total:3}}, {id:'b',amount:850,quantity:{total:2}}];
  const candidate: Adjustment = { ...offer, scope:{type:'items', itemIds:['a','b'],portions:{a:2,b:2}},
    rewardOnly:true, rule:{version:1,buy:2,cheapest:1,benefit:'price',value:100} };
  const refs = ['a','a','a','b','b'].map((itemId,i)=>({itemId,unit:i<3?i:i-3}));
  const prices = refs.map((ref,i)=>({...ref,amount:[200,300,400,350,500][i]}));
  const uses = [{portions:[refs[0],refs[4]]},{portions:[refs[2],refs[3]]}];
  // A0 (£2) is discounted to £1 in use 1; B0 (£3.50) to £1 in use 2.
  // A1 is outside the offer and receives no saving.
  const result = previewConfirmedPortionUses(items,candidate,'GBP',prices,uses);
  assert.equal(result.total,350);
  assert.deepEqual(result.allocation,{a:100,b:250});
  assert.deepEqual(result.uses.map(use=>use.saving),[100,250]);
  assert.deepEqual(previewConfirmedPortionUses(items,candidate,'GBP',[...prices].reverse(),[...uses].reverse()).allocation,result.allocation);
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'GBP',prices.slice(1),uses));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'GBP',prices.map((p,i)=> i===0?{...p,amount:201}:p),uses));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'GBP',prices,[uses[0],{portions:[refs[0],refs[3]]}]));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'GBP',prices,[uses[0],{portions:[refs[2],refs[1]]}]));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'GBP',prices,[uses[0],{portions:[refs[2],{itemId:'b',unit:2}]}]));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'GBP',prices.map((p,i)=>i===1?{...prices[0]}:p),uses));
});

test('whole-unit repeated quantity ties and a binding printed saving retain the exact confirmed reward identities', () => {
  const items = [{id:'a',amount:400,quantity:{total:2}}, {id:'b',amount:400,quantity:{total:2}}];
  const candidate: Adjustment = { ...offer, scope:{type:'items',itemIds:['a','b']},printedAmount:200,
    rewardOnly:true,rule:{version:1,buy:2,cheapest:1,benefit:'price',value:0} };
  const refs = ['a','a','b','b'].map((itemId,index)=>({itemId,unit:index%2}));
  const prices = refs.map(ref=>({...ref,amount:200}));
  const uses = [{portions:[refs[0],refs[2]],rewardPortions:[refs[2]],saving:100},
    {portions:[refs[1],refs[3]],rewardPortions:[refs[1]],saving:100}];
  const result = previewConfirmedPortionUses(items,candidate,'JPY',prices,uses);
  assert.deepEqual(result.allocation,{a:100,b:100});
  assert.equal(result.total,200);
  assert.deepEqual(result.uses.map(use=>use.rewardPortions),[[refs[2]],[refs[1]]]);
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'JPY',prices,[{...uses[0],rewardPortions:undefined},uses[1]]));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'JPY',prices,[{...uses[0],rewardPortions:[refs[1]]},uses[1]]));
  assert.throws(()=>previewConfirmedPortionUses(items,candidate,'JPY',prices,[{...uses[0],saving:99},uses[1]]));
});

test('confirmed quantity allocations agree with independent rational per-use vectors', () => {
  let compared = 0;
  for (const currency of ['GBP','JPY'] as const) {
    const scale = currency === 'JPY' ? 100 : 1;
    for (const benefit of ['price','amount','percent'] as const) for (const rewardOnly of [true,false]) {
      for (let i=0;i<20;i++) {
        const amounts = [300+i*7,700+i*13,500+i*11,200+i*5,900+i*17].map(value=>value*scale);
        const refs = ['a','a','a','b','b'].map((itemId,index)=>({itemId,unit:index<3?index:index-3}));
        const items = [{id:'a',amount:amounts[0]+amounts[1]+amounts[2],quantity:{total:3}},
          {id:'b',amount:amounts[3]+amounts[4],quantity:{total:2}}];
        const prices = refs.map((ref,index)=>({...ref,amount:amounts[index]}));
        const groups = [{portions:[refs[2],refs[4]]},{portions:[refs[0],refs[3]]}];
        const candidate: Adjustment = { ...offer, scope:{type:'items',itemIds:['a','b'],portions:{a:2,b:2}}, rewardOnly,
          rule:{version:1,buy:2,cheapest:rewardOnly?1:undefined,benefit,value:benefit==='percent'?12.5:101*scale} };
        const key = (ref:typeof refs[number])=>ref.itemId+ref.unit;
        const reference = offerDetail(candidate,new Map(prices.map((price,position)=>[key(price),
          {id:key(price),position,price:BigInt(price.amount)}])),groups.map(group=>group.portions.map(key)),BigInt(scale));
        const expected = Object.fromEntries(items.map(item=>[item.id,prices.filter(price=>price.itemId===item.id)
          .reduce((sum,price)=>sum+Number(reference.parts.get(key(price))??BigInt(0)),0)]));
        const actual = previewConfirmedPortionUses(items,candidate,currency,prices,groups);
        assert.deepEqual(actual.allocation,expected);
        assert.equal(actual.total,Object.values(expected).reduce((sum,amount)=>sum+amount,0));
        assert.deepEqual(actual.uses.map(use=>BigInt(use.saving)),reference.uses.map(use=>use.saving));
        assert.equal(reference.parts.has(key(refs[1])),false);
        compared++;
      }
    }
  }
  assert.equal(compared,240);
});
