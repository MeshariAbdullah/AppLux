// =====================================================================
// Local drafts of forms — what a person typed survives leaving the app
// (another app, a locked screen) and a page the system discarded.
//
// Product Owner, 2026-12-10: returning to the app must never lose what
// was typed in a multi-step or long form. Each form keeps a small local
// draft: its step and its typed text, nothing else.
//
// RULES (unit-test enforced, scripts/form-draft.test.mjs):
//   * Only the fields a form lists in its allowlist are written, and only
//     plain values (text, numbers, true/false). Never a password, an OTP
//     code, a token, a secret or a file — an allowlist naming such a
//     field is refused at runtime (FORBIDDEN_FIELD) and in the tests.
//     Files chosen in a file input cannot be kept: the form says so.
//   * Keyed per form and per user (and per contract where the form
//     belongs to one); swept at sign-out (prefix `lend:`, see
//     src/lib/session/storage.ts → clearAppStorage).
//   * Versioned and with a lifetime: a draft of another version, an
//     expired or a malformed one reads as nothing.
//   * Cleared when the form is submitted or cancelled.
//
// Pure and dependency-free so the same code runs under Node tests. The
// React side is src/lib/useFormDraft.ts.
// =====================================================================

export const FORM_DRAFT_PREFIX = 'lend:draft:';

/** A field whose name says it holds a secret or a file is never kept. */
export const FORBIDDEN_FIELD = /pass(word)?|otp|code|token|secret|file|photo|image|document|upload/i;

export type DraftValue = string | number | boolean | null;
export type DraftData = Record<string, DraftValue>;

export type FormDraftSpec = {
  /** The form's name, part of the key (e.g. 'damage-claim'). */
  form: string;
  version: number;
  ttlMs: number;
  /** The only fields ever written. */
  fields: readonly string[];
};

export type StoredDraft = { v: number; savedAt: number; data: DraftData };

export function assertSafeSpec(spec: FormDraftSpec): void {
  const bad = spec.fields.filter((f) => FORBIDDEN_FIELD.test(f));
  if (bad.length) throw new Error(`formDraft: field(s) not allowed in a local draft: ${bad.join(', ')}`);
}

/** `lend:draft:<form>:<userId>[:<scope>...]` — per form, per user, per
 *  contract or offer where the form belongs to one. */
export function formDraftKey(form: string, userId: string, ...scope: (string | null | undefined)[]): string {
  const parts = [form, userId || 'anonymous', ...scope.filter((s): s is string => !!s)];
  return FORM_DRAFT_PREFIX + parts.join(':');
}

/** The allowlisted, plain fields of `values`; null when nothing was
 *  typed (every kept field empty, false or absent) — nothing to keep. */
export function buildDraftData(
  spec: FormDraftSpec,
  values: Record<string, unknown>,
  pristine: Record<string, unknown> = {},
): DraftData | null {
  assertSafeSpec(spec);
  const data: DraftData = {};
  let typed = false;
  for (const f of spec.fields) {
    const v = values[f];
    if (v === null || v === undefined) {
      data[f] = null;
      continue;
    }
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
    data[f] = v;
    const p = pristine[f];
    if (p !== undefined ? v !== p : v !== '' && v !== false) typed = true;
  }
  return typed ? data : null;
}

export function serializeDraft(spec: FormDraftSpec, data: DraftData, now: number): string {
  return JSON.stringify({ v: spec.version, savedAt: now, data } satisfies StoredDraft);
}

/** Reads a stored draft defensively: wrong version, expired, from the
 *  future, malformed, or with a field outside the allowlist → null. */
export function parseDraft(spec: FormDraftSpec, raw: string | null, now: number): DraftData | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const d = parsed as Partial<StoredDraft>;
  if (d.v !== spec.version || typeof d.savedAt !== 'number' || !d.data || typeof d.data !== 'object') return null;
  if (d.savedAt > now + 60_000 || now - d.savedAt > spec.ttlMs) return null;
  const out: DraftData = {};
  for (const [k, v] of Object.entries(d.data as Record<string, unknown>)) {
    if (!spec.fields.includes(k) || FORBIDDEN_FIELD.test(k)) return null;
    if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return null;
    out[k] = v as DraftValue;
  }
  return out;
}

// ---- the forms' specifications (one place, tested together) ----------

const DAY = 24 * 60 * 60 * 1000;

/** The merchant's damage claim on a rental (MerchantDamageNew). Photos
 *  are files: never kept. */
export const DAMAGE_CLAIM_DRAFT: FormDraftSpec = {
  form: 'damage-claim',
  version: 1,
  ttlMs: 7 * DAY,
  fields: ['severity', 'objectionReason', 'claim', 'notes'],
};

/** A request to update a dispute, and the other party's answer to one
 *  (DisputeHoldPanel). The documents are files: never kept. */
export const HOLD_REQUEST_DRAFT: FormDraftSpec = {
  form: 'hold-request',
  version: 1,
  ttlMs: 7 * DAY,
  fields: ['description'],
};
export const HOLD_ANSWER_DRAFT: FormDraftSpec = {
  form: 'hold-answer',
  version: 1,
  ttlMs: 3 * DAY,
  fields: ['statement'],
};

/** The customer's objection to a claim (DisputeDetails): the reason
 *  typed and whether the form was open. The photos are files: never kept. */
export const DISPUTE_OBJECTION_DRAFT: FormDraftSpec = {
  form: 'dispute-objection',
  version: 1,
  ttlMs: 3 * DAY,
  fields: ['reason', 'formOpen'],
};

/** A settlement proposal in a claim, by either party (DisputeDetails). */
export const DISPUTE_PROPOSAL_DRAFT: FormDraftSpec = {
  form: 'dispute-proposal',
  version: 1,
  ttlMs: 3 * DAY,
  fields: ['amount', 'note'],
};

/** The customer's registration (Register). Never the password or the
 *  verification code. */
export const CUSTOMER_REGISTRATION_DRAFT: FormDraftSpec = {
  form: 'register',
  version: 1,
  ttlMs: 1 * DAY,
  fields: ['fullName', 'email', 'mobile'],
};

/** The merchant's application (MerchantRegister). Never the password,
 *  the verification code or the uploaded documents. */
export const MERCHANT_REGISTRATION_DRAFT: FormDraftSpec = {
  form: 'merchant-register',
  version: 1,
  ttlMs: 3 * DAY,
  // `categories` and `branches` are kept as JSON text of plain values.
  fields: [
    'step', 'email', 'companyName', 'unifiedNumber', 'categories', 'authorizedName',
    'authorizedId', 'contactMobile', 'contactEmail', 'branches', 'consent',
  ],
};

export const ALL_FORM_DRAFTS: readonly FormDraftSpec[] = [
  DAMAGE_CLAIM_DRAFT,
  HOLD_REQUEST_DRAFT,
  HOLD_ANSWER_DRAFT,
  DISPUTE_OBJECTION_DRAFT,
  DISPUTE_PROPOSAL_DRAFT,
  CUSTOMER_REGISTRATION_DRAFT,
  MERCHANT_REGISTRATION_DRAFT,
];
