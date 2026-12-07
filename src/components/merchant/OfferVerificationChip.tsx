import { StatusChip } from '@/components/ui';
import { ClockIcon, XIcon } from '@/components/icons';
import { useT } from '@/lib/i18n';
import type { MerchantOfferVerification } from '@/lib/identityVerification';

/** «بانتظار التحقق» / «لم يُقبل العرض» on an offer whose customer
 *  started (or was refused by) the identity verification through
 *  Nafath. Renders nothing for 'none' / 'verified' / no row. */
export function OfferVerificationChip({
  verification,
  size = 'sm',
}: {
  verification: MerchantOfferVerification | null | undefined;
  size?: 'sm' | 'md';
}) {
  const t = useT();
  if (!verification) return null;
  if (verification.status === 'awaiting') {
    return (
      <span data-testid="offer-verification-chip" data-status="awaiting">
        <StatusChip
          size={size}
          tone="warn"
          dot={false}
          icon={<ClockIcon size={13} />}
          label={t('idv.merchant.awaitingChip')}
        />
      </span>
    );
  }
  if (verification.status === 'rejected') {
    return (
      <span data-testid="offer-verification-chip" data-status="rejected">
        <StatusChip
          size={size}
          tone="danger"
          dot={false}
          icon={<XIcon size={13} />}
          label={t('idv.merchant.rejectedChip')}
        />
      </span>
    );
  }
  return null;
}
