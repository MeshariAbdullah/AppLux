import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { Button, CardSkeleton, EmptyState } from '@/components/ui';
import { ShieldIcon } from '@/components/icons';
import { useI18n, useT } from '@/lib/i18n';
import { useStore } from '@/lib/store';
import {
  adaptEligibility,
  fetchContractById,
  fetchMyEligibilityBreakdown,
  listMyDisputeHolds,
  useSupabaseAuth,
  type EligibilityBreakdown,
} from '@/lib/supabase';
import { heldTotal, holdBasisOf, unreleasedHolds } from '@/lib/disputeDeadline';

// =====================================================================
// Eligibility — LIGHTWEIGHT summary page (replaces the "coming soon"
// placeholder from 417c0ec).
//
// Deliberately simple: status/tier, total limit, used, remaining, a
// slim usage bar with a percentage, and one explanatory sentence.
// The old detailed dashboard (usage-distribution breakdown, manual
// assignment card, assigned-by metadata) stays retired — do not add
// sections here without product sign-off.
//
// Data source is IDENTICAL to the Home EligibilityCompact card: the
// auth provider's eligibility row (adapted) when Supabase is
// configured, the demo store otherwise. No new queries, no RPC or
// schema changes. A missing/zero-limit row renders the calm
// "not active yet" state instead of numbers.
// =====================================================================

export default function Eligibility() {
  const t = useT();
  const { locale, dir } = useI18n();
  const navigate = useNavigate();

  // Product rule for THIS page: numbers always render in English
  // (Latin) numerals in both locales. `-u-nu-latn` keeps the Arabic
  // currency label and grouping while forcing 0-9 digits — the page-
  // local equivalent of the shared formatCurrency, display-only.
  const numberLocale = locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US';
  const fmtCurrency = (n: number) =>
    new Intl.NumberFormat(numberLocale, {
      style: 'currency',
      currency: 'SAR',
      maximumFractionDigits: 0,
    }).format(n);
  const { eligibility: demoEligibility } = useStore();
  const {
    configured,
    eligibility: dbEligibility,
    eligibilityLoading,
    session,
  } = useSupabaseAuth();
  const uid = session?.user?.id ?? null;

  // 20260502132100 — amounts held after a rental ended in dispute. They
  // are PART of the used amount (never subtracted again): one line of
  // their own, with the rentals they come from.
  const [holds, setHolds] = useState<{ contractId: string; number: string | null; held: number; basis: 'claim_amount' | 'lend_proposal' }[]>([]);
  useEffect(() => {
    if (!configured || !uid) return;
    let cancelled = false;
    listMyDisputeHolds(uid)
      .then(async (rows) => {
        const open = unreleasedHolds(rows);
        const withNumbers = await Promise.all(
          open.map(async (r) => ({
            contractId: r.contract_id,
            number: (await fetchContractById(r.contract_id).catch(() => null))?.contract_number ?? null,
            held: Number(r.held_amount),
            // 20260502132200 — the claim amount, or Lend's proposal's amount
            basis: holdBasisOf(r),
          })),
        );
        if (!cancelled) setHolds(withNumbers);
      })
      .catch(() => {
        if (!cancelled) setHolds([]);
      });
    return () => {
      cancelled = true;
    };
  }, [configured, uid]);
  const heldInDispute = heldTotal(holds.map((h) => ({ contract_id: h.contractId, held_amount: h.held })));

  // Reservation breakdown (20260502123600): authoritative server-side
  // limit/used/reserved/available. Falls back to the plain eligibility
  // row (reserved = 0) while the migration/RPC is not available.
  const [breakdown, setBreakdown] = useState<EligibilityBreakdown | null>(null);
  // D-2: 'unavailable' means the RPC failed or returned no row — the
  // page then shows a placeholder, never limit − used as if authoritative.
  const [breakdownState, setBreakdownState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    if (!configured) return;
    let cancelled = false;
    fetchMyEligibilityBreakdown()
      .then((b) => {
        if (cancelled) return;
        setBreakdown(b);
        setBreakdownState(b ? 'ready' : 'unavailable');
      })
      .catch(() => {
        if (!cancelled) setBreakdownState('unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, [configured]);

  // Same source rules as Home: live row when configured, demo store
  // otherwise. `null` (no row) or a zero limit both mean "not active".
  const eligibility = configured
    ? dbEligibility
      ? adaptEligibility(dbEligibility)
      : null
    : demoEligibility;
  const active = Boolean(
    (breakdown && breakdown.limit > 0) || (eligibility && eligibility.limit > 0),
  );

  const limit = breakdown?.limit ?? eligibility?.limit ?? 0;
  const used = breakdown?.used ?? eligibility?.used ?? 0;
  // Reserved exposure is known only from the server breakdown.
  const reserved: number | null = !configured ? 0 : (breakdown?.reserved ?? null);
  // Available: demo store value in demo mode; otherwise ONLY the server
  // figure (clamped at 0). null = unknown → placeholder, never limit − used.
  const available: number | null = !configured
    ? Math.max(0, limit - used)
    : breakdown
      ? Math.max(0, breakdown.available)
      : null;
  const breakdownUnavailable = configured && breakdownState === 'unavailable';

  const usagePct =
    active && limit > 0
      ? Math.min(100, Math.round(((used + (reserved ?? 0)) / limit) * 100))
      : 0;

  return (
    <>
      <Header title={t('eligibility.title')} showBack />
      <Screen className="bg-canvas">
        {configured && eligibilityLoading ? (
          <CardSkeleton />
        ) : !active || !eligibility ? (
          <EmptyState
            tone="brand"
            icon={<ShieldIcon size={22} />}
            title={t('eligibility.inactiveTitle')}
            action={
              <Button
                size="sm"
                onClick={() => navigate('/home', { replace: true })}
              >
                {t('eligibility.backHome')}
              </Button>
            }
          />
        ) : (
          <>
            {/* Available — the number the customer actually acts on. */}
            <section className="rounded-xl3 bg-white hairline shadow-soft p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10.5px] font-semibold text-ink-500 uppercase tracking-[0.12em]">
                    {t('eligibility.remainingTitle')}
                  </div>
                  <div className="mt-1 editorial-title text-[26px] leading-none text-ink-900 num" data-state={configured ? breakdownState : 'ready'}>
                    {available === null ? '—' : fmtCurrency(available)}
                  </div>
                  {breakdownUnavailable && (
                    <p className="mt-1 text-[11.5px] text-warn-700 leading-relaxed">
                      {t('eligibility.unavailable')}
                    </p>
                  )}
                  {/* The calculation rule, spelled out in words. */}
                  <p className="mt-2 text-[11.5px] text-ink-500 leading-relaxed">
                    {t('eligibility.subtitle')}
                  </p>
                </div>
                <span className="shrink-0 inline-flex items-center text-[10.5px] font-semibold text-lavender-700 bg-lavender-50 ring-1 ring-lavender-200 rounded-full px-2.5 py-1">
                  {t(`eligibility.tiers.${breakdown?.tier ?? eligibility?.tier ?? 'standard'}`)}
                </span>
              </div>

              {/* Slim usage bar — committed + reserved consumption. */}
              <div className="mt-4">
                <div className="h-1.5 rounded-full bg-canvas-200 overflow-hidden">
                  <span
                    className="block h-full rounded-full bg-lavender-400"
                    style={{ width: `${usagePct}%` }}
                    aria-hidden
                  />
                </div>
                <div className="mt-1.5 text-[11px] text-ink-500 num">
                  {t('eligibility.usageOfLimit')} · {`${usagePct}%`}
                </div>
              </div>
            </section>

            {/* The four figures of the rule, each clearly labeled —
                المتبقي المتاح = الحد الكلي − المستخدم − المحجوز. */}
            <div className="grid grid-cols-2 gap-1.5" dir={dir}>
              <EquationTile
                label={t('eligibility.limit')}
                value={fmtCurrency(limit)}
              />
              <EquationTile
                label={t('eligibility.used')}
                value={fmtCurrency(used)}
              />
              <EquationTile
                label={t('eligibility.reserved')}
                value={reserved === null ? '—' : fmtCurrency(reserved)}
              />
              <EquationTile
                label={t('eligibility.remaining')}
                value={available === null ? '—' : fmtCurrency(available)}
                highlight
              />
            </div>

            {heldInDispute > 0 && (
              <div
                className="rounded-xl2 bg-white hairline px-3.5 py-3 space-y-1.5"
                data-testid="eligibility-dispute-hold"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[12.5px] font-semibold text-ink-900">
                    {t('eligibility.disputeHold.title')}
                  </span>
                  <span className="text-[13px] font-semibold text-ink-900 num" dir="ltr" data-testid="eligibility-dispute-hold-amount">
                    {fmtCurrency(heldInDispute)}
                  </span>
                </div>
                <p className="text-[11.5px] text-ink-500 leading-relaxed">{t('eligibility.disputeHold.hint')}</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {holds.map((h) => (
                    <Link
                      key={h.contractId}
                      to={`/track/contract/${h.contractId}`}
                      className="text-[12px] font-semibold text-lavender-700"
                    >
                      {t('eligibility.disputeHold.contract', { number: h.number ?? '—' })}
                      {' · '}
                      <span className="num" dir="ltr">{fmtCurrency(h.held)}</span>
                      <span className="font-normal text-ink-500" data-testid="eligibility-dispute-hold-basis">
                        {' '}({t(`disputes.holdBasis.${h.basis}`)})
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </Screen>
    </>
  );
}

// One term of the limit equation — quiet tile, same chrome as the old
// two-tile grid; `highlight` marks the result (المتبقي).
function EquationTile({
  label,
  value,
  highlight = false,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={
        highlight
          ? 'flex-1 min-w-0 rounded-xl2 bg-lavender-50 ring-1 ring-lavender-200 px-2 py-3 text-center'
          : 'flex-1 min-w-0 rounded-xl2 bg-white hairline px-2 py-3 text-center'
      }
    >
      <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-ink-500 truncate">
        {label}
      </div>
      <div className="mt-1 text-[12.5px] font-semibold text-ink-900 num whitespace-nowrap" dir="ltr">
        {value}
      </div>
    </div>
  );
}
