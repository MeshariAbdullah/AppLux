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
  return `closure.events.${event}`;
}
