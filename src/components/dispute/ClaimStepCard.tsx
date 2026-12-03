import { ClockIcon, InfoIcon } from '@/components/icons';
import { Card } from '@/components/ui';
import { cn } from '@/lib/cn';
import {
  claimStepInfo,
  claimStepTextKey,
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
  hold: { held_amount: number | string; released_amount: number | string } | null;
  formatCurrency: (n: number) => string;
}) {
  const end =
    closureReason === 'dispute_unresolved' ? 'unresolved' : closureReason === 'dispute_settled' ? 'settled' : null;
  if (!end) return null;
  let body: string;
  if (end === 'settled') body = t(`disputes.rentalEnd.settled.${viewer}`);
  else if (viewer !== 'customer') body = t(`disputes.rentalEnd.unresolved.${viewer}`);
  else if (hold && Number(hold.held_amount) > 0)
    body = t('disputes.rentalEnd.unresolved.customer', {
      held: formatCurrency(Number(hold.held_amount)),
      released: formatCurrency(Number(hold.released_amount)),
    });
  else body = t('disputes.rentalEnd.unresolved.customerNoHold');
  return (
    <Card padded className="space-y-1.5" data-testid="claim-rental-end" data-end={end}>
      <div className="text-[13.5px] font-semibold text-ink-900" data-testid="claim-rental-end-title">
        {t(`disputes.rentalEnd.${end}.title`)}
      </div>
      <p className="text-[12.5px] text-ink-600 leading-relaxed" data-testid="claim-rental-end-body">
        {body}
      </p>
    </Card>
  );
}
