'use client';

import { formatMoney, formatMoneyInput } from '@/lib/money-format';
import type { Trip } from '@/lib/model';
import type { WaitingManualRecovery } from '@/lib/receipt-allocation-recovery';
import { t as uiText } from '@/lib/ui-language';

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
  const raw = (key: string) => Object.hasOwn(money?.unfinished ?? {}, key)
    ? <><dt>{uiText('Unfinished value')}</dt><dd><code style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{money!.unfinished![key]}</code></dd></> : null;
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
        <dt>{uiText('Amount')}</dt><dd>{amount(amounts.has(item.id) ? amounts.get(item.id)! : 0)}</dd>{raw('item:'+item.id)}
        <dt>{uiText('Shared with')}</dt><dd>{selected(item.members)}</dd>
        {item.percentages && <><dt>{uiText('Percentages')}</dt><dd>{shares(item.percentages, '%')}</dd></>}
        {item.units && <><dt>{uiText('Quantity')}</dt><dd>{item.units.total} {item.units.label}</dd><dt>{uiText('Shares')}</dt><dd>{shares(item.units.allocations)}</dd></>}
      </dl>
    </section>)}
  </section>;
}
