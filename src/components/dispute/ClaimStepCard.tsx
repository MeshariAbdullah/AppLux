import { ClockIcon, InfoIcon } from '@/components/icons';
import { Card, SectionHeader, StatusChip, type StatusTone } from '@/components/ui';
import { cn } from '@/lib/cn';
import {
  claimStepInfo,
  claimStepTextKey,
  contractEndedByClaim,
  holdBasisOf,
  type ClaimStepCaseLike,
  type ClaimStepProposalLike,
} from '@/lib/disputeDeadline';
import { formatValidUntil } from '@/lib/offerExpiry';

// =====================================================================
// 20260502132100 — every step of a claim has a deadline, and the end of
// a claim settles the rental.
//
// ClaimStepCard: for an OPEN claim, who is awaited, until when, and what
// happens on silence — one text per situation and viewer. The server
// takes the step (the 15-minute job); this card only says it.
//
// ClaimEndRules: what each end of the claim does to the rental and to
// the customer's eligibility, shown while the claim is open.
// =====================================================================

type T = (key: string, vars?: Record<string, string | number>) => string;

export function ClaimStepCard({
  t,
  locale,
  kase,
  proposals,
  viewer,
  nowMs = Date.now(),
}: {
  t: T;
  locale: 'ar' | 'en';
  kase: ClaimStepCaseLike;
  proposals: ClaimStepProposalLike[];
  viewer: 'customer' | 'merchant' | 'admin';
  nowMs?: number;
}) {
  const info = claimStepInfo(kase, proposals, nowMs);
  if (!info) return null;
  const key = claimStepTextKey(info, viewer);
  const deadlineLabel = formatValidUntil(info.deadline, locale);
  const mine =
    viewer !== 'admin' && info.awaited !== 'lend' && info.awaited.includes(viewer);
  return (
    <Card padded className="space-y-2" data-testid="claim-step" data-step={info.step}>
      <div className="flex items-center gap-2.5">
        <ClockIcon size={16} className={cn('shrink-0', mine ? 'text-warn-600' : 'text-ink-400')} />
        <div className="text-[13.5px] font-semibold text-ink-900" data-testid="claim-step-title">
          {t(`${key}.title`)}
        </div>
      </div>
      {info.step !== 'lend_preparing' && (
        <div
          className={cn(
            'rounded-xl2 px-3.5 py-2.5 text-[12px] num',
            info.overdue
              ? 'bg-canvas-100 ring-1 ring-canvas-200 text-ink-600'
              : 'bg-warn-50 ring-1 ring-warn-500/25 text-warn-700',
          )}
          data-testid="claim-step-deadline"
        >
          {info.overdue
            ? t(info.step === 'customer_response' ? 'disputes.steps.overdueFirst' : 'disputes.steps.overdue')
            : deadlineLabel
              ? t('disputes.steps.deadline', { dateTime: deadlineLabel })
              : t('disputes.steps.noDeadline')}
        </div>
      )}
      <p className="text-[12.5px] text-ink-600 leading-relaxed" data-testid="claim-step-silence">
        {t(`${key}.body`)}
      </p>
    </Card>
  );
}

export function ClaimEndRules({
  t,
  viewer,
  heldAmountLabel,
}: {
  t: T;
  viewer: 'customer' | 'merchant';
  /** The amount that would stay held without agreement (the claim
   *  amount, never above the item value), formatted. */
  heldAmountLabel: string;
}) {
  return (
    <Card padded className="space-y-2" data-testid="claim-end-rules">
      <div className="flex items-center gap-2.5">
        <InfoIcon size={15} className="text-ink-400 shrink-0" />
        <div className="text-[13px] font-semibold text-ink-900">{t('disputes.endRules.title')}</div>
      </div>
      <p className="text-[12.5px] text-ink-600 leading-relaxed">{t('disputes.endRules.active')}</p>
      <ul className="space-y-1.5 text-[12.5px] text-ink-600 leading-relaxed list-disc ps-5">
        <li data-testid="claim-end-agreement">{t(`disputes.endRules.${viewer}.agreement`)}</li>
        <li data-testid="claim-end-no-agreement">
          {t(`disputes.endRules.${viewer}.noAgreement`, { amount: heldAmountLabel })}
        </li>
        {/* 20260502132200 — the merchant's silence on Lend's proposal drops
            the claim; a held amount is never released automatically. */}
        <li data-testid="claim-end-dropped">{t(`disputes.endRules.${viewer}.dropped`)}</li>
        <li data-testid="claim-end-release">{t(`disputes.endRules.${viewer}.release`)}</li>
      </ul>
    </Card>
  );
}

export { prospectiveHeld } from '@/lib/disputeDeadline';

/** The rental after its claim ended — on the claim pages. Shown only
 *  for a rental the claim closed (closure_via 'dispute'). */
export function ClaimRentalEndCard({
  t,
  viewer,
  closureReason,
  hold,
  formatCurrency,
}: {
  t: T;
  viewer: 'customer' | 'merchant' | 'admin';
  closureReason: string | null | undefined;
  hold: {
    held_amount: number | string;
    released_amount: number | string;
    hold_basis?: string | null;
    released_at?: string | null;
    released_by_party?: string | null;
  } | null;
  formatCurrency: (n: number) => string;
}) {
  const end = contractEndedByClaim(closureReason);
  if (!end) return null;
  // 20260502132200 — what is held: the claim amount, or Lend's amount
  const basis = t(`disputes.holdBasis.${holdBasisOf(hold)}`);
  let body: string;
  if (end === 'settled' || end === 'dropped') body = t(`disputes.rentalEnd.${end}.${viewer}`);
  else if (viewer !== 'customer') body = t(`disputes.rentalEnd.unresolved.${viewer}`, { basis });
  else if (hold && Number(hold.held_amount) > 0)
    body = t('disputes.rentalEnd.unresolved.customer', {
      held: formatCurrency(Number(hold.held_amount)),
      released: formatCurrency(Number(hold.released_amount)),
      basis,
    });
  else body = t('disputes.rentalEnd.unresolved.customerNoHold');
  const releasedNote =
    end === 'unresolved' && hold && hold.released_at
      ? t(`disputes.rentalEnd.released.${hold.released_by_party === 'lend' ? 'lend' : 'merchant'}`, {
          held: formatCurrency(Number(hold.held_amount)),
        })
      : null;
  return (
    <Card padded className="space-y-1.5" data-testid="claim-rental-end" data-end={end}>
      <div className="text-[13.5px] font-semibold text-ink-900" data-testid="claim-rental-end-title">
        {t(`disputes.rentalEnd.${end}.title`)}
      </div>
      <p className="text-[12.5px] text-ink-600 leading-relaxed" data-testid="claim-rental-end-body">
        {body}
      </p>
      {releasedNote && (
        <p className="text-[12.5px] text-success-700 leading-relaxed" data-testid="claim-rental-end-released">
          {releasedNote}
        </p>
      )}
    </Card>
  );
}

/** 20260502132200 — Lend's proposal as a record, once the claim ended:
 *  the amount, the date, each party's answer and the proposal's state
 *  (accepted / rejected / lapsed without an answer). */
export function LendProposalRecord({
  t,
  proposal,
  formatCurrency,
  formatDate,
}: {
  t: T;
  proposal: {
    amount: number | string;
    note?: string | null;
    status: string;
    created_at: string;
    dispute_proposal_responses?: { party: string; accepted: boolean }[] | null;
  };
  formatCurrency: (n: number) => string;
  formatDate: (d: string) => string;
}) {
  const tone: StatusTone = proposal.status === 'accepted' ? 'success' : proposal.status === 'pending' ? 'warn' : 'neutral';
  const answer = (party: 'customer' | 'merchant') => {
    const r = (proposal.dispute_proposal_responses ?? []).find((x) => x.party === party);
    return t(`disputes.lend.record.answer.${r ? (r.accepted ? 'accepted' : 'rejected') : 'none'}`);
  };
  return (
    <Card padded className="space-y-2.5" data-testid="lend-proposal-record" data-status={proposal.status}>
      <SectionHeader title={t('disputes.lend.record.title')} className="mb-0" />
      <div className="rounded-xl2 bg-lavender-50 ring-1 ring-lavender-200 p-3.5 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12.5px] font-semibold text-lavender-800">{t('disputes.lend.proposalTitle')}</span>
          <span data-testid="lend-proposal-record-status">
            <StatusChip size="sm" tone={tone} dot={false} label={t(`disputes.settlement.status.${proposal.status}`)} />
          </span>
        </div>
        <div className="text-[17px] font-bold text-ink-900 num leading-tight" dir="ltr">
          {formatCurrency(Number(proposal.amount))}
        </div>
        {proposal.note && <p className="text-[12px] text-ink-600 leading-relaxed">{proposal.note}</p>}
        <div className="text-[11px] text-ink-400 num">
          {t('disputes.lend.proposedAt')} · {formatDate(proposal.created_at)}
        </div>
      </div>
      <div className="space-y-1 text-[12.5px] text-ink-700" data-testid="lend-proposal-record-answers">
        <div>
          {t('disputes.lend.record.customer')}: <span className="font-semibold">{answer('customer')}</span>
        </div>
        <div>
          {t('disputes.lend.record.merchant')}: <span className="font-semibold">{answer('merchant')}</span>
        </div>
      </div>
    </Card>
  );
}
