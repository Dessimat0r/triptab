'use client';
import { useState } from 'react';
import { parseAmountText } from '@/lib/amount-text';
import type { ConfirmedUses } from '@/lib/confirmed-uses-schema';
import { formatMoneyInput } from '@/lib/money-format';
import type { DraftItem } from '@/lib/model';
import { t } from '@/lib/ui-language';

type Row = { price: string; use: string; reward: boolean };
export function ConfirmedUseFields({ items, uses, currency, rewardOnly, initial, onConfirm }: {
  items: DraftItem[]; uses: number; currency?: string | null; rewardOnly?: boolean; initial?: ConfirmedUses;
  onConfirm: (value: ConfirmedUses | undefined) => void;
}) {
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(initial?.prices.map(price => {
    const index = initial.groups.findIndex(group => group.portions.some(p => p.itemId === price.itemId && p.unit === price.unit));
    return [JSON.stringify([price.itemId, price.unit]), { price: formatMoneyInput(price.amount, currency),
      use: index < 0 ? '' : String(index + 1), reward: initial.groups[index]?.rewardPortions?.some(p => p.itemId === price.itemId && p.unit === price.unit) ?? false }];
  }) ?? []));
  const [savings, setSavings] = useState<Record<number, string>>(() => Object.fromEntries(initial?.groups.flatMap((group, index) =>
    group.saving === undefined ? [] : [[index, formatMoneyInput(group.saving, currency)]]) ?? []));
  const [error, setError] = useState('');
  const groups = Array.from({ length: uses }, (_, index) => index);
  const portions = items.flatMap(item => Array.from({ length: item.quantity?.total ?? 1 }, (_, unit) => ({ item, unit, key: JSON.stringify([item.id, unit]) })));
  const empty: Row = { price: '', use: '', reward: false };
  function change(key: string, patch: Partial<Row>) {
    onConfirm(undefined);
    setRows(current => ({ ...current, [key]: { ...empty, ...current[key], ...patch } }));
  }
  function confirm() {
    const evidence: ConfirmedUses = { version: 1, prices: [], groups: groups.map(() => ({ portions: [] })) };
    for (const { item, unit, key } of portions) {
      const row = rows[key] ?? empty;
      const amount = parseAmountText(row.price, currency)?.hundredths;
      if (amount === undefined) { setError('Enter the price for each purchased portion.'); return; }
      const ref = { itemId: item.id!, unit };
      evidence.prices.push({ ...ref, amount });
      if (!row.use) continue;
      const group = evidence.groups[Number(row.use) - 1];
      group.portions.push(ref);
      if (rewardOnly && row.reward) (group.rewardPortions ??= []).push(ref);
    }
    for (const index of groups) if (savings[index]?.trim()) {
      const saving = parseAmountText(savings[index], currency)?.hundredths;
      if (saving === undefined) { setError('Enter a valid amount for the saving.'); return; }
      evidence.groups[index].saving = saving;
    }
    if (evidence.groups.some(group => group.portions.length === 0)) { setError('Choose the portions in each use.'); return; }
    setError('');
    onConfirm(evidence);
  }
  return <fieldset>
    <legend>{t('Confirm the portions in each offer use')}</legend>
    <p>{t('Enter the price of each portion immediately before this offer. Select the use it belongs to, or leave it outside the offer.')}</p>
    {portions.map(({ item, unit, key }) => {
      const row = rows[key] ?? empty;
      return <fieldset key={key}>
        <legend>{item.name}{(item.quantity?.total ?? 1) > 1 ? ` · ${t('Portion {value0}', { value0: unit + 1 })}` : ''}</legend>
        <label>{t('Portion price')}<input inputMode="decimal" maxLength={14} value={row.price} onChange={event => change(key, { price: event.target.value })} /></label>
        <label>{t('Offer use')}<select value={row.use} onChange={event => change(key, { use: event.target.value })}>
          <option value="">{t('Outside the offer')}</option>
          {groups.map(index => <option key={index} value={index + 1}>{t('Use {value0}', { value0: index + 1 })}</option>)}
        </select></label>
        {rewardOnly && row.use && <label><input type="checkbox" checked={row.reward} onChange={event => change(key, { reward: event.target.checked })} />{t('This portion receives the discount')}</label>}
      </fieldset>;
    })}
    {groups.map(index => <label key={index}>{t('Verified saving for use {value0} (optional)', { value0: index + 1 })}<input inputMode="decimal" maxLength={14}
      value={savings[index] ?? ''} onChange={event => { onConfirm(undefined); setSavings(current => ({ ...current, [index]: event.target.value })); }} /></label>)}
    {error && <p role="alert">{t(error)}</p>}
    <button type="button" className="quiet" onClick={confirm}>{t('Check confirmed uses')}</button>
  </fieldset>;
}
