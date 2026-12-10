// =====================================================================
// Pending-contract workflows (migration 20260502131450) — queries.
//
// WRITES: exactly six, each one a call of the SECURITY DEFINER function
// that owns the rule, plus the upload of the merchant's return evidence
// under the storage policy written for it. This module never inserts,
// updates or deletes a row of any table: the four workflow tables accept
// no write from an API role, and the functions re-check every condition
// under the contract's row lock.
//
// READS: what row-level security already allows.
//   parties          the return confirmation and the late-activation
//                    window of their own contract;
//   administrators   those, the cancellation decisions and their
//                    append-only audit trail.
// A party's read asks only for the columns a party is shown — never the
// administrator who acted or the administrator's written reason.
// =====================================================================
import { requireSupabase } from '../client';
import type {
  ClosureRequestDbRow,
  ContractEventDbRow,
  ContractReceiptPhotoRow,
  ContractStatusDB,
  LateActivationReviewRow,
  MerchantRow,
  PendingCancellationDecisionEventRow,
  PendingCancellationDecisionRow,
  PendingReturnConfirmationRow,
  ProfileRow,
  RentalContractRow,
} from '../types';
import {
  isReturnEvidenceMimeType,
  isReturnEvidencePath,
  returnEvidencePath,
  type CancellationFinding,
} from '@/lib/pendingContractWorkflows';

export type {
  LateActivationReviewRow,
  PendingCancellationDecisionEventRow,
  PendingCancellationDecisionRow,
  PendingReturnConfirmationRow,
};

/** The bucket the storage policies lend_returns_* are written for. */
export const RETURN_EVIDENCE_BUCKET = 'damage-evidence';

// ---------------------------------------------------------------------
// The six workflow functions
// ---------------------------------------------------------------------

/** 1 — Administrator opens the one bounded late-activation window.
 *  Returns the end of the window. The administrator does not activate:
 *  the customer does, through the ordinary function. */
export async function adminGrantLateActivation(
  contractId: string,
  reason: string,
): Promise<string> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('admin_grant_late_activation', {
    p_contract_id: contractId,
    p_reason: reason,
  });
  if (error) throw error;
  return data as string;
}

/** 2 — Merchant owner records that the item of a never-activated
 *  contract is back, with one to four stored evidence files. Permanent;
 *  a repeated call returns the existing confirmation time. It cancels
 *  nothing by itself. */
export async function merchantConfirmPendingReturn(input: {
  contractId: string;
  returnedAt: string;
  statement: string;
  evidencePaths: string[];
}): Promise<string> {
  for (const p of input.evidencePaths) {
    if (!isReturnEvidencePath(input.contractId, p)) {
      throw new Error('return evidence: path outside returns/<contract>/');
    }
  }
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('merchant_confirm_pending_return', {
    p_contract_id: input.contractId,
    p_returned_at: input.returnedAt,
    p_statement: input.statement,
    p_evidence_paths: input.evidencePaths,
  });
  if (error) throw error;
  return data as string;
}

/** 3 — Administrator opens a cancellation decision with a finding and an
 *  administrator-only basis. Returns the decision id. */
export async function adminOpenPendingCancellationDecision(input: {
  contractId: string;
  finding: CancellationFinding;
  privateBasis: string;
}): Promise<string> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('admin_open_pending_cancellation_decision', {
    p_contract_id: input.contractId,
    p_finding: input.finding,
    p_private_basis: input.privateBasis,
  });
  if (error) throw error;
  return data as string;
}

/** 4 — An impartial administrator withdraws an open decision. */
export async function adminWithdrawPendingCancellationDecision(
  decisionId: string,
  reason: string,
): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('admin_withdraw_pending_cancellation_decision', {
    p_decision_id: decisionId,
    p_reason: reason,
  });
  if (error) throw error;
}

/** 5 — An administrator OTHER than the opener rejects an open decision. */
export async function adminRejectPendingCancellationDecision(
  decisionId: string,
  reason: string,
): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('admin_reject_pending_cancellation_decision', {
    p_decision_id: decisionId,
    p_reason: reason,
  });
  if (error) throw error;
}

/** 6 — Approval: the contract becomes cancelled. One impartial
 *  administrator for both findings, the one who opened the decision
 *  included (20260502132500). The shareable reason is what the two
 *  parties read. */
export async function adminCancelExpiredPendingContract(input: {
  decisionId: string;
  shareableReason: string;
  reviewNote: string;
}): Promise<ContractStatusDB> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('admin_cancel_expired_pending_contract', {
    p_decision_id: input.decisionId,
    p_shareable_reason: input.shareableReason,
    p_review_note: input.reviewNote,
  });
  if (error) throw error;
  return data as ContractStatusDB;
}

// ---------------------------------------------------------------------
// Return evidence (storage policy lend_returns_insert / lend_returns_select)
// ---------------------------------------------------------------------

/** Upload one evidence file to returns/<contract>/<fileName>. Never an
 *  upsert: a stored evidence file is neither replaced nor removed. */
export async function uploadPendingReturnEvidence(input: {
  contractId: string;
  fileName: string;
  file: Blob;
  contentType: string;
}): Promise<string> {
  const path = returnEvidencePath(input.contractId, input.fileName);
  // The bucket accepts JPEG, PNG and WebP only; anything else would be
  // refused there, so it is not sent.
  if (!isReturnEvidenceMimeType(input.contentType)) {
    throw new Error('return evidence: file type not accepted');
  }
  const sb = requireSupabase();
  const { error } = await sb.storage
    .from(RETURN_EVIDENCE_BUCKET)
    .upload(path, input.file, { contentType: input.contentType, upsert: false });
  if (error) throw error;
  return path;
}

/** Short-lived signed URL of one evidence file (parties + administrators
 *  by policy). The raw path is never shown. */
export async function getPendingReturnEvidenceUrl(
  path: string,
  expiresInSeconds = 600,
): Promise<string | null> {
  const sb = requireSupabase();
  const { data, error } = await sb.storage
    .from(RETURN_EVIDENCE_BUCKET)
    .createSignedUrl(path, expiresInSeconds);
  if (error) return null;
  return data?.signedUrl ?? null;
}

// ---------------------------------------------------------------------
// Reads — the two parties
// ---------------------------------------------------------------------
export type PartyReturnConfirmation = Pick<
  PendingReturnConfirmationRow,
  'contract_id' | 'confirmed_at' | 'returned_at' | 'statement' | 'evidence_paths'
>;
export type PartyLateActivation = Pick<
  LateActivationReviewRow,
  'contract_id' | 'granted_at' | 'valid_until' | 'base_deadline' | 'rental_end'
>;

export type PartyPendingWorkflow = {
  /** rental_invoices.starts_at — the rental start the deadline counts from. */
  startsAt: string | null;
  /** The offer's token: the customer's way back into the activation. */
  scanToken: string | null;
  returnConfirmation: PartyReturnConfirmation | null;
  lateActivation: PartyLateActivation | null;
};

/** What a customer or merchant is shown about the pending workflows of
 *  their own contract. Cancellation decisions are not readable by the
 *  parties and are not asked for. */
export async function fetchPartyPendingWorkflow(
  contractId: string,
  invoiceId: string,
): Promise<PartyPendingWorkflow> {
  const sb = requireSupabase();
  const [invoice, confirmation, review] = await Promise.all([
    sb.from('rental_invoices').select('starts_at, scan_token').eq('id', invoiceId).maybeSingle(),
    // The two read views for the parties (20260502131550). The tables
    // behind them are read by administrators only: a party's read of
    // pending_return_confirmations or contract_late_activation_reviews
    // returns no row.
    sb
      .from('pending_return_confirmations_shared')
      .select('contract_id, confirmed_at, returned_at, statement, evidence_paths')
      .eq('contract_id', contractId)
      .maybeSingle(),
    sb
      .from('contract_late_activation_windows')
      .select('contract_id, granted_at, valid_until, base_deadline, rental_end')
      .eq('contract_id', contractId)
      .maybeSingle(),
  ]);
  if (invoice.error) throw invoice.error;
  if (confirmation.error) throw confirmation.error;
  if (review.error) throw review.error;
  return {
    startsAt: invoice.data?.starts_at ?? null,
    scanToken: invoice.data?.scan_token ?? null,
    returnConfirmation: (confirmation.data as PartyReturnConfirmation | null) ?? null,
    lateActivation: (review.data as PartyLateActivation | null) ?? null,
  };
}

// ---------------------------------------------------------------------
// Reads — administrators
// ---------------------------------------------------------------------
export type AdminPendingContractListItem = {
  contract: RentalContractRow;
  startsAt: string | null;
  lateActivation: LateActivationReviewRow | null;
  returnConfirmation: PendingReturnConfirmationRow | null;
  /** Every decision of the contract, newest first. */
  decisions: PendingCancellationDecisionRow[];
  customerName: string | null;
  merchant: MerchantRow | null;
};

/** Pending contracts, plus every contract that has a cancellation
 *  decision on record (so a cancelled contract's decision stays
 *  reachable). */
export async function listAdminPendingContracts(): Promise<AdminPendingContractListItem[]> {
  const sb = requireSupabase();
  const [pending, decisionsRes] = await Promise.all([
    sb
      .from('rental_contracts')
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: true }),
    sb
      .from('pending_cancellation_decisions')
      .select('*')
      .order('opened_at', { ascending: false }),
  ]);
  if (pending.error) throw pending.error;
  if (decisionsRes.error) throw decisionsRes.error;
  const decisions = (decisionsRes.data ?? []) as PendingCancellationDecisionRow[];
  const contracts = new Map<string, RentalContractRow>(
    ((pending.data ?? []) as RentalContractRow[]).map((c) => [c.id, c]),
  );
  const missing = [...new Set(decisions.map((d) => d.contract_id))].filter((id) => !contracts.has(id));
  if (missing.length > 0) {
    const { data, error } = await sb.from('rental_contracts').select('*').in('id', missing);
    if (error) throw error;
    for (const c of (data ?? []) as RentalContractRow[]) contracts.set(c.id, c);
  }
  const rows = [...contracts.values()];
  if (rows.length === 0) return [];
  const ids = rows.map((c) => c.id);
  const [invoices, reviews, confirmations, profiles, merchants] = await Promise.all([
    sb.from('rental_invoices').select('id, starts_at').in('id', [...new Set(rows.map((c) => c.invoice_id))]),
    sb.from('contract_late_activation_reviews').select('*').in('contract_id', ids),
    sb.from('pending_return_confirmations').select('*').in('contract_id', ids),
    sb.from('profiles').select('id, full_name').in('id', [...new Set(rows.map((c) => c.customer_user_id))]),
    sb.from('merchants').select('*').in('id', [...new Set(rows.map((c) => c.merchant_id))]),
  ]);
  for (const r of [invoices, reviews, confirmations, profiles, merchants]) {
    if (r.error) throw r.error;
  }
  const startsAt = new Map((invoices.data ?? []).map((i) => [i.id, i.starts_at]));
  const reviewBy = new Map(
    ((reviews.data ?? []) as LateActivationReviewRow[]).map((r) => [r.contract_id, r]),
  );
  const confirmationBy = new Map(
    ((confirmations.data ?? []) as PendingReturnConfirmationRow[]).map((r) => [r.contract_id, r]),
  );
  const nameBy = new Map((profiles.data ?? []).map((p) => [p.id, p.full_name]));
  const merchantBy = new Map(((merchants.data ?? []) as MerchantRow[]).map((m) => [m.id, m]));
  return rows.map((contract) => ({
    contract,
    startsAt: startsAt.get(contract.invoice_id) ?? null,
    lateActivation: reviewBy.get(contract.id) ?? null,
    returnConfirmation: confirmationBy.get(contract.id) ?? null,
    decisions: decisions.filter((d) => d.contract_id === contract.id),
    customerName: nameBy.get(contract.customer_user_id) ?? null,
    merchant: merchantBy.get(contract.merchant_id) ?? null,
  }));
}

export type AdminPendingContractBundle = {
  contract: RentalContractRow;
  startsAt: string | null;
  itemName: string | null;
  customer: Pick<ProfileRow, 'id' | 'full_name'> | null;
  merchant: MerchantRow | null;
  receiptPhotos: ContractReceiptPhotoRow[];
  closureRequests: ClosureRequestDbRow[];
  events: ContractEventDbRow[];
  lateActivation: LateActivationReviewRow | null;
  returnConfirmation: PendingReturnConfirmationRow | null;
  decisions: PendingCancellationDecisionRow[];
  decisionEvents: PendingCancellationDecisionEventRow[];
  /** Names of the administrators who appear in the decisions and the
   *  audit trail. Shown to administrators only. */
  administratorNames: Record<string, string>;
};

/** Everything an administrator's decision screen shows for one contract.
 *  Returns null when the contract is not readable. */
export async function fetchAdminPendingContractBundle(
  contractId: string,
): Promise<AdminPendingContractBundle | null> {
  const sb = requireSupabase();
  const contractRes = await sb.from('rental_contracts').select('*').eq('id', contractId).maybeSingle();
  if (contractRes.error) throw contractRes.error;
  const contract = contractRes.data as RentalContractRow | null;
  if (!contract) return null;

  const [invoice, items, customer, merchant, photos, requests, events, review, confirmation, decisions, trail] =
    await Promise.all([
      sb.from('rental_invoices').select('id, starts_at').eq('id', contract.invoice_id).maybeSingle(),
      sb.from('rental_invoice_items').select('item_name').eq('invoice_id', contract.invoice_id).limit(1),
      sb.from('profiles').select('id, full_name').eq('id', contract.customer_user_id).maybeSingle(),
      sb.from('merchants').select('*').eq('id', contract.merchant_id).maybeSingle(),
      sb
        .from('contract_receipt_photos')
        .select('*')
        .eq('contract_id', contract.id)
        .order('created_at', { ascending: true }),
      sb
        .from('contract_closure_requests')
        .select('*')
        .eq('contract_id', contract.id)
        .order('created_at', { ascending: true }),
      sb
        .from('contract_events')
        .select('*')
        .eq('contract_id', contract.id)
        .order('created_at', { ascending: true }),
      sb.from('contract_late_activation_reviews').select('*').eq('contract_id', contract.id).maybeSingle(),
      sb.from('pending_return_confirmations').select('*').eq('contract_id', contract.id).maybeSingle(),
      sb
        .from('pending_cancellation_decisions')
        .select('*')
        .eq('contract_id', contract.id)
        .order('opened_at', { ascending: false }),
      sb
        .from('pending_cancellation_decision_events')
        .select('*')
        .eq('contract_id', contract.id)
        .order('occurred_at', { ascending: true }),
    ]);
  for (const r of [invoice, items, customer, merchant, photos, requests, events, review, confirmation, decisions, trail]) {
    if (r.error) throw r.error;
  }

  const decisionRows = (decisions.data ?? []) as PendingCancellationDecisionRow[];
  const trailRows = (trail.data ?? []) as PendingCancellationDecisionEventRow[];
  const reviewRow = (review.data as LateActivationReviewRow | null) ?? null;
  const adminIds = new Set<string>();
  for (const d of decisionRows) {
    for (const id of [d.opened_by, d.completed_by, d.rejected_by, d.withdrawn_by]) if (id) adminIds.add(id);
  }
  for (const e of trailRows) adminIds.add(e.actor);
  if (reviewRow) adminIds.add(reviewRow.granted_by);
  const administratorNames: Record<string, string> = {};
  if (adminIds.size > 0) {
    const { data, error } = await sb.from('profiles').select('id, full_name').in('id', [...adminIds]);
    if (error) throw error;
    for (const p of data ?? []) if (p.full_name) administratorNames[p.id] = p.full_name;
  }

  return {
    contract,
    startsAt: invoice.data?.starts_at ?? null,
    itemName: items.data?.[0]?.item_name ?? null,
    customer: (customer.data as Pick<ProfileRow, 'id' | 'full_name'> | null) ?? null,
    merchant: (merchant.data as MerchantRow | null) ?? null,
    receiptPhotos: (photos.data ?? []) as ContractReceiptPhotoRow[],
    closureRequests: (requests.data ?? []) as ClosureRequestDbRow[],
    events: (events.data ?? []) as ContractEventDbRow[],
    lateActivation: reviewRow,
    returnConfirmation: (confirmation.data as PendingReturnConfirmationRow | null) ?? null,
    decisions: decisionRows,
    decisionEvents: trailRows,
    administratorNames,
  };
}
