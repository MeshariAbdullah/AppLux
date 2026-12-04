// =====================================================================
// Pending-contract workflows (migration 20260502131450) — the client's
// reading of them. Pure logic: no network, no React.
//
// The database decides. Every rule below is re-checked by the six
// SECURITY DEFINER functions under the contract's row lock; this module
// only answers two presentation questions:
//   1. which action does a screen OFFER to this person right now, and
//      why is another one not offered;
//   2. how does a refusal of the database read — including a stale or
//      concurrent one — in words the person can act on.
// Nothing here writes, cancels, releases or activates anything, and a
// "yes" from this module never replaces the database's own answer.
//
// What the client cannot see is named, not guessed:
//   * the merchant's handover declaration (no read policy for anyone);
//   * the customer's eligibility and account status;
//   * whether the stored return evidence is still what was confirmed.
// For those the action stays offered and the database's refusal is
// translated (P0178, P0162, P0164, P0186).
// =====================================================================
import { translateError, type TranslateFn } from '@/lib/errors';

// ---------------------------------------------------------------------
// Constants taken from the migration
// ---------------------------------------------------------------------
/** length(btrim(text)) >= 10 for every written reason and statement. */
export const MIN_WRITTEN_LENGTH = 10;
/** cardinality(evidence_paths) between 1 and 4. */
export const RETURN_EVIDENCE_MIN_FILES = 1;
export const RETURN_EVIDENCE_MAX_FILES = 4;
/** The return evidence is stored in the bucket "damage-evidence". The two
 *  constants below are that bucket's own configuration, as migration
 *  20260502131240 creates it — file_size_limit 10485760 and
 *  allowed_mime_types {image/jpeg, image/png, image/webp} — and nothing
 *  more: a file of any other type (PDF, HEIC, HEIF, …) is refused by the
 *  bucket, so it is not offered, not accepted and never given a name
 *  here. The bucket stays authoritative. */
export const RETURN_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const RETURN_EVIDENCE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ReturnEvidenceMimeType = (typeof RETURN_EVIDENCE_MIME_TYPES)[number];

export function isReturnEvidenceMimeType(type: string): type is ReturnEvidenceMimeType {
  return (RETURN_EVIDENCE_MIME_TYPES as readonly string[]).includes(type);
}

export const CANCELLATION_FINDINGS = ['not_handed_over', 'handed_over_and_returned'] as const;
export type CancellationFinding = (typeof CANCELLATION_FINDINGS)[number];

/** Status column of pending_cancellation_decisions. "completed" is the
 *  approved decision: the contract was cancelled with it. */
export type DecisionStatus = 'open' | 'completed' | 'rejected' | 'withdrawn';

const HOUR_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------
// Times — the same arithmetic as contract_activation_deadline and
// contract_rental_end_at (20260502131400): absolute instants, hours
// added, independent of any time zone.
// ---------------------------------------------------------------------
export type ContractWindowInput = {
  /** rental_invoices.starts_at */
  startsAt: string | null | undefined;
  /** rental_contracts.created_at (the acceptance) */
  acceptedAt: string | null | undefined;
  /** rental_contracts.start_date / end_date, 'YYYY-MM-DD' */
  startDate: string | null | undefined;
  endDate: string | null | undefined;
};

function instant(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function dayNumber(date: string | null | undefined): number | null {
  if (!date) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / (24 * HOUR_MS);
}

function rentalStart(input: ContractWindowInput): number | null {
  return instant(input.startsAt) ?? instant(input.acceptedAt);
}

/** Rental end: rental start + (end_date − start_date) × 24 hours. */
export function rentalEndAt(input: ContractWindowInput): Date | null {
  const start = rentalStart(input);
  const a = dayNumber(input.startDate);
  const b = dayNumber(input.endDate);
  if (start == null || a == null || b == null) return null;
  return new Date(start + (b - a) * 24 * HOUR_MS);
}

/** Base activation deadline: the earlier of rental start + 24 hours and
 *  the rental end. Also the cutoff for receipt evidence. */
export function activationDeadline(input: ContractWindowInput): Date | null {
  const start = rentalStart(input);
  const end = rentalEndAt(input);
  if (start == null || end == null) return null;
  return new Date(Math.min(start + 24 * HOUR_MS, end.getTime()));
}

// ---------------------------------------------------------------------
// Phase of a contract with respect to the pending workflows
// ---------------------------------------------------------------------
export type PendingPhase =
  /** active, ended or cancelled — the workflows no longer apply */
  | 'not_pending'
  /** pending, the base deadline has not passed */
  | 'awaiting_activation'
  /** pending, an administrator's late-activation window is running */
  | 'late_window'
  /** pending, the effective deadline has passed */
  | 'expired';

export type PendingPhaseInput = {
  status: string | null | undefined;
  baseDeadline: Date | null;
  /** contract_late_activation_reviews.valid_until, if a review exists */
  lateActivationUntil?: string | null;
};

/** The effective deadline: the late-activation window's end when one was
 *  granted, else the base deadline. */
export function effectiveDeadline(input: PendingPhaseInput): Date | null {
  const review = instant(input.lateActivationUntil ?? null);
  if (review != null) return new Date(review);
  return input.baseDeadline;
}

/** Like the database, a deadline that cannot be determined counts as
 *  passed (fail closed). */
export function derivePendingPhase(input: PendingPhaseInput, now: Date = new Date()): PendingPhase {
  if (input.status !== 'pending') return 'not_pending';
  const deadline = effectiveDeadline(input);
  if (deadline == null || now.getTime() >= deadline.getTime()) return 'expired';
  return instant(input.lateActivationUntil ?? null) != null ? 'late_window' : 'awaiting_activation';
}

// ---------------------------------------------------------------------
// What the two parties are shown
// ---------------------------------------------------------------------
export type PartyPendingState =
  | 'none'
  | 'awaiting_activation'
  | 'late_window'
  | 'expired'
  | 'expired_return_confirmed'
  | 'cancelled';

/** The state line a customer or merchant sees. A cancelled contract is
 *  "cancelled" — never "returned", whatever finding it was cancelled
 *  with: the finding is the administrators' record, not a rental
 *  outcome. */
export function partyPendingState(
  input: PendingPhaseInput & { returnConfirmed: boolean },
  now: Date = new Date(),
): PartyPendingState {
  if (input.status === 'cancelled') return 'cancelled';
  const phase = derivePendingPhase(input, now);
  if (phase === 'not_pending') return 'none';
  if (input.returnConfirmed) return 'expired_return_confirmed';
  return phase;
}

export type Availability = { allowed: true } | { allowed: false; reasonKey: string };
const yes: Availability = { allowed: true };
const no = (reasonKey: string): Availability => ({ allowed: false, reasonKey });

/** Merchant: "the item is back with me" on a never-activated contract.
 *  Offered to the merchant owner only, after the deadline, once. */
export function merchantReturnConfirmationAvailability(
  input: PendingPhaseInput & { role: 'customer' | 'merchant' | 'admin'; returnConfirmed: boolean },
  now: Date = new Date(),
): Availability {
  if (input.role !== 'merchant') return no('pendingWorkflows.unavailable.merchantOnly');
  if (input.status !== 'pending') return no('pendingWorkflows.unavailable.notPending');
  if (input.returnConfirmed) return no('pendingWorkflows.unavailable.returnAlreadyConfirmed');
  if (derivePendingPhase(input, now) !== 'expired') {
    return no('pendingWorkflows.unavailable.deadlineNotPassed');
  }
  return yes;
}

/** Customer: the ordinary activation is still open to them — inside the
 *  base deadline or inside a late-activation window — and the receipt
 *  photos are confirmed, so only the activation itself is missing. */
export function customerCanResumeActivation(
  input: PendingPhaseInput & {
    role: 'customer' | 'merchant' | 'admin';
    receiptPhotosConfirmed: boolean;
    returnConfirmed: boolean;
  },
  now: Date = new Date(),
): boolean {
  if (input.role !== 'customer' || input.returnConfirmed || !input.receiptPhotosConfirmed) return false;
  const phase = derivePendingPhase(input, now);
  return phase === 'awaiting_activation' || phase === 'late_window';
}

// ---------------------------------------------------------------------
// What an administrator is offered
// ---------------------------------------------------------------------
export type DecisionLike = {
  id: string;
  status: DecisionStatus;
  finding: CancellationFinding;
  opened_by: string;
};

export type AdminWorkflowInput = PendingPhaseInput & {
  /** The signed-in administrator. */
  adminId: string | null;
  customerUserId: string | null;
  /** merchants.owner_user_id of the contract's merchant, when readable. */
  merchantOwnerId: string | null;
  rentalEnd: Date | null;
  /** created_at of every receipt photo row. */
  receiptPhotoTimes: string[];
  receiptPhotosConfirmedAt: string | null;
  handoverAt: string | null;
  lateActivationGranted: boolean;
  returnConfirmed: boolean;
  /** Who confirmed the return (pending_return_confirmations.confirmed_by). */
  returnConfirmedBy: string | null;
  /** A non-handover closure request by a party is on record. */
  nonHandoverRequested: boolean;
  /** A closure objection is on record (contract event closure_objected). */
  nonHandoverObjected: boolean;
  /** The contract's open decision, if any. */
  openDecision: DecisionLike | null;
};

/** The administrator is the customer, the merchant owner, or the person
 *  who confirmed the return: the database refuses every step (P0183). */
export function adminIsParty(input: AdminWorkflowInput): boolean {
  if (!input.adminId) return false;
  return (
    input.adminId === input.customerUserId ||
    input.adminId === input.merchantOwnerId ||
    input.adminId === input.returnConfirmedBy
  );
}

function adminBase(input: AdminWorkflowInput): Availability | null {
  if (!input.adminId) return no('pendingWorkflows.unavailable.adminOnly');
  if (adminIsParty(input)) return no('pendingWorkflows.unavailable.adminIsParty');
  return null;
}

/** One bounded late-activation window per contract. */
export function lateActivationAvailability(
  input: AdminWorkflowInput,
  now: Date = new Date(),
): Availability {
  const base = adminBase(input);
  if (base) return base;
  if (input.status !== 'pending') return no('pendingWorkflows.unavailable.notPending');
  if (input.lateActivationGranted) return no('pendingWorkflows.unavailable.lateAlreadyGranted');
  if (input.returnConfirmed) return no('pendingWorkflows.unavailable.returnConfirmedNoActivation');
  if (input.openDecision) return no('pendingWorkflows.unavailable.decisionOpenNoActivation');
  if (input.baseDeadline == null || input.rentalEnd == null) {
    return no('pendingWorkflows.unavailable.deadlineUnknown');
  }
  if (now.getTime() < input.baseDeadline.getTime()) {
    return no('pendingWorkflows.unavailable.deadlineNotPassed');
  }
  if (now.getTime() >= input.rentalEnd.getTime()) {
    return no('pendingWorkflows.unavailable.rentalPeriodEnded');
  }
  const cutoff = input.baseDeadline.getTime();
  const photoInTime = input.receiptPhotoTimes.some((at) => {
    const ms = instant(at);
    return ms != null && ms < cutoff;
  });
  const confirmedAt = instant(input.receiptPhotosConfirmedAt);
  if (!photoInTime || confirmedAt == null || confirmedAt >= cutoff) {
    return no('pendingWorkflows.unavailable.evidenceNotInTime');
  }
  return yes;
}

/** Opening a cancellation decision with a finding. */
export function openDecisionAvailability(
  input: AdminWorkflowInput,
  finding: CancellationFinding,
  now: Date = new Date(),
): Availability {
  const base = adminBase(input);
  if (base) return base;
  if (input.status !== 'pending') return no('pendingWorkflows.unavailable.notPending');
  if (input.openDecision) return no('pendingWorkflows.unavailable.decisionAlreadyOpen');
  if (derivePendingPhase(input, now) !== 'expired') {
    return no('pendingWorkflows.unavailable.deadlineNotPassed');
  }
  if (finding === 'handed_over_and_returned') {
    return input.returnConfirmed
      ? yes
      : no('pendingWorkflows.unavailable.needsReturnConfirmation');
  }
  // not_handed_over: nothing may say the item changed hands …
  if (
    input.receiptPhotoTimes.length > 0 ||
    input.receiptPhotosConfirmedAt != null ||
    input.handoverAt != null ||
    input.returnConfirmed
  ) {
    return no('pendingWorkflows.unavailable.handoverEvidenceExists');
  }
  if (input.nonHandoverObjected) return no('pendingWorkflows.unavailable.nonHandoverObjected');
  // … and a party must itself have put the non-handover on record.
  if (!input.nonHandoverRequested) return no('pendingWorkflows.unavailable.needsNonHandoverRequest');
  return yes;
}

/** Withdrawing an open decision: any impartial administrator. */
export function withdrawDecisionAvailability(input: AdminWorkflowInput): Availability {
  const base = adminBase(input);
  if (base) return base;
  if (!input.openDecision) return no('pendingWorkflows.unavailable.noOpenDecision');
  return yes;
}

/** Rejecting an open decision: an administrator other than the opener. */
export function rejectDecisionAvailability(input: AdminWorkflowInput): Availability {
  const base = adminBase(input);
  if (base) return base;
  if (!input.openDecision) return no('pendingWorkflows.unavailable.noOpenDecision');
  if (input.openDecision.opened_by === input.adminId) {
    return no('pendingWorkflows.unavailable.openerCannotReject');
  }
  return yes;
}

/** Approving an open decision — the contract is cancelled.
 *    not_handed_over            a SECOND administrator, never the opener
 *    handed_over_and_returned   one impartial administrator; the opener
 *                               may approve (the finding rests on the
 *                               merchant's confirmed return) */
export function approveDecisionAvailability(
  input: AdminWorkflowInput,
  now: Date = new Date(),
): Availability {
  const base = adminBase(input);
  if (base) return base;
  if (!input.openDecision) return no('pendingWorkflows.unavailable.noOpenDecision');
  if (input.status !== 'pending') return no('pendingWorkflows.unavailable.notPending');
  if (derivePendingPhase(input, now) !== 'expired') {
    return no('pendingWorkflows.unavailable.deadlineNotPassed');
  }
  if (
    input.openDecision.finding === 'not_handed_over' &&
    input.openDecision.opened_by === input.adminId
  ) {
    return no('pendingWorkflows.unavailable.secondAdministratorRequired');
  }
  if (input.openDecision.finding === 'handed_over_and_returned' && !input.returnConfirmed) {
    return no('pendingWorkflows.unavailable.needsReturnConfirmation');
  }
  return yes;
}

/** The rows an administrator's screen has read, in the shape the
 *  availability functions take. Structural on purpose: this module does
 *  not depend on the query layer. */
export type AdminBundleLike = {
  contract: {
    status: string;
    customer_user_id: string;
    created_at: string;
    start_date: string;
    end_date: string;
    receipt_photos_confirmed_at: string | null;
    handover_at: string | null;
  };
  startsAt: string | null;
  merchant: { owner_user_id: string } | null;
  receiptPhotos: { created_at: string }[];
  closureRequests: { kind: string }[];
  events: { event: string }[];
  lateActivation: { valid_until: string } | null;
  returnConfirmation: { confirmed_by: string } | null;
  decisions: DecisionLike[];
};

export function adminWorkflowInput(bundle: AdminBundleLike, adminId: string | null): AdminWorkflowInput {
  const window: ContractWindowInput = {
    startsAt: bundle.startsAt,
    acceptedAt: bundle.contract.created_at,
    startDate: bundle.contract.start_date,
    endDate: bundle.contract.end_date,
  };
  return {
    adminId,
    status: bundle.contract.status,
    baseDeadline: activationDeadline(window),
    rentalEnd: rentalEndAt(window),
    lateActivationUntil: bundle.lateActivation?.valid_until ?? null,
    lateActivationGranted: bundle.lateActivation != null,
    customerUserId: bundle.contract.customer_user_id,
    merchantOwnerId: bundle.merchant?.owner_user_id ?? null,
    receiptPhotoTimes: bundle.receiptPhotos.map((p) => p.created_at),
    receiptPhotosConfirmedAt: bundle.contract.receipt_photos_confirmed_at,
    handoverAt: bundle.contract.handover_at,
    returnConfirmed: bundle.returnConfirmation != null,
    returnConfirmedBy: bundle.returnConfirmation?.confirmed_by ?? null,
    // the same reading as pending_contract_state: any recorded
    // non-handover request, whatever became of it; any recorded objection
    nonHandoverRequested: bundle.closureRequests.some((r) => r.kind === 'non_handover'),
    nonHandoverObjected: bundle.events.some((e) => e.event === 'closure_objected'),
    openDecision: bundle.decisions.find((d) => d.status === 'open') ?? null,
  };
}

/** Where a contract sits in the administrators' list. */
export type AdminQueueBucket =
  | 'decision_open'
  | 'expired'
  | 'late_window'
  | 'awaiting_activation'
  | 'closed';

export const ADMIN_QUEUE_BUCKETS: readonly AdminQueueBucket[] = [
  'decision_open',
  'expired',
  'late_window',
  'awaiting_activation',
  'closed',
];

export function adminQueueBucket(
  input: PendingPhaseInput & { hasOpenDecision: boolean },
  now: Date = new Date(),
): AdminQueueBucket {
  // An open decision always waits for an administrator — also on a
  // contract that left "pending" meanwhile (the two parties closed it
  // themselves): it can no longer be approved and stays open until it
  // is withdrawn or rejected, so it must not drop out of sight.
  if (input.hasOpenDecision) return 'decision_open';
  const phase = derivePendingPhase(input, now);
  return phase === 'not_pending' ? 'closed' : phase;
}

/** Buckets in which something waits for an administrator. */
export function adminQueueNeedsAttention(bucket: AdminQueueBucket): boolean {
  return bucket === 'decision_open' || bucket === 'expired';
}

export function adminQueueBucketTone(bucket: AdminQueueBucket): Tone {
  switch (bucket) {
    case 'decision_open':
      return 'warn';
    case 'expired':
      return 'danger';
    case 'late_window':
      return 'gold';
    case 'awaiting_activation':
      return 'brand';
    default:
      return 'neutral';
  }
}

/** How many administrators a finding needs, for the explanatory line. */
export function administratorsRequired(finding: CancellationFinding): 1 | 2 {
  return finding === 'not_handed_over' ? 2 : 1;
}

// ---------------------------------------------------------------------
// Decision presentation
// ---------------------------------------------------------------------
export type Tone = 'neutral' | 'brand' | 'success' | 'warn' | 'danger' | 'gold';

/** "completed" is shown as approved. */
export function decisionStatusLabelKey(status: DecisionStatus): string {
  return `pendingWorkflows.decision.status.${status === 'completed' ? 'approved' : status}`;
}

export function decisionStatusTone(status: DecisionStatus): Tone {
  switch (status) {
    case 'open':
      return 'warn';
    case 'completed':
      return 'success';
    case 'rejected':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function partyStateTone(state: PartyPendingState): Tone {
  switch (state) {
    case 'late_window':
      return 'gold';
    case 'expired':
    case 'expired_return_confirmed':
      return 'warn';
    case 'awaiting_activation':
      return 'brand';
    default:
      return 'neutral';
  }
}

// ---------------------------------------------------------------------
// Input validation (the database repeats every check)
// ---------------------------------------------------------------------
/** A written reason / statement / basis: at least ten characters. */
export function writtenTextError(text: string): string | null {
  return text.trim().length >= MIN_WRITTEN_LENGTH ? null : 'pendingWorkflows.validation.tooShort';
}

/** The time the item came back: required, not in the future, not before
 *  the contract was accepted. */
export function returnedAtError(
  returnedAt: string | null | undefined,
  acceptedAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const at = instant(returnedAt);
  if (at == null) return 'pendingWorkflows.validation.returnedAtRequired';
  if (at > now.getTime()) return 'pendingWorkflows.validation.returnedAtFuture';
  const accepted = instant(acceptedAt);
  if (accepted != null && at < accepted) return 'pendingWorkflows.validation.returnedAtBeforeAcceptance';
  return null;
}

export type EvidenceFileLike = { name: string; size: number; type: string };

/** One to four files, each of an accepted type and size. */
export function returnEvidenceFilesError(files: EvidenceFileLike[]): string | null {
  if (files.length < RETURN_EVIDENCE_MIN_FILES) return 'pendingWorkflows.validation.evidenceRequired';
  if (files.length > RETURN_EVIDENCE_MAX_FILES) return 'pendingWorkflows.validation.evidenceTooMany';
  for (const f of files) {
    if (!isReturnEvidenceMimeType(f.type)) {
      return 'pendingWorkflows.validation.evidenceType';
    }
    if (f.size <= 0 || f.size > RETURN_EVIDENCE_MAX_BYTES) {
      return 'pendingWorkflows.validation.evidenceSize';
    }
  }
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVIDENCE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

const EXTENSION_BY_TYPE: Record<ReturnEvidenceMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** A storage-safe file name for one evidence file. The original name is
 *  not used: it may carry Arabic letters, spaces or personal data. The
 *  token makes every attempt's name different, because a stored evidence
 *  file can be neither replaced nor removed. A file of a type the bucket
 *  does not accept gets no name at all: it throws. */
export function returnEvidenceFileName(
  file: EvidenceFileLike,
  index: number,
  token: string,
): string {
  if (!isReturnEvidenceMimeType(file.type)) throw new Error('return evidence: file type not accepted');
  const ext = EXTENSION_BY_TYPE[file.type];
  const safeToken = token.replace(/[^A-Za-z0-9]/g, '').slice(0, 40) || '0';
  return `return-${safeToken}-${index + 1}.${ext}`;
}

/** returns/<contract id>/<file name> — the only shape the storage policy
 *  and the confirming function accept. Throws on anything else, so a
 *  wrong path is never sent. */
export function returnEvidencePath(contractId: string, fileName: string): string {
  if (!UUID_RE.test(contractId)) throw new Error('return evidence: invalid contract id');
  if (!EVIDENCE_NAME_RE.test(fileName)) throw new Error('return evidence: invalid file name');
  return `returns/${contractId}/${fileName}`;
}

export function isReturnEvidencePath(contractId: string, path: string): boolean {
  const prefix = `returns/${contractId}/`;
  return UUID_RE.test(contractId) && path.startsWith(prefix) && EVIDENCE_NAME_RE.test(path.slice(prefix.length));
}

// ---------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------
export type PendingWorkflowOp =
  | 'grantLateActivation'
  | 'confirmReturn'
  | 'uploadReturnEvidence'
  | 'openDecision'
  | 'withdrawDecision'
  | 'rejectDecision'
  | 'approveDecision';

const E = 'pendingWorkflows.errors';

/** Codes that read the same whichever function raised them. */
const COMMON_ERROR_KEYS: Record<string, string> = {
  P0090: 'errors.unauthorized',
  P0040: `${E}.adminOnly`,
  P0045: `${E}.writtenTextRequired`,
  P0174: `${E}.deadlineNotPassed`,
  P0183: `${E}.adminIsParty`,
  P0188: `${E}.permanentRecord`,
  P0175: `${E}.notWritable`,
};

/** Codes whose meaning depends on the function: P0020, P0023, P0030,
 *  P0041 and others carry different meanings elsewhere in the app, so
 *  they are mapped here, per operation, and not in translateError. */
const OP_ERROR_KEYS: Record<PendingWorkflowOp, Record<string, string>> = {
  grantLateActivation: {
    P0020: `${E}.contractNotFound`,
    P0023: `${E}.contractNotPending`,
    P0102: `${E}.customerStatusUnverifiable`,
    P0164: `${E}.customerSuspended`,
    P0173: `${E}.rentalPeriodEnded`,
    P0165: `${E}.lateAlreadyGranted`,
    P0185: `${E}.returnOrDecisionBlocksActivation`,
    P0166: `${E}.evidenceNotInTime`,
    P0162: `${E}.exceedsEligibility`,
  },
  confirmReturn: {
    P0030: `${E}.notMerchantOfContract`,
    P0041: `${E}.returnedAtInvalid`,
    P0023: `${E}.contractNotPending`,
    P0187: `${E}.returnEvidenceUnacceptable`,
  },
  uploadReturnEvidence: {},
  openDecision: {
    P0020: `${E}.contractNotFound`,
    P0041: `${E}.unknownFinding`,
    P0176: `${E}.contractNoLongerPending`,
    P0184: `${E}.decisionAlreadyOpen`,
    P0178: `${E}.handoverContradictsFinding`,
    P0179: `${E}.findingBasisMissing`,
    P0186: `${E}.returnEvidenceChanged`,
  },
  withdrawDecision: {
    P0020: `${E}.decisionNotFound`,
    P0184: `${E}.decisionNotOpen`,
  },
  rejectDecision: {
    P0020: `${E}.decisionNotFound`,
    P0184: `${E}.decisionNotOpen`,
    // the same code as "is a party": the opener reviews nothing of their own
    P0183: `${E}.openerOrParty`,
  },
  approveDecision: {
    P0020: `${E}.decisionNotFound`,
    P0184: `${E}.decisionNotOpen`,
    P0176: `${E}.contractNoLongerPending`,
    P0183: `${E}.secondAdministratorOrParty`,
    P0186: `${E}.returnEvidenceChanged`,
    P0178: `${E}.handoverContradictsFinding`,
    P0179: `${E}.findingBasisMissing`,
    P0189: `${E}.cancellationOnlyByDecision`,
  },
};

/** After these refusals the screen is out of date — somebody else acted,
 *  or the contract moved on — and it reloads before anything else. */
const STALE_CODES: Record<PendingWorkflowOp, readonly string[]> = {
  grantLateActivation: ['P0020', 'P0023', 'P0165', 'P0185'],
  confirmReturn: ['P0023'],
  uploadReturnEvidence: [],
  openDecision: ['P0020', 'P0176', 'P0184', 'P0186'],
  withdrawDecision: ['P0020', 'P0184'],
  rejectDecision: ['P0020', 'P0184'],
  approveDecision: ['P0020', 'P0176', 'P0184', 'P0186'],
};

/** The database's error code. A request that never arrived carries an
 *  EMPTY code (the client library fills the field in), which is no code. */
function codeOf(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? code : undefined;
}

function statusOf(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { status?: unknown; statusCode?: unknown };
  const raw = e.statusCode ?? e.status;
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/** The i18n key of a refusal, or null when the error is not one of the
 *  workflow's own (network, timeout, anything unknown). */
export function pendingWorkflowErrorKey(op: PendingWorkflowOp, err: unknown): string | null {
  if (op === 'uploadReturnEvidence') {
    // Storage answers a refused policy with 403 (or 400 on older
    // versions), an existing object with 409, a type outside the
    // bucket's list with 415 and a file over its limit with 413.
    const status = statusOf(err);
    if (status === 409) return `${E}.evidenceAlreadyStored`;
    if (status === 415) return `${E}.evidenceTypeRefused`;
    if (status === 403 || status === 401 || status === 400) return `${E}.evidenceUploadRefused`;
    if (status === 413) return `${E}.evidenceTooLarge`;
    return null;
  }
  const code = codeOf(err);
  if (!code) return null;
  return OP_ERROR_KEYS[op][code] ?? COMMON_ERROR_KEYS[code] ?? null;
}

/** User-facing message for a failed step. An unknown error falls back to
 *  the app's general translation — never to silence, and never to the
 *  database's raw text. */
export function pendingWorkflowErrorMessage(
  op: PendingWorkflowOp,
  err: unknown,
  t: TranslateFn,
): string {
  const key = pendingWorkflowErrorKey(op, err);
  return key ? t(key) : translateError(err, t);
}

export function isStalePendingWorkflowError(op: PendingWorkflowOp, err: unknown): boolean {
  const code = codeOf(err);
  return code != null && STALE_CODES[op].includes(code);
}

/** A failure the same request may be sent again for without any change:
 *  no code from the database and no refusal from storage — the request
 *  did not arrive, or its answer did not come back. Every one of the six
 *  functions is safe to repeat: the two that write once return the
 *  existing result, the others refuse a second step (P0184 / P0165). */
export function isRetryablePendingWorkflowError(op: PendingWorkflowOp, err: unknown): boolean {
  return pendingWorkflowErrorKey(op, err) == null && codeOf(err) == null;
}

// ---------------------------------------------------------------------
// The merchant's active-rental actions
// ---------------------------------------------------------------------
/** "Close rental · item received" and "Report damage or non-return"
 *  belong to a rental that is running. They are offered on the stored
 *  status of the contract — rental_contracts.status = 'active' — and
 *  not on what the page derives for display ("due soon", "overdue"),
 *  which a contract that was accepted but never activated also gets.
 *  A pending contract has its own ways forward (activation, the mutual
 *  non-handover closure, the return confirmation); an ended or cancelled
 *  one has none.
 *
 *  `contractStatus` is null only where no contract row exists at all
 *  (the seeded demo mode): there the page's own closure state decides,
 *  as before. */
export function merchantActiveRentalActionsOffered(input: {
  contractStatus: string | null | undefined;
  /** The page's adapted state: 'active' | 'closed' | 'damaged'. */
  closureState: string;
}): boolean {
  if (input.closureState !== 'active') return false;
  return input.contractStatus == null || input.contractStatus === 'active';
}

/** The same rule for the two PAGES behind those actions, which can be
 *  opened directly by address. Null: the stored status is 'active' and
 *  the page may show its form. Otherwise the reason the page is not
 *  available — an unknown status is never treated as a running rental. */
export type ActiveRentalRouteBlock = 'pending' | 'cancelled' | 'ended' | 'unknown';

export function activeRentalRouteBlock(
  contractStatus: string | null | undefined,
): ActiveRentalRouteBlock | null {
  if (contractStatus === 'active') return null;
  if (contractStatus === 'pending' || contractStatus === 'cancelled' || contractStatus === 'ended') {
    return contractStatus;
  }
  return 'unknown';
}

// ---------------------------------------------------------------------
// The notification of a cancellation
// ---------------------------------------------------------------------
/** The approval of a cancellation decision notifies both parties with
 *  the existing type "contract_closed" and the metadata
 *  { status: 'cancelled', reason: <finding>, via: 'admin' }. Its copy
 *  must not be the closed-rental copy: nothing was rented, nothing was
 *  returned. The finding in the metadata is never shown to a party. */
export type ContractClosedNotificationKey =
  | 'contract_closed'
  | 'contract_cancelled'
  | 'contract_auto_closed'
  | 'contract_auto_closed_merchant'
  | 'contract_closed_dispute_settled'
  | 'contract_closed_dispute_settled_merchant'
  | 'contract_closed_dispute_unresolved'
  | 'contract_closed_dispute_unresolved_merchant'
  | 'contract_closed_claim_dropped'
  | 'contract_closed_claim_dropped_merchant';

/** 20260502131900 — the automatic closure after the merchant's 48 hours
 *  of silence arrives as the same type with the metadata
 *  { reason, via: 'auto' }: its own copy, in each party's words (the
 *  customer: the hold is released; the merchant: the period ended
 *  without an answer). No new notification type. */
export function contractClosedNotificationKey(
  metadata: unknown,
  role: 'customer' | 'merchant' = 'customer',
): ContractClosedNotificationKey {
  const m =
    metadata && typeof metadata === 'object'
      ? (metadata as { status?: unknown; via?: unknown; reason?: unknown })
      : {};
  if (m.status === 'cancelled') return 'contract_cancelled';
  if (m.via === 'auto') return role === 'merchant' ? 'contract_auto_closed_merchant' : 'contract_auto_closed';
  // 20260502132100 — the end of the rental's claim closed it: by
  // agreement, or without one ("ended in dispute"). Each party's words.
  if (m.via === 'dispute') {
    // 20260502132200 — or the claim dropped (no follow-up by the merchant).
    const base =
      m.reason === 'dispute_settled'
        ? 'contract_closed_dispute_settled'
        : m.reason === 'claim_dropped'
          ? 'contract_closed_claim_dropped'
          : 'contract_closed_dispute_unresolved';
    return role === 'merchant' ? (`${base}_merchant` as ContractClosedNotificationKey) : base;
  }
  return 'contract_closed';
}

/** The amounts a 'contract_closed' notification of a claim's end carries
 *  for the CUSTOMER ({ released_amount, held_amount }); null when the
 *  metadata has no usable number (the copy then names no amount). */
export function contractClosedDisputeAmounts(
  metadata: unknown,
): { held: number; released: number } | null {
  const m =
    metadata && typeof metadata === 'object'
      ? (metadata as { held_amount?: unknown; released_amount?: unknown })
      : {};
  const held = Number(m.held_amount);
  const released = Number(m.released_amount);
  if (m.held_amount == null || m.released_amount == null) return null;
  if (!Number.isFinite(held) || !Number.isFinite(released) || held < 0 || released < 0) return null;
  return { held, released };
}

// ---------------------------------------------------------------------
// The older closure actions (Package 1) under the new guards
// ---------------------------------------------------------------------
/** Refusals the guard of 20260502131450 adds to the EXISTING closure
 *  actions of the two parties (request / confirm / object). They were
 *  shown as "Action failed"; each now says what the rule is. */
const CLOSURE_GUARD_ERROR_KEYS: Record<string, string> = {
  P0178: 'closure.errors.handoverEvidence',
  P0168: 'closure.errors.mutualOnly',
  P0177: 'closure.errors.activeNeedsMerchant',
  P0189: 'closure.errors.pendingNeedsDecision',
  P0185: 'errors.activationBlocked',
  P0173: 'errors.activationDeadlinePassed',
  // 20260502132000 — an objection to a return declaration is a claim.
  P0035: 'closure.errors.objectionNeedsClaim',
  P0036: 'closure.errors.claimOpen',
  P0037: 'closure.errors.declarationBusy',
};

export function closureGuardErrorKey(err: unknown): string | null {
  const code = codeOf(err);
  return code && CLOSURE_GUARD_ERROR_KEYS[code] ? CLOSURE_GUARD_ERROR_KEYS[code] : null;
}

/** An answer (confirm / object) that arrives after the request was
 *  already resolved — P0031, e.g. the rental was closed automatically
 *  at the end of the response period, or the other step got there
 *  first. On the closure panel only (P0031 means other things in other
 *  functions). What the party reads depends on what the contract is
 *  NOW: closed -> "this rental is already closed"; otherwise "already
 *  handled". Neither text offers a further step. */
export function closureAnswerLateKey(err: unknown, contractStatusNow: string | null | undefined): string | null {
  if (codeOf(err) !== 'P0031') return null;
  return contractStatusNow === 'ended' || contractStatusNow === 'cancelled'
    ? 'closure.errors.alreadyClosed'
    : 'closure.errors.alreadyResolved';
}

/** 20260502132100 — a 'contract_closed' notification written by the end
 *  of a claim names the claim (metadata.case_id): it opens that claim. */
export function claimIdOfClosedNotification(metadata: unknown): string | null {
  const m = metadata && typeof metadata === 'object' ? (metadata as { via?: unknown; case_id?: unknown }) : {};
  if (m.via !== 'dispute' || typeof m.case_id !== 'string') return null;
  return /^[0-9a-f-]{36}$/i.test(m.case_id) ? m.case_id : null;
}
