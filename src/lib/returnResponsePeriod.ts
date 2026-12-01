// =====================================================================
// The 48-hour response period of a customer's return declaration
// (20260502131700) — what a closure request row MEANS for the screens.
//
// Pure functions, no I/O: the database decides every transition. The
// rules mirrored here:
//   * the period starts when the declaration is recorded; its end is
//     the row's deadline_at (declaration + 48 hours);
//   * at expiry without a merchant response the job moves the row to
//     'admin_review' and stamps response_expired_at — the rental stays
//     open; nothing is closed and nothing is released;
//   * the merchant may still confirm, object or close directly after
//     the expiry; once the merchant has OBJECTED (responded_at set)
//     only an administrator or the merchant's own direct close ends it;
//   * a declaration recorded before 20260502131700 has no deadline.
// =====================================================================

export type ResponsePeriodRequest = {
  kind: string;
  status: string;
  deadline_at?: string | null;
  responded_at?: string | null;
  response_expired_at?: string | null;
};

export type ReturnDeclarationPhase =
  /** Not a return declaration, or not live. */
  | 'none'
  /** Open, inside its 48 hours. */
  | 'awaiting_response'
  /** Open, recorded before the response period existed: no deadline. */
  | 'awaiting_no_deadline'
  /** The 48 hours ended without a merchant response: under review. */
  | 'expired_unanswered'
  /** The merchant objected: under review. */
  | 'objected';

export function returnDeclarationPhase(
  request: ResponsePeriodRequest | null | undefined,
): ReturnDeclarationPhase {
  if (!request || request.kind !== 'return_declared') return 'none';
  if (request.status === 'open') {
    return request.deadline_at ? 'awaiting_response' : 'awaiting_no_deadline';
  }
  if (request.status === 'admin_review') {
    return request.responded_at ? 'objected' : 'expired_unanswered';
  }
  return 'none';
}

/**
 * The declaration a merchant's confirmation or direct close accepts —
 * the client-side mirror of return_declaration_in_effect(): open, or
 * expired without a response. A declaration the merchant objected to is
 * NOT in effect: it cannot supply the receipt time.
 */
export function returnDeclarationInEffect(
  request: ResponsePeriodRequest | null | undefined,
): boolean {
  const phase = returnDeclarationPhase(request);
  return (
    phase === 'awaiting_response' ||
    phase === 'awaiting_no_deadline' ||
    phase === 'expired_unanswered'
  );
}

/**
 * May the other party (the merchant, for a return declaration) still
 * confirm or object from the panel? Yes while the request is open, and
 * for a return declaration whose period expired without a response.
 */
export function counterpartyCanAnswer(
  request: ResponsePeriodRequest | null | undefined,
): boolean {
  if (!request) return false;
  if (request.status === 'open') return true;
  return returnDeclarationPhase(request) === 'expired_unanswered';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The notifications of the return workflow that concern ONE rental. */
export const RETURN_NOTIFICATION_TYPES = [
  'return_declared',
  'return_reminder',
  'return_final_warning',
] as const;

/**
 * The instant from which the automatic closure after the merchant's 48 hours
 * of silence was the rule on STAGING: the apply of 20260502131900 on lend-test
 * (2026-12-01 00:33:45 UTC). A notification written before it was written
 * under the earlier rule — "review queue, the rental stays active" — and must
 * still say so: it promised nothing about a closure, and that rental will not
 * be closed by it.
 *
 * STAGING ONLY. In Production the rule starts at its own rollout, and with the
 * switch off (launch condition) no notification may promise a closure at all:
 * the wording must then come from the server (a marker written with the
 * notification), not from a date in the client. Recorded in
 * docs/package2-open-gaps.md.
 */
export const AUTO_CLOSURE_RULE_FROM = '2026-12-01T00:33:45Z';

/**
 * Wording key of a return notification of the merchant: the type itself for a
 * notification written under the automatic-closure rule, `<type>_before_rule`
 * for one written before it. An unreadable time counts as "before": it fails
 * toward NOT promising a closure.
 */
export function returnNotificationCopyKey(
  type: string,
  createdAt: string | null | undefined,
): string {
  if (!(RETURN_NOTIFICATION_TYPES as readonly string[]).includes(type)) return type;
  const at = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(at) && at >= Date.parse(AUTO_CLOSURE_RULE_FROM) ? type : `${type}_before_rule`;
}

/**
 * Where a merchant's return notification leads: the rental it is about,
 * taken from the notification itself (metadata.contract_id, written by
 * the server since 20260502131700). Null for any other notification and
 * for an older one that does not name its rental — the caller then looks
 * the rental up by the offer, or goes nowhere. Never a list, never a
 * customer route.
 */
export function merchantReturnNotificationTarget(
  type: string,
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  if (!(RETURN_NOTIFICATION_TYPES as readonly string[]).includes(type)) return null;
  const id = metadata?.contract_id;
  return typeof id === 'string' && UUID.test(id) ? `/merchant/rentals/${id}` : null;
}

/**
 * The offer a return notification belongs to, for the fallback lookup
 * of an older notification: the row's invoice_id, or — for a repeated
 * notification, stored without it — metadata.invoice_id.
 */
export function returnNotificationInvoiceId(
  invoiceId: string | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  if (invoiceId && UUID.test(invoiceId)) return invoiceId;
  const id = metadata?.invoice_id;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

/**
 * Wording key of a contract event in the panel's history. The expiry of
 * the response period is recorded as 'auto_closure_blocked' with the
 * reason 'response_period_expired'; it gets its own line.
 */
export function closureEventLabelKey(event: string, reason: string | null | undefined): string {
  if (event === 'auto_closure_blocked' && reason === 'response_period_expired') {
    return 'closure.events.response_period_expired';
  }
  // 20260502132000 — the merchant's objection to a return declaration is
  // the claim itself: the event carries the reason 'damage_claim'.
  if (event === 'closure_objected' && reason === 'damage_claim') {
    return 'closure.events.closure_objected_by_claim';
  }
  return `closure.events.${event}`;
}

// ---------------------------------------------------------------------
// 20260502132000 (Product Owner, 2026-12-01) — the merchant objects to a
// return declaration by OPENING A CLAIM (non-return, or returned
// damaged), never by a bare statement. The claim marks the declaration
// 'objected'; the case is then in the claim path, not under review.
// ---------------------------------------------------------------------

/** What a return declaration is, for the screens, once claims are taken
 *  into account. */
export type ReturnDeclarationClaimState =
  /** Nothing of this rule applies (no declaration, or it is simply live). */
  | 'none'
  /** An unresolved claim contests the declaration: claim path. */
  | 'claim_path'
  /** An earlier objection recorded WITHOUT a claim (before the rule):
   *  still in the review queue until the merchant opens a claim, closes
   *  the rental, or an administrator sets the declaration aside. */
  | 'bare_objection';

/**
 * `declaration` is the contract's latest return declaration, whatever its
 * status (the live one, or the one a claim marked 'objected').
 * `caseUnresolved`: a damage / non-return case of the contract is open or
 * escalated.
 */
export function returnDeclarationClaimState(
  declaration: ResponsePeriodRequest | null | undefined,
  caseUnresolved: boolean,
): ReturnDeclarationClaimState {
  if (!declaration || declaration.kind !== 'return_declared') return 'none';
  const live = declaration.status === 'open' || declaration.status === 'admin_review';
  if (caseUnresolved) return live || declaration.status === 'objected' ? 'claim_path' : 'none';
  return returnDeclarationPhase(declaration) === 'objected' ? 'bare_objection' : 'none';
}

/** The claim form opened to record an objection (objection mode). */
export function objectionClaimPath(contractId: string): string {
  return `/merchant/rentals/${contractId}/damage/new?objection=1`;
}

export type ObjectionReason = 'not_returned' | 'damaged';

/**
 * May the objection claim be submitted? The reason is chosen; for
 * "returned damaged" the kind of damage too; the amount is positive and
 * within the item's value (when known); a description is written; and for
 * "returned damaged" at least one photo is attached (nothing can be
 * photographed of an item that did not come back).
 */
export function objectionClaimReady(input: {
  reason: ObjectionReason | null;
  severity: 'partial' | 'total' | 'non-return' | null;
  claim: number;
  itemValueCap: number;
  description: string;
  evidenceCount: number;
}): boolean {
  if (!input.reason || !input.severity) return false;
  if (input.reason === 'not_returned' && input.severity !== 'non-return') return false;
  if (input.reason === 'damaged' && input.severity === 'non-return') return false;
  if (!(input.claim > 0)) return false;
  if (input.itemValueCap > 0 && input.claim > input.itemValueCap) return false;
  if (input.description.trim() === '') return false;
  if (input.reason === 'damaged' && input.evidenceCount < 1) return false;
  return true;
}
