import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

test('the fenced format-6 reader validates original and settlement limits separately', () => {
  const script = `
    import assert from 'node:assert/strict';
    import { balances, expenseTotal, parseStoredTrip, validateLedger, NATIVE_SETTLEMENT_RULE } from './lib/model.ts';
    import { currencyAmountLimit, CURRENCIES } from './lib/currency-policy.ts';
    import { parseAmountText } from './lib/amount-text.ts';
    import { settlementPlan } from './lib/amount-limit.ts';
    const dinner = (currency, amount, rate) => ({
      id:'meal', title:'Meal', payer:'a', date:'2026-12-27', currency, tax:0, tip:0, discount:0,
      adjustmentAllocation:NATIVE_SETTLEMENT_RULE, items:[{id:'item',name:'Meal',amount,members:['a','b']}],
      ...(rate ? {fx:{rate,asOf:'2026-12-27',source:'manual'}} : {})
    });
    const trip = (currency, expense, payment = 0) => ({id:'trip',name:'Holiday',currency,members:[{id:'a',name:'A'},{id:'b',name:'B'}],expenses:[expense],drafts:[],payments:payment ? [{id:'payment',date:'2026-12-27',from:'b',to:'a',amount:payment}] : []});
    for (const {code} of CURRENCIES) {
      const cap = currencyAmountLimit(code);
      assert.equal(parseAmountText(String(cap/100),code).hundredths,cap);
      assert.equal(parseAmountText(String(cap/100+1),code),null);
      assert.equal(settlementPlan(cap+100,code).next,cap);
      const quantum = ['ISK','JPY','KRW','VND','CLP'].includes(code) ? 100:1;
      const valid = trip(code,dinner(code,cap),cap);
      assert.equal(expenseTotal(parseStoredTrip(valid).expenses[0],code),cap);
      assert.throws(()=>parseStoredTrip(trip(code,dinner(code,cap+quantum))));
      assert.throws(()=>parseStoredTrip(trip(code,dinner(code,cap),cap+quantum)));
    }
    for (const [currency, receipt, payment, expected] of [
      ['VND',dinner('VND',150000000),120000000,150000000],
      ['GBP',dinner('IDR',200000000,0.00005),0,10000],
      ['VND',dinner('EUR',20000,27000),0,540000000],
    ]) {
      const parsed = validateLedger({trips:[trip(currency,receipt,payment)]},{preserveCalculationRules:true});
      assert.equal(expenseTotal(parsed.trips[0].expenses[0],currency),expected);
      assert.equal(balances(parsed.trips[0]).reduce((a,b)=>a+b,0),0);
    }
    assert.throws(()=>validateLedger({trips:[trip('GBP',dinner('IDR',200000000,1))]}));
    const malformed = trip('GBP',dinner('GBP',100));
    malformed.expenses[0].tip = 100000001;
    assert.throws(()=>parseStoredTrip(malformed));
  `;
  execFileSync(process.execPath, ['--import','tsx','--input-type=module','-e',script], {
    env:{...process.env, NEXT_PUBLIC_TRIPTAB_FINANCIAL_FORMAT:'6'}, encoding:'utf8'
  });
});
