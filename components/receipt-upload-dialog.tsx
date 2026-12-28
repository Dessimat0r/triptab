"use client";
import { t as uiText } from "@/lib/ui-language";

import { useId, useRef, useState } from "react";
import { Camera, ImagePlus, X } from "lucide-react";
import ModalA11y from "./modal-accessibility";
import ReceiptLocationFields, { type ReceiptPlace } from "./receipt-location-fields";
import "./receipt-upload.css";

export type ReceiptUploadContext = ReceiptPlace & { notes?: string; name?: string };
export default function ReceiptUploadDialog({ busy, nativeAvailable, error, recoveryPending, onClose, onCancel, onUpload }: {
  busy: boolean; nativeAvailable: boolean; error?: string; recoveryPending?: boolean; onClose: () => void; onCancel: () => void;
  onUpload: (file: File, context: ReceiptUploadContext, signal?: AbortSignal, onSaving?: () => boolean, retry?: boolean) => Promise<boolean>;
}) {
  const titleId = useId(), noteId = useId(), nameId = useId(), cameraId = useId(), galleryId = useId();
  const [file, setFile] = useState<File | null>(null), [notes, setNotes] = useState(""), [name, setName] = useState("");
  const [place, setPlace] = useState<ReceiptPlace>({}), [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState("");
  const request = useRef<{ controller: AbortController; saving: boolean } | null>(null);
  const [persisting, setPersisting] = useState(false);
  const locked = busy || submitting;
  function cancel() {
    if (request.current?.saving) return;
    request.current?.controller.abort(); request.current = null;
    onCancel(); setSubmitting(false); setFile(null); setLocalError("");
  }
  async function submit(selected: File, retry = false) {
    if (request.current?.saving || recoveryPending && !retry) return;
    if (request.current) cancel();
    const active = { controller: new AbortController(), saving: false };
    const { controller } = active; request.current = active;
    setFile(selected); setSubmitting(true); setLocalError("");
    try {
      const saved = await onUpload(selected, { ...place, notes: notes.trim() || undefined, name: name.trim() || undefined }, controller.signal, () => {
        if (request.current !== active || controller.signal.aborted) return false;
        // Lock synchronously before the draft POST, including handlers from an older render.
        active.saving = true; setPersisting(true); return true;
      }, retry);
      if (!saved && request.current === active && !controller.signal.aborted) setLocalError("Unable to save this receipt. Your photo and notes are still here.");
    } catch {
      if (request.current === active && !controller.signal.aborted) setLocalError("Unable to save this receipt. Your photo and notes are still here.");
    } finally {
      if (request.current === active) { request.current = null; setSubmitting(false); setPersisting(false); }
    }
  }
  function close() { if (request.current?.saving) return; cancel(); onClose(); }
  return <ModalA11y className="overlay" onClose={close}>
    <section className="modal receipt-upload-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={locked}>
      <div className="modalheading"><h2 id={titleId}>{uiText("Add a receipt")}</h2><button type="button" className="iconbutton" aria-label={uiText("Close receipt upload")} disabled={persisting} onClick={close}><X /></button></div>
      {/* F-07: like every other way to scan, a name can be given first; a typed name always wins over the merchant. */}
      <label htmlFor={nameId}>{uiText("Expense name")} <small>{uiText("optional")}</small></label>
      <input id={nameId} value={name} maxLength={200} autoComplete="off" disabled={locked || recoveryPending} placeholder={uiText("Name (optional)")} onChange={event => setName(event.target.value)} />
      <label htmlFor={noteId}>{uiText("Who bought what? ")}<small>{uiText("optional")}</small></label>
      <textarea id={noteId} autoComplete="off" rows={3} maxLength={4000} value={notes} disabled={locked || recoveryPending} placeholder={uiText("In Bratislava. Gary had a decaf, I had a cappuccino. We each had 2 croissants.")} onChange={event => setNotes(event.target.value)} />
      <p className="footnote">{uiText("Use your own words, including nicknames. The assistant uses the holiday’s travellers and remembered context.")}</p>
      <details className="receipt-upload-place"><summary>{uiText("Receipt location ")}<small>{uiText("optional")}</small></summary><ReceiptLocationFields value={place} onChange={setPlace} disabled={locked || recoveryPending} /></details>
      <div className="receipt-capture-inputs">
        {[{ id: cameraId, camera: true, label: "Scan receipt" }, { id: galleryId, camera: false, label: "Choose image" }].map(option => <label key={option.id} htmlFor={option.id} className={`receipt-capture-action${persisting || recoveryPending || (busy && !submitting) ? " disabled" : ""}`}>
          {option.camera ? <Camera size={17} aria-hidden="true" /> : <ImagePlus size={17} aria-hidden="true" />}{uiText(option.label)}
          <input id={option.id} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" capture={option.camera ? "environment" : undefined} disabled={persisting || recoveryPending || (busy && !submitting)} onChange={event => {
            const selected = event.target.files?.[0]; if (selected) void submit(selected); event.target.value = "";
          }} />
        </label>)}
      </div>
      {file && <p className="receipt-upload-filename" role="status">{file.name}</p>}
      {submitting && <div className="receipt-upload-progress"><p role="status">{persisting ? uiText("Saving receipt…") : uiText("Uploading photo…")}</p>{!persisting && <><button type="button" className="quiet" onClick={cancel}>{uiText("Cancel upload")}</button><p className="footnote">{uiText("Choose another image above to replace this upload.")}</p></>}</div>}
      {recoveryPending && <p role="status">{uiText("Your pending photo and notes are kept. Retry this upload, or close and discard it before choosing a different photo.")}</p>}
      {(error || localError) && <p className="error" role="alert">{uiText(error || localError)}</p>}
      <p className="footnote">{nativeAvailable ? uiText("The assistant reads the photo and these notes together. Review its suggestions before saving the expense.") : uiText("Your photo and notes are saved together. You can enter items yourself or use connected ChatGPT tools.")}{uiText(" Photos are resized and camera metadata is removed before uploading.")}</p>
      {!locked && file && (error || localError) && <button type="button" className="primary wide" onClick={() => void submit(file, true)}>{uiText("Retry upload")}</button>}
    </section>
  </ModalA11y>;
}
