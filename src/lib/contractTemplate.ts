// =====================================================================
// Contract template — turns a real invoice + items + merchant into the
// localized contract clauses + damage policy shown in the customer's
// Review wizard, Approval screen, and Contract tracking page.
//
// Goal: the contract is NOT a separate document the customer has to
// chase. It's the terms of the offer, generated from a fixed template
// on the platform and rendered as part of the same review thread.
//
// Inputs (real values from the invoice + items + merchant rows):
//   * rental period (start / end / days)
//   * rental fee + tax + security deposit
//   * item replacement value (drives damage policy)
//   * daily rate (drives late-return penalty)
//   * merchant name
//
// Output:
//   * clauses[]  — { label, body } pairs in both Arabic and English
//   * damages    — partialDamage (≈ 30% of replacement), totalDamage
//                  (= replacement), nonReturn (= replacement), with a
//                  short policy note.
//
// The fractions and policy text live here as named constants so a
// product change can update one file without re-deriving the math at
// every render site.
// =====================================================================

import { ENABLE_PAYMENTS_AND_NOTES } from '@/lib/featureFlags';
import { GREGORIAN_LOCALE_AR, GREGORIAN_LOCALE_EN } from '@/lib/format/date';
import {
  computeLateFeePerDay,
  computeLightDamageCharge,
  resolveInvoicePricing,
} from '@/lib/pricing';
import type {
  ContractClause,
  Localized,
  ScannedPackage,
} from './data';
import type {
  MerchantRow,
  RentalInvoiceItemRow,
  RentalInvoiceRow,
} from './supabase';

// Defaults — re-exported from the centralized pricing module
// (src/lib/pricing.ts) which is now the single source of the formulas
// AND the backward-compatibility resolution for pre-20260502125300
// rows.
export {
  DEFAULT_LIGHT_DAMAGE_FRACTION,
  DEFAULT_LATE_RETURN_MULTIPLIER,
} from '@/lib/pricing';

const SAR = (n: number) =>
  `${n.toLocaleString('en-US', { maximumFractionDigits: 0 })} SAR`;
// Latin (English) numerals in the Arabic contract text by product rule
// — 'ar-EG' would render ٧٥ where the approved copy shows 75.
const SARAr = (n: number) =>
  `${n.toLocaleString('en-US', { maximumFractionDigits: 0 })} ر.س`;

function fmtDateAr(iso: string): string {
  // Pinned Gregorian calendar, Arabic month names, Latin digits.
  return new Date(iso).toLocaleDateString(GREGORIAN_LOCALE_AR, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}
function fmtDateEn(iso: string): string {
  return new Date(iso).toLocaleDateString(GREGORIAN_LOCALE_EN, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** 'HH:MM[:SS]' (merchant_branches.hours_open/close) → 12-hour label
 *  with Latin digits — 'م/ص' in Arabic, 'PM/AM' in English. */
function fmtTime(t: string, lang: 'ar' | 'en'): string {
  const [hRaw, mRaw] = t.split(':');
  let h = Number(hRaw);
  const m = mRaw ?? '00';
  const pm = h >= 12;
  h = h % 12 || 12;
  const suffix = lang === 'ar' ? (pm ? 'م' : 'ص') : pm ? 'PM' : 'AM';
  return `${h}:${m} ${suffix}`;
}

/** Operating-hours label shared by the rental-period clause and the
 *  PDF export — null when either bound is missing (never invented). */
export function formatOperatingHoursLabel(
  open: string | null | undefined,
  close: string | null | undefined,
  lang: 'ar' | 'en',
): string | null {
  if (!open || !close) return null;
  return lang === 'ar'
    ? `من ${fmtTime(open, 'ar')} إلى ${fmtTime(close, 'ar')}`
    : `${fmtTime(open, 'en')} – ${fmtTime(close, 'en')}`;
}

/** Arabic count-noun agreement for the rental duration; English digits
 *  stay Latin in both languages (product rule). */
function durationAr(days: number): string {
  if (days === 1) return 'يوم واحد';
  if (days === 2) return 'يومان';
  if (days >= 3 && days <= 10) return `${days} أيام`;
  return `${days} يوماً`;
}
function durationEn(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

type TemplateInputs = {
  invoice: RentalInvoiceRow;
  items: RentalInvoiceItemRow[];
  merchant: MerchantRow | null | undefined;
  pickupDate: string;
  returnDate: string;
  durationDays: number;
  /** Merchant-controlled override for the light damage liability. If
   *  omitted, falls back to invoice.light_damage_fraction, then to
   *  DEFAULT_LIGHT_DAMAGE_FRACTION. */
  lightDamageFraction?: number;
  /** Merchant-controlled override for the late-return multiplier. If
   *  omitted, falls back to invoice.late_return_multiplier, then to
   *  DEFAULT_LATE_RETURN_MULTIPLIER. */
  lateReturnMultiplier?: number;
  /** Pickup branch operating hours (merchant_branches.hours_open /
   *  hours_close). When BOTH are present the rental-period clause
   *  states the actual hours; otherwise it uses the general "خلال
   *  أوقات عمل التاجر" wording. Never invented. */
  branchHours?: { open: string | null; close: string | null } | null;
  /** The lessee's identity is (or, for an offer under review with
   *  identity verification on, will be) verified through Nafath
   *  (20260502132400): the contract then carries the clause on the
   *  verified party's responsibility. Absent/false: no such clause —
   *  contracts formed with verification off read exactly as before. */
  nafathVerified?: boolean;
};

/** 20260502132400 (Product Owner, 2026-12-07) — the party verified
 *  through Nafath answers for the item from handover to return,
 *  whoever physically collected it. The Arabic sentence is the decided
 *  wording, verbatim. Part of the contract only when the lessee is
 *  verified through Nafath. */
export const NAFATH_RESPONSIBILITY_CLAUSE: ContractClause = {
  id: 'nafath-responsibility',
  title: { ar: 'مسؤولية الطرف الموثّق عبر نفاذ', en: 'Responsibility of the party verified through Nafath' },
  body: {
    ar: 'الطرف الموثّق عبر نفاذ في هذا العقد مسؤول عن القطعة المؤجرة من لحظة التسليم إلى لحظة الإرجاع، بغض النظر عمّن استلمها فعليًا.',
    en: 'The party verified through Nafath in this contract is responsible for the rented item from the moment of handover to the moment of return, regardless of who physically collected it.',
  },
};

/** The clauses with the Nafath responsibility clause in its place
 *  (after the cancellation clause, before the promissory-note clause
 *  when that one exists). Idempotent. */
export function withNafathResponsibilityClause(clauses: ContractClause[]): ContractClause[] {
  if (clauses.some((c) => c.id === NAFATH_RESPONSIBILITY_CLAUSE.id)) return clauses;
  const noteAt = clauses.findIndex((c) => c.id === 'note');
  if (noteAt === -1) return [...clauses, NAFATH_RESPONSIBILITY_CLAUSE];
  return [...clauses.slice(0, noteAt), NAFATH_RESPONSIBILITY_CLAUSE, ...clauses.slice(noteAt)];
}

export type ContractTemplateOutput = {
  clauses: ContractClause[];
  damages: ScannedPackage['damages'];
};

export function buildContractFromTemplate({
  invoice,
  items,
  merchant,
  pickupDate,
  returnDate,
  durationDays,
  lightDamageFraction,
  lateReturnMultiplier,
  branchHours,
  nafathVerified,
}: TemplateInputs): ContractTemplateOutput {
  // Centralized pricing/penalty math + backward compatibility: rows
  // from before 20260502125300 resolve to daily/percentage/multiplier
  // and render exactly as before. The explicit override params (used
  // by the merchant preview while the wizard edits values) apply on
  // top of the resolved config for the legacy modes.
  const cfg = {
    ...resolveInvoicePricing(invoice, items),
    ...(lightDamageFraction != null ? { lightDamageFraction } : {}),
    ...(lateReturnMultiplier != null ? { lateReturnMultiplier } : {}),
  };
  const lightFrac = cfg.lightDamageFraction;
  const lateMult = cfg.lateReturnMultiplier;
  const totalReplacement = cfg.itemValue;
  const lightDamage = computeLightDamageCharge(cfg);
  const latePerDay = computeLateFeePerDay(cfg);
  const rentalFee = Number(invoice.subtotal_amount);
  const deposit = Number(invoice.security_deposit);
  const total = Number(invoice.total_amount);
  // Clause fragments that depend on the chosen charge models. Wording
  // rule: these state the merchant-entered contractual terms that the
  // customer reviews and accepts — never any claim of external/legal
  // enforcement.
  const lightDamageBasis =
    cfg.damageChargeType === 'fixed'
      ? { ar: 'مبلغاً ثابتاً متفقاً عليه', en: 'a fixed agreed amount' }
      : {
          ar: `${Math.round(lightFrac * 100)}% من قيمة القطعة`,
          en: `${Math.round(lightFrac * 100)}% of the item value`,
        };
  const lateBasis =
    cfg.lateFeeType === 'fixed'
      ? { ar: 'مبلغ ثابت لكل يوم تأخير', en: 'a fixed amount per late day' }
      : cfg.lateFeeType === 'percentage'
        ? {
            ar: `${Math.round(cfg.lateFeePercent)}% من قيمة الإيجار لكل يوم`,
            en: `${Math.round(cfg.lateFeePercent)}% of the rental value per late day`,
          }
        : { ar: `${lateMult}× السعر اليومي`, en: `${lateMult}× the daily rate` };

  // NOTE: the lessor is a contracting PARTY, not a contract term — its
  // identity lives in the الأطراف section (with the CR number since
  // 20260502123500), never in this clause list.
  const clauses: ContractClause[] = [
    {
      id: 'period',
      title: { ar: 'فترة الإيجار', en: 'Rental period' },
      body: {
        ar: `من ${fmtDateAr(pickupDate)} إلى ${fmtDateAr(returnDate)} (${durationAr(durationDays)})، على أن يتم الاستلام والإرجاع خلال أوقات عمل التاجر${
          branchHours?.open && branchHours?.close
            ? ` (من ${fmtTime(branchHours.open, 'ar')} إلى ${fmtTime(branchHours.close, 'ar')})`
            : ''
        }.`,
        en: `From ${fmtDateEn(pickupDate)} to ${fmtDateEn(returnDate)} (${durationEn(durationDays)}), with pickup and return completed during the merchant's operating hours${
          branchHours?.open && branchHours?.close
            ? ` (${fmtTime(branchHours.open, 'en')} – ${fmtTime(branchHours.close, 'en')})`
            : ''
        }.`,
      },
    },
    {
      id: 'fee',
      title: { ar: 'رسوم الإيجار', en: 'Rental fee' },
      // Current phase (ENABLE_PAYMENTS_AND_NOTES = false): neutral
      // wording that states the rental value only — no payment
      // mechanism, timing, or destination is implied. The legacy
      // "payable before pickup" wording is preserved for restoration.
      body: ENABLE_PAYMENTS_AND_NOTES
        ? {
            ar: `${SARAr(rentalFee)} (الإجمالي مع الضريبة: ${SARAr(total)}). تُسدَّد قبل الاستلام.`,
            en: `${SAR(rentalFee)} (incl. VAT: ${SAR(total)}). Payable before pickup.`,
          }
        : {
            ar: `قيمة الإيجار: ${SARAr(rentalFee)}، والإجمالي شامل الضريبة: ${SARAr(total)}.`,
            en: `Rental value: ${SAR(rentalFee)}. Total including VAT: ${SAR(total)}.`,
          },
    },
    ...(deposit > 0
      ? [
          {
            id: 'deposit',
            title: { ar: 'مبلغ التأمين', en: 'Security deposit' },
            body: {
              ar: `${SARAr(deposit)} يُستردّ بعد إعادة القطعة سليمة.`,
              en: `${SAR(deposit)} refundable on safe return.`,
            },
          },
        ]
      : []),
    {
      id: 'light-damage',
      title: { ar: 'الضرر الجزئي (الخفيف)', en: 'Light damage' },
      body: {
        ar: `يلتزم المستأجر بدفع ما يعادل ${SARAr(lightDamage)} (${lightDamageBasis.ar}) لتغطية الأضرار البسيطة كالبقع أو الخدوش الخفيفة.`,
        en: `Lessee is liable for up to ${SAR(lightDamage)} (${lightDamageBasis.en}) covering minor damages such as stains or light scuffs.`,
      },
    },
    {
      id: 'full-damage',
      title: { ar: 'الضرر الكلي', en: 'Full damage' },
      body: {
        ar: `في حالة الضرر الكلي أو فقدان القطعة، يلتزم المستأجر بسداد القيمة الكاملة للقطعة وقدرها ${SARAr(totalReplacement)}.`,
        en: `In case of total damage or loss, lessee is liable for the full item value of ${SAR(totalReplacement)}.`,
      },
    },
    {
      id: 'late-return',
      title: { ar: 'التأخّر في الإرجاع', en: 'Late return' },
      body: {
        ar: `يُحتسب التأخر بعد انتهاء موعد الإرجاع المتفق عليه، مع مراعاة أوقات فتح وإغلاق التاجر. ويُحتسب عن كل يوم تأخير مبلغ ${SARAr(latePerDay)} (${lateBasis.ar})، بحد أقصى قيمة القطعة الكاملة.`,
        en: `Late return is calculated after the agreed return deadline, taking the merchant's opening and closing hours into account. A fee of ${SAR(latePerDay)} per delayed day (${lateBasis.en}) applies, capped at the full value of the item.`,
      },
    },
    // 20260502131900 (Product Owner, 2026-11-30) — the automatic closure
    // after the lessor's 48 hours of silence on the lessee's return
    // declaration. The Arabic sentence is the decided wording, verbatim.
    {
      id: 'return-confirmation',
      title: { ar: 'تأكيد الإرجاع', en: 'Return confirmation' },
      body: {
        ar: 'إذا أقرّ المستأجر بإرجاع القطعة ولم يؤكد المؤجر الاستلام أو يعترض خلال 48 ساعة من الإقرار، يُغلق العقد تلقائيًا.',
        en: 'If the lessee declares the item returned and the lessor neither confirms receipt nor objects within 48 hours of the declaration, the contract is closed automatically.',
      },
    },
    {
      id: 'cancellation',
      title: { ar: 'الإلغاء', en: 'Cancellation' },
      body: {
        ar: 'يمكن إلغاء الطلب قبل الاستلام دون رسوم. لا إلغاء بعد الاستلام.',
        en: 'Cancellation is free before pickup. No cancellation after pickup.',
      },
    },
    // Promissory-note clause — OMITTED ENTIRELY in the current phase
    // (ENABLE_PAYMENTS_AND_NOTES = false): no note exists, so the
    // customer-approved contract must not bind one. The clause text is
    // preserved here for flag restoration.
    ...(ENABLE_PAYMENTS_AND_NOTES
      ? [
          {
            id: 'note',
            title: { ar: 'سند الأمر', en: 'Promissory note' },
            body: {
              ar: 'يُنشأ السند تلقائياً بعد الدفع، ويُوقَّع عبر نفاذ خارج التطبيق. يصبح ملزماً عند تأكيد ليند.',
              en: 'The promissory note is generated after payment and signed via Nafath outside the app. It becomes binding once Lend verifies.',
            },
          },
        ]
      : []),
  ];

  return {
    clauses: nafathVerified ? withNafathResponsibilityClause(clauses) : clauses,
    damages: {
      nonReturn: totalReplacement,
      partialDamage: lightDamage,
      totalDamage: totalReplacement,
      note: {
        ar:
          cfg.damageChargeType === 'fixed'
            ? `يُحتسب الضرر الخفيف كمبلغ ثابت قدره ${SARAr(lightDamage)}. التأخّر في الإرجاع: ${SARAr(latePerDay)} عن كل يوم.`
            : `يُحتسب الضرر الخفيف بنسبة ${Math.round(lightFrac * 100)}% من قيمة القطعة. التأخّر في الإرجاع: ${SARAr(latePerDay)} عن كل يوم.`,
        en:
          cfg.damageChargeType === 'fixed'
            ? `Light damage is a fixed amount of ${SAR(lightDamage)}. Late return: ${SAR(latePerDay)} per day.`
            : `Light damage is ${Math.round(lightFrac * 100)}% of the item value. Late return: ${SAR(latePerDay)} per day.`,
      },
    },
  };
}
