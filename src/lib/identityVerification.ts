// =====================================================================
// Identity verification through Nafath at every acceptance
// (20260502132400) — the pure rules of the client: what each answer of
// the server means on the screen. No network, no React: the same
// module is bundled for the unit test (scripts/identity-verification).
//
// The DATABASE decides everything (the rules of acceptance, the
// binding, the contract). The client only shows where the offer's
// verification stands and words the result.
//
// The switch is the server's: get_identity_verification_config →
// mode 'off' | 'simulator' | 'live'. Nothing here reads a build flag
// or a hostname.
// =====================================================================

export type IdentityVerificationMode = 'off' | 'simulator' | 'live';
export type IdentityVerificationMethod = 'redirect' | 'push_number';

export type IdentityVerificationConfig = {
  mode: IdentityVerificationMode;
  method: IdentityVerificationMethod;
  /** The version of the consent text in force (sent back at start). */
  consentVersion: string;
  /** The consent text in force, in the caller's language — shown
   *  verbatim, never reworded by the client. */
  consentText: string;
};

/** Where the verification of one offer stands (nafath_offer_state). */
export type NafathAttemptStatus =
  | 'none'
  | 'started'
  | 'verified'
  | 'rejected'
  | 'declined'
  | 'expired'
  | 'failed'
  | 'abandoned';

export type NafathOfferState = {
  mode: IdentityVerificationMode;
  attempts: number;
  attemptId: string | null;
  status: NafathAttemptStatus;
  reason: string | null;
  expiresAt: string | null;
  method: IdentityVerificationMethod | null;
  displayNumber: string | null;
  contractId: string | null;
};

/** nafath-complete: 'pending' while the attempt still waits. */
export type NafathCompleteStatus = Exclude<NafathAttemptStatus, 'none' | 'started'> | 'pending';

export type NafathCompleteResult = {
  status: NafathCompleteStatus;
  reason: string | null;
  contractId: string | null;
};

export type NafathStartResult = {
  attemptId: string;
  expiresAt: string | null;
  mode: IdentityVerificationMode;
  method: IdentityVerificationMethod;
  redirectUrl: string | null;
  simulator: boolean;
  displayNumber: string | null;
};

/** Why nafath-start refused, as the screen needs to know it. */
export type NafathStartErrorKind =
  | 'consent_changed' // P0057 — reload the text, ask again
  | 'too_many_attempts' // P0058
  | 'offer_expired' // P0170
  | 'offer_not_actionable' // P0003
  | 'suspended' // P0101
  | 'verification_off' // P0055 — the switch went off
  | 'not_yours' // P0001 / P0002 / P0059
  | 'unavailable' // 503 not_configured / 502 provider_unavailable
  | 'unknown';

export class NafathStartError extends Error {
  constructor(
    public kind: NafathStartErrorKind,
    public code?: string,
  ) {
    super(kind);
    this.name = 'NafathStartError';
  }
}

export function parseConfig(raw: unknown): IdentityVerificationConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const mode = r.mode;
  if (mode !== 'off' && mode !== 'simulator' && mode !== 'live') return null;
  const consentVersion = typeof r.consent_version === 'string' ? r.consent_version : '';
  const consentText = typeof r.consent_text === 'string' ? r.consent_text : '';
  // With verification on, a consent without its text or version cannot
  // be asked: the answer is unusable, not "off".
  if (mode !== 'off' && (!consentVersion || !consentText.trim())) return null;
  return {
    mode,
    method: r.method === 'push_number' ? 'push_number' : 'redirect',
    consentVersion,
    consentText,
  };
}

const ATTEMPT_STATUSES: readonly NafathAttemptStatus[] = [
  'none',
  'started',
  'verified',
  'rejected',
  'declined',
  'expired',
  'failed',
  'abandoned',
];

export function parseOfferState(raw: unknown): NafathOfferState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const status = r.status as NafathAttemptStatus;
  if (!ATTEMPT_STATUSES.includes(status)) return null;
  const mode = r.mode === 'simulator' || r.mode === 'live' ? r.mode : 'off';
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    mode,
    attempts: Number.isFinite(Number(r.attempts)) ? Number(r.attempts) : 0,
    attemptId: str(r.attempt_id),
    status,
    reason: str(r.reason),
    expiresAt: str(r.expires_at),
    method: r.method === 'push_number' ? 'push_number' : r.method === 'redirect' ? 'redirect' : null,
    displayNumber: str(r.display_number),
    contractId: str(r.contract_id),
  };
}

export function parseCompleteResult(raw: unknown): NafathCompleteResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const status = r.status;
  if (
    status !== 'pending' &&
    status !== 'verified' &&
    status !== 'rejected' &&
    status !== 'declined' &&
    status !== 'expired' &&
    status !== 'failed' &&
    status !== 'abandoned'
  ) {
    return null;
  }
  return {
    status,
    reason: typeof r.reason === 'string' && r.reason ? r.reason : null,
    contractId: typeof r.contractId === 'string' && r.contractId ? r.contractId : null,
  };
}

export function parseStartResult(raw: unknown): NafathStartResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.attemptId !== 'string' || !r.attemptId) return null;
  return {
    attemptId: r.attemptId,
    expiresAt: typeof r.expiresAt === 'string' ? r.expiresAt : null,
    mode: r.mode === 'live' ? 'live' : r.mode === 'simulator' ? 'simulator' : 'off',
    method: r.method === 'push_number' ? 'push_number' : 'redirect',
    redirectUrl: typeof r.redirectUrl === 'string' && r.redirectUrl ? r.redirectUrl : null,
    simulator: r.simulator === true,
    displayNumber:
      typeof r.displayNumber === 'string' && r.displayNumber
        ? r.displayNumber
        : typeof r.displayNumber === 'number'
          ? String(r.displayNumber)
          : null,
  };
}

/** What a refused nafath-start means (HTTP status + JSON body). */
export function classifyStartFailure(status: number | undefined, body: unknown): NafathStartError {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const code = typeof b.code === 'string' ? b.code : undefined;
  const error = typeof b.error === 'string' ? b.error : undefined;
  if (error === 'not_configured' || error === 'provider_unavailable' || status === 503 || status === 502) {
    return new NafathStartError('unavailable', code);
  }
  if (code === 'P0057') return new NafathStartError('consent_changed', code);
  if (code === 'P0058') return new NafathStartError('too_many_attempts', code);
  if (code === 'P0170') return new NafathStartError('offer_expired', code);
  if (code === 'P0003') return new NafathStartError('offer_not_actionable', code);
  if (code === 'P0101') return new NafathStartError('suspended', code);
  if (code === 'P0055') return new NafathStartError('verification_off', code);
  if (code === 'P0001' || code === 'P0002' || code === 'P0059') return new NafathStartError('not_yours', code);
  return new NafathStartError('unknown', code);
}

/** The copy key of a refused start. */
export function startErrorCopyKey(kind: NafathStartErrorKind): string {
  switch (kind) {
    case 'consent_changed':
      return 'errors.nafathConsentChanged';
    case 'too_many_attempts':
      return 'errors.nafathTooManyAttempts';
    case 'offer_expired':
      return 'errors.offerExpiredAccept';
    case 'offer_not_actionable':
      return 'errors.offerNotActionable';
    case 'suspended':
      return 'errors.customerSuspended';
    case 'verification_off':
      return 'idv.errors.cannotStart';
    case 'not_yours':
      return 'errors.unauthorized';
    case 'unavailable':
      return 'idv.errors.unavailable';
    default:
      return 'idv.errors.cannotStart';
  }
}

/** A provider page is opened only at an https address. */
export function safeRedirectUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** The simulator returns only to a review page of this application. */
export function safeReturnPath(path: string | null | undefined): string | null {
  if (!path) return null;
  return /^\/review\/[A-Za-z0-9._~-]{1,200}$/.test(path) ? path : null;
}

export function simulatorPath(attemptId: string, reviewPath: string): string {
  return `/sim/nafath?attempt=${encodeURIComponent(attemptId)}&return=${encodeURIComponent(reviewPath)}`;
}

export type NafathResultTone = 'success' | 'warn' | 'danger';

export type NafathResultView = {
  tone: NafathResultTone;
  /** i18n key of the sentence the customer reads. */
  messageKey: string;
  /** 'primary': trying again is the way forward. 'secondary': offered,
   *  but not as the main action (trying again with the same identity
   *  ends the same way). 'none': the offer cannot be accepted any more. */
  retry: 'primary' | 'secondary' | 'none';
  /** The offer itself has ended (expired / no longer open). */
  offerEnded: boolean;
};

/** The customer's result of an ended attempt. `verified` is not a
 *  result screen (the flow continues to the contract) and has no view. */
export function nafathResultView(status: NafathAttemptStatus | NafathCompleteStatus, reason: string | null): NafathResultView {
  if (status === 'rejected') {
    switch (reason) {
      case 'visitor_not_accepted':
        return { tone: 'danger', messageKey: 'idv.result.visitor', retry: 'secondary', offerEnded: false };
      case 'under_18':
        return { tone: 'danger', messageKey: 'idv.result.under18', retry: 'secondary', offerEnded: false };
      case 'residency_expires_before_rental_end':
        return { tone: 'danger', messageKey: 'idv.result.residencyExpires', retry: 'secondary', offerEnded: false };
      case 'identity_differs_from_account':
        return { tone: 'danger', messageKey: 'idv.result.identityDiffers', retry: 'primary', offerEnded: false };
      case 'identity_belongs_to_another_account':
        return { tone: 'danger', messageKey: 'idv.result.identityOtherAccount', retry: 'secondary', offerEnded: false };
      case 'offer_expired':
        return { tone: 'warn', messageKey: 'errors.offerExpiredAccept', retry: 'none', offerEnded: true };
      case 'offer_no_longer_open':
      case 'offer_of_another_customer':
        return { tone: 'warn', messageKey: 'errors.offerNotActionable', retry: 'none', offerEnded: true };
      case 'acceptance_refused_P0161':
        return { tone: 'danger', messageKey: 'errors.acceptExceedsEligibility', retry: 'secondary', offerEnded: false };
      case 'acceptance_refused_P0101':
        return { tone: 'danger', messageKey: 'errors.customerSuspended', retry: 'none', offerEnded: false };
      case 'acceptance_refused_P0170':
        return { tone: 'warn', messageKey: 'errors.offerExpiredAccept', retry: 'none', offerEnded: true };
      case 'acceptance_refused_P0003':
        return { tone: 'warn', messageKey: 'errors.offerNotActionable', retry: 'none', offerEnded: true };
      default:
        return { tone: 'danger', messageKey: 'idv.result.acceptanceRefused', retry: 'primary', offerEnded: false };
    }
  }
  if (status === 'declined') {
    return { tone: 'warn', messageKey: 'idv.result.declined', retry: 'primary', offerEnded: false };
  }
  if (status === 'expired') {
    return { tone: 'warn', messageKey: 'idv.result.expired', retry: 'primary', offerEnded: false };
  }
  // failed / abandoned / anything unforeseen: a technical end.
  return { tone: 'warn', messageKey: 'idv.result.failed', retry: 'primary', offerEnded: false };
}

/** Time left of an attempt, in whole seconds (0 once passed). */
export function secondsLeft(expiresAt: string | null, nowMs: number): number {
  if (!expiresAt) return 0;
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, Math.ceil((end - nowMs) / 1000));
}

/** mm:ss of the time left. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

// ---------------------------------------------------------------------
// The merchant's view — only whether the offer waits for the
// customer's verification or was refused by it. Never the age, the
// kind of document or a number.
// ---------------------------------------------------------------------

export type MerchantVerificationStatus = 'none' | 'awaiting' | 'rejected' | 'verified';
export type MerchantVerificationReason = 'not_eligible' | 'residency_expires_before_rental_end';

export type MerchantOfferVerification = {
  invoiceId: string;
  status: MerchantVerificationStatus;
  reason: MerchantVerificationReason | null;
  attempts: number;
  lastAttemptAt: string | null;
};

export function parseMerchantVerificationRow(raw: unknown): MerchantOfferVerification | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.invoice_id !== 'string') return null;
  const status: MerchantVerificationStatus =
    r.status === 'awaiting' || r.status === 'rejected' || r.status === 'verified' ? r.status : 'none';
  return {
    invoiceId: r.invoice_id,
    status,
    reason:
      status !== 'rejected'
        ? null
        : r.reason === 'residency_expires_before_rental_end'
          ? 'residency_expires_before_rental_end'
          : 'not_eligible',
    attempts: Number.isFinite(Number(r.attempts)) ? Number(r.attempts) : 0,
    lastAttemptAt: typeof r.last_attempt_at === 'string' ? r.last_attempt_at : null,
  };
}

/** The sentence a merchant reads about a refused verification — the
 *  same two texts on the offer page and in the notification. */
export function merchantRejectionCopyKey(reason: unknown): string {
  return reason === 'residency_expires_before_rental_end'
    ? 'idv.merchant.rejectedResidency'
    : 'idv.merchant.rejectedNotEligible';
}

/** Copy key of the 'offer_verification_rejected' notification. */
export function offerVerificationNotificationKey(metadata: unknown): string {
  const reason = metadata && typeof metadata === 'object' ? (metadata as { reason?: unknown }).reason : null;
  return reason === 'residency_expires_before_rental_end'
    ? 'offer_verification_rejected_residency'
    : 'offer_verification_rejected';
}

/** The offer a verification notification is about: the row's own
 *  invoice_id, or (a repeated refusal on the same offer is stored
 *  without it) metadata.invoice_id. */
export function offerVerificationNotificationInvoice(invoiceId: string | null, metadata: unknown): string | null {
  if (invoiceId) return invoiceId;
  const id = metadata && typeof metadata === 'object' ? (metadata as { invoice_id?: unknown }).invoice_id : null;
  return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

// ---------------------------------------------------------------------
// The contract — what a Nafath-verified lessee looks like.
// ---------------------------------------------------------------------

export type VerifiedLesseeSource = {
  identity_verification_id?: string | null;
  nafath_verified_at?: string | null;
  lessee_legal_name?: string | null;
  lessee_name_en?: string | null;
  lessee_national_id?: string | null;
  lessee_date_of_birth?: string | null;
  lessee_id_expiry_date?: string | null;
  lessee_nationality?: string | null;
  lessee_nationality_en?: string | null;
  lessee_id_type?: string | null;
};

export function isNafathVerifiedContract(row: VerifiedLesseeSource | null | undefined): boolean {
  return Boolean(row && (row.identity_verification_id || row.nafath_verified_at));
}

/** «تاريخ انتهاء الهوية» for a citizen, «تاريخ انتهاء الإقامة» for a resident. */
export function idExpiryLabelKey(idType: string | null | undefined): string {
  return idType === 'resident' ? 'idv.contract.residencyExpiry' : 'idv.contract.idExpiry';
}

/** A calendar date (YYYY-MM-DD) as written on the contract: shown as
 *  the same calendar day everywhere (never shifted by a time zone). */
export function formatContractDate(value: string | null | undefined, locale: 'ar' | 'en'): string | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  try {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d);
  } catch {
    return `${m[1]}-${m[2]}-${m[3]}`;
  }
}

// ---------------------------------------------------------------------
// The simulator (staging only) — fictional people, four outcomes.
// ---------------------------------------------------------------------

export type SimulatorAction = 'approve' | 'approve_duplicate' | 'decline' | 'no_answer';
export const SIMULATOR_ACTIONS: readonly SimulatorAction[] = ['approve', 'approve_duplicate', 'decline', 'no_answer'];

export type SimulatorPersona = { id: string; labelAr: string | null; labelEn: string | null };

/** Fallback labels for the personas of the design (docs section 4),
 *  used only when the simulator's answer names none. */
export const SIMULATOR_PERSONA_LABEL_KEYS: Record<string, string> = {
  citizen_a: 'nafathSim.persona.adultCitizen',
  citizen_b: 'nafathSim.persona.secondIdentity',
  citizen_minor: 'nafathSim.persona.minorCitizen',
  resident_valid: 'nafathSim.persona.residentValid',
  resident_permit_short: 'nafathSim.persona.residentExpiring',
  visitor: 'nafathSim.persona.visitor',
};

export function parsePersonas(raw: unknown): SimulatorPersona[] {
  const list = raw && typeof raw === 'object' ? (raw as { personas?: unknown }).personas : null;
  if (!Array.isArray(list)) return [];
  const out: SimulatorPersona[] = [];
  for (const p of list) {
    if (typeof p === 'string' && p) {
      out.push({ id: p, labelAr: null, labelEn: null });
      continue;
    }
    if (!p || typeof p !== 'object') continue;
    const r = p as Record<string, unknown>;
    const id = [r.id, r.key, r.code].find((v) => typeof v === 'string' && v) as string | undefined;
    if (!id) continue;
    const pick = (...vals: unknown[]) => (vals.find((v) => typeof v === 'string' && v) as string | undefined) ?? null;
    out.push({
      id,
      labelAr: pick(r.label_ar, r.labelAr, r.name_ar, r.label),
      labelEn: pick(r.label_en, r.labelEn, r.name_en, r.label),
    });
  }
  return out;
}

// ---------------------------------------------------------------------
// Administrators — the counter, the log, the evidence of consent.
// ---------------------------------------------------------------------

export type MonthlyReportRow = {
  month: string;
  mode: string;
  attempts: number;
  provider_verified: number;
  contracts_formed: number;
  rejected_by_rule: number;
  declined: number;
  expired: number;
  failed: number;
  abandoned: number;
  in_progress: number;
};

export type VerificationLogRow = {
  attempt_id: string;
  started_at: string;
  completed_at: string | null;
  mode: string;
  method: string;
  customer_user_id: string;
  invoice_number: string;
  attempt_no: number;
  status: string;
  reason: string | null;
  provider_verified: boolean;
  callback_count: number | null;
  contract_number: string | null;
};

export type ConsentEvidenceRow = {
  consent_id: string;
  consented_at: string;
  customer_user_id: string;
  customer_name: string | null;
  customer_mobile: string | null;
  invoice_number: string;
  text_version: string;
  locale: string;
  consent_text: string;
  attempt_id: string;
  attempt_status: string;
  contract_number: string | null;
};

/** The first day of a month picker's value ("2026-12") as the date the
 *  report functions take, or null. */
export function monthToDate(month: string): string | null {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? `${month}-01` : null;
}

/** One CSV document (RFC 4180; BOM so a spreadsheet reads the Arabic). */
export function toCsv(header: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  const cell = (v: string | number | boolean | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    // A cell that a spreadsheet would run as a formula is written as text.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
