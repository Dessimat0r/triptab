import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptRecoveryReview } from '../components/receipt-recovery-review';
import type { WaitingManualRecovery } from '../lib/receipt-allocation-recovery';
import { setUiLanguage, translateUi } from '../lib/ui-language';
import type { Trip } from '../lib/model';

const trip:Trip={id:'trip',ownerId:'a',name:'Test',currency:'GBP',members:[{id:'a',name:'Alice'},{id:'b',name:'Benoît'}],expenses:[],payments:[],drafts:[]};
const recovery:WaitingManualRecovery={currency:'GBP',fields:{payer:'a',items:[{id:'line',members:['a','b']}],
  lineChange:{added:['line'],removed:[]},text:{names:[{id:'line',name:'Manual bread'}]},
  pairs:[{id:'line',language:'fr',source:'edited',output:{kind:'new',value:'Pain'},typed:'Pain complet'}],
  money:{currency:'GBP',items:[{id:'line',amount:1250}]},
  adjustments:{added:[{id:'offer',set:{kind:'discount',label:'Earlier voucher',amount:225,scope:{type:'items',itemIds:['line']},memberSplit:{mode:'exact',amounts:{b:225}}},unset:[]}],edited:[],removed:[],quantities:[]},
  adjustmentForm:{version:1,id:'pending',entryId:'draft',currency:'GBP',settlement:'GBP',origin:{type:'new',kind:'charge'},
    changes:{label:'Unfinished service',amountText:'1000001',scopeType:'receipt',people:['b']}}}};
test('prior manual review presents exact adjusted and unfinished values as read-only, with translated controls',context=>{
  context.after(()=>setUiLanguage('en'));
  for(const locale of ['en','es','fr','de'] as const){
    setUiLanguage(locale);
    const html=renderToStaticMarkup(createElement(ReceiptRecoveryReview,{recovery,trip}));
    for(const value of ['Manual bread','Pain complet','Earlier voucher','Unfinished service','1000001','Benoît',
      translateUi('Add charge',locale),translateUi('Whole receipt',locale)])assert.ok(html.includes(value),value);
    assert.doesNotMatch(html,/<(?:button|input|form|select|textarea)\b|scan-line/);
  }
});
