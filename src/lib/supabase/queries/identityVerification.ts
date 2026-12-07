import { requireSupabase } from '../client';
import {
  classifyStartFailure,
  NafathStartError,
  parseCompleteResult,
  parseConfig,
  parseMerchantVerificationRow,
  parseOfferState,
  parsePersonas,
  parseStartResult,
  type ConsentEvidenceRow,
  type IdentityVerificationConfig,
  type MerchantOfferVerification,
  type MonthlyReportRow,
  type NafathCompleteResult,
  type NafathOfferState,
  type NafathStartResult,
  type SimulatorAction,
  type SimulatorPersona,
  type VerificationLogRow,
} from '@/lib/identityVerification';

// =====================================================================
// Identity verification through Nafath (20260502132400) — the calls.
//
//   database (as the signed-in user): the switch and the consent text;
//     where an offer's verification stands; the merchant's view; the
//     administrators' counter, log and evidence of consent.
//   Edge Functions (the bridge): nafath-start, nafath-complete, and on
//     staging the simulator. The client never calls nafath_begin or
//     nafath_complete_verification itself and reads none of the
//     verification tables (no API role can).
// =====================================================================

type Locale = 'ar' | 'en';

// The switch and the consent text — read once per page session and
// language. A failed read is NOT kept: the next caller asks again, and
// nobody guesses a mode.
const configCache = new Map<Locale, Promise<IdentityVerificationConfig>>();

export function getIdentityVerificationConfig(
  locale: Locale,
  opts?: { fresh?: boolean },
): Promise<IdentityVerificationConfig> {
  if (opts?.fresh) configCache.delete(locale);
  const hit = configCache.get(locale);
  if (hit) return hit;
  const p = (async () => {
    const sb = requireSupabase();
    const { data, error } = await sb.rpc('get_identity_verification_config', { p_locale: locale });
    if (error) throw error;
    const cfg = parseConfig(data);
    if (!cfg) throw new Error('identity_verification_config_unreadable');
    return cfg;
  })();
  configCache.set(locale, p);
  p.catch(() => {
    if (configCache.get(locale) === p) configCache.delete(locale);
  });
  return p;
}

/** The customer: where the verification of this offer stands. */
export async function fetchNafathOfferState(invoiceId: string): Promise<NafathOfferState> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('nafath_offer_state', { p_invoice_id: invoiceId });
  if (error) throw error;
  const state = parseOfferState(data);
  if (!state) throw new Error('nafath_offer_state_unreadable');
  return state;
}

/** The merchant: per offer, awaiting / rejected / verified / none. */
export async function fetchMerchantOfferVerification(
  invoiceIds: string[],
): Promise<Map<string, MerchantOfferVerification>> {
  const out = new Map<string, MerchantOfferVerification>();
  const ids = Array.from(new Set(invoiceIds.filter(Boolean)));
  if (ids.length === 0) return out;
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('merchant_offer_verification_status', { p_invoice_ids: ids });
  if (error) throw error;
  for (const raw of Array.isArray(data) ? data : []) {
    const row = parseMerchantVerificationRow(raw);
    if (row) out.set(row.invoiceId, row);
  }
  return out;
}

/** The JSON body and status of a function's non-2xx answer.
 *  supabase-js hands the Response itself as `error.context`. */
async function readInvokeFailure(err: unknown): Promise<{ status: number | undefined; body: unknown }> {
  const ctx = (err as { context?: unknown } | null)?.context as
    | (Partial<Response> & { body?: unknown })
    | undefined;
  const status = typeof ctx?.status === 'number' ? ctx.status : undefined;
  if (ctx && typeof (ctx as Response).json === 'function') {
    try {
      const res = ctx as Response;
      return { status, body: await (typeof res.clone === 'function' ? res.clone() : res).json() };
    } catch {
      return { status, body: null };
    }
  }
  return { status, body: ctx?.body ?? null };
}

/** Records the consent and opens an attempt (the bridge calls
 *  nafath_begin as this customer, then the provider or the simulator).
 *  Throws NafathStartError with what the screen needs to say. */
export async function startNafathVerification(input: {
  invoiceId: string;
  consentVersion: string;
  locale: Locale;
}): Promise<NafathStartResult> {
  const sb = requireSupabase();
  let data: unknown;
  let error: unknown;
  try {
    const res = await sb.functions.invoke('nafath-start', {
      body: { invoiceId: input.invoiceId, consentVersion: input.consentVersion, locale: input.locale },
    });
    data = res.data;
    error = res.error;
  } catch (err) {
    error = err;
  }
  if (error) {
    const { status, body } = await readInvokeFailure(error);
    throw classifyStartFailure(status, body);
  }
  const result = parseStartResult(data);
  if (!result) throw new NafathStartError('unknown');
  return result;
}

/** Asks the bridge to finish the attempt if the provider has answered.
 *  Safe to repeat: a finished attempt answers what it ended with. */
export async function completeNafathVerification(attemptId: string): Promise<NafathCompleteResult> {
  const sb = requireSupabase();
  const { data, error } = await sb.functions.invoke('nafath-complete', { body: { attemptId } });
  if (error) {
    const { status } = await readInvokeFailure(error);
    const e = new Error('nafath_complete_failed') as Error & { status?: number };
    e.status = status;
    throw e;
  }
  const result = parseCompleteResult(data);
  if (!result) throw new Error('nafath_complete_unreadable');
  return result;
}

/** Staging only: the simulator's fictional people for this attempt. */
export async function fetchSimulatorPersonas(attemptId: string): Promise<SimulatorPersona[]> {
  const sb = requireSupabase();
  const { data, error } = await sb.functions.invoke('nafath-simulator', {
    body: { attemptId, action: 'personas' },
  });
  if (error) throw error;
  return parsePersonas(data);
}

/** Staging only: the simulator plays the provider's answer. */
export async function runSimulatorAction(
  attemptId: string,
  action: SimulatorAction,
  persona: string | null,
): Promise<void> {
  const sb = requireSupabase();
  const { data, error } = await sb.functions.invoke('nafath-simulator', {
    body: { attemptId, action, persona },
  });
  if (error) throw error;
  if (!data || (data as { ok?: unknown }).ok !== true) throw new Error('nafath_simulator_refused');
}

// ---------------------------------------------------------------------
// Administrators
// ---------------------------------------------------------------------

export async function fetchIdentityVerificationMonthlyReport(monthDate: string): Promise<MonthlyReportRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('identity_verification_monthly_report', { p_month: monthDate });
  if (error) throw error;
  return ((data ?? []) as MonthlyReportRow[]).map((r) => ({
    ...r,
    attempts: Number(r.attempts),
    provider_verified: Number(r.provider_verified),
    contracts_formed: Number(r.contracts_formed),
    rejected_by_rule: Number(r.rejected_by_rule),
    declined: Number(r.declined),
    expired: Number(r.expired),
    failed: Number(r.failed),
    abandoned: Number(r.abandoned),
    in_progress: Number(r.in_progress),
  }));
}

export async function fetchIdentityVerificationLog(monthDate: string): Promise<VerificationLogRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('identity_verification_log', { p_month: monthDate });
  if (error) throw error;
  return (data ?? []) as VerificationLogRow[];
}

export async function fetchIdentityConsentEvidence(input: {
  customerId?: string | null;
  invoiceId?: string | null;
}): Promise<ConsentEvidenceRow[]> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc('identity_consent_evidence', {
    p_customer: input.customerId ?? null,
    p_invoice: input.invoiceId ?? null,
  });
  if (error) throw error;
  return (data ?? []) as ConsentEvidenceRow[];
}

/** An offer's id from its number (administrators read every offer). */
export async function findInvoiceIdByNumber(invoiceNumber: string): Promise<string | null> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('rental_invoices')
    .select('id')
    .eq('invoice_number', invoiceNumber)
    .limit(1);
  if (error) throw error;
  const row = (data ?? [])[0] as { id?: string } | undefined;
  return row?.id ?? null;
}
