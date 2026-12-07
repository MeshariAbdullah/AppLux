// =====================================================================
// translateError — Phase 2 error hygiene. Single place that turns a
// caught backend/network error into calm, translated, user-safe copy.
//
// Why: several handlers used to surface raw `err.message` — Postgres
// constraint names, column names, provider phrasing — straight into
// the UI, English-only. This helper classifies the error and returns
// an i18n string instead. The raw error should still be reported at
// the call site via logEvent() (Phase 6A — sanitized, with a support
// id) so diagnosis stays possible; only the USER copy is translated.
//
// Classification sources:
//   * Our SECURITY DEFINER RPCs raise with explicit errcodes in the
//     P00xx range (see supabase/migrations/*.sql). Authorization
//     guards and validation guards get distinct copy.
//   * P0001 is Postgres's default RAISE code — every current P0001 in
//     our migrations is a state-machine guard ("Invoice is not in an
//     acceptable state", "Note must be signed before verification"),
//     i.e. the action was already done or is no longer available.
//   * Standard Postgres/PostgREST codes for permission, uniqueness,
//     and timeout.
//   * Network failures (fetch rejection / navigator offline).
//
// The generic fallback appends the machine `code` when one exists —
// codes are non-sensitive and give support something to search for,
// alongside the LND- support ids added in Phase 6A (withSupportId).
// =====================================================================

export type TranslateFn = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

type ErrorLike = {
  message?: unknown;
  code?: unknown;
  status?: unknown;
};

/** RPC guard codes that mean "you are not allowed to do this". */
const RPC_UNAUTHORIZED_CODES = new Set([
  'P0002', // accept_rental_invoice — not your invoice
  'P0010', // provision_merchant_from_application — admin only
  'P0021', // close_rental_contract — not owner/admin
  'P0030', // lookup/confirm/eligibility — merchant/admin only
  'P0031', // record_rental_payment — not your invoice
  'P0041', // record_nafath_signing — not your note
  'P0042', // record_contract_handover — not contract customer
  'P0051', // verify_and_activate_rental — not your note
  'P0072', // request_account_deletion — customers only
  'P0100', // profiles guard — role/account_status self-change blocked
  'P0112', // receipt photos — not the contract customer
]);

/** Receipt-photo flow (Bugs 17/19) — codes with dedicated copy so the
 *  customer knows exactly which product rule stopped the action. */
const RECEIPT_PHOTO_CODES: Record<string, string> = {
  P0113: 'errors.receiptPhotosLocked', // confirmed → immutable
  P0115: 'errors.receiptPhotosMax', // 4-photo cap reached
  P0116: 'errors.receiptPhotosMin', // confirm needs ≥1 photo
  P0117: 'errors.receiptPhotosConfirmRequired', // activation gate
};

/** Account-deletion business blockers (request_account_deletion,
 *  20260502123300) — each gets dedicated copy telling the customer
 *  exactly which rule prevents deleting the account right now. */
const DELETION_BLOCKED_CODES: Record<string, string> = {
  P0130: 'errors.deletionActiveRental', // active (incl. overdue) contract
  P0131: 'errors.deletionPendingContract', // accepted, awaiting activation
  P0132: 'errors.deletionOpenDamage', // open/escalated damage case
  // unsettled note — and (20260502132100) an amount still held from
  // the customer's eligibility after a claim ended without agreement
  P0133: 'errors.deletionFinancialObligation',
};

/** RPC guard codes that mean "the submitted details are invalid". */
const RPC_VALIDATION_CODES = new Set([
  'P0190', // merchant OTP — invalid mobile format
  'P0191', // merchant OTP — no customer account for this mobile
]);

export function translateError(
  err: unknown,
  t: TranslateFn,
  /** Optional context-specific key used instead of the generic
   *  fallback when the error doesn't classify more precisely. */
  fallbackKey?: string,
): string {
  const e: ErrorLike = err && typeof err === 'object' ? (err as ErrorLike) : {};
  const code = typeof e.code === 'string' ? e.code : undefined;
  const status = typeof e.status === 'number' ? e.status : undefined;
  const message = typeof e.message === 'string' ? e.message : '';

  if (code) {
    if (RPC_UNAUTHORIZED_CODES.has(code)) return t('errors.unauthorized');
    if (RPC_VALIDATION_CODES.has(code)) return t('errors.validation');
    if (RECEIPT_PHOTO_CODES[code]) return t(RECEIPT_PHOTO_CODES[code]);
    if (DELETION_BLOCKED_CODES[code]) return t(DELETION_BLOCKED_CODES[code]);
    // Customer suspension (20260502130800): every new-obligation path
    // (merchant lookup / OTP / issuance, acceptance, activation) is
    // refused from the DB account_status — one business message for
    // whichever side hits it.
    if (code === 'P0101') return t('errors.customerSuspended');
    // Contract party identity incomplete (accept_rental_invoice,
    // 20260502123500) — dedicated business copy.
    if (code === 'P0150') return t('errors.contractPartyIncomplete');
    // Eligibility reservation (20260502123600): issuance guard shown
    // to the MERCHANT, acceptance backstop shown to the CUSTOMER.
    if (code === 'P0160') return t('errors.offerExceedsEligibility');
    if (code === 'P0161') return t('errors.acceptExceedsEligibility');
    // Offer-decision lifecycle (20260502123700): expiry gates + the
    // shared already-processed state (P0003 = accept's legacy code for
    // the same condition).
    if (code === 'P0170') return t('errors.offerExpiredAccept');
    if (code === 'P0171') return t('errors.offerExpiredReject');
    if (code === 'P0172' || code === 'P0003') return t('errors.offerNotActionable');
    // Damage-case lifecycle (20260502124500): the clean close refuses
    // while a damage/non-return case is unresolved — shown to the
    // MERCHANT with the specific business rule, never a raw code.
    if (code === 'P0022') return t('errors.closeBlockedByOpenCase');
    // Receipt time of a direct close (20260502131650).
    if (code === 'P0198') return t('errors.receiptTimeInvalid');
    if (code === 'P0199') return t('errors.receiptDeclarationInEffect');
    // Phase-1 dispute lifecycle (20260502124700) — P0200..P0211.
    if (code === 'P0200') return t('errors.disputeNotParty');
    if (code === 'P0201') return t('errors.disputePhase');
    if (code === 'P0202') return t('errors.disputeReasonRequired');
    if (code === 'P0203') return t('errors.disputePendingProposal');
    if (code === 'P0204') return t('errors.disputeRoundsExhausted');
    if (code === 'P0205') return t('errors.disputeProposalHandled');
    if (code === 'P0206') return t('errors.disputeOwnProposal');
    if (code === 'P0207') return t('errors.disputeProposalHandled');
    if (code === 'P0208') return t('errors.disputeAlreadyResponded');
    if (code === 'P0209') return t('errors.disputeNotFound');
    if (code === 'P0210') return t('errors.validation');
    // Customer response window closed (20260502125400): the 48h
    // deadline passed — non-response is documented and the case
    // proceeds to Lend review; there is no late-response path.
    if (code === 'P0212') return t('errors.disputeResponseWindowClosed');
    // One claim per rental (20260502132100): a second claim is refused,
    // whatever the state of the first.
    if (code === 'P0038') return t('errors.oneClaimPerRental');
    // The release of a held amount and the requests to update a dispute
    // (20260502132200).
    if (code === 'P0039') return t('errors.disputeHoldNotHeld');
    if (code === 'P0043') return t('errors.disputeHoldRequestOpen');
    if (code === 'P0044') return t('errors.disputeHoldRequestIncomplete');
    if (code === 'P0054') return t('errors.disputeHoldRequestStep');
    // Identity verification through Nafath (20260502132400).
    // P0055: a direct acceptance while verification is on (the offer is
    // accepted only by a verified identity), or verification is not
    // available. P0057: the consent text changed since it was shown.
    // P0058: too many attempts for this offer. P0059: no such attempt
    // for this caller (for an administrator: neither a customer nor an
    // offer was named).
    if (code === 'P0055') return t('errors.identityVerificationRequired');
    if (code === 'P0057') return t('errors.nafathConsentChanged');
    if (code === 'P0058') return t('errors.nafathTooManyAttempts');
    if (code === 'P0059') return t('errors.nafathNoAttempt');
    // Settlement offer above the original item value (20260502125900).
    // The panels pre-validate with the exact cap; this is the server
    // backstop copy for bypassed/stale submissions.
    if (code === 'P0213') return t('errors.settlementOverCap');
    if (code === 'P0221') return t('errors.validation');
    if (code === 'P0211') return t('errors.unauthorized');
    // Case raised against a contract that never started (pending /
    // cancelled) — a state conflict.
    if (code === 'P0023') return t('errors.conflict');
    // Offer expiry rule (20260502123800): rental start already passed
    // at issuance — shown to the MERCHANT.
    if (code === 'P0180') return t('errors.offerStartPassed');
    // Contract identity snapshots are immutable (20260502125100).
    if (code === 'P0151' || code === 'P0152') return t('errors.conflict');
    // Customer-presence OTP (20260502125100) — the merchant session
    // maps these to specific copy via OtpError; this is the fallback.
    if (code === 'P0192' || code === 'P0193' || code === 'P0194')
      return t('errors.conflict');
    // Server-side issuance gate: no verified/unspent OTP challenge for
    // this merchant+customer (enforce_renter_otp_on_invoice). The
    // merchant session intercepts this and routes back to the verify
    // step; this copy is the fallback for any other surface.
    if (code === 'P0195') return t('errors.otpRequiredForIssue');
    // profiles.national_id is not writable by end users (P0153).
    if (code === 'P0153') return t('errors.unauthorized');
    // profiles verification / deletion-marker fields are server-written
    // only (P0103, 20260502130900).
    if (code === 'P0103') return t('errors.unauthorized');
    // handover / receipt-confirmation evidence is written by the
    // server-side functions only (P0118, 20260502131000).
    if (code === 'P0118') return t('errors.unauthorized');
    if (code === 'P0110') return t('errors.validation'); // empty path guard
    if (code === 'P0114') return t('errors.conflict'); // wrong contract state
    // Pending-contract deadline and workflows (20260502131400 /
    // 20260502131450), as the CUSTOMER meets them when activating or
    // adding receipt evidence: the deadline has passed (P0173), the
    // amount no longer fits the eligibility (P0162), or the merchant has
    // confirmed the item's return / a cancellation decision is open
    // (P0185). Each had only the generic "code" message before.
    if (code === 'P0173') return t('errors.activationDeadlinePassed');
    if (code === 'P0162') return t('errors.activationExceedsEligibility');
    if (code === 'P0185') return t('errors.activationBlocked');
    // P0001 = default RAISE — all current uses are state guards
    // ("already accepted", "not in a signable state").
    if (code === 'P0001') return t('errors.conflict');
    if (code === '42501') return t('errors.unauthorized'); // RLS denial
    if (code === '23505') return t('errors.conflict'); // unique violation
    if (code.startsWith('23')) return t('errors.validation'); // integrity
    if (code === '57014') return t('errors.timeout'); // statement timeout
  }

  if (status === 401 || status === 403) return t('errors.unauthorized');

  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (
    offline ||
    /failed to fetch|network\s?error|network request failed|load failed/i.test(
      message,
    )
  ) {
    return t('errors.network');
  }
  if (/timed?\s?out/i.test(message)) return t('errors.timeout');

  if (fallbackKey) return t(fallbackKey);
  if (code) return t('errors.genericWithCode', { code });
  return t('errors.generic');
}

/**
 * Phase 6A: attach the observability event id to a user-visible
 * TECHNICAL failure message, so a support report ("it failed, code
 * LND-…") matches exactly one logged event. Not used for ordinary
 * validation messages.
 */
export function withSupportId(message: string, eventId: string): string {
  return `${message} (${eventId})`;
}

/**
 * Phase 6A: auth-specific error translation. Supabase auth errors are
 * semantically useful ("invalid credentials") so the generic
 * translator is wrong for them — but raw `err.message` must never be
 * rendered. Narrow map per the approved scope; everything else falls
 * back to translateError.
 */
export function translateAuthError(err: unknown, t: TranslateFn): string {
  const e = (err && typeof err === 'object' ? err : {}) as {
    message?: unknown;
    status?: unknown;
    code?: unknown;
  };
  const message = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  const status = typeof e.status === 'number' ? e.status : undefined;
  const code = typeof e.code === 'string' ? e.code : '';

  if (message.includes('invalid login credentials') || code === 'invalid_credentials') {
    return t('auth.errors.invalidCredentials');
  }
  if (
    message.includes('already registered') ||
    message.includes('already been registered') ||
    code === 'user_already_exists' ||
    code === 'email_exists'
  ) {
    return t('auth.errors.emailTaken');
  }
  if (message.includes('password should be') || code === 'weak_password') {
    return t('auth.errors.weakPassword');
  }
  if (message.includes('email not confirmed') || code === 'email_not_confirmed') {
    return t('auth.errors.emailNotConfirmed');
  }
  // GoTrue surfaces ANY failure inside the signup trigger as this one
  // opaque message. The one constraint real input can violate is the
  // customer-mobile unique index (profiles_mobile_customer_unique) —
  // the safe translation is the generic privacy-preserving conflict
  // message that never reveals which datum is taken or to whom.
  if (message.includes('database error saving new user')) {
    return t('auth.errors.accountDetailsConflict');
  }
  if (
    status === 429 ||
    message.includes('rate limit') ||
    message.includes('too many requests') ||
    code === 'over_request_rate_limit'
  ) {
    return t('auth.errors.tooManyAttempts');
  }
  // Email-OTP verification (Bug 2): expired / wrong codes get their
  // own actionable copy — GoTrue reports both as the same condition,
  // and we deliberately don't distinguish them (no oracle for guessing).
  if (
    code === 'otp_expired' ||
    code === 'otp_disabled' ||
    (message.includes('token') && (message.includes('expired') || message.includes('invalid')))
  ) {
    return t('auth.errors.otpInvalid');
  }
  if (
    (message.includes('expired') || message.includes('invalid')) &&
    message.includes('link')
  ) {
    return t('auth.errors.linkExpired');
  }
  if (
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    /failed to fetch|network\s?error|network request failed|load failed/i.test(message)
  ) {
    return t('errors.network');
  }
  return translateError(err, t);
}
