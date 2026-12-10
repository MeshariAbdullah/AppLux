import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import {
  Button,
  Card,
  FormField,
  Input,
  NumericField,
  SaudiMobileField,
  Select,
  Textarea,
} from '@/components/ui';
import { ActivityPicker, type ActivityKey } from '@/components/merchant/ActivityPicker';
import { DocumentUploadField } from '@/components/merchant/DocumentUploadField';
import { translateAuthError } from '@/lib/errors';
import { logEvent } from '@/lib/observability/log';
import { useI18n, useT } from '@/lib/i18n';
import { useStore } from '@/lib/store';
import { normalizeDigits } from '@/lib/validation/customer';
import { normalizeMobile } from '@/lib/mobile';
import {
  registrationOtpState,
  RegistrationOtpError,
  sendRegistrationOtp,
  verifyRegistrationOtp,
} from '@/lib/otp/registration';
import {
  checkEmailAvailable,
  checkUnifiedNumberAvailable,
  checkUploadReceiptStatus,
  resendSignupConfirmation,
  signUpMerchant,
  useSupabaseAuth,
  verifyEmailOtp,
  type ReceiptStatus,
} from '@/lib/supabase';
import { classifyMerchantSignup } from '@/lib/auth/merchantSignupOutcome';
import { useAvailability } from '@/lib/auth/useAvailability';
import { cn } from '@/lib/cn';
import { formDraftKey, MERCHANT_REGISTRATION_DRAFT } from '@/lib/formDraft';
import { useFormDraft } from '@/lib/useFormDraft';
import { DraftRestoredNote } from '@/components/system/DraftRestoredNote';
import {
  ArrowIcon,
  BuildingIcon,
  CheckIcon,
  DocIcon,
  MapPinIcon,
  PlusIcon,
} from '@/components/icons';

/** HTTPS Google-Maps hosts — mirrors the server CHECK + trigger regex. */
const MAP_URL_RE =
  /^https:\/\/([a-z0-9-]+\.)*(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i;
const UNIFIED_RE = /^700\d{7}$/;

// =====================================================================
// Merchant registration — SEPARATE ACCOUNT from the start (merchant
// separation M2). Five steps: credentials → business → representative
// → branches (≥1) → review + consent. ONE auth.signUp call at final
// submission creates the auth account, the merchant/pending profile,
// the application, and the draft branches atomically (DB trigger
// 20260502122800). No customer account, no eligibility, no customer-
// area access. Auth metadata retains only {account_type, full_name} —
// the payload is stripped before the auth row is persisted.
//
// The pre-separation "signed-in customer applies" flow is REMOVED for
// new applications; legacy pending applications remain readable via
// /merchant/pending until the queue drains.
// =====================================================================

const CITY_KEYS = [
  'riyadh', 'jeddah', 'makkah', 'madinah', 'dammam', 'khobar', 'tabuk',
  'abha', 'taif', 'qassim', 'hail', 'najran', 'jazan', 'baha', 'yanbu',
] as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Consent is MANDATORY when (and only when) both production URLs are
// configured. Without them the consent row is absent entirely — never
// optional consent, never placeholder links (approved decision 8).
const TERMS_URL = (import.meta.env.VITE_TERMS_URL as string | undefined)?.trim() || '';
const PRIVACY_URL =
  (import.meta.env.VITE_PRIVACY_POLICY_URL as string | undefined)?.trim() || '';
const CONSENT_ENABLED = Boolean(TERMS_URL && PRIVACY_URL);

type BranchDraft = {
  key: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  mapUrl: string;
};

type Wizard = {
  email: string;
  password: string;
  confirmPassword: string;
  companyName: string;
  unifiedNumber: string;
  categories: string[];
  authorizedName: string;
  authorizedId: string;
  contactMobile: string;
  contactEmail: string;
  branches: BranchDraft[];
  docReceipt: string | null;
  docFileName: string;
  consent: boolean;
};

type FieldKey = keyof Omit<
  Wizard,
  'branches' | 'consent' | 'categories' | 'docReceipt' | 'docFileName'
>;
type BranchErrors = Partial<Record<'name' | 'city' | 'address' | 'phone' | 'mapUrl', string>>;
type Errors = Partial<Record<FieldKey, string>> & {
  branches?: Record<string, BranchErrors>;
  categories?: string;
  document?: string;
  consent?: string;
  form?: string;
};

let branchSeq = 0;
function newBranch(): BranchDraft {
  branchSeq += 1;
  return { key: `b${branchSeq}`, name: '', city: '', address: '', phone: '', mapUrl: '' };
}

// 6 steps: credentials → establishment → representative → branches →
// documents → review. Documents (Step 5) uploads the CR copy before the
// merchant can reach Review (Step 6).
const STEPS = [
  { titleKey: 'merchant.register.steps.credentials', subKey: 'merchant.register.steps.credentialsSub' },
  { titleKey: 'merchant.register.steps.company', subKey: 'merchant.register.steps.companySub' },
  { titleKey: 'merchant.register.steps.authorized', subKey: 'merchant.register.steps.authorizedSub' },
  { titleKey: 'merchant.register.steps.branches', subKey: 'merchant.register.steps.branchesSub' },
  { titleKey: 'merchant.register.steps.documents', subKey: 'merchant.register.steps.documentsSub' },
  { titleKey: 'merchant.register.steps.review', subKey: 'merchant.register.steps.reviewSub' },
] as const;
const DOCUMENTS_STEP = 4;
const REVIEW_STEP = 5;

/** Review-screen mask: first 2 + last 2 digits visible only. */
function maskNationalId(id: string): string {
  if (id.length < 5) return '••••••••••';
  return `${id.slice(0, 2)}••••••${id.slice(-2)}`;
}

export default function MerchantRegister() {
  const t = useT();
  const { dir } = useI18n();
  const navigate = useNavigate();
  const { submitMerchantApproval, updateMerchantDraft } = useStore();
  const supabaseAuth = useSupabaseAuth();
  const { configured, status, role, profile } = supabaseAuth;

  const [values, setValues] = useState<Wizard>(() => ({
    email: '', password: '', confirmPassword: '',
    companyName: '', unifiedNumber: '', categories: [],
    authorizedName: '', authorizedId: '', contactMobile: '', contactEmail: '',
    branches: [newBranch()],
    docReceipt: null, docFileName: '',
    consent: false,
  }));
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // Email-confirmation branch: signUp returned a genuinely new/unconfirmed
  // user (identities non-empty) but NO session → GoTrue emailed the 6-digit
  // code and we show the OTP screen (same template + flow as customers).
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const verifyingOtpRef = useRef(false);
  const [resent, setResent] = useState(false);

  // Local draft (Product Owner, 2026-12-10): the application being typed
  // survives leaving the app — every field and the step. Never the
  // password, its confirmation, a code or the uploaded document: a
  // restored application starts again at the credentials step (the
  // password is asked again) and the document is uploaded again.
  const appDraft = useFormDraft({
    spec: MERCHANT_REGISTRATION_DRAFT,
    key: formDraftKey(MERCHANT_REGISTRATION_DRAFT.form, 'anonymous'),
    values:
      submitted || awaitingConfirmation
        ? null
        : {
            step,
            email: values.email,
            companyName: values.companyName,
            unifiedNumber: values.unifiedNumber,
            categories: JSON.stringify(values.categories),
            authorizedName: values.authorizedName,
            authorizedId: values.authorizedId,
            contactMobile: values.contactMobile,
            contactEmail: values.contactEmail,
            branches: JSON.stringify(
              values.branches.map(({ name, city, address, phone, mapUrl }) => ({ name, city, address, phone, mapUrl })),
            ),
            consent: values.consent,
          },
    pristine: {
      step: 0,
      categories: '[]',
      branches: JSON.stringify([{ name: '', city: '', address: '', phone: '', mapUrl: '' }]),
      consent: false,
    },
    onRestore: (d) => {
      const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
      const parseList = <T,>(k: string, ok: (x: unknown) => x is T): T[] | null => {
        try {
          const v = JSON.parse(str(k) || 'null');
          return Array.isArray(v) && v.every(ok) ? v : null;
        } catch {
          return null;
        }
      };
      const categories = parseList('categories', (x): x is string => typeof x === 'string');
      const branches = parseList(
        'branches',
        (x): x is Omit<BranchDraft, 'key'> =>
          !!x && typeof x === 'object' &&
          ['name', 'city', 'address', 'phone', 'mapUrl'].every((f) => typeof (x as Record<string, unknown>)[f] === 'string'),
      );
      setValues((v) => ({
        ...v,
        email: str('email'),
        companyName: str('companyName'),
        unifiedNumber: str('unifiedNumber'),
        categories: categories ?? v.categories,
        authorizedName: str('authorizedName'),
        authorizedId: str('authorizedId'),
        contactMobile: str('contactMobile'),
        contactEmail: str('contactEmail'),
        branches: branches && branches.length ? branches.map((b) => ({ ...newBranch(), ...b })) : v.branches,
        consent: d.consent === true,
      }));
      // The password is never kept: back to the credentials step.
      setStep(0);
    },
  });

  // Shared server-authoritative availability (email + Unified Number),
  // cached per normalized value; demo mode resolves 'ok'. The Next button
  // is never disabled on `checking`, so a tap during a blur-probe is
  // never swallowed — goNext awaits the probe itself.
  const emailAvail = useAvailability(
    configured ? checkEmailAvailable : null,
    (v) => v.trim().toLowerCase(),
  );
  const unifiedAvail = useAvailability(
    configured ? checkUnifiedNumberAvailable : null,
    (v) => normalizeDigits(v).trim(),
  );
  // Latest field values, so a stale async verdict never overwrites a
  // newer value's error (requirement: stale responses must not win).
  const emailRef = useRef('');
  const unifiedRef = useRef('');
  emailRef.current = values.email;
  unifiedRef.current = values.unifiedNumber;

  const cities = useMemo(
    () => CITY_KEYS.map((c) => ({ key: c, label: t(`register.cities.${c}`) })),
    [t],
  );

  const onField =
    (key: FieldKey) =>
    (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      setValues((v) => ({ ...v, [key]: e.target.value }));
      if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
    };

  const patchBranch = (key: string, patch: Partial<BranchDraft>) => {
    setValues((v) => ({
      ...v,
      branches: v.branches.map((b) => (b.key === key ? { ...b, ...patch } : b)),
    }));
    if (errors.branches?.[key]) {
      setErrors((prev) => {
        const next = { ...(prev.branches ?? {}) };
        delete next[key];
        return { ...prev, branches: next };
      });
    }
  };

  const validateStep = (s: number): Errors => {
    const next: Errors = {};
    const req = t('merchant.register.errors.required');
    const v = values;
    if (s === 0) {
      if (!v.email.trim()) next.email = req;
      else if (!EMAIL_RE.test(v.email)) next.email = t('merchant.register.errors.email');
      if (!v.password) next.password = req;
      else if (v.password.length < 6)
        next.password = t('merchant.register.errors.passwordMin');
      if (v.confirmPassword !== v.password)
        next.confirmPassword = t('merchant.register.errors.passwordMismatch');
    }
    if (s === 1) {
      if (!v.companyName.trim()) next.companyName = req;
      if (!UNIFIED_RE.test(normalizeDigits(v.unifiedNumber).trim()))
        next.unifiedNumber = t('merchant.register.errors.unifiedNumber');
      if (v.categories.length < 1)
        next.categories = t('merchant.register.errors.categoryRequired');
    }
    if (s === 2) {
      if (!v.authorizedName.trim()) next.authorizedName = req;
      if (!/^[12]\d{9}$/.test(normalizeDigits(v.authorizedId).trim()))
        next.authorizedId = t('merchant.register.errors.authorizedId');
      if (!/^5\d{8}$/.test(v.contactMobile.trim()))
        next.contactMobile = t('merchant.register.errors.mobile');
      if (v.contactEmail.trim() && !EMAIL_RE.test(v.contactEmail))
        next.contactEmail = t('merchant.register.errors.email');
    }
    if (s === 3) {
      const branchErrs: Record<string, BranchErrors> = {};
      for (const b of v.branches) {
        const be: BranchErrors = {};
        if (!b.name.trim()) be.name = req;
        if (!b.city.trim()) be.city = req;
        if (!b.address.trim()) be.address = req;
        if (b.phone.trim() && !/^5\d{8}$/.test(b.phone.trim()))
          be.phone = t('merchant.register.errors.mobile');
        if (!MAP_URL_RE.test(b.mapUrl.trim()))
          be.mapUrl = t('merchant.register.errors.mapUrl');
        if (Object.keys(be).length) branchErrs[b.key] = be;
      }
      if (Object.keys(branchErrs).length) next.branches = branchErrs;
    }
    // Live mode requires the CR copy to be uploaded (server-confirmed)
    // before Review. Demo mode has no backend to upload to, so it is not
    // gated here.
    if (s === DOCUMENTS_STEP && configured && !v.docReceipt) {
      next.document = t('merchant.register.documents.required');
    }
    if (s === REVIEW_STEP && CONSENT_ENABLED && !v.consent) {
      next.consent = t('merchant.register.consent.required');
    }
    return next;
  };

  const stepHasErrors = (e: Errors) =>
    Object.values(e).some((x) =>
      typeof x === 'string' ? true : x && Object.keys(x).length > 0,
    );

  const submitLive = async () => {
    setSubmitting(true);
    setErrors((prev) => ({ ...prev, form: undefined }));
    // Race guards at the moment of submit — a conflict that appeared since
    // its step is sent back to THAT step, never a generic Review banner.
    // Email (→ Step 1):
    const emailPre = await emailAvail.probe(values.email);
    if (emailPre === 'taken') {
      returnToStep0EmailTaken();
      return;
    }
    // Unified Number (→ Step 2):
    const pre = await unifiedAvail.probe(values.unifiedNumber);
    if (pre === 'taken') {
      returnToStep2Taken();
      return;
    }
    if (pre === 'error') {
      setErrors({ form: t('merchant.register.errors.unifiedNumberCheckFailed') });
      setSubmitting(false);
      return;
    }
    // Document receipt (→ Step 5) — prove status BEFORE signup where the
    // safe endpoint can see it.
    {
      const status = await proveReceipt();
      if (status !== 'valid') {
        routeReceiptInvalid(status);
        return;
      }
    }
    try {
      const result = await signUpMerchant({
        email: values.email.trim(),
        password: values.password,
        application: {
          companyName: values.companyName.trim(),
          unifiedNumber: normalizeDigits(values.unifiedNumber).trim(),
          authorizedName: values.authorizedName.trim(),
          authorizedNationalId: normalizeDigits(values.authorizedId).trim(),
          categories: values.categories,
          contactMobile: values.contactMobile.trim(),
          contactEmail: values.contactEmail.trim() || undefined,
          branches: values.branches.map((b) => ({
            name: b.name.trim(),
            city: b.city.trim(),
            address: b.address.trim(),
            phone: b.phone.trim() || null,
            mapUrl: b.mapUrl.trim(),
          })),
          docReceipt: values.docReceipt ?? '',
        },
      });
      // NEVER claim a code was sent without proof. Mirror the customer
      // logic: session → done; identities non-empty → real code emailed →
      // OTP screen; otherwise the address is an already-CONFIRMED account
      // (Supabase obfuscated the signup, no email sent) → friendly error.
      const outcome = classifyMerchantSignup(result);
      if (outcome === 'active') {
        setSubmitted(true);
        navigate('/merchant/pending', { replace: true });
      } else if (outcome === 'confirm') {
        // The application + branches + document claim were created
        // atomically at signUp (trigger runs on the auth insert, before
        // confirmation); the OTP only confirms the email.
        setSubmitted(true);
        setAwaitingConfirmation(true);
        setSubmitting(false);
      } else {
        // Obfuscated duplicate — a CONFIRMED account already uses this
        // email; no auth row created, no email dispatched. Route back to
        // Step 1 with the email field flagged (not a Review banner).
        logEvent('auth_failure', 'warn', { op: 'merchant_sign_up_exists' });
        returnToStep0EmailTaken();
      }
    } catch (err) {
      const eMsg =
        err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
          ? ((err as { message: string }).message ?? '').toLowerCase()
          : '';
      logEvent('auth_failure', 'warn', { op: 'merchant_sign_up' }, err);
      // GoTrue flattens EVERY trigger failure (23505 unique, P0120 guard)
      // into one opaque "database error saving new user". The two
      // realistic causes after our client pre-validation are (a) a
      // Unified Number race and (b) an expired/invalid document receipt.
      // Disambiguate with a FRESH availability probe and route to the
      // exact responsible step — never a dead-end Review banner.
      if (eMsg.includes('database error saving new user')) {
        // Disambiguate with FRESH probes → route to the proven cause. Never
        // infer "receipt expired" from the opaque message alone.
        unifiedAvail.invalidate(values.unifiedNumber);
        if ((await unifiedAvail.probe(values.unifiedNumber)) === 'taken') {
          returnToStep2Taken();
          return;
        }
        const status = await proveReceipt();
        if (status !== 'valid') {
          routeReceiptInvalid(status);
          return;
        }
        // Neither the Unified Number nor the receipt is actually the
        // problem — an unknown trigger/DB failure. Do NOT mislabel it as
        // receipt expiry; show a generic retry and log a sanitized op id.
        logEvent('auth_failure', 'warn', { op: 'merchant_sign_up_db_error' });
        setErrors({ form: t('merchant.register.errors.submitUnexpected') });
        setSubmitting(false);
        return;
      }
      setErrors({ form: translateAuthError(err, t) });
      setSubmitting(false);
    }
  };

  const submitDemo = () => {
    // Demo store parity: feed the demo pipeline so MerchantPending's
    // demo view renders; no auth involved.
    updateMerchantDraft({
      companyName: values.companyName,
      commercialReg: normalizeDigits(values.unifiedNumber),
      authorizedName: values.authorizedName,
      authorizedId: values.authorizedId,
      iban: '',
      city: values.branches[0]?.city ?? '',
      address: values.branches[0]?.address ?? '',
      contactEmail: values.contactEmail || values.email,
      contactPhone: values.contactMobile,
      branches: values.branches.map((b, i) => ({
        id: `BR-${i + 1}`,
        name: b.name,
        city: b.city,
        address: b.address,
        phone: b.phone,
      })),
    });
    submitMerchantApproval();
    navigate('/merchant/pending', { replace: true });
  };

  // Scroll + focus the first invalid field of a step so the user lands
  // exactly on what to fix (approved UX rule).
  const focusFirstError = (s: number, errs: Errors) => {
    const focus = (id: string) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      (el as HTMLElement).focus?.();
    };
    if (s === 3 && errs.branches) {
      for (const b of values.branches) {
        const be = errs.branches[b.key];
        if (be) {
          const sub = (['name', 'city', 'address', 'phone', 'mapUrl'] as const).find((k) => be[k]);
          if (sub) return focus(`f-b-${b.key}-${sub}`);
        }
      }
    }
    const order: Record<number, Array<[keyof Errors | 'categories' | 'document', string]>> = {
      0: [['email', 'f-email'], ['password', 'f-password'], ['confirmPassword', 'f-confirmPassword']],
      1: [['companyName', 'f-companyName'], ['unifiedNumber', 'f-unifiedNumber'], ['categories', 'f-categories']],
      2: [['authorizedName', 'f-authorizedName'], ['authorizedId', 'f-authorizedId'], ['contactMobile', 'f-contactMobile'], ['contactEmail', 'f-contactEmail']],
      4: [['document', 'f-document']],
      5: [['consent', 'f-consent']],
    };
    for (const [k, id] of order[s] ?? []) {
      if ((errs as Record<string, unknown>)[k as string]) return focus(id);
    }
  };

  // Final-race helpers: bounce back to the RESPONSIBLE step with just
  // that field flagged. All other data + the document receipt stay in
  // component state, untouched.
  const returnToStep0EmailTaken = () => {
    setStep(0);
    setErrors({ email: t('merchant.register.errors.emailTaken') });
    setSubmitting(false);
    window.setTimeout(() => focusFirstError(0, { email: 'x' }), 60);
  };
  const returnToStep2Taken = () => {
    setStep(1);
    setErrors({ unifiedNumber: t('merchant.register.errors.unifiedNumberTaken') });
    setSubmitting(false);
    window.setTimeout(() => focusFirstError(1, { unifiedNumber: 'x' }), 60);
  };
  /** Route back to Step 5 with the copy that matches the PROVEN receipt
   *  status. Only ever called with a non-'valid' status. */
  const routeReceiptInvalid = (status: ReceiptStatus) => {
    setValues((v) => ({ ...v, docReceipt: null, docFileName: '' }));
    setStep(DOCUMENTS_STEP);
    setErrors({
      document: t(
        status === 'expired'
          ? 'merchant.register.documents.expired'
          : 'merchant.register.documents.invalid',
      ),
    });
    setSubmitting(false);
    window.setTimeout(() => focusFirstError(DOCUMENTS_STEP, { document: 'x' }), 60);
  };

  /** Prove the receipt's status server-side. A network failure returns
   *  'valid' so we never bounce the merchant to Step 5 without proof —
   *  the signup trigger stays the authority in that case. */
  const proveReceipt = async (): Promise<ReceiptStatus> => {
    if (!values.docReceipt) return 'missing';
    try {
      return await checkUploadReceiptStatus(values.docReceipt);
    } catch {
      return 'valid';
    }
  };

  // ------------------------------------------------------------------
  // Registration OTP (flag-gated; same backend + MSEGAT secrets as the
  // customer signup, role 'merchant'). Gates step 3 (authorized rep):
  // the contact mobile must be verified before advancing, and the
  // final submit re-checks the exact verified number.
  // ------------------------------------------------------------------
  // Fail closed: 'blocked' (a PROD build missing the provider flag)
  // refuses registration outright — it must NEVER fall back to a
  // direct signUp that skips the mandatory SMS verification.
  const regOtpState = registrationOtpState();
  const regOtpEnabled = configured && regOtpState === 'enabled';
  const regOtpBlocked = configured && regOtpState === 'blocked';
  const [regOtpStage, setRegOtpStage] = useState<'idle' | 'sent'>('idle');
  const [regOtpVerifiedFor, setRegOtpVerifiedFor] = useState<string | null>(null);
  const [regOtpCode, setRegOtpCode] = useState('');
  const [regOtpBusy, setRegOtpBusy] = useState(false);
  const [regOtpError, setRegOtpError] = useState<string | null>(null);
  const [regResendAt, setRegResendAt] = useState(0);
  const [regNowMs, setRegNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (regOtpStage !== 'sent') return;
    const id = window.setInterval(() => setRegNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [regOtpStage]);

  // Editing the number closes the panel; verification stays keyed to
  // the exact canonical mobile, so a changed number always re-verifies.
  useEffect(() => {
    setRegOtpStage('idle');
    setRegOtpCode('');
    setRegOtpError(null);
  }, [values.contactMobile]);

  const regOtpErrorMessage = (err: unknown): string => {
    if (err instanceof RegistrationOtpError) {
      switch (err.code) {
        case 'invalid_mobile':
          return t('merchant.register.errors.mobile');
        case 'invalid_email':
          return t('auth.errors.emailFormat');
        case 'email_taken':
          return t('auth.regOtp.errors.emailTaken');
        case 'mobile_taken':
          return t('auth.regOtp.errors.mobileTaken');
        case 'preflight_failed':
          return t('auth.regOtp.errors.preflight');
        case 'cooldown':
          return t('auth.regOtp.errors.cooldown');
        case 'send_limit':
          return t('auth.regOtp.errors.sendLimit');
        case 'no_active_challenge':
          return t('auth.regOtp.errors.expired');
        case 'too_many_attempts':
          return t('auth.regOtp.errors.tooManyAttempts');
        case 'otp_not_configured':
          return t('auth.regOtp.errors.notConfigured');
        case 'sms_send_failed':
          return t('auth.regOtp.errors.smsFailed');
        default:
          return t('auth.regOtp.errors.generic');
      }
    }
    return t('auth.regOtp.errors.generic');
  };

  const openRegOtp = async (canonical: string) => {
    setRegOtpBusy(true);
    setRegOtpError(null);
    try {
      // The signup email rides along for the server-side duplicate
      // preflight — a taken email is rejected here, before any SMS.
      await sendRegistrationOtp(canonical, 'merchant', values.email.trim());
      setRegOtpStage('sent');
      setRegResendAt(Date.now() + 60_000);
      setRegOtpCode('');
    } catch (err) {
      if (err instanceof RegistrationOtpError && err.code === 'cooldown') {
        // A live code already exists (e.g. after going back and
        // forward) — open the panel and let them type it.
        setRegOtpStage('sent');
        setRegResendAt(Date.now() + 60_000);
        setRegOtpError(regOtpErrorMessage(err));
      } else if (err instanceof RegistrationOtpError && err.code === 'email_taken') {
        // The signup email got taken since Step 1's availability check
        // — route back to the email field, same UX as every other
        // taken-email path. No SMS was sent, no challenge created.
        returnToStep0EmailTaken();
      } else {
        setRegOtpError(regOtpErrorMessage(err));
        setRegOtpStage('sent'); // keep the panel visible with the error
      }
    } finally {
      setRegOtpBusy(false);
    }
  };

  const onVerifyRegOtp = async () => {
    const n = normalizeMobile(values.contactMobile);
    if (regOtpBusy || submitting || !n) return;
    setRegOtpBusy(true);
    setRegOtpError(null);
    try {
      const ok = await verifyRegistrationOtp(n.canonical, regOtpCode);
      if (!ok) {
        setRegOtpError(t('auth.regOtp.errors.wrongCode'));
        return;
      }
      setRegOtpVerifiedFor(n.canonical);
      setRegOtpStage('idle');
      if (step === 2) setStep(3);
    } catch (err) {
      setRegOtpError(regOtpErrorMessage(err));
    } finally {
      setRegOtpBusy(false);
    }
  };

  const onResendRegOtp = async () => {
    const n = normalizeMobile(values.contactMobile);
    if (regOtpBusy || Date.now() < regResendAt || !n) return;
    setRegOtpBusy(true);
    setRegOtpError(null);
    try {
      await sendRegistrationOtp(n.canonical, 'merchant', values.email.trim());
      setRegResendAt(Date.now() + 60_000);
      setRegOtpCode('');
    } catch (err) {
      setRegOtpError(regOtpErrorMessage(err));
    } finally {
      setRegOtpBusy(false);
    }
  };

  const goNext = async () => {
    const e = validateStep(step);
    if (stepHasErrors(e)) {
      setErrors(e);
      focusFirstError(step, e);
      return;
    }
    // Step 1 (Credentials): signup-email availability before advancing.
    if (step === 0) {
      const verdict = await emailAvail.probe(values.email);
      if (verdict !== 'ok') {
        const withErr: Errors = {
          ...e,
          email:
            verdict === 'taken'
              ? t('merchant.register.errors.emailTaken')
              : t('merchant.register.errors.emailCheckFailed'),
        };
        setErrors(withErr);
        focusFirstError(0, withErr);
        return;
      }
    }
    // Step 2 (Establishment): Unified Number availability before advancing.
    if (step === 1) {
      const verdict = await unifiedAvail.probe(values.unifiedNumber);
      if (verdict !== 'ok') {
        const withErr: Errors = {
          ...e,
          unifiedNumber:
            verdict === 'taken'
              ? t('merchant.register.errors.unifiedNumberTaken')
              : t('merchant.register.errors.unifiedNumberCheckFailed'),
        };
        setErrors(withErr);
        focusFirstError(1, withErr);
        return;
      }
    }
    // Step 3 (Authorized rep): registration OTP gate — the contact
    // mobile must be verified before the wizard can advance.
    if (step === 2 && regOtpEnabled) {
      const n = normalizeMobile(values.contactMobile);
      if (n && regOtpVerifiedFor !== n.canonical) {
        if (regOtpStage !== 'sent') await openRegOtp(n.canonical);
        return;
      }
    }
    // Step 5 (Documents): confirm the quarantined receipt is still valid.
    if (step === DOCUMENTS_STEP && configured && values.docReceipt) {
      const status = await proveReceipt();
      if (status !== 'valid') {
        routeReceiptInvalid(status);
        return;
      }
    }
    if (step < STEPS.length - 1) {
      setStep((s) => s + 1);
      return;
    }
    if (submitting || submitted) return; // double-submit guard
    // FAIL CLOSED: this production build shipped without
    // VITE_REGISTRATION_OTP_PROVIDER — refuse with a clear
    // configuration error instead of silently bypassing the SMS gate.
    if (regOtpBlocked) {
      setErrors({ form: t('auth.regOtp.errors.buildMisconfigured') });
      return;
    }
    // Belt-and-suspenders: the account is never created without a
    // verified contact mobile while the flag is on (covers any path
    // back through the wizard that changed the number).
    if (regOtpEnabled) {
      const n = normalizeMobile(values.contactMobile);
      if (!n || regOtpVerifiedFor !== n.canonical) {
        setStep(2);
        if (n) await openRegOtp(n.canonical);
        return;
      }
    }
    if (configured) await submitLive();
    else submitDemo();
  };

  const goBack = () => {
    if (step === 0) {
      navigate(-1);
      return;
    }
    setStep((s) => s - 1);
  };

  // ---- signed-in interstitial (live mode) ----
  // A merchant account is created from a SIGNED-OUT state. Active
  // merchants go to their dashboard, pending ones to their status
  // page; anyone else must sign out first (approved: never reuse a
  // customer session for merchant onboarding).
  if (configured && status === 'authenticated') {
    if (role === 'merchant') {
      return (
        <Navigate
          to={profile?.account_status === 'active' ? '/merchant/home' : '/merchant/pending'}
          replace
        />
      );
    }
    return (
      <>
        <Header title={t('merchant.register.title')} showBack />
        <Screen width="narrow" className="bg-canvas">
          <Card padded className="text-center space-y-3">
            <div className="mx-auto h-11 w-11 rounded-xl bg-warn-50 text-warn-600 grid place-items-center ring-1 ring-warn-500/25">
              <BuildingIcon size={20} />
            </div>
            <div className="text-[15px] font-semibold text-ink-900">
              {t('merchant.register.signedIn.title')}
            </div>
            <p className="text-[12.5px] text-ink-500 leading-relaxed">
              {t('merchant.register.signedIn.body')}
            </p>
            <Button
              variant="primary"
              block
              onClick={() => {
                void supabaseAuth.signOut();
              }}
            >
              {t('merchant.register.signedIn.cta')}
            </Button>
          </Card>
        </Screen>
      </>
    );
  }

  // ---- email OTP-confirmation panel ----
  // The project's confirmation template renders {{ .Token }} (a 6-digit
  // code) — same as the customer flow — so the merchant enters the code
  // here. verifyEmailOtp yields a session → onAuthStateChange → the
  // authenticated guard above redirects to /merchant/pending.
  const verifyOtp = async () => {
    if (verifyingOtpRef.current) return;
    const token = normalizeDigits(otpCode.trim());
    if (!/^\d{6}$/.test(token)) {
      setOtpError(t('auth.verifyEmail.codeFormat'));
      return;
    }
    verifyingOtpRef.current = true;
    setVerifyingOtp(true);
    setOtpError(null);
    try {
      await verifyEmailOtp({ email: values.email.trim(), token });
      // Session propagates via onAuthStateChange; the guard navigates.
    } catch (err) {
      logEvent('auth_failure', 'warn', { op: 'merchant_verify_email_otp' }, err);
      setOtpError(translateAuthError(err, t));
      setVerifyingOtp(false);
      verifyingOtpRef.current = false;
    }
  };

  if (awaitingConfirmation) {
    return (
      <>
        <Header title={t('merchant.register.title')} />
        <Screen width="narrow" className="bg-canvas">
          <Card padded className="space-y-4">
            <div className="text-center space-y-2">
              <div className="mx-auto h-11 w-11 rounded-xl bg-lavender-50 text-lavender-700 grid place-items-center ring-1 ring-lavender-200">
                <CheckIcon size={20} />
              </div>
              <div className="text-[15px] font-semibold text-ink-900">
                {t('merchant.register.emailConfirm.title')}
              </div>
              <p className="text-[12.5px] text-ink-500 leading-relaxed">
                {t('merchant.register.emailConfirm.body')}{' '}
                <span className="font-semibold text-ink-800 break-all" dir="ltr">
                  {values.email.trim()}
                </span>
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void verifyOtp();
              }}
              noValidate
              className="space-y-3"
            >
              <FormField label={t('auth.verifyEmail.codeLabel')} error={otpError ?? undefined}>
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  dir="ltr"
                  className="num text-center tracking-[0.4em] text-[18px]"
                  placeholder="000000"
                  value={otpCode}
                  onChange={(e) => {
                    setOtpCode(normalizeDigits(e.target.value).replace(/\D/g, ''));
                    if (otpError) setOtpError(null);
                  }}
                  invalid={Boolean(otpError)}
                />
              </FormField>
              <Button
                type="submit"
                block
                loading={verifyingOtp}
                disabled={verifyingOtp || otpCode.length < 6}
                className="!bg-navy-700 hover:!bg-navy-800 active:!bg-navy-800"
              >
                {t('auth.verifyEmail.verifyCta')}
              </Button>
            </form>
            <button
              type="button"
              onClick={() => {
                resendSignupConfirmation(values.email.trim())
                  .then(() => {
                    setResent(true);
                    window.setTimeout(() => setResent(false), 3000);
                  })
                  .catch((err) => {
                    logEvent('auth_failure', 'warn', { op: 'merchant_resend_email_otp' }, err);
                  });
              }}
              className="w-full text-[13px] font-bold text-green-700 hover:text-green-800"
            >
              {resent
                ? t('merchant.register.emailConfirm.resent')
                : t('auth.verifyEmail.resendCta')}
            </button>
            <Link
              to="/merchant/login"
              className="block text-center text-[12.5px] text-ink-400 hover:text-ink-600"
            >
              {t('merchant.register.emailConfirm.toLogin')}
            </Link>
          </Card>
        </Screen>
      </>
    );
  }

  const current = STEPS[step];

  return (
    <>
      {/* M02–M06 header: back square, title, LTR step counter, then the
          five-segment progress bar (done = deep green, current = vibrant
          green, upcoming = neutral). */}
      <div className="bg-beige-100 px-5 pt-[calc(env(safe-area-inset-top)+16px)]">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={goBack}
            className="h-9 w-9 grid place-items-center rounded-[10px] bg-white text-navy-700 shadow-soft"
            aria-label={t('common.back')}
          >
            <ArrowIcon size={16} className={cn(dir === 'rtl' ? '' : 'rotate-180')} />
          </button>
          <h1 className="flex-1 text-[16px] font-bold text-navy-700">
            {t('merchant.register.title')}
          </h1>
          <span className="text-[12px] text-ink-500 num" dir="ltr">
            {step + 1} / {STEPS.length}
          </span>
        </div>
        <div
          className="mt-3.5 flex gap-1.5"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={step + 1}
          aria-valuetext={t('merchant.register.progress', { current: step + 1, total: STEPS.length })}
        >
          {STEPS.map((_, i) => (
            <span
              key={i}
              className={cn(
                'h-1 flex-1 rounded-full transition-colors',
                i < step ? 'bg-green-700' : i === step ? 'bg-green-500' : 'bg-navy-100/60',
              )}
            />
          ))}
        </div>
      </div>

      <Screen padded={false} className="bg-beige-100">
        <div className="container-narrow pt-5 pb-6 flex flex-col min-h-full">
          <div>
            <h1 className="text-[18px] font-bold text-navy-700">{t(current.titleKey)}</h1>
            <p className="mt-1 text-[12.5px] text-ink-500 leading-relaxed">{t(current.subKey)}</p>
          </div>

          <form
            className="mt-5 flex-1 flex flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              void goNext();
            }}
            noValidate
          >
            <div className="space-y-4">
          {appDraft.restored && step === 0 && <DraftRestoredNote withFiles onDismiss={appDraft.dismissRestored} />}
          {step === 0 && (
            <>
              <FormField
                label={t('merchant.register.email')}
                required
                error={errors.email}
                hint={
                  errors.email
                    ? undefined
                    : emailAvail.checking
                      ? t('merchant.register.emailChecking')
                      : undefined
                }
              >
                <Input
                  id="f-email"
                  type="email"
                  placeholder={t('merchant.register.emailPh')}
                  value={values.email}
                  onChange={onField('email')}
                  onBlur={() => {
                    const em = values.email.trim();
                    if (!EMAIL_RE.test(em)) return; // format handled on Next
                    void emailAvail.probe(em).then((verdict) => {
                      // Stale-guard: only apply if the field is unchanged.
                      if (emailRef.current.trim().toLowerCase() !== em.toLowerCase()) return;
                      if (verdict === 'taken')
                        setErrors((p) => ({ ...p, email: t('merchant.register.errors.emailTaken') }));
                      else if (verdict === 'error')
                        setErrors((p) => ({ ...p, email: t('merchant.register.errors.emailCheckFailed') }));
                    });
                  }}
                  invalid={Boolean(errors.email)}
                  autoComplete="email"
                />
              </FormField>
              <FormField label={t('merchant.register.password')} required error={errors.password}>
                <Input
                  id="f-password"
                  type="password"
                  value={values.password}
                  onChange={onField('password')}
                  invalid={Boolean(errors.password)}
                  autoComplete="new-password"
                />
              </FormField>
              <FormField
                label={t('merchant.register.confirmPassword')}
                required
                error={errors.confirmPassword}
              >
                <Input
                  id="f-confirmPassword"
                  type="password"
                  value={values.confirmPassword}
                  onChange={onField('confirmPassword')}
                  invalid={Boolean(errors.confirmPassword)}
                  autoComplete="new-password"
                />
              </FormField>
            </>
          )}

          {step === 1 && (
            <>
              <FormField label={t('merchant.register.companyName')} required error={errors.companyName}>
                <Input
                  id="f-companyName"
                  placeholder={t('merchant.register.companyNamePh')}
                  value={values.companyName}
                  onChange={onField('companyName')}
                  invalid={Boolean(errors.companyName)}
                  leading={<BuildingIcon size={16} />}
                />
              </FormField>
              <FormField
                label={t('merchant.register.unifiedNumber')}
                required
                error={errors.unifiedNumber}
                hint={
                  errors.unifiedNumber
                    ? undefined
                    : unifiedAvail.checking
                      ? t('merchant.register.unifiedNumberChecking')
                      : t('merchant.register.unifiedNumberHint')
                }
              >
                <NumericField
                  id="f-unifiedNumber"
                  maxDigits={10}
                  placeholder="700XXXXXXX"
                  value={values.unifiedNumber}
                  onValueChange={(next) => {
                    setValues((v) => ({ ...v, unifiedNumber: next }));
                    if (errors.unifiedNumber) setErrors((p) => ({ ...p, unifiedNumber: undefined }));
                  }}
                  onBlur={() => {
                    const num = normalizeDigits(values.unifiedNumber).trim();
                    if (!UNIFIED_RE.test(num)) return; // format handled on Next
                    void unifiedAvail.probe(num).then((verdict) => {
                      // Stale-guard: only apply if the field is unchanged.
                      if (normalizeDigits(unifiedRef.current).trim() !== num) return;
                      if (verdict === 'taken')
                        setErrors((p) => ({ ...p, unifiedNumber: t('merchant.register.errors.unifiedNumberTaken') }));
                      else if (verdict === 'error')
                        setErrors((p) => ({ ...p, unifiedNumber: t('merchant.register.errors.unifiedNumberCheckFailed') }));
                    });
                  }}
                  invalid={Boolean(errors.unifiedNumber)}
                />
              </FormField>
              {/* Multi-select store activities (≥1). */}
              <div id="f-categories" className="space-y-2">
                <div className="text-[13px] font-semibold text-ink-800">
                  {t('merchant.register.activities.title')}
                  <span className="ms-1 text-danger-500">*</span>
                </div>
                <p className="text-[12px] text-ink-400 leading-snug">
                  {t('merchant.register.activities.helper')}
                </p>
                <ActivityPicker
                  selected={values.categories}
                  invalid={Boolean(errors.categories)}
                  onToggle={(key: ActivityKey) => {
                    setValues((v) => ({
                      ...v,
                      categories: v.categories.includes(key)
                        ? v.categories.filter((c) => c !== key)
                        : [...v.categories, key],
                    }));
                    if (errors.categories) setErrors((p) => ({ ...p, categories: undefined }));
                  }}
                />
                {errors.categories && (
                  <div className="text-[12px] text-danger-600">{errors.categories}</div>
                )}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <FormField label={t('merchant.register.authorizedName')} required error={errors.authorizedName}>
                <Input
                  id="f-authorizedName"
                  placeholder={t('merchant.register.authorizedNamePh')}
                  value={values.authorizedName}
                  onChange={onField('authorizedName')}
                  invalid={Boolean(errors.authorizedName)}
                  autoComplete="name"
                />
              </FormField>
              <FormField label={t('merchant.register.authorizedId')} required error={errors.authorizedId}>
                <NumericField
                  id="f-authorizedId"
                  maxDigits={10}
                  placeholder={t('merchant.register.authorizedIdPh')}
                  value={values.authorizedId}
                  onValueChange={(next) => {
                    setValues((v) => ({ ...v, authorizedId: next }));
                    if (errors.authorizedId) setErrors((p) => ({ ...p, authorizedId: undefined }));
                  }}
                  invalid={Boolean(errors.authorizedId)}
                />
              </FormField>
              <FormField label={t('merchant.register.contactPhone')} required error={errors.contactMobile}>
                <SaudiMobileField
                  id="f-contactMobile"
                  value={values.contactMobile}
                  onValueChange={(next) => {
                    setValues((v) => ({ ...v, contactMobile: next }));
                    if (errors.contactMobile) setErrors((p) => ({ ...p, contactMobile: undefined }));
                  }}
                  invalid={Boolean(errors.contactMobile)}
                />
              </FormField>
              <FormField
                label={t('merchant.register.contactEmail')}
                error={errors.contactEmail}
                hint={!errors.contactEmail ? t('merchant.register.contactEmailHint') : undefined}
              >
                <Input
                  id="f-contactEmail"
                  type="email"
                  placeholder={values.email || t('merchant.register.contactEmailPh')}
                  value={values.contactEmail}
                  onChange={onField('contactEmail')}
                  invalid={Boolean(errors.contactEmail)}
                  autoComplete="email"
                />
              </FormField>

              {/* Registration OTP panel — the contact mobile must be
                  verified before the wizard advances (flag-gated). */}
              {regOtpEnabled && regOtpStage === 'sent' && (
                <div
                  className="rounded-xl2 bg-white ring-1 ring-beige-200 p-4 space-y-3"
                  aria-live="polite"
                >
                  <div className="text-[13.5px] font-bold text-ink-900">
                    {t('auth.regOtp.title')}
                  </div>
                  <p className="text-[12px] text-ink-500 leading-relaxed">
                    {t('auth.regOtp.body')}{' '}
                    <span className="num" dir="ltr">
                      {normalizeMobile(values.contactMobile)?.e164 ?? ''}
                    </span>
                  </p>
                  <div dir="ltr">
                    <Input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      placeholder="••••••"
                      value={regOtpCode}
                      onChange={(e) => {
                        setRegOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                        if (regOtpError) setRegOtpError(null);
                      }}
                      invalid={Boolean(regOtpError)}
                      className="num text-center"
                      style={{ letterSpacing: '0.3em' }}
                    />
                  </div>
                  {regOtpError && (
                    <div className="text-[12px] text-danger-700 leading-relaxed">{regOtpError}</div>
                  )}
                  <Button
                    type="button"
                    block
                    loading={regOtpBusy}
                    disabled={regOtpCode.length !== 6}
                    onClick={() => void onVerifyRegOtp()}
                    className="!bg-navy-700 hover:!bg-navy-800 active:!bg-navy-800"
                  >
                    {t('auth.regOtp.verifyCtaMerchant')}
                  </Button>
                  <button
                    type="button"
                    onClick={() => void onResendRegOtp()}
                    disabled={regOtpBusy || regNowMs < regResendAt}
                    className="w-full text-center text-[12.5px] font-bold text-green-700 hover:text-green-800 disabled:text-ink-300"
                  >
                    {regNowMs < regResendAt
                      ? t('auth.regOtp.resendIn', {
                          seconds: Math.max(1, Math.ceil((regResendAt - regNowMs) / 1000)),
                        })
                      : t('auth.regOtp.resendCta')}
                  </button>
                </div>
              )}
            </>
          )}

          {step === 3 && (
            <>
              <div className="space-y-4">
                {values.branches.map((b, idx) => {
                  const be: BranchErrors = errors.branches?.[b.key] ?? {};
                  return (
                    <Card key={b.key} padded className="space-y-3 rounded-[14px]">
                      {/* M05 branch-card header: green location badge +
                          branch label + red remove action. */}
                      <div className="flex items-center gap-3">
                        <span className="h-9 w-9 shrink-0 rounded-[10px] bg-green-50 text-green-700 grid place-items-center">
                          <MapPinIcon size={15} />
                        </span>
                        <div className="flex-1 text-[13.5px] font-bold text-navy-700 truncate">
                          {b.name.trim() ||
                            t('merchant.register.branchTitle', { index: idx + 1 })}
                        </div>
                        {values.branches.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setValues((v) => ({
                                ...v,
                                branches: v.branches.filter((x) => x.key !== b.key),
                              }))
                            }
                            className="text-[12.5px] font-bold text-danger-600 hover:underline"
                          >
                            {t('merchant.register.removeBranch')}
                          </button>
                        )}
                      </div>
                      <FormField label={t('merchant.register.branchName')} required error={be.name}>
                        <Input
                          id={`f-b-${b.key}-name`}
                          placeholder={t('merchant.register.branchNamePh')}
                          value={b.name}
                          onChange={(e) => patchBranch(b.key, { name: e.target.value })}
                          invalid={Boolean(be.name)}
                        />
                      </FormField>
                      <FormField label={t('merchant.register.branchCity')} required error={be.city}>
                        <Select
                          id={`f-b-${b.key}-city`}
                          value={b.city}
                          onChange={(e) => patchBranch(b.key, { city: e.target.value })}
                          invalid={Boolean(be.city)}
                        >
                          <option value="" disabled>
                            {t('merchant.register.cityPh')}
                          </option>
                          {cities.map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.label}
                            </option>
                          ))}
                        </Select>
                      </FormField>
                      <FormField label={t('merchant.register.branchAddress')} required error={be.address}>
                        <Textarea
                          id={`f-b-${b.key}-address`}
                          rows={2}
                          placeholder={t('merchant.register.addressPh')}
                          value={b.address}
                          onChange={(e) => patchBranch(b.key, { address: e.target.value })}
                          invalid={Boolean(be.address)}
                        />
                      </FormField>
                      <FormField label={t('merchant.register.branchPhone')} error={be.phone}>
                        <SaudiMobileField
                          id={`f-b-${b.key}-phone`}
                          value={b.phone}
                          onValueChange={(next) => patchBranch(b.key, { phone: next })}
                          invalid={Boolean(be.phone)}
                        />
                      </FormField>
                      <FormField
                        label={t('merchant.register.branchMapUrl')}
                        required
                        error={be.mapUrl}
                        hint={!be.mapUrl ? t('merchant.register.branchMapUrlHint') : undefined}
                      >
                        <Input
                          id={`f-b-${b.key}-mapUrl`}
                          type="url"
                          dir="ltr"
                          inputMode="url"
                          placeholder={t('merchant.register.branchMapUrlPh')}
                          value={b.mapUrl}
                          onChange={(e) => patchBranch(b.key, { mapUrl: e.target.value })}
                          invalid={Boolean(be.mapUrl)}
                          leading={<MapPinIcon size={15} />}
                          className="text-left"
                        />
                      </FormField>
                    </Card>
                  );
                })}
              </div>
              {/* M05 add action — green-tint pill on a dashed frame. */}
              <button
                type="button"
                onClick={() => setValues((v) => ({ ...v, branches: [...v.branches, newBranch()] }))}
                className={cn(
                  'flex w-full items-center justify-center gap-1.5 h-12 rounded-xl2',
                  'bg-green-50 text-green-700 font-bold text-[13.5px]',
                  'border-[1.5px] border-dashed border-green-200 hover:bg-green-100 transition-colors',
                )}
              >
                <PlusIcon size={15} />
                {t('merchant.register.addBranch')}
              </button>
            </>
          )}

          {step === DOCUMENTS_STEP && (
            <div id="f-document" className="space-y-3">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-lavender-50 text-lavender-700">
                  <DocIcon size={16} />
                </span>
                <div className="text-[13.5px] font-semibold text-ink-800">
                  {t('merchant.register.documents.crTitle')}
                </div>
              </div>
              <DocumentUploadField
                receipt={values.docReceipt}
                invalid={Boolean(errors.document)}
                onReceiptChange={(next) => {
                  setValues((v) => ({
                    ...v,
                    docReceipt: next?.receipt ?? null,
                    docFileName: next?.fileName ?? '',
                  }));
                  if (errors.document) setErrors((p) => ({ ...p, document: undefined }));
                }}
              />
              {errors.document && (
                <div className="text-[12px] text-danger-600">{errors.document}</div>
              )}
            </div>
          )}

          {step === REVIEW_STEP && (
            <div className="space-y-3">
              {/* M06 — ONE compact card of label/value rows so the whole
                  review + consent + footer fit a phone screen. */}
              <div className="rounded-[14px] bg-white ring-1 ring-beige-200 px-[18px] py-1.5">
                <ReviewRow label={t('merchant.register.email')} value={values.email} ltr />
                <ReviewRow label={t('merchant.register.companyName')} value={values.companyName} />
                <ReviewRow label={t('merchant.register.unifiedNumber')} value={normalizeDigits(values.unifiedNumber)} ltr />
                <ReviewRow
                  label={t('merchant.register.review.activitiesLabel')}
                  value={
                    values.categories.length
                      ? values.categories.map((c) => t(`merchant.register.categories.${c}`)).join('، ')
                      : '—'
                  }
                />
                <ReviewRow label={t('merchant.register.authorizedName')} value={values.authorizedName} />
                {/* Masked on review — the full id travels only inside the
                    signup payload. */}
                <ReviewRow
                  label={t('merchant.register.authorizedId')}
                  value={maskNationalId(normalizeDigits(values.authorizedId).trim())}
                  ltr
                />
                <ReviewRow label={t('merchant.register.contactPhone')} value={`+966 ${values.contactMobile}`} ltr />
                {values.branches.map((b, i) => (
                  <ReviewRow
                    key={b.key}
                    label={t('merchant.register.branchTitle', { index: i + 1 })}
                    value={`${b.name} — ${t(`register.cities.${b.city}`)}`}
                  />
                ))}
                <ReviewRow
                  label={t('merchant.register.documents.crTitle')}
                  value={values.docReceipt ? t('merchant.register.documents.uploaded') : '—'}
                  last
                />
              </div>

              {CONSENT_ENABLED && (
                <label className="flex items-start gap-3 rounded-xl2 bg-white hairline p-3.5 cursor-pointer">
                  <input
                    id="f-consent"
                    type="checkbox"
                    checked={values.consent}
                    onChange={(e) => {
                      setValues((v) => ({ ...v, consent: e.target.checked }));
                      if (errors.consent) setErrors((p) => ({ ...p, consent: undefined }));
                    }}
                    className="mt-0.5 h-4 w-4 accent-ink-900"
                  />
                  <span className="text-[12.5px] text-ink-700 leading-relaxed">
                    {t('merchant.register.consent.agreePrefix')}{' '}
                    <a
                      href={TERMS_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold text-lavender-700 underline underline-offset-4"
                    >
                      {t('merchant.register.consent.terms')}
                    </a>
                    {` ${t('merchant.register.consent.and')} `}
                    <a
                      href={PRIVACY_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold text-lavender-700 underline underline-offset-4"
                    >
                      {t('merchant.register.consent.privacy')}
                    </a>
                  </span>
                </label>
              )}
              {errors.consent && (
                <div className="text-[12px] text-danger-600">{errors.consent}</div>
              )}
            </div>
          )}

            {errors.form && (
              <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700 leading-relaxed">
                {errors.form}
              </div>
            )}
            </div>

            {/* M02–M06 footer, pinned to the screen bottom: step 1 has a
                single full-width NAVY CTA (the header back square covers
                "previous"); steps 2–5 pair the navy CTA with the
                outlined السابق. The wizard never shows the tab bar so
                nothing can overlap. */}
            <div className="mt-auto pt-6 pb-[env(safe-area-inset-bottom)]">
              <div className="flex gap-2.5">
                <Button
                  type="submit"
                  size="lg"
                  loading={submitting}
                  disabled={submitting}
                  className={cn(
                    '!bg-navy-700 hover:!bg-navy-800 active:!bg-navy-800',
                    step === 0 ? 'flex-1' : 'flex-[2]',
                  )}
                >
                  {step === STEPS.length - 1
                    ? t('merchant.register.submit')
                    : t(`merchant.register.next.${step}`)}
                </Button>
                {step > 0 && (
                  <button
                    type="button"
                    onClick={goBack}
                    className={cn(
                      'flex-1 h-13 rounded-xl2 bg-white text-navy-700 font-bold text-[14px]',
                      'ring-[1.5px] ring-inset ring-beige-300 hover:bg-beige-50 transition-colors',
                    )}
                  >
                    {t('merchant.register.prev')}
                  </button>
                )}
              </div>
              {step === 0 && (
                <div className="pt-3 text-center text-[13px] text-ink-500">
                  {t('auth.haveAccount')}{' '}
                  <Link to="/merchant/login" className="font-bold text-navy-700 hover:text-green-700">
                    {t('merchant.entry.login')}
                  </Link>
                </div>
              )}
            </div>
          </form>
        </div>
      </Screen>
    </>
  );
}

/** M06 compact row — muted label at the start, bold value at the end. */
function ReviewRow({
  label,
  value,
  ltr,
  last,
}: {
  label: string;
  value: string;
  ltr?: boolean;
  last?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-4 py-2.5',
        !last && 'border-b border-beige-100',
      )}
    >
      <span className="text-[12.5px] text-ink-500 shrink-0">{label}</span>
      <span
        className="text-[13px] font-bold text-ink-900 text-end truncate"
        dir={ltr ? 'ltr' : undefined}
      >
        {value || '—'}
      </span>
    </div>
  );
}
