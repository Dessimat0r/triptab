'use client';
import { t as uiText } from '@/lib/ui-language';

import { useId, useRef, useState } from 'react';
import ModalA11y from './modal-accessibility';
import { CsvParticipantMappingRequired, previewImport, type CsvParticipantCell, type ImportPreview, type SharedByChoice, type SharedBySplitAliases } from '@/lib/import-ledger';
import { requireImportRequestFits, TRIPTAB_EXPORT_FILE_BYTES } from '@/lib/import-export-limits';
import { expenseShares } from '@/lib/model';
import { tripSummary } from '@/lib/trip-insights';
import { formatMoney } from '@/lib/money-format';
import { financialFormatHeaders } from '@/lib/financial-format';
export default function ImportHoliday({
  accountId,
  onClose,
  onImported,
}: {
  accountId: string;
  onClose: () => void;
  onImported: (tripId: string) => Promise<void>;
}) {
  const id = useId(),
    [preview, setPreview] = useState<ImportPreview | null>(null),
    [selected, setSelected] = useState(0),
    [memberId, setMemberId] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [fileDraft, setFileDraft] = useState<{ text: string; name: string } | null>(null),
    [mappingCells, setMappingCells] = useState<CsvParticipantCell[]>([]),
    [mappings, setMappings] = useState<Partial<Record<number, SharedByChoice>>>({}),
    [splitAliases, setSplitAliases] = useState<SharedBySplitAliases>({}),
    [confirmedTravellers, setConfirmedTravellers] = useState(false),
    [mappingPage, setMappingPage] = useState(0),
    [expensePage, setExpensePage] = useState(0);
  const fileRead = useRef(0);
  const pageSize = 20;
  function readPreview(source: { text: string; name: string }, choices: typeof mappings, aliases: SharedBySplitAliases) {
    try {
      setPreview(previewImport(source.text, source.name, choices, aliases));
      setMappingCells([]);
      setSelected(0);
      setExpensePage(0);
    } catch (cause) {
      if (cause instanceof CsvParticipantMappingRequired) setMappingCells(cause.cells);
      else setError(cause instanceof Error ? cause.message : 'The file could not be read.');
    }
  }
  const trip = preview?.trips[selected],
    summary = trip ? tripSummary(trip) : null;
  return (
    <ModalA11y className="overlay" onClose={onClose}>
      <section
        className="modal small"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
      >
        <div className="modalheading">
          <h2 id={`${id}-title`}>{uiText('Import a holiday')}</h2>
          <button className="quiet" onClick={onClose} disabled={busy}>
            {uiText('Close')}
          </button>
        </div>
        <p className="footnote">
          {uiText(
            'Restore a TripTab JSON export, TripTab CSV or Splitwise CSV as a new holiday. CSV also accepts Date, Description, Amount, Currency, Paid by and Shared by columns.',
          )}
        </p>
        <label>
          {uiText('Import file')}
          <input
            type="file"
            accept=".json,.csv,application/json,text/csv"
            disabled={busy}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              const attempt = ++fileRead.current;
              setFileDraft(null);
              setMappingCells([]);
              setMappings({});
              setSplitAliases({});
              setMappingPage(0);
              setConfirmedTravellers(false);
              setError('');
              setPreview(null);
              setMemberId('');
              if (!file) return;
              try {
                if (file.size > TRIPTAB_EXPORT_FILE_BYTES)
                  throw Error('Import files must be no larger than 8 MiB.');
                const source = { text: await file.text(), name: file.name };
                if (attempt !== fileRead.current) return;
                setFileDraft(source);
                readPreview(source, {}, {});
              } catch (cause) {
                if (attempt !== fileRead.current) return;
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'The file could not be read.',
                );
              }
            }}
          />
        </label>
        {fileDraft && mappingCells.length > 0 && <section aria-label={uiText('Resolve ambiguous travellers')}>
          <h3>{uiText('Resolve ambiguous travellers')}</h3>
          {mappingCells.slice(mappingPage * pageSize, (mappingPage + 1) * pageSize).map(cell => <div key={cell.row}>
          <label>
            {uiText('Shared by on row')} {cell.row}: {cell.input}
            <select value={mappings[cell.row] ?? ''} onChange={(event) => {
              const choice = event.target.value;
              const existing = cell.existingTravellers.find(name => choice === `existing:${name}`);
              const mapping: SharedByChoice | undefined = existing !== undefined ? `existing:${existing}`
                : (choice === 'one' && cell.canKeep) || (choice === 'separate' && cell.canSplit) ? choice : undefined;
              setMappings(previous => ({ ...previous, [cell.row]: mapping }));
            }}>
              <option value="">{uiText('Choose how to read this cell')}</option>
              {cell.canKeep && <option value="one">{uiText(cell.canSplit ? 'Keep as one traveller name' : 'Use this traveller name')}</option>}
              {cell.canSplit && <option value="separate">{uiText('Split into separate travellers')}</option>}
              {cell.existingTravellers.map(name => <option key={name} value={`existing:${name}`}>
                {uiText('Use existing traveller: {value0}', { value0: name })}
              </option>)}
            </select>
          </label>
          {mappings[cell.row] === 'separate' && cell.splitAliases.map(alias => <label key={alias.index}>
            {uiText('Match {value0} on row {value1}', { value0: alias.input, value1: cell.row })}
            <select value={splitAliases[cell.row]?.[alias.index] ?? ''} onChange={event => {
              const value = event.target.value;
              setSplitAliases(previous => ({
                ...previous, [cell.row]: { ...previous[cell.row], [alias.index]: alias.options.find(option => option === value) },
              }));
            }}>
              <option value="">{uiText('Choose an existing traveller')}</option>
              {alias.options.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>)}
          </div>)}
          {mappingCells.length > pageSize && <div className="action-row">
            <button type="button" className="quiet" disabled={!mappingPage} onClick={() => setMappingPage(page => page - 1)}>{uiText('Previous suggestions')}</button>
            <button type="button" className="quiet" disabled={(mappingPage + 1) * pageSize >= mappingCells.length} onClick={() => setMappingPage(page => page + 1)}>{uiText('Next suggestions')}</button>
          </div>}
          <button type="button" className="quiet" disabled={mappingCells.some(cell => !mappings[cell.row] || (mappings[cell.row] === 'separate'
            && cell.splitAliases.some(alias => !splitAliases[cell.row]?.[alias.index])))} onClick={() => {
            setError('');
            readPreview(fileDraft, mappings, splitAliases);
          }}>{uiText('Preview these allocations')}</button>
        </section>}
        {trip && (
          <form
            className="repeat-expense-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (preview?.confirmCsvTravellers && !confirmedTravellers) return;
              setBusy(true);
              setError('');
              try {
                const requestBody = JSON.stringify({ accountId, trip, memberId });
                requireImportRequestFits(requestBody);
                const response = await fetch('/api/import', {
                  method: 'POST',
                  headers: financialFormatHeaders({ 'Content-Type': 'application/json' }),
                  body: requestBody,
                });
                const body = (await response.json()) as {
                  error?: string;
                  tripId?: string;
                };
                if (!response.ok || !body.tripId)
                  throw Error(body.error || 'Import did not finish.');
                await onImported(body.tripId);
                onClose();
              } catch (cause) {
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'Import did not finish.',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            {preview!.trips.length > 1 && (
              <label>
                {uiText('Holiday')}
                <select
                  value={selected}
                  onChange={(event) => {
                    setSelected(Number(event.target.value));
                    setExpensePage(0);
                    setConfirmedTravellers(false);
                    setMemberId('');
                  }}
                >
                  {preview!.trips.map((trip, index) => (
                    <option key={trip.id} value={index}>
                      {trip.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p>
              {trip.name} · {trip.expenses.length}
              {uiText(' expenses · ')}
              {trip.payments.length}
              {uiText(' payments')}
              {summary?.ok
                ? ` · ${formatMoney(summary.spending.total, trip.currency)}`
                : ''}
            </p>
            <label>
              {uiText('Which traveller are you?')}
              <select
                value={memberId}
                onChange={(event) => setMemberId(event.target.value)}
                required
              >
                <option value="">{uiText('Choose your traveller')}</option>
                {trip.members
                  .filter((member) => !member.retired)
                  .map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
              </select>
            </label>
            {preview?.confirmCsvTravellers && <>
              <details>
                <summary>{uiText('Review expense shares')}</summary>
                {trip.expenses.slice(expensePage * pageSize, (expensePage + 1) * pageSize).map(entry => {
                  const shares = expenseShares(entry, trip.members, trip.currency);
                  return <article key={entry.id}>
                    <strong>{entry.title}</strong> · {entry.date}
                    <ul>{trip.members.map((member, index) => shares[index] > 0
                      ? <li key={member.id}>{member.name}: {formatMoney(shares[index], trip.currency)}</li> : null)}</ul>
                  </article>;
                })}
                <div className="action-row">
                  <button type="button" className="quiet" disabled={!expensePage} onClick={() => setExpensePage(page => page - 1)}>{uiText('Previous expenses')}</button>
                  <button type="button" className="quiet" disabled={(expensePage + 1) * pageSize >= trip.expenses.length} onClick={() => setExpensePage(page => page + 1)}>{uiText('Next expenses')}</button>
                </div>
              </details>
              <label className="checkrow"><input type="checkbox" checked={confirmedTravellers} onChange={(event) => setConfirmedTravellers(event.target.checked)} />
                {uiText('Create the listed travellers')}
              </label>
              <ul aria-label={uiText('Travellers to create')}>{trip.members.map(member => <li key={member.id}>{member.name}</li>)}</ul>
            </>}
            {preview!.notes.map((note) => (
              <p className="footnote" key={note}>
                {note}
              </p>
            ))}
            <button className="primary wide" disabled={busy || !memberId || (!!preview?.confirmCsvTravellers && !confirmedTravellers)}>
              {busy ? uiText('Importing…') : uiText('Create imported holiday')}
            </button>
          </form>
        )}
        {error && (
          <p className="error" role="alert">
            {uiText(error)}
          </p>
        )}
      </section>
    </ModalA11y>
  );
}
