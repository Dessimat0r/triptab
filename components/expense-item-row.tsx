"use client";


import { t as uiText } from "@/lib/ui-language";
import { useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown } from "lucide-react";

type RosterMember = { id: string; name: string };

export function ItemSplitShortcuts({ index, people, assigned, canCopy, disabled, onOnly, onCopy }: {
  index: number; people: RosterMember[]; assigned: string[]; canCopy: boolean; disabled: boolean;
  onOnly: (id: string) => void; onCopy: () => void;
}) {
  const names = assigned.map(id => people.find(member => member.id === id)?.name).filter(Boolean);
  const all = people.length > 1 && names.length === people.length;
  const descriptive = all ? uiText("Everyone") : names.length ? names.join(", ") : uiText("No travellers selected");
  const compact = all || names.length <= 2 ? descriptive : uiText("{value0} +{value1}", {
    value0: names.slice(0, 2).join(", "), value1: names.length - 2,
  });
  function closeAfterAction(control: HTMLElement) {
    const disclosure = control.closest<HTMLDetailsElement>(".item-split-shortcuts");
    if (!disclosure) return;
    disclosure.open = false;
    disclosure.querySelector("summary")?.focus();
  }
  return <details className="item-split-shortcuts" role="group" aria-label={uiText("People for {value0}", { value0: index + 1 })}>
    <summary className="item-share-summary">
      <span className="item-share-summary-compact" aria-hidden="true">{compact}</span>
      <span className="sr-only">{descriptive}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
    <div className="item-split-shortcut-actions">
      <select aria-label={uiText("Only this person on line {value0}", { value0: index + 1 })} value="" disabled={disabled}
        onChange={event => {
          if (!event.target.value) return;
          onOnly(event.target.value);
          closeAfterAction(event.currentTarget);
        }}>
        <option value="">{uiText("Only this person")}</option>
        {people.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
      </select>
      {canCopy && <button className="quiet" type="button" disabled={disabled} onClick={event => {
        onCopy();
        closeAfterAction(event.currentTarget);
      }}>{uiText("Same as line above")}</button>}
    </div>
  </details>;
}

/**
 * One line of an itemised expense. Collapsed, it reads as a single row (name,
 * price and a flag when something needs checking) with the people chips
 * beneath it. Opening the row shows the line's own editors. A line that cannot
 * be saved as it is opens by itself, and a correction jump opens a closed one
 * (the editors stay in the document inside the closed disclosure).
 */
export default function ExpenseItemRow({ id, index, name, detail, price, flag, unassigned, open: initiallyOpen, sharing, badges, children }: {
  id: string;
  index: number;
  name: string;
  /** The other language's name, when the line has both. */
  detail?: string;
  price: string;
  /** A short reason the line needs checking, such as "Check" or "Price". */
  flag?: string;
  unassigned?: boolean;
  /** Whether the line opens when first shown. Later changes never close it under the person. */
  open: boolean;
  /** The line's people, given whether the line is open so its split method can follow. */
  sharing?: (open: boolean) => ReactNode;
  badges?: ReactNode;
  children: ReactNode;
}) {
  const [defaultOpen] = useState(initiallyOpen);
  const [open, setOpen] = useState(initiallyOpen);
  const label = name.trim() || `Item ${index + 1}`;
  return <div className={`item${open ? " item--open" : ""}${unassigned ? " item--unassigned" : ""}`} id={id}>
    <details className="item-edit" open={defaultOpen || undefined} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="item-summary-name"><span className="item-line-index" aria-hidden="true">{index + 1}.</span>{label}{badges}{detail && <small>{detail}</small>}</span>
        {flag && <span className="item-flag"><AlertTriangle size={13} aria-hidden="true" />{flag}</span>}
        <span className="item-summary-price">{price}</span>
        <ChevronDown className="item-summary-chevron" size={18} aria-hidden="true" />
        <span className="sr-only">{open ? uiText("Close item {value0}", { value0: index + 1 }) : uiText("Edit item {value0}", { value0: index + 1 })}</span>
      </summary>
      <div className="item-body">{children}</div>
    </details>
    {sharing?.(open)}
  </div>;
}
