import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import {
  Button,
  FormField,
  GregorianDateTimeField,
  Input,
  NumericField,
  Select,
} from '@/components/ui';
import {
  AlertIcon,
  ArrowIcon,
  BadgeCheckIcon,
  CheckIcon,
  ClockIcon,
  DocIcon,
  InfoIcon,
  ShieldIcon,
  SparkleIcon,
  UserIcon,
} from '@/components/icons';
import { logEvent } from '@/lib/observability/log';
import { useI18n, useT } from '@/lib/i18n';
import { useIdentityVerificationConfig } from '@/lib/useIdentityVerificationConfig';
import { formatValidUntil } from '@/lib/offerExpiry';
import { formatGregorian } from '@/lib/format/date';
import {
  createInvoiceWithItems,
  fetchRenterEligibility,
  fetchMyMerchant,
  useSupabaseAuth,
  type MerchantRow,
  type ProfileRow,
  type RentalCategoryDB,
  type RentalEligibilityRow,
  type RentalInvoiceRow,
} from '@/lib/supabase';
import {
  checkRenterVerification,
  isSmsOtpDelivery,
  lookupRenterByMobile,
  sendOtp,
  verifyOtp,
  OtpError,
} from '@/lib/otp';
import {
  buildMerchantSessionDraft,
  merchantSessionDraftKey,
  parseMerchantSessionDraft,
} from '@/lib/merchantSessionDraft';
import { useFlushOnHide } from '@/lib/useFormDraft';
import {
  classifyNationalId,
  normalizeDigits,
} from '@/lib/validation/customer';
import {
  computeLateFeePerDay,
  computeLightDamageCharge,
  computeRentalTotal,
  type DamageChargeType,
  type LateFeeType,
  type PricingConfig,
  type PricingType,
} from '@/lib/pricing';
import {
  classifyMobile,
  maskMobile,
  type MobileIssue,
} from '@/lib/mobile';
import { CACHE_TTL, cacheKeys } from '@/lib/cache/keys';
import { cacheInvalidatePrefix } from '@/lib/cache/memoryCache';
import { useCachedQuery } from '@/lib/cache/useCachedQuery';
import { buildContractFromTemplate } from '@/lib/contractTemplate';
import { translateError } from '@/lib/errors';
import { useSensitiveFlow } from '@/lib/session/flowGuard';
import { cn } from '@/lib/cn';

// =====================================================================
// Dev-only demo fallback. Two independent gates make sure demo code can
// never run against a live backend:
//
//   1. import.meta.env.DEV is `false` in `vite build` output, so every
//      branch under DEV_DEMO_FALLBACK is tree-shaken from production.
//   2. Inside handlers we ALSO require !supabaseAuth.configured — when
//      a Supabase URL/anon key are set, the demo branch is unreachable
//      regardless of build mode. This protects `npm run dev` against a
//      live project from accidentally producing demo data.
// =====================================================================
const DEV_DEMO_FALLBACK = import.meta.env.DEV;

/**
 * Maps a mobile classification issue to the merchant-flow message. We
 * never show a vague "invalid" string — every issue has a specific
 * reason the renter can act on.
 */
function verifyMobileIssueMessage(
  issue: MobileIssue,
  t: (k: string, v?: Record<string, string | number>) => string,
): string {
  switch (issue) {
    case 'empty':
      return t('merchant.session.verify.errors.mobileFormat');
    case 'incomplete':
      return t('merchant.session.verify.errors.mobileIncomplete');
    case 'unsupported_country':
      return t('merchant.session.verify.errors.mobileUnsupportedCountry');
    case 'invalid_format':
    default:
      return t('merchant.session.verify.errors.mobileFormat');
  }
}

// =====================================================================
// Typed session state — keeps the in-store rental session legible in
// one place. The verify step runs on the OTP service (src/lib/otp):
// when the real SMS provider arrives, only that module's provider
// changes; the SessionState shape and this screen stay.
// =====================================================================

type SessionStep =
  | 'start'
  | 'verify'
  | 'operation'
  | 'eligibility'
  | 'contract'
  | 'issued';

/**
 * Granular verification status for the customer-presence OTP flow:
 * lookup by mobile (existence only), then a one-time code is issued
 * for the customer and the merchant enters the code the customer
 * provides. Success confirms control of the registered Lend mobile —
 * it is NOT a National ID / government identity verification.
 */
type VerificationStatus =
  | 'unverified'   // mobile field empty / has not been searched yet
  | 'looking_up'   // querying profiles by mobile
  | 'not_found'    // no profile matches; renter must complete account first
  | 'found'        // existence confirmed — merchant can send the OTP
  | 'otp_sent'     // code issued — waiting for the customer's code
  | 'verified';    // presence confirmed for this session

/** Three macro states the merchant + renter actually need to see. */
type MacroVerification =
  | 'idle'           // nothing meaningful yet
  | 'verified'       // renter exists AND identity confirmed for this session
  | 'pending'        // renter exists, verification in progress (looking up / OTP)
  | 'not_found';     // renter does NOT exist — must complete account first

type VerifyState = {
  mobile: string;
  /** The one-time verification code the customer provides. */
  challenge: string;
  status: VerificationStatus;
  renter: ProfileRow | null;
  /** Customer profile id captured from `lookup_renter_by_mobile`. Kept
   *  separately from `renter`, which stays null until the OTP
   *  succeeds — nothing identifying is shown pre-verification. */
  renterId: string | null;
  /** Submit flag for the send/verify OTP calls. */
  otpBusy: boolean;
  error: string | null;
};

type OperationDraft = {
  itemName: string;
  category: RentalCategoryDB;
  /** Customer National ID for THIS contract — entered by the merchant
   *  in the contract-preparation step, recorded on the offer
   *  (rental_invoices.lessee_national_id) and reviewed by the customer
   *  before acceptance. Contract data, never written to the customer's
   *  account/profile. */
  lesseeNationalId: string;
  /** Rental start — local-timezone "YYYY-MM-DDTHH:MM" (no timezone
   *  suffix; same contract as datetime-local, now edited through the
   *  in-app Gregorian picker). Converted to ISO UTC when the invoice
   *  is created. Default seeded at wizard entry to "now". Required
   *  per Phase 8f validation. */
  startsAt: string;
  /** Pricing model — 'daily' (rate × days, legacy default) or 'total'
   *  (one merchant-entered amount; days stay duration-only). */
  pricingType: PricingType;
  rentalDays: string;     // strings for input ergonomics; coerced on use
  dailyRate: string;
  /** Merchant-entered total rental amount — used only in 'total' mode.
   *  Kept separately from dailyRate so switching modes never leaks a
   *  stale calculation into the other model. */
  totalRentalAmount: string;
  originalItemValue: string;
  // Contract overrides — merchant-controlled in the 'contract' step.
  // Stored as strings so the inputs remain ergonomic; coerced on use.
  damageChargeType: DamageChargeType;   // 'percentage' | 'fixed'
  lightDamagePercent: string;  // 0..100, default '30' (percentage mode)
  damageFixedAmount: string;   // SAR (fixed mode)
  // Only the two supported modes for NEW offers: 'percentage' of the
  // rental price per late day, or a 'fixed' SAR amount per late day.
  // ('multiplier' is legacy render-only — never issued anymore.)
  lateFeeType: LateFeeType;
  lateFeePercent: string;      // % of the rental price — NO default
  lateFeeFixedAmount: string;  // SAR per late day (fixed mode)
};

type EligibilityState = {
  row: RentalEligibilityRow | null;
  loading: boolean;
  error: string | null;
};

type IssueState = {
  invoice: RentalInvoiceRow | null;
  submitting: boolean;
  error: string | null;
};

type SessionState = {
  step: SessionStep;
  verify: VerifyState;
  operation: OperationDraft;
  eligibility: EligibilityState;
  issue: IssueState;
};

type EligibilityVerdict =
  | { status: 'approved'; limit: number; used: number; remaining: number; required: number }
  | { status: 'insufficient'; limit: number; used: number; remaining: number; required: number; shortBy: number }
  | { status: 'missing' };

const INITIAL_SESSION: SessionState = {
  step: 'start',
  verify: {
    mobile: '',
    challenge: '',
    status: 'unverified',
    renter: null,
    renterId: null,
    otpBusy: false,
    error: null,
  },
  operation: {
    itemName: '',
    category: 'dress',
    lesseeNationalId: '',
    // startsAt is set at wizard entry via useEffect below so the
    // default reflects the merchant's local timezone at the exact
    // moment they open the flow — INITIAL_SESSION is captured at
    // module load and would otherwise be stale.
    startsAt: '',
    pricingType: 'daily',
    rentalDays: '1',
    dailyRate: '',
    totalRentalAmount: '',
    originalItemValue: '',
    damageChargeType: 'percentage',
    lightDamagePercent: '30',
    damageFixedAmount: '',
    // The merchant must EXPLICITLY choose the late-fee value — no
    // pre-filled multiplier/percentage (the old ×1.5 default is what
    // silently produced unexplainable fees like 450).
    lateFeeType: 'percentage',
    lateFeePercent: '',
    lateFeeFixedAmount: '',
  },
  eligibility: { row: null, loading: false, error: null },
  issue: { invoice: null, submitting: false, error: null },
};

const CATEGORIES: RentalCategoryDB[] = ['dress', 'bag', 'watch', 'bisht'];

// Canonical localized label key per category enum. A naive `${c}s`
// pluralization is WRONG for English-irregular stems (dress→dresses,
// watch→watches), so it produced the missing keys `stores.filters.dresss`
// / `stores.filters.watchs` and rendered the raw key. Map to the real
// keys that already exist in ar.json/en.json; the stored value stays the
// enum (`dress`…), only the visible label is localized.
const CATEGORY_LABEL_KEYS: Record<RentalCategoryDB, string> = {
  dress: 'stores.filters.dresses',
  bag: 'stores.filters.bags',
  watch: 'stores.filters.watches',
  bisht: 'stores.filters.bishts',
};
const STEPS: SessionStep[] = [
  'start',
  'verify',
  'operation',
  'eligibility',
  'contract',
  'issued',
];

// ---------------------------------------------------------------------

function macroVerificationState(s: VerificationStatus): MacroVerification {
  if (s === 'verified') return 'verified';
  if (s === 'not_found') return 'not_found';
  if (s === 'found' || s === 'otp_sent' || s === 'looking_up') return 'pending';
  return 'idle';
}

/** The wizard draft → the centralized PricingConfig (src/lib/pricing).
 *  Every preview amount in this wizard flows through the same helpers
 *  the contract template uses, so what the merchant sees here is what
 *  the customer approves. */
function draftPricingConfig(draft: OperationDraft): PricingConfig {
  return {
    pricingType: draft.pricingType,
    dailyRate: Number(draft.dailyRate) || 0,
    rentalDays: Math.max(Number(draft.rentalDays) || 1, 1),
    totalAmount: Number(draft.totalRentalAmount) || 0,
    itemValue: Number(draft.originalItemValue) || 0,
    damageChargeType: draft.damageChargeType,
    lightDamageFraction: clampLightFraction(draft.lightDamagePercent),
    damageFixedAmount: Number(draft.damageFixedAmount) || 0,
    lateFeeType: draft.lateFeeType,
    // Legacy multiplier mode is not issuable from this wizard.
    lateReturnMultiplier: 0,
    lateFeePercent: latePercentValue(draft.lateFeePercent),
    lateFeeFixedAmount: Number(draft.lateFeeFixedAmount) || 0,
  };
}

/** Rental fee — what the customer pays for the rental period. Separate
 *  from the original item value, which represents the underlying value
 *  of the rented piece. daily → rate × days; total → the entered
 *  amount, with days as duration only. */
function computeRentalAmount(draft: OperationDraft): number {
  return computeRentalTotal(draftPricingConfig(draft));
}

/** Draft-level validity of the AMOUNT inputs for the active pricing
 *  model — the inactive model's field is deliberately ignored so a
 *  stale value can never block or corrupt the flow. */
function pricingAmountValid(draft: OperationDraft): boolean {
  return draft.pricingType === 'total'
    ? Number(draft.totalRentalAmount) > 0
    : Number(draft.dailyRate) > 0;
}

function readOriginalItemValue(draft: OperationDraft): number {
  return Number(draft.originalItemValue) || 0;
}

/** Local-timezone "YYYY-MM-DDTHH:MM" for a given instant (ms). */
function dateTimeInputFrom(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/** Local-timezone "YYYY-MM-DDTHH:MM" seed for the start-date picker. */
function nowForDateTimeInput(): string {
  return dateTimeInputFrom(Date.now());
}

/**
 * Parse a "YYYY-MM-DDTHH:MM" value (the picker's contract) into a Date
 * in the merchant's local timezone. Returns null if the value is empty
 * or unparseable.
 */
function parseDateTimeLocal(value: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Rental end = start + rentalDays. Returns null when start is invalid. */
function computeRentalEnd(startsAt: string, rentalDays: string): Date | null {
  const start = parseDateTimeLocal(startsAt);
  if (!start) return null;
  const days = Math.max(Number(rentalDays) || 1, 1);
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  return end;
}

/** Availability check against the renter's existing eligibility — NOT a
 *  new risk score. Compares remaining limit against the ORIGINAL ITEM
 *  VALUE, not the rental fee, because the eligibility hold mirrors
 *  the promissory note principal. */
function deriveVerdict(
  renterEligibility: RentalEligibilityRow | null,
  originalItemValue: number,
): EligibilityVerdict {
  if (!renterEligibility) return { status: 'missing' };
  const limit = Number(renterEligibility.limit_amount);
  const used = Number(renterEligibility.used_amount);
  // Offer reservations (20260502123600): amounts held by offers still
  // awaiting the customer's decision reduce what THIS offer may use.
  // The RPC returns the derived figure; before the migration is
  // applied the field is absent and reserved counts as 0. The server
  // trigger (P0160) stays authoritative either way.
  const reserved = Math.max(Number(renterEligibility.reserved_amount ?? 0), 0);
  const remaining = Math.max(limit - used - reserved, 0);
  const required = Math.max(originalItemValue, 0);
  if (remaining >= required) return { status: 'approved', limit, used, remaining, required };
  return {
    status: 'insufficient',
    limit, used, remaining, required,
    shortBy: required - remaining,
  };
}

// =====================================================================
// Component
// =====================================================================

export default function MerchantRentalSession() {
  const t = useT();
  const { dir, formatCurrency, formatDate, locale } = useI18n();
  const navigate = useNavigate();
  // Package 1: explicit supersession — /merchant/session/new?replaces=<invoiceId>
  const [searchParams] = useSearchParams();
  const replacesInvoiceId = searchParams.get('replaces');
  const supabaseAuth = useSupabaseAuth();
  // Identity verification through Nafath (20260502132400). With the
  // server's switch on, the offer is issued WITHOUT an identity number:
  // the customer's identity is verified at acceptance and the contract
  // takes what Nafath returns. With the switch off, everything below is
  // exactly as before (the merchant's identity field). While the switch
  // is unknown (the call failed) nothing is issued — no mode is guessed.
  const idv = useIdentityVerificationConfig();
  const identityMode: 'field' | 'nafath' | 'unknown' =
    idv.status !== 'ready' || !idv.config
      ? 'unknown'
      : idv.config.mode === 'off'
        ? 'field'
        : 'nafath';

  const [session, setSession] = useState<SessionState>(INITIAL_SESSION);
  // Session hardening: an in-store rental session past the start step
  // means a customer is standing at the counter — never idle-logout
  // mid-wizard (see src/lib/session/flowGuard.ts). Wizard state is
  // in-memory only, so a forced logout would discard the whole draft.
  useSensitiveFlow(session.step !== 'start');
  const [merchantId, setMerchantId] = useState<string | null>(null);
  // Live clock so the start-date picker's `min` and the "must be in the
  // future" check advance while the screen stays open (stale-screen /
  // long-idle cases). Ticks every 15s; the server P0180 guard is the
  // authority regardless of the device clock.
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);
  const [merchantPrimaryCategory, setMerchantPrimaryCategory] =
    useState<RentalCategoryDB | null>(null);
  // Full merchant row — used by the new ContractCard preview so the
  // "Lessor" clause shows the correct boutique name.
  const [liveMerchant, setLiveMerchant] = useState<MerchantRow | null>(null);

  const setStep = (step: SessionStep) =>
    setSession((s) => ({ ...s, step }));
  const updateVerify = (patch: Partial<VerifyState>) =>
    setSession((s) => ({ ...s, verify: { ...s.verify, ...patch } }));
  const updateOperation = (patch: Partial<OperationDraft>) =>
    setSession((s) => ({ ...s, operation: { ...s.operation, ...patch } }));
  const updateEligibility = (patch: Partial<EligibilityState>) =>
    setSession((s) => ({ ...s, eligibility: { ...s.eligibility, ...patch } }));
  const updateIssue = (patch: Partial<IssueState>) =>
    setSession((s) => ({ ...s, issue: { ...s.issue, ...patch } }));

  // Seed `operation.startsAt` to the merchant's local "now" once,
  // when they first land on the wizard. Doing it in an effect
  // (rather than in INITIAL_SESSION) means the default reflects
  // the actual moment they open the flow, not the moment the
  // module first loaded. Only fires when the field is empty so
  // going back-and-forth through the wizard never clobbers a
  // merchant-typed value.
  useEffect(() => {
    setSession((s) =>
      s.operation.startsAt
        ? s
        : { ...s, operation: { ...s.operation, startsAt: nowForDateTimeInput() } },
    );
  }, []);

  // Merchant identity via the shared memory cache (Phase 3B) — same
  // key MerchantHome/MerchantRentals use, so opening the wizard from
  // the dashboard is instant. Safe for this flow: id + primary
  // category are stable for the session; issuance still writes
  // through live RPCs. Errors are ignored exactly like the previous
  // .catch(() => {}) — the issue CTA stays disabled until merchantId
  // resolves.
  const wizardUserId = supabaseAuth.session?.user?.id ?? null;

  // ------------------- Draft persistence (localStorage) --------------
  // Safe form state only: the typed OTP code, renter PII, and every
  // server-derived value are NEVER written (src/lib/merchantSessionDraft).
  // A restored "verified" claim is re-confirmed against the server
  // (merchant_renter_verification_status = the exact P0195 predicate)
  // before any verified state is shown.
  const draftStorageKey = merchantSessionDraftKey(wizardUserId ?? 'demo');
  /** Persisted operation fields are plain strings — coerce the enum
   *  fields back to their unions (unknown values fall back safely). */
  const typedOperationPatch = (
    op: Record<string, string>,
    current: OperationDraft,
  ): Partial<OperationDraft> => ({
    ...op,
    category: (CATEGORIES as readonly string[]).includes(op.category)
      ? (op.category as RentalCategoryDB)
      : current.category,
    pricingType: op.pricingType === 'total' ? 'total' : 'daily',
    damageChargeType: op.damageChargeType === 'fixed' ? 'fixed' : 'percentage',
    lateFeeType: op.lateFeeType === 'fixed' ? 'fixed' : 'percentage',
    startsAt: op.startsAt || current.startsAt,
  });
  const [draftBanner, setDraftBanner] = useState<null | 'restored' | 'reverify'>(null);
  const draftRestoredRef = useRef(false);
  /** While a restored "verified" claim is being re-confirmed by the
   *  server, the stored draft is the truth: the screen still shows the
   *  start step, and saving it would overwrite the step and the claim. */
  const draftConfirmingRef = useRef(false);
  const clearDraft = () => {
    try {
      window.localStorage.removeItem(draftStorageKey);
    } catch {
      /* storage unavailable — nothing persisted anyway */
    }
  };
  const discardDraft = () => {
    clearDraft();
    setDraftBanner(null);
    setSession({
      ...INITIAL_SESSION,
      operation: { ...INITIAL_SESSION.operation, startsAt: nowForDateTimeInput() },
    });
  };

  // RESTORE — once, at wizard entry.
  useEffect(() => {
    if (draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(draftStorageKey);
    } catch {
      return;
    }
    const draft = parseMerchantSessionDraft(raw, Date.now());
    if (!draft) return;

    // Form fields restore immediately; verification never does — it is
    // either re-confirmed by the server below or the merchant lands on
    // the verify step with everything else intact.
    setSession((s) => ({
      ...s,
      step: draft.wasVerified ? s.step : draft.step,
      verify: { ...s.verify, mobile: draft.mobile },
      operation: { ...s.operation, ...typedOperationPatch(draft.operation, s.operation) },
    }));

    if (!draft.wasVerified) {
      setDraftBanner('restored');
      return;
    }
    draftConfirmingRef.current = true;
    if (!supabaseAuth.configured) {
      // No server to confirm against (demo/dev) → verification state is
      // never trusted from storage: back to the verify step.
      setSession((s) => ({ ...s, step: 'verify' }));
      setDraftBanner('reverify');
      return;
    }
    void (async () => {
      try {
        const renter = await checkRenterVerification(draft.mobile);
        draftConfirmingRef.current = false;
        if (renter) {
          // Server-confirmed: the P0195 window is still open — restore
          // the verified state FROM THE SERVER PAYLOAD and, for later
          // steps, refetch the eligibility snapshot the step renders.
          setSession((s) => ({
            ...s,
            step: draft.step,
            verify: {
              ...s.verify,
              mobile: draft.mobile,
              status: 'verified',
              renterId: renter.id,
              renter: {
                id: renter.id,
                full_name: renter.full_name,
                mobile: renter.mobile,
                email: null,
                national_id: null,
                city: renter.city,
                role: 'customer',
                account_status: 'active',
                nafath_verified_at: renter.has_nafath
                  ? new Date(0).toISOString()
                  : null,
                identity_verified: false,
                identity_verified_at: null,
                identity_provider: null,
                identity_reference_id: null,
                deletion_requested_at: null,
                created_at: new Date(0).toISOString(),
                updated_at: new Date(0).toISOString(),
              },
            },
          }));
          if (draft.step === 'eligibility' || draft.step === 'contract') {
            updateEligibility({ loading: true, error: null });
            try {
              const row = await fetchRenterEligibility(renter.id);
              updateEligibility({ row, loading: false, error: null });
            } catch {
              // Eligibility refetch failed → continue from the
              // operation step; the merchant re-runs the check.
              updateEligibility({ loading: false, error: null });
              setSession((s) => ({ ...s, step: 'operation' }));
            }
          }
          setDraftBanner('restored');
          return;
        }
        // Server says the verification lapsed (window passed, spent, or
        // superseded) → friendly re-verify state, form intact.
        setSession((s) => ({ ...s, step: 'verify' }));
        setDraftBanner('reverify');
      } catch {
        draftConfirmingRef.current = false;
        // Status check unavailable (offline / RPC missing) → never
        // trust storage: verify step, form intact.
        setSession((s) => ({ ...s, step: 'verify' }));
        setDraftBanner('reverify');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorageKey]);

  // SAVE — on every change (no debounce: a phone that switches app or
  // locks the screen may freeze or discard the page before a timer
  // fires), and once more when the page is hidden, left or frozen.
  // Clears itself once the offer is issued or the state returns to
  // pristine.
  const saveDraftNow = (current: SessionState) => {
    if (!draftRestoredRef.current || draftConfirmingRef.current) return;
    try {
      const draft = buildMerchantSessionDraft(current, Date.now());
      if (draft) {
        window.localStorage.setItem(draftStorageKey, JSON.stringify(draft));
      } else {
        window.localStorage.removeItem(draftStorageKey);
      }
    } catch {
      /* storage unavailable — degrade to in-memory only */
    }
  };
  useEffect(() => {
    saveDraftNow(session);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, draftStorageKey]);
  useFlushOnHide(() => saveDraftNow(session));
  // --------------------------------------------------------------------

  const { data: myMerchantRow } = useCachedQuery(
    supabaseAuth.configured && wizardUserId
      ? cacheKeys.myMerchant(wizardUserId)
      : null,
    () => fetchMyMerchant(wizardUserId!),
    { ttlMs: CACHE_TTL.myMerchant, refetchOnFocus: false },
  );
  useEffect(() => {
    if (!myMerchantRow) return;
    setMerchantId(myMerchantRow.id);
    setLiveMerchant(myMerchantRow);
    setMerchantPrimaryCategory(myMerchantRow.primary_category);
    setSession((s) =>
      s.operation.category === 'dress'
        ? {
            ...s,
            operation: { ...s.operation, category: myMerchantRow.primary_category },
          }
        : s,
    );
  }, [myMerchantRow]);

  const rentalAmount = useMemo(
    () => computeRentalAmount(session.operation),
    [session.operation],
  );
  const originalItemValue = useMemo(
    () => readOriginalItemValue(session.operation),
    [session.operation],
  );
  const verdict = useMemo(
    () => deriveVerdict(session.eligibility.row, originalItemValue),
    [session.eligibility.row, originalItemValue],
  );
  const macroVerify = macroVerificationState(session.verify.status);

  // ---------------- Step actions ----------------

  const handleStart = () => setStep('verify');

  // Wizard back navigation. Preserves every field in `session` — only
  // `session.step` moves. On the first step (`start`) the button
  // exits the wizard entirely via the browser stack; on any other
  // step it walks one entry back in the STEPS list. Explicit cancel
  // remains the only mechanism that wipes the draft.
  const handleBack = () => {
    const idx = STEPS.indexOf(session.step);
    if (idx <= 0) {
      navigate(-1);
      return;
    }
    setStep(STEPS[idx - 1]);
  };

  const handleLookupRenter = async () => {
    updateVerify({ error: null });
    // Hard-block: lookup never fires unless the number normalizes to the
    // canonical Saudi shape. Use the classifier (single source of truth)
    // so the user sees a precise message for whatever's wrong.
    const classification = classifyMobile(session.verify.mobile);
    if (classification.kind !== 'valid') {
      updateVerify({ error: verifyMobileIssueMessage(classification.issue, t) });
      return;
    }
    const normalized = classification;

    if (!supabaseAuth.configured) {
      // Production path requires the live backend. The dev fallback below
      // is intentionally minimal and is tree-shaken out of production builds.
      if (DEV_DEMO_FALLBACK) {
        updateVerify({
          status: 'found',
          renter: null,
          renterId: 'dev-renter',
        });
        return;
      }
      updateVerify({
        status: 'unverified',
        error: t('merchant.session.verify.errors.backendRequired'),
      });
      return;
    }

    updateVerify({ status: 'looking_up' });
    try {
      const existence = await lookupRenterByMobile(normalized.canonical);
      if (!existence) {
        updateVerify({
          status: 'not_found',
          renter: null,
          renterId: null,
        });
        return;
      }
      // EXISTENCE-ONLY at this point — by policy we do NOT surface the
      // renter's name, city, or other details to the merchant until the
      // OTP succeeds. The renter object stays null; the verify card
      // shows a generic "Renter is registered" panel.
      updateVerify({
        status: 'found',
        renter: null,
        renterId: existence.id,
      });
    } catch (err) {
      // Suspended customer (20260502130800): the lookup itself refuses
      // (P0101) so the merchant learns at step one — distinct copy, no
      // retry hint, no session opened.
      if ((err as { code?: unknown } | null)?.code === 'P0101') {
        logEvent(
          'rpc_failure',
          'warn',
          { op: 'lookup_renter_by_mobile', reason: 'customer_suspended' },
          err,
        );
        updateVerify({
          status: 'unverified',
          renter: null,
          renterId: null,
          error: t('merchant.session.verify.errors.customerSuspended'),
        });
        return;
      }
      // Backend or network error — don't surface the raw provider message;
      // give the merchant a calm, actionable line.
      logEvent('rpc_failure', 'warn', { op: 'lookup_renter_by_mobile' }, err);
      updateVerify({
        status: 'unverified',
        error: t('merchant.session.verify.errors.mobileVerifyFailed'),
      });
    }
  };

  /** Maps an OTP service failure to the merchant-facing message. */
  const otpErrorMessage = (err: unknown): string => {
    if (err instanceof OtpError) {
      switch (err.code) {
        case 'forbidden':
          return t('merchant.session.verify.errors.forbidden');
        case 'invalid_mobile':
          return verifyMobileIssueMessage('invalid_format', t);
        case 'no_customer':
          return t('merchant.session.verify.notFound.body');
        case 'customer_suspended':
          return t('merchant.session.verify.errors.customerSuspended');
        case 'throttled':
          return t('merchant.session.verify.errors.otpThrottled');
        case 'no_active_challenge':
          return t('merchant.session.verify.errors.otpNoActiveChallenge');
        case 'too_many_attempts':
          return t('merchant.session.verify.errors.otpTooManyAttempts');
        case 'invalid_code':
          return t('merchant.session.verify.errors.otpWrongCode');
        case 'otp_not_configured':
          return t('merchant.session.verify.errors.otpNotConfigured');
        case 'sms_send_failed':
          return t('merchant.session.verify.errors.otpSmsDeliveryFailed');
        default:
          return t('merchant.session.verify.errors.otpSendFailed');
      }
    }
    return t('merchant.session.verify.errors.otpSendFailed');
  };

  // Issues a one-time code for the customer registered under the typed
  // mobile. The OTP service (src/lib/otp) hides the provider — a
  // random server-generated code delivered inside the customer's own
  // Lend app today, the real SMS provider later, with no change here.
  const handleSendOtp = async () => {
    if (session.verify.status !== 'found' && session.verify.status !== 'otp_sent') return;
    if (session.verify.otpBusy) return;
    const classification = classifyMobile(session.verify.mobile);
    if (classification.kind !== 'valid') {
      updateVerify({ error: verifyMobileIssueMessage(classification.issue, t) });
      return;
    }

    if (!supabaseAuth.configured) {
      if (DEV_DEMO_FALLBACK) {
        updateVerify({ status: 'otp_sent', challenge: '', error: null });
        return;
      }
      updateVerify({ error: t('merchant.session.verify.errors.backendRequired') });
      return;
    }

    updateVerify({ otpBusy: true, error: null });
    try {
      await sendOtp(classification.canonical);
      updateVerify({ status: 'otp_sent', challenge: '', otpBusy: false, error: null });
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'merchant_start_renter_otp' }, err);
      // A throttle just means a code is already live — move to the code
      // input instead of stranding the merchant on the send button.
      if (err instanceof OtpError && err.code === 'throttled') {
        updateVerify({
          status: 'otp_sent',
          otpBusy: false,
          error: t('merchant.session.verify.errors.otpThrottled'),
        });
        return;
      }
      updateVerify({ otpBusy: false, error: otpErrorMessage(err) });
    }
  };

  // Verifies the code the customer provided. On success the service
  // returns the customer's safe profile fields — the ONLY point where
  // identifying details reach the merchant device.
  const handleVerifyOtp = async () => {
    if (session.verify.status !== 'otp_sent') return;
    if (session.verify.otpBusy) return;
    const classification = classifyMobile(session.verify.mobile);
    if (classification.kind !== 'valid') {
      updateVerify({ error: verifyMobileIssueMessage(classification.issue, t) });
      return;
    }
    const code = session.verify.challenge.replace(/\D/g, '');
    if (code.length < 4) {
      updateVerify({ error: t('merchant.session.verify.errors.otpWrongCode') });
      return;
    }

    if (!supabaseAuth.configured) {
      if (DEV_DEMO_FALLBACK) {
        // Demo mode has no backend and no real customers — any 6-digit
        // input advances the flow. This branch is tree-shaken from
        // production builds AND unreachable when Supabase is
        // configured; the live path is enforced server-side (P0195).
        if (code.length !== 6) {
          updateVerify({ error: t('merchant.session.verify.errors.otpWrongCode') });
          return;
        }
        updateVerify({
          status: 'verified',
          error: null,
          renter: {
            id: 'dev-renter',
            full_name: '[dev] Renter',
            mobile: classification.canonical,
            email: null,
            national_id: null,
            city: 'riyadh',
            role: 'customer',
            account_status: 'active',
            nafath_verified_at: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          } as ProfileRow,
        });
        setStep('operation');
        return;
      }
      updateVerify({ error: t('merchant.session.verify.errors.backendRequired') });
      return;
    }

    updateVerify({ otpBusy: true, error: null });
    try {
      const result = await verifyOtp(classification.canonical, code);
      if (!result.verified || !result.renter) {
        updateVerify({
          otpBusy: false,
          error: t('merchant.session.verify.errors.otpWrongCode'),
        });
        return;
      }
      // The service is authoritative for the renter identity — populate
      // the verify state from its payload, not the lookup snapshot.
      updateVerify({
        status: 'verified',
        otpBusy: false,
        error: null,
        renter: {
          id: result.renter.id,
          full_name: result.renter.full_name,
          mobile: result.renter.mobile,
          email: null,
          national_id: null,
          city: result.renter.city,
          role: 'customer',
          account_status: 'active',
          nafath_verified_at: result.renter.has_nafath ? new Date(0).toISOString() : null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        } as ProfileRow,
      });
      setStep('operation');
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'merchant_verify_renter_otp' }, err);
      const backToSend = err instanceof OtpError &&
        (err.code === 'no_active_challenge' || err.code === 'too_many_attempts');
      updateVerify({
        otpBusy: false,
        // An exhausted/expired challenge returns the merchant to the
        // send step so the retry path is obvious.
        ...(backToSend ? { status: 'found' as const, challenge: '' } : {}),
        error: otpErrorMessage(err),
      });
    }
  };

  const handleOperationContinue = async () => {
    const op = session.operation;
    // Mandatory fields — every operation must declare the item, period,
    // the amount for the ACTIVE pricing model (daily rate, or the total
    // rental amount), AND the original item value (basis for
    // eligibility + promissory note).
    if (!op.itemName.trim()) return;
    if (!pricingAmountValid(op)) return;
    if (Number(op.rentalDays) < 1) return;
    if (!(Number(op.originalItemValue) > 0)) return;

    // Revalidate the rental start against a FRESH server-aligned clock at
    // the moment of Continue (covers "chose a future time, then it passed
    // while the screen stayed open" and the exact-boundary tap). Refresh
    // nowMs so OperationCard shows the inline start error + disables. The
    // server P0180 guard remains the final authority.
    const startAt = parseDateTimeLocal(op.startsAt);
    if (!startAt || startAt.getTime() <= Date.now()) {
      setNowMs(Date.now());
      return;
    }

    if (!supabaseAuth.configured) {
      if (DEV_DEMO_FALLBACK && session.verify.renter) {
        updateEligibility({
          row: {
            user_id: session.verify.renter.id,
            limit_amount: 50000,
            used_amount: 18500,
            tier: 'premium',
            assigned_by: null,
            assigned_at: new Date().toISOString(),
            notes: null,
            updated_at: new Date().toISOString(),
          },
          loading: false,
          error: null,
        });
        setStep('eligibility');
        return;
      }
      updateEligibility({
        loading: false,
        error: t('merchant.session.verify.errors.backendRequired'),
      });
      return;
    }

    if (!session.verify.renter) return;

    updateEligibility({ loading: true, error: null });
    try {
      // SECURITY DEFINER RPC — the table's RLS does not grant
      // merchants direct SELECT on other users' eligibility rows.
      // `fetchEligibility` here would silently return null even when
      // the row exists, and the verdict would render as "missing".
      const row = await fetchRenterEligibility(session.verify.renter.id);
      updateEligibility({ row, loading: false, error: null });
      setStep('eligibility');
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'fetch_renter_eligibility' }, err);
      updateEligibility({
        loading: false,
        error: translateError(err, t, 'merchant.session.eligibility.errors.fetch'),
      });
    }
  };

  const handleIssue = async () => {
    if (verdict.status !== 'approved' || !session.verify.renter) return;

    // The switch is unknown: ask again, issue nothing.
    if (identityMode === 'unknown') {
      void idv.reload(true);
      updateIssue({ submitting: false, error: t('idv.merchant.configUnavailable') });
      return;
    }
    // The contract requires the customer's National ID — entered by the
    // merchant in this step, recorded on THIS offer only, and reviewed
    // by the customer before acceptance. The ContractCard disables the
    // CTA until valid; this guard keeps handler + view in sync.
    // With identity verification on, no number is entered or sent.
    const idCheck = classifyNationalId(session.operation.lesseeNationalId);
    if (identityMode === 'field' && idCheck.kind !== 'valid') return;
    const offerNationalId =
      identityMode === 'field' && idCheck.kind === 'valid' ? idCheck.canonical : null;
    // Pricing + penalty config — the same helpers the customer-facing
    // template uses. Guards mirror the ContractCard's disabled state.
    if (!pricingAmountValid(session.operation)) return;
    if (!penaltyConfigValid(session.operation)) return;
    const cfg = draftPricingConfig(session.operation);
    const rate = cfg.pricingType === 'daily' ? cfg.dailyRate : 0;
    const days = cfg.rentalDays;
    const rentalFee = computeRentalTotal(cfg);
    const itemValue = cfg.itemValue;
    const lightDamageFraction = cfg.lightDamageFraction;
    const lateReturnMultiplier = storedLateMultiplier(cfg);

    // --- Dev-only synthetic issuance ----------------------------------
    // Production builds tree-shake this branch (DEV_DEMO_FALLBACK = false).
    // The real path begins at the merchantId guard below.
    if (!supabaseAuth.configured) {
      if (DEV_DEMO_FALLBACK) {
        updateIssue({ submitting: true, error: null });
        await new Promise((r) => window.setTimeout(r, 400));
        const token = `DEV-${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
        const now = new Date().toISOString();
        const fixture: RentalInvoiceRow = {
          id: token,
          invoice_number: `INV-DEV-${Date.now().toString().slice(-6)}`,
          merchant_id: 'dev-merchant',
          branch_id: null,
          customer_user_id: session.verify.renter.id,
          subtotal_amount: rentalFee,
          tax_amount: 0,
          security_deposit: 0,
          total_amount: rentalFee,
          original_item_value: itemValue,
          light_damage_fraction: lightDamageFraction,
          late_return_multiplier: lateReturnMultiplier,
          pricing_type: cfg.pricingType,
          damage_charge_type: cfg.damageChargeType,
          damage_fixed_amount:
            cfg.damageChargeType === 'fixed' ? cfg.damageFixedAmount : null,
          late_fee_type: cfg.lateFeeType,
          late_fee_fixed_amount:
            cfg.lateFeeType === 'fixed' ? cfg.lateFeeFixedAmount : null,
          status: 'issued',
          issued_at: now,
          expires_at: null,
          starts_at:
            parseDateTimeLocal(session.operation.startsAt)?.toISOString() ?? null,
          lessee_national_id: offerNationalId,
          scan_token: token,
          notes: null,
          created_at: now,
          updated_at: now,
        };
        updateIssue({ invoice: fixture, submitting: false, error: null });
        clearDraft();
        setStep('issued');
        return;
      }
      updateIssue({
        submitting: false,
        error: t('merchant.session.verify.errors.backendRequired'),
      });
      return;
    }

    // --- Real live issuance -------------------------------------------
    // Guard explicitly so the merchant never taps a button that does
    // nothing — surface a clear error instead.
    if (!merchantId) {
      updateIssue({
        submitting: false,
        error: t('merchant.session.eligibility.errors.merchantLoading'),
      });
      return;
    }

    updateIssue({ submitting: true, error: null });
    try {
      const result = await createInvoiceWithItems({
        merchantId,
        customerUserId: session.verify.renter.id,
        replacesInvoiceId: replacesInvoiceId ?? null,
        // Rental fee = daily × days. The new original_item_value is a
        // separate column that drives eligibility + note principal.
        subtotalAmount: rentalFee,
        totalAmount: rentalFee,
        originalItemValue: itemValue,
        lightDamageFraction,
        lateReturnMultiplier,
        // Flexible pricing/penalty config (20260502125300). In 'total'
        // mode the item daily_rate is 0 and rental_days stays duration
        // only; fixed amounts travel only when their mode is active.
        pricingType: cfg.pricingType,
        damageChargeType: cfg.damageChargeType,
        damageFixedAmount:
          cfg.damageChargeType === 'fixed' ? cfg.damageFixedAmount : null,
        lateFeeType: cfg.lateFeeType,
        lateFeeFixedAmount:
          cfg.lateFeeType === 'fixed' ? cfg.lateFeeFixedAmount : null,
        // Merchant-set rental start moment. `parseDateTimeLocal`
        // interprets the picker value in the browser's (i.e. the
        // merchant's) timezone; `.toISOString()` normalises to UTC
        // for storage. The DB column is timestamptz, so the instant
        // is preserved regardless of viewer timezone.
        startsAt:
          parseDateTimeLocal(session.operation.startsAt)?.toISOString() ?? null,
        // Contract-scoped identity: recorded on this offer, snapshotted
        // onto the contract at acceptance (20260502125100). Not sent
        // with identity verification on (20260502132400).
        lesseeNationalId: offerNationalId,
        items: [
          {
            position: 0,
            item_name: session.operation.itemName.trim(),
            category: session.operation.category,
            size_label: null,
            color: null,
            daily_rate: rate,
            rental_days: days,
            subtotal: rentalFee,
            replacement_value: itemValue,
            notes: null,
          },
        ],
      });
      // Phase 4A invalidation: a new issued invoice exists — drop every
      // cached merchant:{uid}:invoices* variant so MerchantHome's
      // pending count refetches fresh on next visit.
      if (wizardUserId) {
        cacheInvalidatePrefix(cacheKeys.merchantInvoices(wizardUserId));
      }
      updateIssue({ invoice: result.invoice, submitting: false, error: null });
      clearDraft();
      setStep('issued');
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'create_invoice_with_items' }, err);
      const code = (err as { code?: unknown })?.code;
      if (code === 'P0195') {
        // Server-side OTP gate: the verification this session performed
        // has expired (30-minute window) or was already spent. Return
        // the merchant to the verify step to re-run the customer OTP —
        // the drafted operation/contract fields are preserved.
        updateIssue({ submitting: false, error: null });
        updateVerify({
          status: 'found',
          challenge: '',
          error: t('merchant.session.verify.errors.otpVerificationExpired'),
        });
        setStep('verify');
        return;
      }
      if (code === 'P0180') {
        // The rental start passed between setup and issuance — return to
        // the setup step with the inline start error (data preserved),
        // rather than stranding the merchant on a generic banner.
        updateIssue({ submitting: false, error: null });
        setNowMs(Date.now());
        setStep('operation');
        return;
      }
      updateIssue({
        submitting: false,
        error: translateError(err, t),
      });
    }
  };

  // ---------------- Render ----------------

  const stepIndex = STEPS.indexOf(session.step);

  return (
    <>
      {session.step !== 'issued' && (
      <Header
        title={t('merchant.session.title')}
        leading={
          <button
            type="button"
            onClick={handleBack}
            aria-label={t('merchant.session.back')}
            className="h-9 w-9 grid place-items-center rounded-[10px] bg-white text-navy-700 shadow-soft transition-transform active:scale-95"
          >
            <ArrowIcon
              size={16}
              className={cn(dir === 'rtl' ? '' : 'rotate-180')}
            />
          </button>
        }
      />
      )}
      <Screen padded={false} className="bg-beige-100">
        <div
          className={
            session.step === 'issued'
              ? 'container-page pt-[calc(env(safe-area-inset-top)+16px)] pb-10 flex flex-col justify-center min-h-full'
              : 'container-page pt-5 pb-10 space-y-5'
          }
        >
          {session.step !== 'issued' && <SessionEyebrow stepIndex={stepIndex} t={t} />}

          {/* Draft restored / re-verify notice + the visible discard
              action. Dismissible; discard resets the wizard and
              removes the stored draft. */}
          {draftBanner && session.step !== 'issued' && (
            <div className="rounded-xl2 bg-lavender-50 ring-1 ring-lavender-200 px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex-1 min-w-[200px] text-[12.5px] text-lavender-800 leading-relaxed">
                {t(
                  draftBanner === 'restored'
                    ? 'merchant.session.draft.restored'
                    : 'merchant.session.draft.reverify',
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={discardDraft}
                  className="h-8 px-3 rounded-lg bg-white text-danger-700 ring-1 ring-danger-200 text-[12px] font-semibold hover:bg-danger-50 transition-colors"
                >
                  {t('merchant.session.draft.discard')}
                </button>
                <button
                  type="button"
                  aria-label={t('merchant.session.draft.dismiss')}
                  onClick={() => setDraftBanner(null)}
                  className="h-8 w-8 grid place-items-center rounded-lg text-lavender-700 hover:bg-lavender-100 transition-colors text-[15px] leading-none"
                >
                  ×
                </button>
              </div>
            </div>
          )}

          {session.step === 'start' && <StartCard t={t} onBegin={handleStart} />}

          {session.step !== 'start' && session.step !== 'issued' && (
            <VerifyCard
              t={t}
              dir={dir}
              status={session.verify.status}
              macro={macroVerify}
              mobile={session.verify.mobile}
              setMobile={(v) => {
                // Editing the mobile invalidates a prior lookup, but keep
                // the field stable when the user is just typing characters.
                // Any renterId / issued-code state is dropped so the next
                // lookup starts from a clean slate.
                updateVerify({
                  mobile: v,
                  status:
                    session.verify.status === 'looking_up' ||
                    session.verify.status === 'unverified'
                      ? session.verify.status
                      : 'unverified',
                  renter:
                    session.verify.status === 'looking_up'
                      ? session.verify.renter
                      : null,
                  renterId:
                    session.verify.status === 'looking_up'
                      ? session.verify.renterId
                      : null,
                  challenge: '',
                  error: null,
                });
              }}
              renter={session.verify.renter}
              challenge={session.verify.challenge}
              setChallenge={(v) => updateVerify({ challenge: v })}
              otpBusy={session.verify.otpBusy}
              verifyError={session.verify.error}
              onLookup={handleLookupRenter}
              onSendOtp={handleSendOtp}
              onVerifyOtp={handleVerifyOtp}
              active={session.step === 'verify'}
              locked={session.step !== 'verify' && session.verify.status === 'verified'}
            />
          )}

          {(session.step === 'operation' ||
            session.step === 'eligibility' ||
            session.step === 'contract') && (
            <OperationCard
              t={t}
              operation={session.operation}
              setOperation={updateOperation}
              merchantPrimaryCategory={merchantPrimaryCategory}
              rentalAmount={rentalAmount}
              originalItemValue={originalItemValue}
              formatCurrency={formatCurrency}
              formatDate={formatDate}
              locale={locale}
              active={session.step === 'operation'}
              locked={
                session.step === 'eligibility' ||
                session.step === 'contract'
              }
              loading={session.eligibility.loading}
              error={session.eligibility.error}
              onContinue={handleOperationContinue}
              nowMs={nowMs}
            />
          )}

          {(session.step === 'eligibility' ||
            session.step === 'contract') && (
            <EligibilityCard
              t={t}
              verdict={verdict}
              rentalAmount={rentalAmount}
              originalItemValue={originalItemValue}
              formatCurrency={formatCurrency}
              issuing={false}
              issueError={null}
              issueDisabled={false}
              active={session.step === 'eligibility'}
              locked={session.step === 'contract'}
              onIssue={() => setStep('contract')}
              onReduce={() => setStep('operation')}
              onCancel={() => navigate('/merchant/home')}
            />
          )}

          {session.step === 'contract' && (
            <ContractCard
              t={t}
              dir={dir}
              operation={session.operation}
              setOperation={updateOperation}
              merchant={liveMerchant}
              rentalAmount={rentalAmount}
              originalItemValue={originalItemValue}
              formatCurrency={formatCurrency}
              active
              locked={false}
              issuing={session.issue.submitting}
              issueError={session.issue.error}
              issueDisabled={supabaseAuth.configured && !merchantId}
              onIssue={handleIssue}
              identityMode={identityMode}
              onRetryIdentityMode={() => void idv.reload(true)}
            />
          )}

          {session.step === 'issued' && session.issue.invoice && (
            <HandoffCard
              t={t}
              dir={dir}
              invoice={session.issue.invoice}
              renter={session.verify.renter}
              navigate={navigate}
            />
          )}
        </div>
      </Screen>
    </>
  );
}

// =====================================================================
// Sub-components
// =====================================================================

function SessionEyebrow({
  stepIndex,
  t,
}: {
  stepIndex: number;
  t: (k: string, v?: Record<string, string | number>) => string;
}) {
  // 'issued' is the terminal state, not a numbered step.
  const numberedTotal = STEPS.length - 1;
  const currentNumber =
    stepIndex < 0
      ? 1
      : stepIndex === STEPS.indexOf('issued')
        ? numberedTotal
        : Math.max(stepIndex, 0) + 1;
  // M10 progress language — matches the M02 wizard: eyebrow + LTR
  // counter over a segmented bar (done = deep green, current = vibrant
  // green). The step count is the REAL count; the flow is deliberately
  // never presented as shorter than it is.
  return (
    <div className="px-1">
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-green-700">
          {t('merchant.session.eyebrow')}
        </div>
        <div className="text-[11.5px] text-ink-500 num" dir="ltr">
          {currentNumber} / {numberedTotal}
        </div>
      </div>
      <div className="mt-2.5 flex gap-1.5" aria-hidden>
        {Array.from({ length: numberedTotal }, (_, i) => (
          <span
            key={i}
            className={cn(
              'h-1 flex-1 rounded-full transition-colors',
              i < currentNumber - 1
                ? 'bg-green-700'
                : i === currentNumber - 1
                  ? 'bg-green-500'
                  : 'bg-navy-100/60',
            )}
          />
        ))}
      </div>
    </div>
  );
}

function StepShell({
  number,
  title,
  hint,
  active,
  locked,
  children,
}: {
  number: number;
  title: ReactNode;
  hint?: ReactNode;
  active: boolean;
  locked?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        'rounded-[14px] bg-white ring-1 ring-beige-200 p-5 transition-opacity',
        locked && 'opacity-70',
        active && 'ring-[1.5px] ring-green-500',
      )}
    >
      <div className="flex items-start gap-3.5">
        <span
          className={cn(
            'relative h-9 w-9 shrink-0 rounded-full grid place-items-center text-[12.5px] font-bold num',
            locked
              ? 'bg-green-700 text-white'
              : active
                ? 'bg-white border-[3px] border-green-500 text-green-700'
                : 'bg-beige-100 text-ink-500 ring-1 ring-beige-200',
          )}
          aria-hidden
        >
          {locked ? <CheckIcon size={14} strokeWidth={3} /> : number}
        </span>
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              'editorial-title leading-tight',
              active ? 'text-[16px] text-ink-900' : 'text-[14.5px] text-ink-900',
            )}
          >
            {title}
          </div>
          {hint && (
            <div className="mt-1 text-[12px] text-ink-500 leading-relaxed">{hint}</div>
          )}
          {(active || locked) && <div className="mt-4">{children}</div>}
        </div>
      </div>
    </section>
  );
}

function StartCard({
  t,
  onBegin,
}: {
  t: (k: string) => string;
  onBegin: () => void;
}) {
  // Design language: solid deep-navy card with the vibrant-green CTA
  // (no gradients — 2026 brand rules).
  return (
    <section className="rounded-xl3 bg-navy-700 text-white p-6 shadow-plush">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 ring-1 ring-white/20 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-green-200">
        <SparkleIcon size={11} />
        {t('merchant.session.start.eyebrow')}
      </span>
      <h2 className="mt-4 text-[22px] font-bold leading-snug">
        {t('merchant.session.start.title')}
      </h2>
      <p className="mt-2.5 text-[13px] text-white/70 leading-[1.9] max-w-[36ch]">
        {t('merchant.session.start.body')}
      </p>
      <button
        type="button"
        onClick={onBegin}
        className="mt-5 flex items-center justify-center h-13 w-full rounded-xl2 bg-green-500 text-white font-bold text-[15px] hover:bg-green-600 active:bg-green-600 transition-[background-color,transform] duration-200 ease-plush active:scale-[0.985] select-none"
      >
        {t('merchant.session.start.cta')}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------------
// Verify step — three distinct macro states each get their own panel
// so the merchant + renter can read the situation at a glance.
// ---------------------------------------------------------------------

function VerifyCard({
  t,
  dir,
  status,
  macro,
  mobile,
  setMobile,
  renter,
  challenge,
  setChallenge,
  otpBusy,
  verifyError,
  onLookup,
  onSendOtp,
  onVerifyOtp,
  active,
  locked,
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  dir: 'ltr' | 'rtl';
  status: VerificationStatus;
  macro: MacroVerification;
  mobile: string;
  setMobile: (v: string) => void;
  renter: ProfileRow | null;
  challenge: string;
  setChallenge: (v: string) => void;
  otpBusy: boolean;
  verifyError: string | null;
  onLookup: () => void;
  onSendOtp: () => void;
  onVerifyOtp: () => void;
  active: boolean;
  locked: boolean;
}) {
  // Live validation — the user sees whether their number is accepted
  // BEFORE they tap Look up, and gets a precise message for whatever's
  // wrong (incomplete, foreign country, malformed). The DB CHECK on
  // profiles.mobile remains the single source of truth for storage.
  const [mobileTouched, setMobileTouched] = useState(false);
  const mobileClassification = classifyMobile(mobile);
  const normalizedMobile =
    mobileClassification.kind === 'valid' ? mobileClassification : null;
  const mobileError =
    mobileTouched &&
    mobile.trim().length > 0 &&
    mobileClassification.kind === 'invalid'
      ? verifyMobileIssueMessage(mobileClassification.issue, t)
      : undefined;
  // Hard block — lookup button is disabled unless the number is valid.
  const canSubmitLookup = normalizedMobile !== null && status !== 'looking_up';
  return (
    <StepShell
      number={1}
      title={t('merchant.session.verify.title')}
      hint={!active && !locked ? t('merchant.session.verify.hint') : undefined}
      active={active}
      locked={locked}
    >
      {/* Locked summary — renter is verified, step is done. */}
      {locked && renter && (
        <VerificationBanner macro="verified" t={t}>
          <RenterSummary renter={renter} t={t} />
        </VerificationBanner>
      )}

      {/* Active panel */}
      {active && (
        <div className="space-y-4">
          {/* Lookup phase — initial input + lookup button */}
          {(status === 'unverified' || status === 'looking_up') && (
            <>
              <FormField
                label={t('merchant.session.verify.mobileLabel')}
                hint={
                  !mobileError
                    ? t('merchant.session.verify.mobileHint')
                    : undefined
                }
                error={mobileError}
              >
                <Input
                  inputMode="tel"
                  placeholder="5XXXXXXXX"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  onBlur={() => setMobileTouched(true)}
                  leading={
                    <span className="text-ink-500 text-[13px] font-medium num">+966</span>
                  }
                  invalid={Boolean(mobileError)}
                  maxLength={14}
                />
              </FormField>
              {normalizedMobile && (
                <div
                  className="rounded-xl2 bg-canvas-100/70 ring-1 ring-canvas-200 px-3.5 py-2 text-[11.5px] text-ink-500 flex items-center gap-2"
                  aria-live="polite"
                >
                  <BadgeCheckIcon size={12} className="text-lavender-600 shrink-0" />
                  <span className="num">
                    {t('merchant.session.verify.mobileAccepted', {
                      e164: normalizedMobile.e164,
                    })}
                  </span>
                </div>
              )}
              {verifyError && (
                <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
                  {verifyError}
                </div>
              )}
              <Button
                variant="primary"
                size="lg"
                block
                onClick={onLookup}
                loading={status === 'looking_up'}
                disabled={!canSubmitLookup}
              >
                {t('merchant.session.verify.lookupCta')}
              </Button>
            </>
          )}

          {/* Pending — renter exists. By policy, renter identity is NOT
              shown to the merchant at this stage: the one-time code the
              CUSTOMER provides is what reveals the renter's profile.
              'found'    → offer the send-code CTA.
              'otp_sent' → code input + verify CTA + resend. */}
          {(status === 'found' || status === 'otp_sent') && (
            <>
              <VerificationBanner macro="pending" t={t}>
                <div className="rounded-xl2 bg-white ring-1 ring-canvas-200 p-3 flex items-start gap-3">
                  <span className="h-10 w-10 shrink-0 rounded-2xl bg-canvas-100 ring-1 ring-lavender-200 text-lavender-700 grid place-items-center">
                    <ShieldIcon size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold text-ink-900">
                      {t('merchant.session.verify.privacy.title')}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-ink-500 leading-relaxed num">
                      {t('merchant.session.verify.privacy.body', {
                        mask: maskMobile(
                          normalizedMobile ? normalizedMobile.canonical : mobile,
                        ),
                      })}
                    </div>
                  </div>
                </div>
              </VerificationBanner>

              {status === 'found' ? (
                <>
                  {verifyError && (
                    <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
                      {verifyError}
                    </div>
                  )}
                  <Button
                    variant="primary"
                    size="lg"
                    block
                    onClick={onSendOtp}
                    loading={otpBusy}
                    disabled={otpBusy}
                  >
                    {t('merchant.session.verify.otp.sendCta')}
                  </Button>
                </>
              ) : (
                <>
                  <div
                    className="rounded-xl2 bg-success-50 ring-1 ring-success-500/25 px-3.5 py-2 text-[11.5px] text-success-700 flex items-center gap-1.5"
                    aria-live="polite"
                  >
                    <BadgeCheckIcon size={12} className="shrink-0" />
                    <span>{t(isSmsOtpDelivery() ? 'merchant.session.verify.otp.sentChipSms' : 'merchant.session.verify.otp.sentChip')}</span>
                  </div>
                  <FormField
                    label={t('merchant.session.verify.otp.codeLabel')}
                    hint={t(isSmsOtpDelivery() ? 'merchant.session.verify.otp.codeHintSms' : 'merchant.session.verify.otp.codeHint')}
                  >
                    <Input
                      inputMode="numeric"
                      dir="ltr"
                      placeholder="••••••"
                      value={challenge}
                      onChange={(e) =>
                        setChallenge(e.target.value.replace(/\D/g, '').slice(0, 8))
                      }
                      maxLength={8}
                      leading={<ShieldIcon size={14} className="text-lavender-600" />}
                      className="num tracking-[0.4em] text-center"
                    />
                  </FormField>
                  {verifyError && (
                    <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
                      {verifyError}
                    </div>
                  )}
                  <Button
                    variant="primary"
                    size="lg"
                    block
                    onClick={onVerifyOtp}
                    loading={otpBusy}
                    disabled={otpBusy || challenge.replace(/\D/g, '').length < 4}
                  >
                    {t('merchant.session.verify.confirmCta')}
                    <ArrowIcon
                      size={14}
                      className={cn('ms-1', dir === 'rtl' ? 'rotate-180' : '')}
                    />
                  </Button>
                  <button
                    type="button"
                    onClick={onSendOtp}
                    disabled={otpBusy}
                    className="w-full text-center text-[12px] font-semibold text-lavender-700 underline underline-offset-4 decoration-canvas-300 disabled:opacity-50"
                  >
                    {t('merchant.session.verify.otp.resendCta')}
                  </button>
                </>
              )}
            </>
          )}

          {/* Not found — renter has no account yet */}
          {status === 'not_found' && (
            <VerificationBanner macro="not_found" t={t}>
              <p className="text-[12.5px] text-ink-700 leading-relaxed">
                {t('merchant.session.verify.notFound.body')}
              </p>
              <button
                type="button"
                onClick={() => {
                  const url = `${window.location.origin}/auth/register`;
                  navigator.clipboard?.writeText(url).catch(() => {});
                }}
                className="mt-2 inline-flex items-center gap-1 text-[12px] font-semibold text-lavender-700"
              >
                {t('merchant.session.verify.notFound.copyLink')}
                <ArrowIcon size={12} className={cn(dir === 'rtl' ? 'rotate-180' : '')} />
              </button>
              <button
                type="button"
                onClick={() => setMobile('')}
                className="ms-3 text-[12px] text-ink-500 underline underline-offset-4 decoration-canvas-300"
              >
                {t('merchant.session.verify.notFound.tryDifferent')}
              </button>
            </VerificationBanner>
          )}

          {/* Macro idle / verified handled outside this branch */}
          {macro === 'verified' && (
            <VerificationBanner macro="verified" t={t}>
              {renter && <RenterSummary renter={renter} t={t} />}
            </VerificationBanner>
          )}
        </div>
      )}
    </StepShell>
  );
}

function VerificationBanner({
  macro,
  t,
  children,
}: {
  macro: Exclude<MacroVerification, 'idle'>;
  t: (k: string) => string;
  children: ReactNode;
}) {
  const skin =
    macro === 'verified'
      ? {
          ring: 'ring-success-500/25',
          bg: 'bg-success-50',
          dot: 'bg-success-500',
          text: 'text-success-700',
          icon: <BadgeCheckIcon size={12} />,
        }
      : macro === 'pending'
        ? {
            ring: 'ring-lavender-200',
            bg: 'bg-lavender-50',
            dot: 'bg-lavender-400',
            text: 'text-lavender-700',
            icon: <ClockIcon size={12} />,
          }
        : {
            ring: 'ring-warn-500/25',
            bg: 'bg-warn-50',
            dot: 'bg-warn-500',
            text: 'text-warn-700',
            icon: <AlertIcon size={12} />,
          };

  return (
    <div className={cn('rounded-xl2 ring-1', skin.bg, skin.ring, 'p-3.5 space-y-2.5')}>
      <div className={cn('inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em]', skin.text)}>
        <span className={cn('h-1.5 w-1.5 rounded-full', skin.dot)} />
        {skin.icon}
        {t(`merchant.session.verify.macro.${macro}.label`)}
      </div>
      {children}
    </div>
  );
}

function RenterSummary({
  renter,
  t,
}: {
  renter: ProfileRow;
  t: (k: string) => string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl2 bg-white ring-1 ring-canvas-200 p-3">
      <span className="h-10 w-10 shrink-0 rounded-2xl bg-canvas-100 ring-1 ring-lavender-200 text-lavender-700 grid place-items-center">
        <UserIcon size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-ink-900 truncate">
          {renter.full_name}
        </div>
        <div className="text-[11.5px] text-ink-400 num truncate">
          {renter.mobile ?? '—'}{renter.city ? ` · ${renter.city}` : ''}
        </div>
      </div>
      {renter.nafath_verified_at && (
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-lavender-700 bg-lavender-50 ring-1 ring-inset ring-lavender-200 rounded-full px-1.5 py-0.5">
          <BadgeCheckIcon size={10} />
          {t('merchant.session.verify.nafathBadge')}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------

/** Two-option segmented control — used for the pricing model and the
 *  damage / late-fee charge models. RTL-friendly (flex order follows
 *  the document direction) and deliberately minimal so the forms don't
 *  feel heavier than a pair of labeled buttons. */
function ModeToggle<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 p-1 gap-1" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex-1 h-9 rounded-[10px] text-[12px] font-semibold transition-colors px-2',
            o.value === value
              ? 'bg-white text-ink-900 shadow-soft ring-1 ring-canvas-200'
              : 'text-ink-500 hover:text-ink-700',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function OperationCard({
  t,
  operation,
  setOperation,
  merchantPrimaryCategory,
  rentalAmount,
  originalItemValue,
  formatCurrency,
  formatDate,
  locale,
  active,
  locked,
  loading,
  error,
  onContinue,
  nowMs,
}: {
  t: (k: string, vars?: Record<string, string | number>) => string;
  operation: OperationDraft;
  setOperation: (patch: Partial<OperationDraft>) => void;
  merchantPrimaryCategory: RentalCategoryDB | null;
  rentalAmount: number;
  originalItemValue: number;
  formatCurrency: (n: number) => string;
  formatDate: (v: string) => string;
  locale: 'ar' | 'en';
  active: boolean;
  locked: boolean;
  loading: boolean;
  error: string | null;
  onContinue: () => void;
  nowMs: number;
}) {
  // Computed end. Recomputes every render (cheap) — no memo needed.
  const rentalEnd = computeRentalEnd(operation.startsAt, operation.rentalDays);
  const parsedStart = parseDateTimeLocal(operation.startsAt);
  const startInvalid = !parsedStart;
  // Business rule: starts_at > now(). The picker has minute
  // granularity, so the current minute (:00) is <= now (has seconds) and
  // is correctly treated as past. `nowMs` ticks so this advances live.
  const startPast = parsedStart !== null && parsedStart.getTime() <= nowMs;
  const startError = startInvalid
    ? t('merchant.session.operation.startsAtRequired')
    : startPast
      ? t('merchant.session.operation.startsAtPast')
      : undefined;
  return (
    <StepShell
      number={2}
      title={t('merchant.session.operation.title')}
      hint={!active && !locked ? t('merchant.session.operation.hint') : undefined}
      active={active}
      locked={locked}
    >
      {locked && (
        <div className="space-y-1.5 text-[12.5px]">
          <div className="flex items-center justify-between gap-3">
            <span className="text-ink-500 truncate">{operation.itemName}</span>
            <span className="font-semibold text-ink-900 num">
              {formatCurrency(rentalAmount)}
            </span>
          </div>
          <div className="text-[11.5px] text-ink-400 num">
            {operation.pricingType === 'total'
              ? t('merchant.session.operation.totalSummary', {
                  days: Math.max(Number(operation.rentalDays) || 1, 1),
                })
              : t('merchant.session.operation.summary', {
                  days: Math.max(Number(operation.rentalDays) || 1, 1),
                  rate: formatCurrency(Number(operation.dailyRate) || 0),
                })}
          </div>
          {parseDateTimeLocal(operation.startsAt) && rentalEnd && (
            <div className="text-[11.5px] text-ink-500 num">
              {formatDate(parseDateTimeLocal(operation.startsAt)!.toISOString())}
              {' → '}
              {formatDate(rentalEnd.toISOString())}
            </div>
          )}
          <div className="text-[11.5px] text-ink-500 num pt-1">
            {t('merchant.session.operation.itemValueSummary').replace(
              '{value}',
              formatCurrency(originalItemValue),
            )}
          </div>
        </div>
      )}

      {active && (
        <div className="space-y-4">
          <FormField label={t('merchant.session.operation.itemLabel')} required>
            <Input
              value={operation.itemName}
              onChange={(e) => setOperation({ itemName: e.target.value })}
              placeholder={t('merchant.session.operation.itemPlaceholder')}
            />
          </FormField>

          <FormField
            label={t('merchant.session.operation.startsAtLabel')}
            required
            hint={!startError ? t('merchant.session.operation.startsAtHint') : undefined}
            error={startError}
          >
            {/* In-app Gregorian picker — a native datetime-local input
                renders the OS calendar, which is Hijri on devices set
                to Umm al-Qura. Same value contract, same validation. */}
            <GregorianDateTimeField
              value={operation.startsAt}
              onValueChange={(v) => setOperation({ startsAt: v })}
              locale={locale}
              t={t}
              invalid={Boolean(startError)}
              minMs={nowMs}
            />
          </FormField>

          {rentalEnd && (
            <div className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-4 py-3">
              <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-500">
                {t('merchant.session.operation.endsAtLabel')}
              </div>
              <div className="mt-0.5 text-[14px] font-semibold num text-ink-900 leading-tight">
                {formatGregorian(locale, rentalEnd, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </div>
              <div className="mt-1 text-[10.5px] text-ink-400">
                {t('merchant.session.operation.endsAtHint')}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <FormField label={t('merchant.session.operation.categoryLabel')} required>
              <Select
                value={operation.category}
                onChange={(e) =>
                  setOperation({ category: e.target.value as RentalCategoryDB })
                }
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(CATEGORY_LABEL_KEYS[c])}
                  </option>
                ))}
              </Select>
              {merchantPrimaryCategory && operation.category !== merchantPrimaryCategory && (
                <div className="mt-1 text-[10.5px] text-ink-400">
                  {t('merchant.session.operation.categoryHint')}
                </div>
              )}
            </FormField>
            <FormField label={t('merchant.session.operation.daysLabel')} required>
              <NumericField
                inputMode="numeric"
                value={operation.rentalDays}
                onValueChange={(v) => setOperation({ rentalDays: v })}
              />
            </FormField>
          </div>

          {/* Pricing model — daily (rate × days) or one total amount.
              Switching models only changes WHICH field feeds the
              calculation; the other field is ignored everywhere, so a
              stale value can never leak into the offer. 'total' pricing
              forces the fixed late fee (no daily rate to multiply). */}
          <FormField
            label={t('merchant.session.operation.pricingTypeLabel')}
            required
            hint={
              operation.pricingType === 'total'
                ? t('merchant.session.operation.pricingTotalHint')
                : t('merchant.session.operation.pricingDailyHint')
            }
          >
            <ModeToggle<PricingType>
              value={operation.pricingType}
              options={[
                { value: 'daily', label: t('merchant.session.operation.pricingDaily') },
                { value: 'total', label: t('merchant.session.operation.pricingTotal') },
              ]}
              onChange={(v) =>
                setOperation({
                  pricingType: v,

                })
              }
            />
          </FormField>

          <div className="grid grid-cols-2 gap-3">
            {operation.pricingType === 'total' ? (
              <FormField
                label={t('merchant.session.operation.totalAmountLabel')}
                required
                hint={t('merchant.session.operation.totalAmountHint')}
              >
                <NumericField
                  inputMode="decimal"
                  digitsOnly="decimal"
                  value={operation.totalRentalAmount}
                  onValueChange={(v) => setOperation({ totalRentalAmount: v })}
                  placeholder="0"
                  trailing={
                    <span className="text-ink-400 text-[12px] font-medium">
                      {t('common.sar')}
                    </span>
                  }
                />
              </FormField>
            ) : (
              <FormField label={t('merchant.session.operation.rateLabel')} required>
                <NumericField
                  inputMode="decimal"
                  digitsOnly="decimal"
                  value={operation.dailyRate}
                  onValueChange={(v) => setOperation({ dailyRate: v })}
                  trailing={
                    <span className="text-ink-400 text-[12px] font-medium">
                      {t('common.sar')}
                    </span>
                  }
                />
              </FormField>
            )}
            <FormField
              label={t('merchant.session.operation.itemValueLabel')}
              required
              hint={t('merchant.session.operation.itemValueHint')}
            >
              <NumericField
                inputMode="decimal"
                digitsOnly="decimal"
                value={operation.originalItemValue}
                onValueChange={(v) => setOperation({ originalItemValue: v })}
                placeholder="0"
                trailing={
                  <span className="text-ink-400 text-[12px] font-medium">
                    {t('common.sar')}
                  </span>
                }
              />
            </FormField>
          </div>

          {/* Two amounts — kept visually distinct so the merchant sees
              the rental fee separate from the original item value. */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-4 py-3">
              <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-500">
                {t('merchant.session.operation.rentalAmountLabel')}
              </div>
              <div className="mt-0.5 editorial-title text-[18px] num text-ink-900 leading-none">
                {formatCurrency(rentalAmount)}
              </div>
              <div className="mt-1 text-[10.5px] text-ink-400">
                {operation.pricingType === 'total'
                  ? t('merchant.session.operation.rentalAmountTotalHint')
                  : t('merchant.session.operation.rentalAmountHint')}
              </div>
            </div>
            <div className="rounded-xl2 bg-lavender-50/60 ring-1 ring-lavender-200/60 px-4 py-3">
              <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-lavender-700">
                {t('merchant.session.operation.itemValueTileLabel')}
              </div>
              <div className="mt-0.5 editorial-title text-[18px] num text-ink-900 leading-none">
                {formatCurrency(originalItemValue)}
              </div>
              <div className="mt-1 text-[10.5px] text-lavender-700/80">
                {t('merchant.session.operation.itemValueTileHint')}
              </div>
            </div>
          </div>

          {error && (
            <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
              {error}
            </div>
          )}

          <Button
            variant="primary"
            size="lg"
            block
            onClick={onContinue}
            loading={loading}
            disabled={
              !operation.itemName.trim() ||
              !pricingAmountValid(operation) ||
              !(Number(operation.rentalDays) >= 1) ||
              !(Number(operation.originalItemValue) > 0) ||
              startInvalid ||
              startPast ||
              !rentalEnd ||
              (rentalEnd?.getTime() ?? 0) <= (parsedStart?.getTime() ?? 0)
            }
          >
            {t('merchant.session.operation.continueCta')}
          </Button>
        </div>
      )}
    </StepShell>
  );
}

// ---------------------------------------------------------------------

function EligibilityCard({
  t,
  verdict,
  issuing,
  issueError,
  issueDisabled,
  active,
  locked,
  onIssue,
  onReduce,
  onCancel,
}: {
  t: (k: string) => string;
  verdict: EligibilityVerdict;
  rentalAmount: number;
  originalItemValue: number;
  formatCurrency: (n: number) => string;
  issuing: boolean;
  issueError: string | null;
  issueDisabled: boolean;
  active: boolean;
  locked: boolean;
  onIssue: () => void;
  onReduce: () => void;
  onCancel: () => void;
}) {
  // Merchant-facing outcome only. No customer financial figures.
  const outcome: 'approved' | 'insufficient' | 'review' =
    verdict.status === 'approved'
      ? 'approved'
      : verdict.status === 'insufficient'
        ? 'insufficient'
        : 'review';

  const tone =
    outcome === 'approved' ? 'success' : outcome === 'insufficient' ? 'danger' : 'warn';

  return (
    <StepShell
      number={3}
      title={t('merchant.session.eligibility.title')}
      hint={!active && !locked ? t('merchant.session.eligibility.hint') : undefined}
      active={active}
      locked={locked}
    >
      {(active || locked) && (
        <div className="space-y-3">
          <div
            className={cn(
              'rounded-xl2 px-4 py-3.5 ring-1 flex items-center gap-3',
              tone === 'success' && 'bg-success-50 ring-success-500/20 text-success-700',
              tone === 'danger' && 'bg-danger-50 ring-danger-500/20 text-danger-700',
              tone === 'warn' && 'bg-warn-50 ring-warn-500/20 text-warn-700',
            )}
          >
            <span
              className={cn(
                'h-9 w-9 shrink-0 rounded-xl grid place-items-center ring-1 bg-white',
                tone === 'success' && 'text-success-600 ring-success-500/20',
                tone === 'danger' && 'text-danger-600 ring-danger-500/20',
                tone === 'warn' && 'text-warn-600 ring-warn-500/20',
              )}
            >
              {outcome === 'approved' ? <BadgeCheckIcon size={16} /> : <ClockIcon size={16} />}
            </span>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold">
                {t(`merchant.session.eligibility.verdict.${outcome}`)}
              </div>
              {/* The eligible (approved) state needs no helper line — the
                  status + badge + CTA are self-explanatory. Insufficient /
                  review keep their guidance. */}
              {outcome !== 'approved' && (
                <div className="mt-0.5 text-[12px] opacity-80 leading-relaxed">
                  {t(`merchant.session.eligibility.verdict.${outcome}Hint`)}
                </div>
              )}
            </div>
          </div>

          {active && outcome === 'approved' && (
            <>
              {issueError && (
                <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
                  {issueError}
                </div>
              )}
              <Button
                variant="primary"
                size="lg"
                block
                onClick={onIssue}
                loading={issuing}
                disabled={issuing || issueDisabled}
                leading={<DocIcon size={16} />}
              >
                {t('merchant.session.eligibility.issuePackageCta')}
              </Button>
            </>
          )}

          {active && outcome === 'insufficient' && (
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="md" onClick={onReduce}>
                {t('merchant.session.eligibility.reduceCta')}
              </Button>
              <Button variant="ghost" size="md" onClick={onCancel}>
                {t('merchant.session.eligibility.cancelCta')}
              </Button>
            </div>
          )}

          {active && outcome === 'review' && (
            <div className="grid grid-cols-1">
              <Button variant="ghost" size="md" onClick={onCancel}>
                {t('merchant.session.eligibility.cancelCta')}
              </Button>
            </div>
          )}
        </div>
      )}
    </StepShell>
  );
}

// ---------------------------------------------------------------------
// Contract overrides — clamp helpers
// ---------------------------------------------------------------------

/** Penalty inputs valid for the ACTIVE modes only — inactive-mode
 *  fields are ignored so stale values never block or leak through.
 *  Percentage late fees require an explicit percent in (0, 100] —
 *  never a silent default (the DB percentage-bounds constraint
 *  enforces the same fraction range). */
function penaltyConfigValid(draft: OperationDraft): boolean {
  if (draft.damageChargeType === 'fixed') {
    if (draft.damageFixedAmount.trim() === '' || !(Number(draft.damageFixedAmount) >= 0)) {
      return false;
    }
  }
  if (draft.lateFeeType === 'percentage') {
    const pct = latePercentValue(draft.lateFeePercent);
    if (draft.lateFeePercent.trim() === '' || !(pct > 0 && pct <= 100)) return false;
  }
  if (draft.lateFeeType === 'fixed') {
    if (draft.lateFeeFixedAmount.trim() === '' || !(Number(draft.lateFeeFixedAmount) >= 0)) {
      return false;
    }
  }
  return true;
}

function clampLightFraction(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0.3;
  // Input is in PERCENT (0..100). Convert to fraction (0..1) and clamp.
  return Math.min(Math.max(n / 100, 0.01), 1);
}

/** Merchant-entered late percent, verbatim — NO silent default.
 *  Invalid input resolves to 0, which validation refuses. */
function latePercentValue(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The value persisted in rental_invoices.late_return_multiplier:
 *  percentage rows store the FRACTION of the rental price
 *  (20260502130100); for fixed rows the column is ignored, so the
 *  legacy schema default keeps the NOT NULL + (>0) checks satisfied. */
function storedLateMultiplier(cfg: PricingConfig): number {
  return cfg.lateFeeType === 'percentage' ? cfg.lateFeePercent / 100 : 1.5;
}

// ---------------------------------------------------------------------
// ContractCard — merchant-side contract preparation + preview.
// Sits between Eligibility and Issued. Shows a small editable form for
// the two adjustable terms (light damage % and late return multiplier)
// followed by a live preview of every clause the customer will see.
// The "Issue rental package" CTA actually creates the invoice + items,
// passing the overrides through createInvoiceWithItems.
// ---------------------------------------------------------------------

function ContractCard({
  t,
  dir,
  operation,
  setOperation,
  merchant,
  rentalAmount,
  originalItemValue,
  formatCurrency,
  active,
  locked,
  issuing,
  issueError,
  issueDisabled,
  onIssue,
  identityMode,
  onRetryIdentityMode,
}: {
  t: (k: string, p?: Record<string, string | number>) => string;
  dir: 'rtl' | 'ltr';
  operation: OperationDraft;
  setOperation: (patch: Partial<OperationDraft>) => void;
  merchant: MerchantRow | null;
  rentalAmount: number;
  originalItemValue: number;
  formatCurrency: (n: number) => string;
  active: boolean;
  locked: boolean;
  issuing: boolean;
  issueError: string | null;
  issueDisabled: boolean;
  onIssue: () => void;
  /** 'field': the merchant enters the identity number (verification
   *  off). 'nafath': no field — the customer verifies through Nafath
   *  at acceptance. 'unknown': the switch could not be read. */
  identityMode: 'field' | 'nafath' | 'unknown';
  onRetryIdentityMode: () => void;
}) {
  const { locale } = useI18n();
  // ONE config drives the preview tiles, the clause preview, and the
  // eventual payload — the same helpers the customer-facing template
  // uses (src/lib/pricing), so nothing here can drift from what the
  // customer approves.
  const cfg = draftPricingConfig(operation);
  const days = cfg.rentalDays;
  const dailyRate = cfg.pricingType === 'daily' ? cfg.dailyRate : 0;
  const lightFrac = cfg.lightDamageFraction;
  const lateMult = storedLateMultiplier(cfg);
  // Contract-scoped identity: required to issue. Inline error appears
  // once the merchant has typed something that can't be a valid ID.
  const idCheck = classifyNationalId(operation.lesseeNationalId);
  const idInvalid =
    operation.lesseeNationalId.length > 0 && idCheck.kind !== 'valid';

  // Synthesize the minimum invoice/items shape the template needs so
  // we can preview the EXACT clauses the customer will receive.
  const previewClauses = buildContractFromTemplate({
    invoice: {
      // Only the fields the template touches need real values; the
      // rest are filled with safe placeholders.
      id: 'preview',
      invoice_number: 'PREVIEW',
      merchant_id: merchant?.id ?? 'preview',
      branch_id: null,
      customer_user_id: 'preview',
      subtotal_amount: rentalAmount,
      tax_amount: 0,
      security_deposit: 0,
      total_amount: rentalAmount,
      original_item_value: originalItemValue,
      light_damage_fraction: lightFrac,
      late_return_multiplier: lateMult,
      pricing_type: cfg.pricingType,
      damage_charge_type: cfg.damageChargeType,
      damage_fixed_amount:
        cfg.damageChargeType === 'fixed' ? cfg.damageFixedAmount : null,
      late_fee_type: cfg.lateFeeType,
      late_fee_fixed_amount:
        cfg.lateFeeType === 'fixed' ? cfg.lateFeeFixedAmount : null,
      status: 'issued',
      issued_at: new Date().toISOString(),
      expires_at: null,
      starts_at: null,
      lessee_national_id: null,
      scan_token: null,
      notes: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    items: [
      {
        id: 'preview-item',
        invoice_id: 'preview',
        position: 0,
        item_name: operation.itemName,
        category: operation.category,
        size_label: null,
        color: null,
        daily_rate: dailyRate,
        rental_days: days,
        subtotal: rentalAmount,
        replacement_value: originalItemValue,
        notes: null,
        created_at: new Date().toISOString(),
      },
    ],
    merchant: merchant ?? null,
    pickupDate: new Date().toISOString(),
    returnDate: new Date(Date.now() + days * 86_400_000).toISOString(),
    durationDays: days,
    lightDamageFraction: lightFrac,
    // With identity verification on, the contract formed at acceptance
    // is a Nafath-verified one: preview the clause it will carry.
    nafathVerified: identityMode === 'nafath',
  }).clauses;

  const lightDamageAmount = computeLightDamageCharge(cfg);
  const latePerDay = computeLateFeePerDay(cfg);

  return (
    <StepShell
      number={4}
      title={t('merchant.session.contract.title')}
      hint={!active && !locked ? t('merchant.session.contract.hint') : undefined}
      active={active}
      locked={locked}
    >
      {(active || locked) && (
        <div className="space-y-4">
          {/* Contract-scoped customer National ID — recorded on THIS
              offer only (never on the customer's account). The customer
              reviews the value before approving the contract. */}
          {active && identityMode === 'nafath' && (
            <div
              data-testid="session-nafath-line"
              className="rounded-xl2 bg-lavender-50 ring-1 ring-lavender-200 px-3.5 py-3 text-[12.5px] text-ink-700 leading-relaxed flex items-start gap-2"
            >
              <ShieldIcon size={15} className="mt-0.5 shrink-0 text-lavender-700" />
              <span>{t('idv.merchant.sessionLine')}</span>
            </div>
          )}
          {active && identityMode === 'unknown' && (
            <div
              role="alert"
              data-testid="session-identity-unknown"
              className="rounded-xl2 bg-warn-50 ring-1 ring-warn-500/25 px-3.5 py-3 text-[12.5px] text-warn-700 leading-relaxed space-y-2"
            >
              <div>{t('idv.merchant.configUnavailable')}</div>
              <button
                type="button"
                onClick={onRetryIdentityMode}
                className="font-bold underline underline-offset-2"
              >
                {t('idv.merchant.retryConfig')}
              </button>
            </div>
          )}
          {active && identityMode === 'field' && (
            <FormField
              label={t('merchant.session.contract.nationalIdLabel')}
              required
              hint={!idInvalid ? t('merchant.session.contract.nationalIdHint') : undefined}
              error={idInvalid ? t('merchant.session.contract.nationalIdInvalid') : undefined}
            >
              <Input
                inputMode="numeric"
                dir="ltr"
                placeholder="10 ×"
                value={operation.lesseeNationalId}
                onChange={(e) =>
                  setOperation({
                    lesseeNationalId: normalizeDigits(e.target.value)
                      .replace(/\D/g, '')
                      .slice(0, 10),
                  })
                }
                maxLength={10}
                invalid={idInvalid}
                leading={<UserIcon size={14} className="text-lavender-600" />}
                className="num tracking-[0.2em] text-left"
                autoComplete="off"
              />
            </FormField>
          )}

          {/* Adjustable terms */}
          {active && (
            <section className="rounded-xl2 bg-canvas-100/60 ring-1 ring-canvas-200 p-4 space-y-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-500">
                {t('merchant.session.contract.adjustableTitle')}
              </div>

              {/* Light damage — percentage of item value OR a fixed SAR
                  amount. Only the active mode's field renders, so a
                  stale value in the other mode can never be sent. */}
              <FormField label={t('merchant.session.contract.damageTypeLabel')}>
                <ModeToggle<DamageChargeType>
                  value={operation.damageChargeType}
                  options={[
                    { value: 'percentage', label: t('merchant.session.contract.damagePercentOption') },
                    { value: 'fixed', label: t('merchant.session.contract.damageFixedOption') },
                  ]}
                  onChange={(v) => setOperation({ damageChargeType: v })}
                />
              </FormField>
              {operation.damageChargeType === 'percentage' ? (
                <FormField label={t('merchant.session.contract.lightDamageLabel')}>
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={1}
                      max={100}
                      step={1}
                      value={operation.lightDamagePercent}
                      onChange={(e) =>
                        setOperation({ lightDamagePercent: e.target.value })
                      }
                    />
                    <span className="text-[12px] font-semibold text-ink-500 num">
                      {t('merchant.session.contract.lightDamageUnit')}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-ink-500 leading-relaxed">
                    {t('merchant.session.contract.lightDamageHint')}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-700 num">
                    {t('merchant.session.contract.lightDamagePreview', {
                      amount: formatCurrency(lightDamageAmount),
                    })}
                  </div>
                </FormField>
              ) : (
                <FormField label={t('merchant.session.contract.damageFixedLabel')}>
                  <NumericField
                    inputMode="decimal"
                    digitsOnly="decimal"
                    value={operation.damageFixedAmount}
                    onValueChange={(v) => setOperation({ damageFixedAmount: v })}
                    placeholder="0"
                    trailing={
                      <span className="text-ink-400 text-[12px] font-medium">
                        {t('common.sar')}
                      </span>
                    }
                  />
                  <div className="mt-1 text-[11px] text-ink-500 leading-relaxed">
                    {t('merchant.session.contract.damageFixedHint')}
                  </div>
                </FormField>
              )}

              {/* Late return — exactly two rules, both valid under
                  either pricing model: a PERCENTAGE of the rental
                  price per late day, or a fixed SAR amount per late
                  day. No pre-filled value: the merchant states the
                  rule explicitly, and the explanation line spells out
                  the resulting per-day amount. */}
              <FormField label={t('merchant.session.contract.lateTypeLabel')}>
                <ModeToggle<LateFeeType>
                  value={operation.lateFeeType}
                  options={[
                    { value: 'percentage', label: t('merchant.session.contract.latePercentOption') },
                    { value: 'fixed', label: t('merchant.session.contract.lateFixedOption') },
                  ]}
                  onChange={(v) => setOperation({ lateFeeType: v })}
                />
              </FormField>
              {operation.lateFeeType === 'percentage' ? (
                <FormField label={t('merchant.session.contract.latePercentLabel')}>
                  <NumericField
                    inputMode="decimal"
                    digitsOnly="decimal"
                    value={operation.lateFeePercent}
                    onValueChange={(v) => setOperation({ lateFeePercent: v })}
                    placeholder="20"
                    trailing={
                      <span className="text-ink-400 text-[12px] font-medium num">%</span>
                    }
                  />
                  <div className="mt-1 text-[11px] text-ink-500 leading-relaxed">
                    {t('merchant.session.contract.latePercentHint')}
                  </div>
                  {latePercentValue(operation.lateFeePercent) > 0 && (
                    <div className="mt-0.5 text-[11.5px] text-ink-700 leading-relaxed">
                      {t('merchant.session.contract.lateExplainPercent', {
                        pct: latePercentValue(operation.lateFeePercent),
                        amount: formatCurrency(latePerDay),
                      })}
                    </div>
                  )}
                </FormField>
              ) : (
                <FormField label={t('merchant.session.contract.lateFixedLabel')}>
                  <NumericField
                    inputMode="decimal"
                    digitsOnly="decimal"
                    value={operation.lateFeeFixedAmount}
                    onValueChange={(v) => setOperation({ lateFeeFixedAmount: v })}
                    placeholder="0"
                    trailing={
                      <span className="text-ink-400 text-[12px] font-medium">
                        {t('common.sar')}
                      </span>
                    }
                  />
                  <div className="mt-1 text-[11px] text-ink-500 leading-relaxed">
                    {t('merchant.session.contract.lateFixedHint')}
                  </div>
                  {operation.lateFeeFixedAmount.trim() !== '' && (
                    <div className="mt-0.5 text-[11.5px] text-ink-700 leading-relaxed">
                      {t('merchant.session.contract.lateExplainFixed', {
                        amount: formatCurrency(latePerDay),
                      })}
                    </div>
                  )}
                </FormField>
              )}
            </section>
          )}

          {/* Quick summary tiles */}
          <div className="grid grid-cols-2 gap-2">
            <PreviewTile
              label={t('merchant.session.contract.summary.rentalPeriod')}
              value={t('merchant.session.contract.summary.rentalPeriodValue', { days })}
            />
            <PreviewTile
              label={t('merchant.session.contract.summary.rentalFee')}
              value={formatCurrency(rentalAmount)}
            />
            <PreviewTile
              label={t('merchant.session.contract.summary.itemValue')}
              value={formatCurrency(originalItemValue)}
            />
            <PreviewTile
              label={t('merchant.session.contract.summary.lightDamage')}
              value={formatCurrency(lightDamageAmount)}
            />
            <PreviewTile
              label={t('merchant.session.contract.summary.fullDamage')}
              value={formatCurrency(originalItemValue)}
            />
            <PreviewTile
              label={t('merchant.session.contract.summary.lateReturnPerDay')}
              value={formatCurrency(latePerDay)}
            />
          </div>

          {/* Full preview clauses */}
          <section className="rounded-xl2 bg-white hairline shadow-soft p-4">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-lavender-700">
              {t('merchant.session.contract.previewTitle')}
            </div>
            <div className="mt-0.5 text-[11.5px] text-ink-500 leading-relaxed">
              {t('merchant.session.contract.previewSubtitle')}
            </div>
            <ol className="mt-3 space-y-3">
              {previewClauses.map((c) => (
                <li key={c.id}>
                  <div className="text-[11.5px] font-semibold text-ink-900 tracking-tight">
                    {c.title[locale]}
                  </div>
                  <div className="mt-0.5 text-[12px] text-ink-600 leading-relaxed">
                    {c.body[locale]}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {active && (
            <>
              {issueError && (
                <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
                  {issueError}
                </div>
              )}
              <Button
                variant="primary"
                size="lg"
                block
                onClick={onIssue}
                loading={issuing}
                disabled={
                  issuing ||
                  issueDisabled ||
                  identityMode === 'unknown' ||
                  (identityMode === 'field' && idCheck.kind !== 'valid') ||
                  !penaltyConfigValid(operation)
                }
                leading={<DocIcon size={16} />}
              >
                {t('merchant.session.contract.issuePackageCta', {
                  amount: formatCurrency(rentalAmount),
                })}
              </Button>
            </>
          )}
        </div>
      )}
    </StepShell>
  );
}

function PreviewTile({
  label,
  value,
}: {
  label: ReactNode;
  value: ReactNode;
}) {
  return (
    <div className="rounded-xl bg-white hairline px-3 py-2.5">
      <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-400 truncate">
        {label}
      </div>
      <div className="mt-0.5 text-[13.5px] font-bold text-ink-900 num truncate">
        {value}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Handoff — the in-store session is over; the documented journey begins.
// This card names that transition explicitly.
// ---------------------------------------------------------------------

function HandoffCard({
  t,
  invoice,
  renter,
  navigate,
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  dir: 'ltr' | 'rtl';
  invoice: RentalInvoiceRow;
  renter: ProfileRow | null;
  navigate: (path: string) => void;
}) {
  // Design M11 — centered success layout. Real invoice reference only;
  // the approved four-stage journey with stage 2 (مراجعة العميل)
  // current. No payment / note / Nafath mentions.
  const { locale } = useI18n();
  const STAGE_KEYS = [
    'journey.stages.request',
    'journey.stages.review',
    'journey.stages.started',
    'journey.stages.closure',
  ];
  const CURRENT = 1; // stage 2 of 4 — customer review
  return (
    <div className="flex flex-col items-center pt-6 animate-reveal-up">
      <span className="h-[84px] w-[84px] rounded-full bg-green-700 text-white grid place-items-center ring-[14px] ring-green-50">
        <CheckIcon size={34} strokeWidth={2.5} />
      </span>
      <h3 className="mt-6 text-[21px] font-bold text-navy-700 text-center">
        {t('merchant.session.handoff.title')}
      </h3>
      <p className="mt-2 text-[13.5px] text-ink-600 text-center leading-[1.9] max-w-[280px]">
        {renter?.full_name
          ? t('merchant.session.handoff.bodyNamed', { name: renter.full_name })
          : t('merchant.session.handoff.body')}
      </p>
      {/* System one-hour expiry (20260502123800) — the merchant sees
          the same persisted deadline the customer sees. */}
      {formatValidUntil(invoice.expires_at, locale) && (
        <p className="mt-2 text-[12.5px] font-semibold text-warn-700 num text-center">
          {t('merchant.session.handoff.validUntil', {
            dateTime: formatValidUntil(invoice.expires_at, locale)!,
          })}
        </p>
      )}

      {/* Reference card: request number + review chip + stage dots */}
      <div className="mt-5 w-full rounded-[14px] bg-white ring-1 ring-beige-200 p-[18px]">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11.5px] text-ink-500">
              {t('merchant.session.handoff.requestNumberLabel')}
            </div>
            <div className="mt-0.5 text-[14px] font-bold num truncate" dir="ltr">
              {invoice.invoice_number}
            </div>
          </div>
          <span className="shrink-0 rounded-full bg-warn-50 text-warn-600 px-3 py-1.5 text-[11.5px] font-bold">
            {t('merchant.session.handoff.statusChip')}
          </span>
        </div>
        <div className="mt-4 flex items-center" aria-hidden>
          {STAGE_KEYS.map((_, i) => (
            <span key={i} className="contents">
              <span
                className={cn(
                  'shrink-0 rounded-full',
                  i < CURRENT
                    ? 'h-3 w-3 bg-green-700'
                    : i === CURRENT
                      ? 'h-4 w-4 bg-white border-[3px] border-green-500'
                      : 'h-3 w-3 bg-navy-100/60',
                )}
              />
              {i < STAGE_KEYS.length - 1 && (
                <span
                  className={cn(
                    'flex-1 h-[2.5px]',
                    i < CURRENT ? 'bg-green-700' : 'bg-navy-100/60',
                  )}
                />
              )}
            </span>
          ))}
        </div>
        <div className="mt-2 text-[11.5px] font-semibold text-green-700">
          {t('merchant.session.handoff.stageLine', {
            current: CURRENT + 1,
            total: STAGE_KEYS.length,
            stage: t(STAGE_KEYS[CURRENT]),
          })}
        </div>
      </div>

      <button
        type="button"
        onClick={() => navigate('/merchant/rentals?filter=review')}
        className="mt-[18px] w-full h-13 rounded-xl2 bg-navy-700 text-white font-bold text-[14.5px] hover:bg-navy-800 transition-colors"
      >
        {t('merchant.session.handoff.viewRentals')}
      </button>
      <button
        type="button"
        onClick={() => navigate('/merchant/home')}
        className="mt-4 text-[13.5px] font-bold text-green-700 hover:text-green-800"
      >
        {t('merchant.session.handoff.doneCta')}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------
// Demo-mode fallback note: when supabaseConfigured is false, we still
// render a fully clickable flow using fixture data inside the action
// handlers (see handleLookupRenter / handleOperationContinue). This
// preserves the demo-safe behaviour pattern used elsewhere in the app.
// ---------------------------------------------------------------------

void InfoIcon; // keep imports stable when verifyNotFound copy moves around