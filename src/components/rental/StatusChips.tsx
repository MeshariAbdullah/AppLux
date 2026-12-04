import { StatusChip, type StatusTone } from '@/components/ui';
import { ENABLE_PAYMENTS_AND_NOTES } from '@/lib/featureFlags';
import { useT } from '@/lib/i18n';
import type {
  ContractStatus,
  HistoryStatus,
  InvoiceStatus,
  NoteStatus,
} from '@/lib/data';

const invoiceTone: Record<InvoiceStatus, StatusTone> = {
  due: 'brand',
  overdue: 'danger',
  paid: 'success',
};
export function InvoiceStatusChip({ status }: { status: InvoiceStatus }) {
  const t = useT();
  // Current phase: UI status 'paid' maps from DB 'accepted' — the
  // customer APPROVED; no payment happened. Show "approved" instead of
  // "مدفوعة". Internal status values stay unchanged; label only.
  const label =
    !ENABLE_PAYMENTS_AND_NOTES && status === 'paid'
      ? t('status.invoice.approvedSimple')
      : t(`status.invoice.${status}`);
  return <StatusChip tone={invoiceTone[status]} label={label} />;
}

const contractTone: Record<ContractStatus, StatusTone> = {
  active: 'success',
  pending: 'warn',
  ended: 'neutral',
  cancelled: 'neutral',
};
export function ContractStatusChip({
  status,
  closureReason,
}: {
  status: ContractStatus;
  /** 20260502132100 — a rental ended by its claim has its own label:
   *  "Ended in dispute" without agreement, "Closed by settlement" with
   *  one. Never "returned". */
  closureReason?: string | null;
}) {
  const t = useT();
  if (status === 'ended' && closureReason === 'dispute_unresolved') {
    return <StatusChip tone="neutral" label={t('status.contract.endedInDispute')} />;
  }
  if (status === 'ended' && closureReason === 'dispute_settled') {
    return <StatusChip tone="neutral" label={t('status.contract.closedBySettlement')} />;
  }
  // 20260502132200 — the claim dropped: closed, everything released.
  if (status === 'ended' && closureReason === 'claim_dropped') {
    return <StatusChip tone="neutral" label={t('status.contract.claimDropped')} />;
  }
  return <StatusChip tone={contractTone[status]} label={t(`status.contract.${status}`)} />;
}

const noteTone: Record<NoteStatus, StatusTone> = {
  signed: 'gold',
  pending: 'warn',
  defaulted: 'danger',
};
export function NoteStatusChip({ status }: { status: NoteStatus }) {
  const t = useT();
  return <StatusChip tone={noteTone[status]} label={t(`status.note.${status}`)} />;
}

const historyTone: Record<HistoryStatus, StatusTone> = {
  completed: 'success',
  closed: 'neutral',
  cancelled: 'danger',
  disputed: 'neutral',
  dropped: 'neutral',
};
export function HistoryStatusChip({ status }: { status: HistoryStatus }) {
  const t = useT();
  return <StatusChip tone={historyTone[status]} label={t(`status.history.${status}`)} />;
}
