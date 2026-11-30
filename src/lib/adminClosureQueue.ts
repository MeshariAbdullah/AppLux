// =====================================================================
// Administrator closure queue — what it may offer and how a refusal
// reads (Package 2 / M5, narrow correction).
//
// The queue lists closure requests under administrative review. Since
// migration 20260502131450 the database refuses an administrator's
// CLOSURE of a contract from here:
//   * an active rental is closed only by the merchant's own
//     confirmation of the return (P0177);
//   * a pending contract is not ended by an administrator through the
//     closure request (P0189), and never as "not handed over" while
//     handover evidence is recorded (P0178).
// The queue therefore offers one action: setting the request aside
// ("void"). This module is the single place that says so, and that
// turns a refusal — including a stale or concurrent one — into copy an
// administrator can act on. It adds no workflow.
// =====================================================================
import { translateError, type TranslateFn } from '@/lib/errors';

/** The actions the administrator's closure queue offers. "close" is not
 *  one of them: the database refuses it for every queued request. */
export const ADMIN_CLOSURE_QUEUE_ACTIONS = ['void'] as const;
export type AdminClosureQueueAction = (typeof ADMIN_CLOSURE_QUEUE_ACTIONS)[number];

/** 20260502131900 — why a return declaration whose response period
 *  ended was NOT closed automatically, as the job records it
 *  (metadata.blocked_by of its auto_closure_blocked event). Only these
 *  values have words; anything else shows the generic line alone. */
const CLOSURE_BLOCKED_BY = [
  'open_damage_case',
  'customer_suspended',
  'merchant_suspended',
  'switch_off',
  'closure_refused',
] as const;

export function closureBlockedReasonKey(blockedBy: string | null | undefined): string | null {
  return blockedBy && (CLOSURE_BLOCKED_BY as readonly string[]).includes(blockedBy)
    ? `admin.closures.blockedBy.${blockedBy}`
    : null;
}

/** Refusal codes of admin_resolve_closure_request with dedicated copy.
 *  P0030 / P0031 carry other meanings in other functions, so they are
 *  mapped here, for this screen only, and not in translateError. */
const CLOSURE_QUEUE_ERROR_KEYS: Record<string, string> = {
  P0177: 'admin.closures.errors.activeNeedsMerchant',
  P0189: 'admin.closures.errors.pendingNeedsDecision',
  P0178: 'admin.closures.errors.handoverEvidence',
  P0031: 'admin.closures.errors.alreadyResolved',
  P0030: 'admin.closures.errors.notFound',
  P0040: 'errors.unauthorized',
};

function codeOf(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** The i18n key for a refusal of a queue action, or null when the error
 *  is not one of the queue's own (network, timeout, anything else). */
export function adminClosureErrorKey(err: unknown): string | null {
  const code = codeOf(err);
  return code && CLOSURE_QUEUE_ERROR_KEYS[code] ? CLOSURE_QUEUE_ERROR_KEYS[code] : null;
}

/** User-facing message for a failed queue action. */
export function adminClosureErrorMessage(err: unknown, t: TranslateFn): string {
  const key = adminClosureErrorKey(err);
  return key ? t(key) : translateError(err, t);
}

/** True when the request was resolved or removed by someone else in the
 *  meantime: the row on screen is stale and the queue should reload. */
export function isStaleClosureRequestError(err: unknown): boolean {
  const code = codeOf(err);
  return code === 'P0031' || code === 'P0030';
}
