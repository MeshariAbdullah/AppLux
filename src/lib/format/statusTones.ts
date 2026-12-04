import type { StatusTone } from '@/components/ui';
import type {
  AdminCaseSeverity,
  AdminCaseStage,
  AdminMerchantDecisionStatus,
  AdminOverdueBucket,
  AdminUserStatus,
  MerchantDamageSeverity,
  MerchantDamageStatus,
  MerchantRentalStatus,
} from '@/lib/data';

// =====================================================================
// Status → StatusTone mappings.
// =====================================================================
// Each of the helpers below was inlined as a local `toneFor*` /
// `statusTone` / `severityTone` / `stageTone` / `bucketTone` in 2+
// page files. The Phase 1 audit confirmed every duplicate is
// behavior-identical to its sibling(s); these definitions are the
// canonical copy.
//
// One-off tone helpers (used in exactly one page) are deliberately
// LEFT in place to minimise blast radius for this pass:
//   * MerchantApprovals.toneForStage     (only consumer)
//   * MerchantHistoryPage.toneForOutcome (only consumer)
//   * MerchantRentalDetails.toneForDocState + toneForNafith (only consumer)
//   * AdminUserDetails.riskTone           (only consumer)
// =====================================================================

/** Used in: MerchantDamages, MerchantDamageDetails. */
export function damageStatusTone(s: MerchantDamageStatus): StatusTone {
  if (s === 'settled') return 'success';
  if (s === 'investigating') return 'warn';
  return 'danger';
}

/**
 * Used in: MerchantDamages, MerchantDamageDetails. The two original
 * sites used opposite phrasings ('partial → warn, else → danger' vs
 * 'total||non-return → danger, else → warn') but both produced the
 * same StatusTone for every enum value. Canonicalised here as the
 * "partial → warn, else → danger" form.
 */
export function damageSeverityTone(s: MerchantDamageSeverity): StatusTone {
  if (s === 'partial') return 'warn';
  return 'danger';
}

/** Used in: MerchantRentals, MerchantRentalDetails. */
export function rentalStatusTone(status: MerchantRentalStatus): StatusTone {
  if (status === 'overdue') return 'danger';
  if (status === 'due-soon') return 'warn';
  if (status === 'returned') return 'neutral';
  // Cancelled without ever being activated — neutral, never "success".
  if (status === 'cancelled') return 'neutral';
  return 'success';
}

/** Used in: AdminUsers, AdminUserDetails. */
export function adminUserStatusTone(s: AdminUserStatus): StatusTone {
  if (s === 'active') return 'success';
  if (s === 'pending') return 'warn';
  return 'danger';
}

/** Used in: AdminMerchants, AdminMerchantDetails. */
export function adminMerchantDecisionTone(s: AdminMerchantDecisionStatus): StatusTone {
  if (s === 'approved') return 'success';
  if (s === 'rejected') return 'danger';
  return 'warn';
}

/** Used in: AdminCases, AdminCaseDetails, AdminHome. */
export function caseSeverityTone(s: AdminCaseSeverity): StatusTone {
  if (s === 'partial') return 'warn';
  return 'danger';
}

/** Used in: AdminCases, AdminCaseDetails, AdminHome. */
export function caseStageTone(s: AdminCaseStage): StatusTone {
  if (s === 'review') return 'brand';
  if (s === 'settlement') return 'gold';
  if (s === 'nafith') return 'warn';
  return 'danger';
}

/**
 * Used in: AdminCases, AdminHome. The AdminCases version returned
 * 'warn' for ['1-7', '8-30'] and 'danger' otherwise. The AdminHome
 * version checked each of the four buckets but produced the same
 * mapping. Canonicalised to the shorter form.
 */
export function overdueBucketTone(b: AdminOverdueBucket): StatusTone {
  if (b === '1-7' || b === '8-30') return 'warn';
  return 'danger';
}

/**
 * Status LABEL key for a merchant rental chip. The internal status is
 * 'returned' for every ENDED contract and 'cancelled' for a cancelled
 * one; the label may only say "مُرجَع" when the server-derived closure
 * reason documents a return. `undefined` reason = demo seed → unchanged;
 * `null` = live row with no documented return → neutral "closed";
 * not_handed_over → its own label. (D-1 UI consistency, Package 2.)
 */
export function rentalStatusLabelKey(rental: {
  status: string;
  closureReason?:
    | 'returned'
    | 'returned_early'
    | 'not_handed_over'
    | 'dispute_settled'
    | 'dispute_unresolved'
    | 'claim_dropped'
    | null;
  closureVia?: 'merchant' | 'mutual' | 'auto' | 'admin' | 'dispute' | null;
}): string {
  // A cancelled contract has exactly one label, whatever closure reason
  // the row carries. It must never fall through to "returned"/"closed".
  if (rental.status === 'cancelled') {
    return 'merchant.rentals.status.cancelled';
  }
  if (rental.status !== 'returned' || rental.closureReason === undefined) {
    return `merchant.rentals.status.${rental.status}`;
  }
  // 20260502131900 — closed automatically after the merchant's silence:
  // the merchant confirmed no receipt, so the chip does not say "returned".
  if (rental.closureVia === 'auto') {
    return 'merchant.rentals.status.auto-closed';
  }
  // 20260502132100 — ended by its claim. Without agreement: "ended in
  // dispute"; by agreement: closed. Neither documents a return.
  if (rental.closureReason === 'dispute_unresolved') {
    return 'merchant.rentals.status.ended-in-dispute';
  }
  if (rental.closureReason === 'dispute_settled') {
    return 'merchant.rentals.status.closed-by-settlement';
  }
  // 20260502132200 — the claim dropped for want of the merchant's answer.
  if (rental.closureReason === 'claim_dropped') {
    return 'merchant.rentals.status.claim-dropped';
  }
  if (rental.closureReason === 'returned' || rental.closureReason === 'returned_early') {
    return 'merchant.rentals.status.returned';
  }
  if (rental.closureReason === 'not_handed_over') {
    return 'merchant.rentals.status.not-handed-over';
  }
  return 'merchant.rentals.status.closed';
}
