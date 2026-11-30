import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import {
  Button,
  Card,
  CardDivider,
  ConfirmSheet,
  EmptyState,
  FormField,
  SectionHeader,
  StatusChip,
  Textarea,
} from '@/components/ui';
import {
  AlertIcon,
  BadgeCheckIcon,
  CheckIcon,
  DocIcon,
  InfoIcon,
  PackageIcon,
  SignatureIcon,
  UsersIcon,
} from '@/components/icons';
import { CACHE_TTL, cacheKeys } from '@/lib/cache/keys';
import { cachedFetch, cacheInvalidate } from '@/lib/cache/memoryCache';
import { logEvent } from '@/lib/observability/log';
import { translateError, withSupportId } from '@/lib/errors';
import { ENABLE_PAYMENTS_AND_NOTES } from '@/lib/featureFlags';
import { getInitials } from '@/lib/format/initials';
import { isRentalFinalized } from '@/lib/format/rentalFinalization';
import { useSensitiveFlow } from '@/lib/session/flowGuard';
import { useI18n, useT } from '@/lib/i18n';
import { useStore } from '@/lib/store';
import {
  adaptContractToMerchantRental,
  fetchInvoiceStartsByIds,
  closeRentalContract,
  fetchContractById,
  fetchContractDamageCase,
  fetchLiveClosureRequest,
  fetchMerchant,
  fetchNoteByContractId,
  fetchProfile,
  useSupabaseAuth,
} from '@/lib/supabase';
import type { MerchantRental } from '@/lib/data';
import { ActiveRentalRouteNotice } from '@/components/rental/ActiveRentalRouteNotice';
import { useActiveRentalRouteGuard } from '@/lib/useActiveRentalRouteGuard';
import { GregorianDateTimeField } from '@/components/ui/GregorianDateTimeField';
import {
  checkReceiptTime,
  dateTimeLocalValue,
  receiptTimeFloorMs,
  type ReceiptChoice,
  type ReceiptTimeIssue,
} from '@/lib/returnReceiptTime';
import { returnDeclarationInEffect } from '@/lib/returnResponsePeriod';

export default function MerchantRentalClose() {
  const t = useT();
  const { formatCurrency, formatDate, locale } = useI18n();
  const navigate = useNavigate();
  const { id } = useParams();
  const { merchantRentals, closeRental } = useStore();
  const { configured, session } = useSupabaseAuth();
  const [notes, setNotes] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Receipt time (20260502131650). "Now" sends no time: the database
  // records the closing action with its own clock. "Earlier" sends the
  // chosen instant, which the database validates (P0198).
  const [receiptChoice, setReceiptChoice] = useState<ReceiptChoice>('now');
  const [receiptValue, setReceiptValue] = useState('');
  const [receiptIssue, setReceiptIssue] = useState<ReceiptTimeIssue | null>(null);
  // The earliest time the database accepts, and — when the customer has
  // declared the return and the declaration is still open — the time of
  // that declaration: closing then confirms it, and no other receipt
  // time is accepted (P0199).
  const [receiptFloorMs, setReceiptFloorMs] = useState<number | null>(null);
  const [declarationAt, setDeclarationAt] = useState<string | null>(null);
  // Session hardening: never idle-logout while the close RPC is
  // in flight (see src/lib/session/flowGuard.ts).
  useSensitiveFlow(busy);

  const demoRental = useMemo(
    () => merchantRentals.find((r) => r.id === id),
    [id, merchantRentals],
  );
  const [liveRental, setLiveRental] = useState<MerchantRental | null>(null);
  const [resolving, setResolving] = useState<boolean>(() =>
    Boolean(configured && id && !demoRental),
  );
  // Direct access (a typed address, a bookmark, a tab left open): the
  // contract's STORED status is read fresh — not from the page cache,
  // not from the adapted display status — and only 'active' may close.
  // Demo mode has no contract row and is not guarded.
  const guard = useActiveRentalRouteGuard(id, Boolean(configured && id && !demoRental));
  // "Check again" after a failed read: the page's own data is read again
  // as well, not only the status.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!configured || !id || demoRental) {
      setLiveRental(null);
      return;
    }
    let cancelled = false;
    // Phase 9 entity-leak fix.
    setLiveRental(null);
    setResolving(true);
    (async () => {
      // Phase 4A: cached bundle reads (see MerchantRentalDetails note);
      // customer profile stays live.
      const contract = await cachedFetch(
        cacheKeys.contract(id),
        CACHE_TTL.rentalBundle,
        () => fetchContractById(id),
      ).catch(() => null);
      if (cancelled || !contract) return;
      setReceiptFloorMs(
        receiptTimeFloorMs(contract.created_at, contract.receipt_photos_confirmed_at),
      );
      // LIVE (never cached): the return declaration in effect — still
      // open, or past its 48 hours without a response (20260502131700).
      // A declaration the merchant objected to is not in effect.
      fetchLiveClosureRequest(contract.id)
        .then((req) => {
          if (cancelled) return;
          setDeclarationAt(req && returnDeclarationInEffect(req) ? req.created_at : null);
        })
        .catch(() => {
          // Not readable right now: the form stays as it is and the
          // database decides (P0199 is shown if a time is refused).
        });
      const [m, c, note, damageCase] = await Promise.all([
        cachedFetch(
          cacheKeys.merchantEntity(contract.merchant_id),
          CACHE_TTL.merchantEntity,
          () => fetchMerchant(contract.merchant_id),
        ).catch(() => null),
        fetchProfile(contract.customer_user_id).catch(() => null),
        cachedFetch(
          cacheKeys.noteByContract(contract.id),
          CACHE_TTL.rentalBundle,
          () => fetchNoteByContractId(contract.id),
        ).catch(() => null),
        // LIVE (never cached): an open case must redirect this page
        // out on arrival — the server P0022 guard is the authority,
        // this fetch keeps the UI from offering the action at all.
        fetchContractDamageCase(contract.id).catch(() => null),
      ]);
      if (cancelled) return;
      const customerName = c?.full_name ?? '—';
      // The offer's start instant gives the contractual end instant,
      // which decides "due soon" / "overdue". Not readable → left out:
      // only what is certain is then claimed.
      const startsAt = await fetchInvoiceStartsByIds([contract.invoice_id])
        .then((m) => m.get(contract.invoice_id))
        .catch(() => undefined);
      if (cancelled) return;
      setLiveRental(
        adaptContractToMerchantRental(contract, {
          customerName,
          customerInitials: getInitials(customerName),
          customerCity: c?.city ?? '',
          customerMobile: c?.mobile ?? '',
          headlineItem: t('merchant.rental.headlineFallback', { ref: contract.contract_number }),
          category: m?.primary_category,
          note,
          damageCase,
          startsAt,
        }),
      );
    })()
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [configured, id, demoRental, reloadKey]);

  // Not after this page's own successful close: the contract is 'ended'
  // then, and the success summary below is what belongs on screen.
  // 'missing' — the fresh read returned no row — is a refusal of its own
  // and takes precedence over anything the page cache still holds.
  if (
    !submitted &&
    id &&
    (guard.state.phase === 'checking' ||
      guard.state.phase === 'blocked' ||
      guard.state.phase === 'missing' ||
      guard.state.phase === 'error')
  ) {
    return (
      <ActiveRentalRouteNotice
        contractId={id}
        title={t('merchant.close.title')}
        state={guard.state}
        onRetry={() => {
          setReloadKey((k) => k + 1);
          void guard.verify();
        }}
      />
    );
  }

  const rental = liveRental ?? demoRental;
  if (!rental) {
    if (resolving) {
      return (
        <>
          <Header title="…" showBack />
          <Screen className="bg-canvas">
            <div className="min-h-[40vh] grid place-items-center">
              <span className="h-7 w-7 rounded-full border-2 border-canvas-200 border-t-lavender-600 animate-spin" />
            </div>
          </Screen>
        </>
      );
    }
    return (
      <>
        <Header title={t('merchant.rentals.title')} showBack />
        <Screen className="bg-canvas">
          <EmptyState
            tone="warn"
            icon={<AlertIcon size={22} />}
            title={t('merchant.rental.notFound.title')}
            description={t('merchant.rental.notFound.hint')}
            action={
              <Button
                size="sm"
                onClick={() => navigate('/merchant/rentals', { replace: true })}
              >
                {t('merchant.rental.notFound.back')}
              </Button>
            }
          />
        </Screen>
      </>
    );
  }

  const damaged = rental.closureStatus === 'damaged';
  // Combined "already finalised" check — a live contract with
  // status='ended'/'cancelled' now flows into closureStatus='closed'
  // via the adapter fix, but we also check rental.status directly
  // to defend against any adapter drift.
  const alreadyClosed = isRentalFinalized(rental) && !damaged;

  if (damaged) {
    return <Navigate to={`/merchant/rentals/${rental.id}`} replace />;
  }

  // What the close sends for the receipt time: nothing for "now" or
  // while a declaration is in effect; otherwise the chosen instant.
  const receiptCheck = () =>
    declarationAt
      ? ({ ok: true, receivedAt: null } as const)
      : checkReceiptTime(receiptChoice, receiptValue, Date.now(), receiptFloorMs);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirm || submitted) return;
    const check = receiptCheck();
    if (!check.ok) {
      setReceiptIssue(check.issue);
      return;
    }
    setReceiptIssue(null);
    setConfirmOpen(true);
  };

  const handleConfirmedClose = async () => {
    if (submitted || busy) return;
    setBusy(true);
    setCloseError(null);
    try {
      if (configured) {
        // The page may have been open for a while: the stored status is
        // read again before the step is sent. A contract that is no
        // longer active is not closed from here — the page says why
        // instead. (A failed read does not stop the step: the database
        // answers it, and its refusal is shown below.)
        const check = await guard.verify({ soft: true });
        if (check.phase === 'blocked' || check.phase === 'missing') {
          setConfirmOpen(false);
          return;
        }
        // Real path goes through the close_rental_contract RPC which
        // atomically: flips contract to 'ended', decrements
        // rental_eligibility.used_amount, and settles the linked note
        // when there are no live damage cases. Since 20260502124500
        // this RPC is the ONLY clean-close path: raising a damage /
        // non-return case no longer touches the contract, and the RPC
        // itself refuses (P0022) while a case is unresolved.
        // The receipt time is checked again at the moment of sending
        // (the sheet may have stayed open): "now" sends none.
        const receipt = receiptCheck();
        if (!receipt.ok) {
          setReceiptIssue(receipt.issue);
          setConfirmOpen(false);
          return;
        }
        await closeRentalContract(rental.id, notes, receipt.receivedAt);
        // Phase 4A invalidation — IMMEDIATELY after mutation success,
        // before any navigation: drop the cached contract, its note
        // (settled server-side), and the merchant contracts list, so
        // the rentals list and every sibling detail page show the
        // closed state on next render with zero manual reload. The
        // 2c92172 finalized-rental guards then read fresh state.
        cacheInvalidate(cacheKeys.contract(rental.id));
        cacheInvalidate(cacheKeys.noteByContract(rental.id));
        const uid = session?.user?.id;
        if (uid) cacheInvalidate(cacheKeys.merchantContracts(uid));
      } else {
        // Demo mode only — mutate the seeded store so demo screens
        // reflect the closure. In live mode this call was a no-op on
        // empty store state, but it still exercised the demo mutation
        // path on the production route (audit footgun); the RPC above
        // is the single source of truth when configured.
        closeRental(rental.id, { notes });
      }
      setConfirmOpen(false);
      setSubmitted(true);
    } catch (err) {
      const eventId = logEvent(
        'rental_close_failed',
        'error',
        { op: 'close_rental_contract' },
        err,
      );
      setCloseError(withSupportId(translateError(err, t), eventId));
      // A refusal usually means the contract moved on meanwhile (closed
      // from another device, for instance): re-read it, and if it is no
      // longer active the page shows that instead of the form.
      void guard.verify({ soft: true });
    } finally {
      setBusy(false);
    }
  };

  if (submitted || alreadyClosed) {
    return (
      <>
        <Header title={t('merchant.close.title')} showBack />
        <Screen padded={false} className="bg-beige-100">
          <div className="container-page pt-10 pb-10 space-y-5 flex flex-col min-h-full">
            {/* Design-language success header (matches M07/M11): green
                halo circle + centered title/subtitle + real reference. */}
            <div className="flex flex-col items-center text-center">
              <span className="h-[76px] w-[76px] rounded-full bg-green-700 text-white grid place-items-center ring-[14px] ring-green-50">
                <CheckIcon size={30} strokeWidth={2.5} />
              </span>
              <h1 className="mt-6 text-[21px] font-bold text-navy-700">
                {t('merchant.close.success.title')}
              </h1>
              <p className="mt-2 text-[13px] text-ink-600 leading-[1.9] max-w-[280px]">
                {t('merchant.close.success.subtitle')}
              </p>
              <div className="mt-3 inline-flex items-center gap-2 rounded-full bg-white ring-1 ring-beige-200 px-3.5 py-1.5 text-[12px] font-bold text-navy-700">
                <BadgeCheckIcon size={14} className="text-green-700" />
                <span className="num" dir="ltr">{rental.contractRef}</span>
              </div>
            </div>

            <Card padded className="space-y-3">
              <SectionHeader
                title={t('merchant.close.summary')}
                className="mb-0"
              />
              <div className="flex items-center gap-3">
                <span className="h-10 w-10 shrink-0 rounded-xl bg-canvas-100 text-ink-700 grid place-items-center">
                  <PackageIcon size={18} />
                </span>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-ink-900 truncate">
                    {rental.item}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-400 truncate">
                    {rental.customerName}
                  </div>
                </div>
              </div>
              <CardDivider />
              <Row
                label={t('merchant.close.closedAt')}
                value={
                  <span className="num">
                    {formatDate(rental.closedAt ?? new Date().toISOString(), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </span>
                }
              />
              <CardDivider />
              <Row
                label={t('merchant.close.contractRef')}
                value={<span className="num">{rental.contractRef}</span>}
              />
              <CardDivider />
              <Row
                label={t('merchant.close.totalPaid')}
                value={
                  <span className="num">
                    {formatCurrency(rental.monthlyAmount)}
                  </span>
                }
              />
            </Card>

            <div className="mt-auto space-y-2.5 pt-4">
              <Button
                size="lg"
                block
                leading={<InfoIcon size={16} />}
                onClick={() => navigate(`/merchant/rentals/${rental.id}`)}
              >
                {t('merchant.close.success.backToRental')}
              </Button>
              <Button
                variant="secondary"
                block
                onClick={() => navigate('/merchant/rentals')}
              >
                {t('merchant.close.success.backToList')}
              </Button>
            </div>
          </div>
        </Screen>
      </>
    );
  }

  return (
    <>
      <Header
        title={t('merchant.close.title')}
        subtitle={rental.contractRef}
        showBack
      />
      <Screen padded={false} className="bg-canvas">
        <div className="container-page pt-5 pb-10 space-y-5">
          <form className="space-y-4" onSubmit={onSubmit} noValidate>
            {/* M14 intent card — what closing does, in the design's
                white-card language (the dark hero is gone). */}
            <div className="rounded-[14px] bg-white ring-1 ring-beige-200 px-[18px] py-4 flex items-start gap-3">
              <span className="h-10 w-10 shrink-0 rounded-xl bg-green-50 text-green-700 grid place-items-center">
                <PackageIcon size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-bold text-navy-700">
                  {t('merchant.close.hero.title')}
                </div>
                <p className="mt-1 text-[12.5px] text-ink-500 leading-relaxed">
                  {t('merchant.close.hero.subtitle')}
                </p>
              </div>
            </div>

            {/* M14 receipt confirmation — first, per the design. */}
            <label className="flex items-start gap-3 rounded-[14px] bg-white ring-1 ring-beige-200 px-[18px] py-4 cursor-pointer select-none">
              <span
                className={`h-5 w-5 mt-0.5 shrink-0 rounded-md grid place-items-center ring-1 ${
                  confirm
                    ? 'bg-navy-700 ring-navy-700 text-white'
                    : 'bg-white ring-beige-300 text-transparent'
                }`}
              >
                <CheckIcon size={12} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-bold text-ink-900">
                  {t('merchant.close.confirm.title')}
                </div>
                <div className="mt-0.5 text-[12px] text-ink-500 leading-relaxed">
                  {t('merchant.close.confirm.subtitle')}
                </div>
              </div>
              <input
                type="checkbox"
                className="sr-only"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
              />
            </label>

            {/* Rental summary */}
            <Card padded className="space-y-3">
              <SectionHeader
                title={t('merchant.close.rental')}
                className="mb-0"
              />
              <div className="flex items-center gap-3">
                <span className="h-10 w-10 shrink-0 rounded-xl bg-canvas-100 text-ink-700 grid place-items-center">
                  <PackageIcon size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold text-ink-900 truncate">
                    {rental.item}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-ink-400 truncate">
                    <UsersIcon size={11} />
                    <span className="truncate">{rental.customerName}</span>
                  </div>
                </div>
              </div>
              {/* Design M14: full-width label/value rows (the old 3-col
                  tiles clipped long localized dates). */}
              <div>
                <SummaryRow
                  label={t('merchant.close.fields.start')}
                  value={<span className="num">{formatDate(rental.startDate)}</span>}
                />
                <SummaryRow
                  label={t('merchant.close.fields.end')}
                  value={<span className="num">{formatDate(rental.endDate)}</span>}
                />
                <SummaryRow
                  label={t('merchant.close.fields.rentalFee')}
                  value={<span className="num font-bold">{formatCurrency(rental.monthlyAmount)}</span>}
                  last
                />
              </div>
            </Card>

            {/* Linked docs */}
            <Card padded className="space-y-3">
              <SectionHeader
                title={t('merchant.close.linked')}
                className="mb-0"
              />
              <LinkedRow
                icon={<DocIcon size={16} />}
                tone="bg-canvas-100 text-ink-700"
                label={t('merchant.rental.docs.contract')}
                refValue={rental.contractRef}
              />
              {/* Promissory-note row — hidden in the current phase
                  (ENABLE_PAYMENTS_AND_NOTES). */}
              {ENABLE_PAYMENTS_AND_NOTES && (
                <>
                  <CardDivider />
                  <LinkedRow
                    icon={<SignatureIcon size={16} />}
                    tone="bg-gold-50 text-gold-700"
                    label={t('merchant.rental.docs.note')}
                    refValue={rental.noteRef}
                  />
                </>
              )}
            </Card>

            {/* Receipt time — recorded with the closure (20260502131650) */}
            <Card padded className="space-y-3" data-testid="close-receipt-time">
              <SectionHeader
                title={t('merchant.close.receipt.title')}
                className="mb-0"
              />
              {declarationAt ? (
                <p
                  className="text-[12.5px] text-ink-600 leading-relaxed"
                  data-testid="close-receipt-declaration"
                >
                  {t('merchant.close.receipt.declaration', {
                    at: formatDate(declarationAt, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }),
                  })}
                </p>
              ) : (
                <>
                  <p className="text-[12px] text-ink-500 leading-relaxed">
                    {t('merchant.close.receipt.hint')}
                  </p>
                  <div
                    role="radiogroup"
                    aria-label={t('merchant.close.receipt.title')}
                    className="grid grid-cols-2 gap-2"
                  >
                    {(['now', 'earlier'] as const).map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        role="radio"
                        aria-checked={receiptChoice === choice}
                        data-testid={`close-receipt-${choice}`}
                        onClick={() => {
                          setReceiptChoice(choice);
                          setReceiptIssue(null);
                          if (choice === 'earlier' && !receiptValue) {
                            setReceiptValue(dateTimeLocalValue(Date.now()));
                          }
                        }}
                        className={`h-11 rounded-xl2 text-[13px] font-bold ring-1 transition-colors ${
                          receiptChoice === choice
                            ? 'bg-navy-700 text-white ring-navy-700'
                            : 'bg-white text-navy-700 ring-beige-300 hover:bg-beige-50'
                        }`}
                      >
                        {t(`merchant.close.receipt.${choice}`)}
                      </button>
                    ))}
                  </div>
                  {receiptChoice === 'now' ? (
                    <p className="text-[12px] text-ink-500 leading-relaxed">
                      {t('merchant.close.receipt.nowHint')}
                    </p>
                  ) : (
                    <FormField
                      label={t('merchant.close.receipt.timeLabel')}
                      required
                      hint={!receiptIssue ? t('merchant.close.receipt.timeHint') : undefined}
                      error={
                        receiptIssue
                          ? t(`merchant.close.receipt.errors.${receiptIssue}`)
                          : undefined
                      }
                    >
                      <GregorianDateTimeField
                        value={receiptValue}
                        onValueChange={(v) => {
                          setReceiptValue(v);
                          setReceiptIssue(null);
                        }}
                        locale={locale}
                        t={t}
                        invalid={Boolean(receiptIssue)}
                      />
                    </FormField>
                  )}
                </>
              )}
            </Card>

            {/* Notes */}
            <Card padded className="space-y-3">
              <SectionHeader
                title={t('merchant.close.notes.title')}
                className="mb-0"
                action={
                  <span className="text-[11.5px] text-ink-400">
                    {t('common.optional')}
                  </span>
                }
              />
              <FormField label={t('merchant.close.notes.label')}>
                <Textarea
                  rows={3}
                  placeholder={t('merchant.close.notes.placeholder')}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </FormField>
            </Card>

            {/* Alt action info */}
            <div className="rounded-xl2 bg-warn-50 ring-1 ring-warn-500/15 p-3.5 flex items-start gap-3">
              <span className="h-9 w-9 shrink-0 rounded-xl bg-white text-warn-600 grid place-items-center ring-1 ring-warn-500/20">
                <InfoIcon size={16} />
              </span>
              <div className="min-w-0 flex-1 text-[12px] text-warn-700/90 leading-relaxed">
                <div className="text-warn-800 font-semibold mb-0.5">
                  {t('merchant.close.altTitle')}
                </div>
                <div>{t('merchant.close.altHint')}</div>
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/merchant/rentals/${rental.id}/damage/new`)
                  }
                  className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-warn-800 hover:underline"
                >
                  {t('merchant.close.altAction')}
                </button>
              </div>
            </div>

            <StatusChip
              size="md"
              tone="success"
              dot
              label={t('merchant.close.outcome.closedPreview')}
              className="self-center mx-auto"
            />

            {closeError && (
              <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700 leading-relaxed">
                {closeError}
              </div>
            )}

            <Button
              type="submit"
              size="lg"
              block
              loading={busy}
              disabled={!confirm}
              leading={<CheckIcon size={16} />}
              className="!bg-navy-700 hover:!bg-navy-800 active:!bg-navy-800 disabled:!bg-navy-700/50"
            >
              {t('merchant.close.submit')}
            </Button>
          </form>
        </div>
      </Screen>

      <ConfirmSheet
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={handleConfirmedClose}
        title={t('merchant.close.confirmSheet.title')}
        description={t('merchant.close.confirmSheet.description', {
          item: rental.item,
          customer: rental.customerName,
        })}
        confirmLabel={t('merchant.close.confirmSheet.confirm')}
        cancelLabel={t('common.cancel')}
        icon={<CheckIcon size={18} />}
        tone="success"
      />
    </>
  );
}

function SummaryRow({
  label,
  value,
  last,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  last?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-3 py-2.5 ${
        last ? '' : 'border-b border-beige-100'
      }`}
    >
      <span className="text-[12.5px] text-ink-500 shrink-0">{label}</span>
      <span className="text-[13px] font-semibold text-ink-900 text-end">{value}</span>
    </div>
  );
}

function LinkedRow({
  icon,
  tone,
  label,
  refValue,
}: {
  icon: React.ReactNode;
  tone: string;
  label: React.ReactNode;
  refValue: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className={`h-9 w-9 rounded-xl grid place-items-center shrink-0 ${tone}`}>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold text-ink-900 truncate">
          {label}
        </div>
        <div className="mt-0.5 text-[11px] text-ink-400 num truncate">{refValue}</div>
      </div>
    </div>
  );
}

function Row({
  label,
  value,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-[11.5px] font-medium uppercase tracking-wide text-ink-400">
        {label}
      </div>
      <div className="mt-0.5 text-[13.5px] font-semibold text-ink-900 leading-relaxed">
        {value}
      </div>
    </div>
  );
}
