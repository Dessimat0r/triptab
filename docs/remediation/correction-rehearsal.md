# Reviewing a fixed named adjustment

The read-only rehearsal in `lib/correction-candidate.ts` is limited to the fixed named adjustments in the [candidate contract](next-allocation-contract.md). An authorised caller would have to supply one coherent ledger revision, the current active allocation pointer and content, and authoritative active membership links. Only synthetic evidence is used here.

The review requires a save-origin allocation whose replay inputs, payer, totals and per-member amounts still agree with the recorded ledger. Reconstructed history cannot establish consent. Missing or mismatched evidence stops the review. Each proposed balance is the current balance plus the accepted share minus the proposed share. This retains the original payer credit and every payment. A settled trip can show a projected residual without creating a debt.

The review defaults to keeping the original entry. Bind the proposal to both versions, the active allocation, exact balance vectors, recorded payments, trip revision and affected accounts. Each changed balance needs a distinct, current account. Synthetic votes exercise the existing 24-hour expiry and cannot authorise an operation.

Before any activation, require a reviewed versioned reader, production reconciliation, older-writer fencing and rollback evidence. Recheck the authenticated actor, current authority, all affected accounts and exact approval set in the same transaction as the revision guard, allocation append and immutable history event. Record both versions and the reviewed vectors. The rehearsal supplies no such transaction or public route.
