// =====================================================================
// Package 1 — offer cancellation + closure-request lifecycle queries.
// All writes go through SECURITY DEFINER RPCs (20260502130600); the
// client never mutates these tables directly. Reads are RLS-scoped to
// the contract's parties (admins read all).
// =====================================================================
import { requireSupabase } from '../client';
import type { SharedContractEventRow } from '../types';

export type ClosureRequestKind = 'non_handover' | 'return_declared';
export type ClosureRequestStatus =
  | 'open'
  | 'confirmed'
  | 'objected'
  | 'admin_review'
  | 'auto_closed'
  | 'voided';

export type ClosureRequestRow = {
  id: string;
  contract_id: string;
  kind: ClosureRequestKind;
  status: ClosureRequestStatus;
  requested_by: string;
  requested_role: 'customer' | 'merchant' | 'admin';
  declared_return_at: string | null;
  request_note: string | null;
  deadline_at: string | null;
  responded_by: string | null;
  responded_at: string | null;
  response_note: string | null;
  resolved_at: string | null;
  /** Set when the 48-hour response period of a return declaration ended
   *  without a merchant response and the case went to review
   *  (20260502131700). Absent on a database without that migration. */
  response_expired_at?: string | null;
  created_at: string;
};

/** A contract event as the parties read it: the view
 *  contract_events_shared (20260502131550). It carries the actor's ROLE,
 *  never an id; an administrator's note is not in it. */
export type ContractEventRow = SharedContractEventRow;

/** Merchant cancels their own issued/viewed offer (idempotent). */
export async function merchantCancelRentalOffer(invoiceId: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('merchant_cancel_rental_offer', {
    p_invoice_id: invoiceId,
  });
  if (error) throw error;
}

/**
 * Open a closure request: 'non_handover' on an accepted-pending
 * contract (either party), or 'return_declared' on an active rental
 * (customer only). Idempotent — a live request's id is returned.
 */
export async function requestContractClosure(input: {
  contractId: string;
  kind: ClosureRequestKind;
  declaredReturnAt?: string | null;
  note?: string | null;
}): Promise<string> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('request_contract_closure', {
    p_contract_id: input.contractId,
    p_kind: input.kind,
    p_declared_return_at: input.declaredReturnAt ?? null,
    p_note: input.note ?? null,
    p_evidence_path: null,
  });
  if (error) throw error;
  return data as string;
}

/** Counterparty (or admin) confirms — closes the contract server-side. */
export async function confirmContractClosure(
  requestId: string,
  note?: string | null,
): Promise<string> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('confirm_contract_closure', {
    p_request_id: requestId,
    p_note: note ?? null,
  });
  if (error) throw error;
  return data as string; // the derived closure reason
}

/** Counterparty objects — routes the request to administrative review.
 *  The contract stays as it is. */
export async function objectContractClosure(
  requestId: string,
  reason: string,
): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('object_contract_closure', {
    p_request_id: requestId,
    p_reason: reason,
  });
  if (error) throw error;
}

/** Admin resolves an exceptional request: 'close' or 'void'. */
export async function adminResolveClosureRequest(
  requestId: string,
  action: 'close' | 'void',
  note?: string | null,
): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc('admin_resolve_closure_request', {
    p_request_id: requestId,
    p_action: action,
    p_note: note ?? null,
  });
  if (error) throw error;
}

/** The contract's live (open / admin-review) request, if any. */
export async function fetchLiveClosureRequest(
  contractId: string,
): Promise<ClosureRequestRow | null> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('contract_closure_requests')
    .select('*')
    .eq('contract_id', contractId)
    .in('status', ['open', 'admin_review'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as ClosureRequestRow | null) ?? null;
}

/** The contract's latest RETURN DECLARATION, whatever its status — the
 *  live one, or the one a claim marked 'objected' (20260502132000). */
export async function fetchLatestReturnDeclaration(
  contractId: string,
): Promise<ClosureRequestRow | null> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('contract_closure_requests')
    .select('*')
    .eq('contract_id', contractId)
    .eq('kind', 'return_declared')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as ClosureRequestRow | null) ?? null;
}

/** The contract's timeline as its parties may read it. Read from the
 *  view contract_events_shared (20260502131550): every event of the
 *  contract, administrative ones included, without the actor's id and
 *  without an administrator's note. The table contract_events returns
 *  the parties' and the platform's own rows only. */
export async function listContractEvents(
  contractId: string,
): Promise<ContractEventRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('contract_events_shared')
    .select(
      'id, contract_id, invoice_id, request_id, event, from_state, to_state, reason, created_at, actor_role, note, metadata',
    )
    .eq('contract_id', contractId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as ContractEventRow[];
}

/** The tracked state of one notice of a closure request. It is delivery
 *  EVIDENCE only: 'queued' and 'sent' are not a delivery, 'unverified'
 *  means the response period ended with nothing known, and no state —
 *  'delivered' included — says anything about the item's return. */
export type ClosureNoticeRow = {
  notice: string;
  status: 'queued' | 'sent' | 'delivered' | 'failed' | 'unverified';
  channel: string | null;
  delivered_at: string | null;
  failure_reason: string | null;
};

export type AdminClosureQueueRow = ClosureRequestRow & {
  rental_contracts: {
    contract_number: string;
    status: string;
    customer_user_id: string;
    merchant_id: string;
  } | null;
  closure_notice_deliveries?: ClosureNoticeRow[] | null;
  /** 20260502131900 — why a declaration whose response period ended was
   *  NOT closed automatically (the event's metadata.blocked_by): one of
   *  open_damage_case, customer_suspended, merchant_suspended,
   *  switch_off, closure_refused. Absent on declarations that expired
   *  under the earlier rule, on objections, and when the read failed. */
  blocked_by?: string | null;
};

/** Admin: exceptional closure queue — objections, and return
 *  declarations whose 48-hour response period ended without a merchant
 *  response. Each row carries the tracked notices of its request (the
 *  columns read exist since 20260502130600). */
export async function listAdminClosureQueue(): Promise<AdminClosureQueueRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('contract_closure_requests')
    .select(
      '*, rental_contracts(contract_number, status, customer_user_id, merchant_id), closure_notice_deliveries(notice, status, channel, delivered_at, failure_reason)',
    )
    .in('status', ['admin_review'])
    .order('created_at', { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as unknown as AdminClosureQueueRow[];
  // Why each expired declaration was not closed automatically: the
  // platform's own event row (administrators read contract_events
  // itself; the parties' view does not carry this field). One read for
  // the whole queue. It only adds a line of explanation — a failed read
  // leaves the generic wording, never an empty queue.
  const expired = rows.filter((r) => r.response_expired_at != null).map((r) => r.id);
  if (expired.length > 0) {
    try {
      const ev = await sb
        .from('contract_events')
        .select('request_id, metadata, created_at')
        .eq('event', 'auto_closure_blocked')
        .in('request_id', expired)
        .order('created_at', { ascending: true });
      if (!ev.error) {
        const by = new Map<string, string>();
        for (const e of (ev.data ?? []) as { request_id: string | null; metadata: unknown }[]) {
          const b = e.metadata && typeof e.metadata === 'object' ? (e.metadata as { blocked_by?: unknown }).blocked_by : null;
          if (e.request_id && typeof b === 'string') by.set(e.request_id, b);
        }
        for (const r of rows) r.blocked_by = by.get(r.id) ?? null;
      }
    } catch {
      /* explanation only */
    }
  }
  return rows;
}
