'use client';

import { formatMoney, formatMoneyInput } from '@/lib/money-format';
import type { Trip } from '@/lib/model';
import type { WaitingManualRecovery } from '@/lib/receipt-allocation-recovery';
import { t as uiText } from '@/lib/ui-language';
import { displayLanguageName } from '@/lib/receipt-languages';

/** Deliberately read-only. An earlier waiting form's line IDs and amounts
 * cannot authorize proposed OCR values. Show its exact typed values for
 * comparison, not a new receipt or an automatically restored expense. */
export function ReceiptRecoveryReview({ recovery, trip }: { recovery: WaitingManualRecovery; trip: Trip }) {
  const { fields, currency } = recovery, money = fields.money;
  const name = (id: string) => trip.members.find(member => member.id === id)?.name ?? uiText('Unknown');
  const amount = (value: number | null) => value === null ? uiText('Unreadable')
    : currency ? formatMoney(value, currency) : formatMoneyInput(value);
  const selected = (ids: string[]) => ids.map(name).join(', ') || uiText('None');
  const shares = (values: Record<string, number>, suffix = '') => Object.entries(values).map(([id, value]) =>
    `${name(id)}: ${value}${suffix}`).join(', ');
  const names = new Map(fields.text?.names?.map(item => [item.id, item.name]));
  const amounts = new Map(money?.items?.map(item => [item.id, item.amount]));
  const itemName = (id: string) => names.get(id) || uiText('Item {index}', {index:fields.items.findIndex(row=>row.id===id)+1});
  const raw = (key: string) => Object.hasOwn(money?.unfinished ?? {}, key)
    ? <><dt>{uiText('Unfinished value')}</dt><dd><code style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{money!.unfinished![key]}</code></dd></> : null;
  const formLabels:Record<string,string>={kind:'Adjustment type',label:'Label (optional)',mode:'Amount or percentage',ruleMode:'Offer rule',benefit:'Saving type',
    ruleValue:'Offer value',buy:'Portions per offer',cheapest:'Cheapest portions discounted',cap:'Maximum saving (optional)',limit:'Maximum uses (optional)',
    pairing:'Pairing',ruleCurrency:'Currency',savedName:'Rule name',printedText:'Printed saving (optional)',stacking:'This offer stacks with the other discount',group:'Group',
    portions:'Quantity',purchased:'Quantity',sharing:'Split method',people:'Shared with',memberAmounts:'Shares',amountText:'Amount',percentText:'Percent',
    scopeType:'Applies to',itemIds:'Chosen items',manual:'Shares',parts:'Shares'};
  const formValue=(key:string,value:unknown):string=>{
    if(value===null||value==='')return uiText('Not set');
    if(typeof value==='boolean')return uiText(value?'Yes':'No');
    if(Array.isArray(value))return value.map(id=>key==='people'?name(String(id)):itemName(String(id))).join(', ')||uiText('None');
    if(typeof value==='object')return Object.entries(value).map(([id,text])=>(key==='memberAmounts'?name(id):itemName(id))+': '+String(text)).join(', ')||uiText('None');
    if(typeof value==='string'){
      const labels:Record<string,Record<string,string>>={
        kind:{discount:'Discount',charge:'Charge'},mode:{amount:'Amount',percent:'Percent',rule:'Offer rule'},
        ruleMode:{custom:'Custom rule…',bogof:'Buy one, get one free',secondPrice:'Buy one, get one for a set price',bundle:'Bundle for a set price',percentage:'Percentage off',fixed:'Fixed amount off'},
        benefit:{percent:'Percentage off',amount:'Amount off',price:'Set price'},pairing:{'highest-lowest':'Highest with lowest'},
        sharing:{items:'Follow item shares',cheapest:'Give saving to discounted portions',equal:'Split equally between selected people',exact:'Set amounts per person'},
        scopeType:{receipt:'Whole receipt',items:'Chosen items'},
      };
      const label=Object.hasOwn(labels,key)&&Object.hasOwn(labels[key],value)?labels[key][value]:undefined;
      if(label)return uiText(label);
    }
    return String(value);
  };
  return <section className="saved-expense-recovery" aria-label={uiText('Earlier manual receipt values')}>
    <h4>{uiText('Earlier manual receipt values')}</h4>
    <p>{uiText('These are your earlier entries, not recognised receipt values. Compare them with the current receipt before saving.')}</p>
    <dl>
      {fields.text?.title !== undefined && <><dt>{uiText('Expense name')}</dt><dd>{fields.text.title}</dd></>}
      {fields.purchase?.date !== undefined && <><dt>{uiText('Date')}</dt><dd>{fields.purchase.date}</dd></>}
      {fields.purchase?.time !== undefined && <><dt>{uiText('Time')}</dt><dd>{fields.purchase.time}</dd></>}
      {fields.purchase?.timezone !== undefined && <><dt>{uiText('Time zone')}</dt><dd>{fields.purchase.timezone}</dd></>}
      <dt>{uiText('Currency')}</dt><dd>{currency ?? uiText('Not set')}</dd>
      <dt>{uiText('Paid by')}</dt><dd>{name(fields.payer)}</dd>
      {fields.place?.label !== undefined && <><dt>{uiText('Receipt location')}</dt><dd>{fields.place.label ?? uiText('Not set')}</dd></>}
      {fields.place?.removeHint && <><dt>{uiText('Device location hint')}</dt><dd>{uiText('Removed')}</dd></>}
      {fields.splitMembers && <><dt>{uiText('Shared with')}</dt><dd>{selected(fields.splitMembers)}</dd></>}
      {fields.percentages && <><dt>{uiText('Percentages')}</dt><dd>{shares(fields.percentages, '%')}</dd></>}
      {(['tax','tip','discount'] as const).map(key => {
        const label = key === 'tax' ? 'Tax' : key === 'tip' ? 'Tip' : 'Discount';
        return money?.[key] !== undefined || Object.hasOwn(money?.unfinished ?? {}, key) ? <div key={key}>
          <dt>{uiText(label)}</dt><dd>{money?.[key] !== undefined ? amount(money[key]!) : uiText('Not set')}</dd>{raw(key)}
        </div> : null;
      })}
      {money?.bank && <><dt>{uiText('Bank debit')}</dt><dd>{money.bank.amount === null ? uiText('Removed') : formatMoney(money.bank.amount, money.bank.settlementCurrency)}</dd>{raw('bank')}</>}
      {money?.fx && <><dt>{uiText('Exchange rate')}</dt><dd>{money.fx.rate ?? uiText('Use daily rate')}</dd>{raw('fx')}</>}
    </dl>
    {fields.items.map((item,index) => <section key={item.id} className="saved-expense-recovery">
      <h5>{uiText('Item {index}', {index:index+1})}{names.has(item.id) ? ': ' + names.get(item.id) : ''}</h5>
      <dl>
        {fields.translated?.filter(edit=>edit.id===item.id).map(edit=><div key={edit.language}><dt>{displayLanguageName(edit.language)}</dt><dd dir="auto">{edit.text}</dd></div>)}
        {fields.pairs?.filter(edit=>edit.id===item.id&&edit.output.kind==='new').map(edit=><div key={edit.language}><dt>{displayLanguageName(edit.language)}</dt><dd dir="auto">{edit.typed??(edit.output.kind==='new'?edit.output.value:'')}</dd>{edit.typed!==undefined&&edit.output.kind==='new'&&<><dt>{uiText('Earlier paired translation')}</dt><dd dir="auto">{edit.output.value}</dd></>}</div>)}
        <dt>{uiText('Amount')}</dt><dd>{amount(amounts.has(item.id) ? amounts.get(item.id)! : 0)}</dd>{raw('item:'+item.id)}
        <dt>{uiText('Shared with')}</dt><dd>{selected(item.members)}</dd>
        {item.percentages && <><dt>{uiText('Percentages')}</dt><dd>{shares(item.percentages, '%')}</dd></>}
        {item.units && <><dt>{uiText('Quantity')}</dt><dd>{item.units.total} {item.units.label}</dd><dt>{uiText('Shares')}</dt><dd>{shares(item.units.allocations)}</dd></>}
        {fields.adjustments?.quantities.filter(value=>value.id===item.id).map(value=><div key={value.id}><dt>{uiText('Quantity')}</dt><dd>{value.total}</dd></div>)}
      </dl>
    </section>)}
    {fields.adjustments?.added.map(({id,set:row})=><section key={id} className="saved-expense-recovery">
      <h5>{uiText(row.kind==='charge'?'Charge':'Discount')}{row.label?': '+row.label:''}</h5>
      <dl>
        {row.amount!==undefined&&<><dt>{uiText('Amount')}</dt><dd>{amount(row.amount)}</dd></>}
        {row.percent!==undefined&&<><dt>{uiText('Percent')}</dt><dd>{row.percent}%</dd></>}
        {row.scope&&<><dt>{uiText('Applies to')}</dt><dd>{row.scope.type==='receipt'?uiText('Whole receipt'):row.scope.itemIds.map(itemName).join(', ')}</dd>
          {row.scope.type==='items'&&row.scope.portions&&<><dt>{uiText('Quantity')}</dt><dd>{Object.entries(row.scope.portions).map(([id,count])=>itemName(id)+': '+count).join(', ')}</dd></>}</>}
        {row.rule&&<><dt>{uiText('Offer rule')}</dt><dd>{uiText(row.rule.benefit==='percent'?'Percentage off':row.rule.benefit==='amount'?'Amount off':'Set price')}: {row.rule.benefit==='percent'?row.rule.value+'%':row.rule.currency?formatMoney(row.rule.value,row.rule.currency):amount(row.rule.value)}</dd>
          {row.rule.buy!==undefined&&<><dt>{uiText('Portions per offer')}</dt><dd>{row.rule.buy}</dd></>}
          {row.rule.cheapest!==undefined&&<><dt>{uiText('Cheapest portions discounted')}</dt><dd>{row.rule.cheapest}</dd></>}
          {row.rule.cap!==undefined&&<><dt>{uiText('Maximum saving (optional)')}</dt><dd>{row.rule.currency?formatMoney(row.rule.cap,row.rule.currency):amount(row.rule.cap)}</dd></>}
          {row.rule.limit!==undefined&&<><dt>{uiText('Maximum uses (optional)')}</dt><dd>{row.rule.limit}</dd></>}
          {row.rule.pairing&&<><dt>{uiText('Pairing')}</dt><dd>{uiText('Highest with lowest')}</dd></>}
          {row.rule.currency&&<><dt>{uiText('Currency')}</dt><dd>{row.rule.currency}</dd></>}</>}
        {row.group&&<><dt>{uiText('Group')}</dt><dd>{row.group}</dd></>}
        {row.stacking!==undefined&&<><dt>{uiText('This offer stacks with the other discount')}</dt><dd>{uiText(row.stacking?'Yes':'No')}</dd></>}
        {row.rewardOnly&&<><dt>{uiText('Split method')}</dt><dd>{uiText('Give saving to discounted portions')}</dd></>}
        {row.printedAmount!==undefined&&<><dt>{uiText('Printed saving (optional)')}</dt><dd>{amount(row.printedAmount)}</dd></>}
        {row.allocation&&<><dt>{uiText('Shares')}</dt><dd>{Object.entries(row.allocation).map(([id,value])=>itemName(id)+': '+amount(value)).join(', ')}</dd></>}
        {row.memberSplit&&<><dt>{uiText('Shared with')}</dt><dd>{row.memberSplit.mode==='equal'?selected(row.memberSplit.memberIds):Object.entries(row.memberSplit.amounts).map(([id,value])=>name(id)+': '+amount(value)).join(', ')}</dd></>}
      </dl>
    </section>)}
    {fields.adjustmentForm&&<section className="saved-expense-recovery">
      <h5>{uiText(fields.adjustmentForm.origin.type==='existing'?'Edit discount or charge':fields.adjustmentForm.origin.type==='new'&&fields.adjustmentForm.origin.kind==='charge'?'Add charge':'Add discount')}</h5>
      <p>{uiText('Unfinished value')}</p>
      <dl>{Object.entries(fields.adjustmentForm.changes).map(([key,value])=><div key={key}>
        <dt>{uiText(formLabels[key]??key)}</dt><dd><code style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{formValue(key,value)}</code></dd>
      </div>)}</dl>
    </section>}
  </section>;
}
