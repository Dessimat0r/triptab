"use client";

import { useId, useState } from "react";
import { t as uiText } from "@/lib/ui-language";
import { itemRange, type ItemRange } from "@/lib/item-split-shortcuts";

type Line = { id: string; name: string };
type Buyer = { id: string; name: string };

export default function ItemSplitRange({ items, members, disabled, onAssign }: {
  items: Line[];
  members: Buyer[];
  disabled: boolean;
  onAssign: (range: ItemRange, buyer: string) => void;
}) {
  const id = useId();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [buyer, setBuyer] = useState("");
  const range = itemRange(items, first, last);
  const person = members.find(member => member.id === buyer);
  const preview = range && person ? uiText("Lines {first} ({firstItem}) through {last} ({lastItem}) will be assigned only to {person}.", {
    first, last, firstItem: items[range.start].name, lastItem: items[range.start + range.ids.length - 1].name, person: person.name,
  }) : "";
  return <details className="item-split-range">
    <summary>{uiText("Assign a range of lines")}</summary>
    <fieldset disabled={disabled}>
      <legend className="sr-only">{uiText("Assign a range of lines")}</legend>
      <p className="footnote">{uiText("Enter the first and last line numbers to give those lines to one person. Other lines stay as they are.")}</p>
      <div className="item-split-range-fields">
        <label htmlFor={`${id}-first`}>{uiText("First line")}<input id={`${id}-first`} value={first} onChange={event => setFirst(event.target.value)} inputMode="numeric" maxLength={4} autoComplete="off" /></label>
        <label htmlFor={`${id}-last`}>{uiText("Last line")}<input id={`${id}-last`} value={last} onChange={event => setLast(event.target.value)} inputMode="numeric" maxLength={4} autoComplete="off" /></label>
        <label htmlFor={`${id}-buyer`}>{uiText("Only this person")}<select id={`${id}-buyer`} value={buyer} onChange={event => setBuyer(event.target.value)}>
          <option value="">{uiText("Choose a traveller")}</option>
          {members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
      </div>
      <p id={`${id}-preview`} className="footnote" role="status">{preview || (first && last && !range
        ? uiText("Enter two line numbers in order between 1 and {count}.", { count: items.length }) : null)}</p>
      <button type="button" className="quiet" disabled={!range || !person} aria-describedby={`${id}-preview`} onClick={() => {
        if (!range || !person) return;
        onAssign(range, person.id);
      }}>{uiText("Assign selected lines")}</button>
    </fieldset>
  </details>;
}
