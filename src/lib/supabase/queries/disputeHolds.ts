import { requireSupabase } from '../client';
import type {
  ContractDisputeHoldRow,
  DisputeHoldDecisionRow,
  DisputeHoldRequestDocumentRow,
  DisputeHoldRequestRow,
} from '../types';

// =====================================================================
// 20260502132200 — the release of an amount held after a rental ended
// in dispute. Never automatic: the merchant's "settled outside the
// platform", or Lend's decision on a party's request to update the
// dispute. Every transition is a server function; these only relay.
// =====================================================================

export {
  DISPUTE_DOCUMENTS_BUCKET,
  DISPUTE_DOCUMENT_TYPES,
  DISPUTE_DOCUMENT_MAX_BYTES,
  DISPUTE_DOCUMENTS_MAX,
  DISPUTE_TEXT_MIN,
  DISPUTE_TEXT_MAX,
  disputeDocumentPath,
  disputeDocumentProblem,
} from '@/lib/disputeDocuments';
export type { DisputeDocumentRef } from '@/lib/disputeDocuments';
import { DISPUTE_DOCUMENTS_BUCKET, disputeDocumentPath, type DisputeDocumentRef } from '@/lib/disputeDocuments';

export type DisputeHoldDocument = DisputeHoldRequestDocumentRow & {
  /** Signed URL (1h), or null when signing failed. */
  url: string | null;
};
export type DisputeHoldRequestWithDocuments = DisputeHoldRequestRow & {
  documents: DisputeHoldDocument[];
};

export async function uploadDisputeDocument(
  contractId: string,
  party: 'customer' | 'merchant',
  file: File,
): Promise<DisputeDocumentRef> {
  const sb = requireSupabase();
  const path = disputeDocumentPath(contractId, party, file);
  const { error } = await sb.storage
    .from(DISPUTE_DOCUMENTS_BUCKET)
    .upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
  if (error) throw error;
  return { path, name: file.name.slice(0, 200) };
}

async function sign(rows: DisputeHoldRequestDocumentRow[]): Promise<DisputeHoldDocument[]> {
  const sb = requireSupabase();
  return Promise.all(
    rows.map(async (row) => {
      const { data } = await sb.storage.from(DISPUTE_DOCUMENTS_BUCKET).createSignedUrl(row.storage_path, 60 * 60);
      return { ...row, url: data?.signedUrl ?? null };
    }),
  );
}

async function withDocuments(requests: DisputeHoldRequestRow[]): Promise<DisputeHoldRequestWithDocuments[]> {
  if (requests.length === 0) return [];
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('dispute_hold_request_documents')
    .select('*')
    .in('request_id', requests.map((r) => r.id))
    .order('created_at', { ascending: true });
  if (error) throw error;
  const docs = await sign(data ?? []);
  return requests.map((r) => ({ ...r, documents: docs.filter((d) => d.request_id === r.id) }));
}

/** The requests of a rental, newest first, with their documents. Both
 *  parties of the rental and administrators read them. */
export async function listDisputeHoldRequests(contractId: string): Promise<DisputeHoldRequestWithDocuments[]> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('dispute_hold_requests')
    .select('*')
    .eq('contract_id', contractId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return withDocuments(data ?? []);
}

export async function fetchDisputeHoldRequest(id: string): Promise<DisputeHoldRequestWithDocuments | null> {
  const sb = requireSupabase();
  const { data, error } = await sb.from('dispute_hold_requests').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return (await withDocuments([data]))[0] ?? null;
}

/** Administrators: the open requests (awaiting a decision first, then
 *  those sent to the other party), oldest first within each. */
export async function listOpenDisputeHoldRequests(): Promise<DisputeHoldRequestRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('dispute_hold_requests')
    .select('*')
    .in('status', ['pending_review', 'awaiting_response'])
    .order('created_at', { ascending: true });
  if (error) throw error;
  const rows = data ?? [];
  return [...rows.filter((r) => r.status === 'pending_review'), ...rows.filter((r) => r.status === 'awaiting_response')];
}

/** Administrators only (row security): who decided what, and when. */
export async function listDisputeHoldDecisions(contractId: string): Promise<DisputeHoldDecisionRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('dispute_hold_decisions')
    .select('*')
    .eq('contract_id', contractId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

/** Held amounts of the given rentals (administrators read all of them). */
export async function listDisputeHoldsByContracts(contractIds: string[]): Promise<Map<string, ContractDisputeHoldRow>> {
  const unique = [...new Set(contractIds)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const sb = requireSupabase();
  const { data, error } = await sb.from('contract_dispute_holds').select('*').in('contract_id', unique);
  if (error) throw error;
  return new Map((data ?? []).map((h) => [h.contract_id, h]));
}

export async function merchantReleaseDisputeHold(contractId: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('merchant_release_dispute_hold', { p_contract_id: contractId });
  if (error) throw error;
}

export async function submitDisputeHoldRequest(
  contractId: string,
  description: string,
  documents: DisputeDocumentRef[],
): Promise<string> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('submit_dispute_hold_request', {
    p_contract_id: contractId,
    p_description: description,
    p_documents: documents,
  });
  if (error) throw error;
  return data as string;
}

export async function respondToDisputeHoldRequest(
  requestId: string,
  text: string,
  documents: DisputeDocumentRef[],
): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('respond_to_dispute_hold_request', {
    p_request_id: requestId,
    p_text: text,
    p_documents: documents,
  });
  if (error) throw error;
}

export async function adminDecideDisputeHoldRequest(
  requestId: string,
  decision: 'release' | 'forward' | 'reject',
  reason: string | null,
): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('admin_decide_dispute_hold_request', {
    p_request_id: requestId,
    p_decision: decision,
    p_reason: reason,
  });
  if (error) throw error;
}

export type { ContractDisputeHoldRow };
