import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { Card, EmptyState, PageSkeleton, StatusChip } from '@/components/ui';
import { ChevronIcon, DocIcon, InfoIcon } from '@/components/icons';
import { cn } from '@/lib/cn';
import { holdBasisOf } from '@/lib/disputeDeadline';
import { useI18n, useT } from '@/lib/i18n';
import {
  fetchContractsByIds,
  fetchMerchantsByIds,
  fetchProfilesByIds,
  listDisputeHoldsByContracts,
  listOpenDisputeHoldRequests,
  useSupabaseAuth,
  type ContractDisputeHoldRow,
  type DisputeHoldRequestRow,
} from '@/lib/supabase';

// =====================================================================
// /admin/hold-requests — 20260502132200. The parties' requests to update
// a dispute that ended without agreement: first those awaiting Lend's
// decision, then those sent to the other party for an answer.
// =====================================================================

type Entry = {
  row: DisputeHoldRequestRow;
  contractNumber: string | null;
  customerName: string;
  merchantName: string;
  hold: ContractDisputeHoldRow | null;
};

export default function AdminHoldRequests() {
  const t = useT();
  const { formatCurrency, formatDate, dir, locale } = useI18n();
  const { configured } = useSupabaseAuth();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!configured) {
      setEntries([]);
      return;
    }
    let cancelled = false;
    setEntries(null);
    (async () => {
      const rows = await listOpenDisputeHoldRequests().catch(() => []);
      const ids = rows.map((r) => r.contract_id);
      const [contracts, holds] = await Promise.all([
        fetchContractsByIds(ids).catch(() => new Map()),
        listDisputeHoldsByContracts(ids).catch(() => new Map<string, ContractDisputeHoldRow>()),
      ]);
      const contractRows = [...contracts.values()];
      const [profiles, merchantRows] = await Promise.all([
        fetchProfilesByIds(contractRows.map((c) => c.customer_user_id)).catch(() => new Map()),
        fetchMerchantsByIds(contractRows.map((c) => c.merchant_id)).catch(() => []),
      ]);
      if (cancelled) return;
      const merchants = new Map(merchantRows.map((m) => [m.id, m]));
      setEntries(
        rows.map((row) => {
          const c = contracts.get(row.contract_id);
          const m = c ? merchants.get(c.merchant_id) : undefined;
          return {
            row,
            contractNumber: c?.contract_number ?? null,
            customerName: (c && profiles.get(c.customer_user_id)?.full_name) ?? '—',
            merchantName: m?.display_name?.[locale] ?? m?.display_name?.ar ?? m?.company_name ?? '—',
            hold: holds.get(row.contract_id) ?? null,
          };
        }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [configured, locale, reloadKey]);

  return (
    <>
      <Header title={t('admin.holdRequests.title')} showBack />
      <Screen padded={false} className="bg-canvas" onRefresh={() => setReloadKey((k) => k + 1)}>
        <div className="container-wide pt-5 pb-10 space-y-4">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">{t('admin.holdRequests.intro')}</p>
          {entries === null ? (
            <PageSkeleton rows={3} />
          ) : entries.length === 0 ? (
            <EmptyState icon={<InfoIcon size={22} />} title={t('admin.holdRequests.empty')} />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 items-start [&>*]:min-w-0" data-testid="admin-hold-requests">
              {entries.map((e) => (
                <Link key={e.row.id} to={`/admin/hold-requests/${e.row.id}`} className="block" data-testid="admin-hold-request-row">
                  <Card padded className="space-y-2.5">
                    <div className="flex items-center gap-3">
                      <span className="h-10 w-10 shrink-0 rounded-xl bg-canvas-100 ring-1 ring-canvas-200 text-ink-600 grid place-items-center">
                        <DocIcon size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[13.5px] font-semibold text-ink-900 truncate">
                          {e.merchantName}
                          <span className="text-ink-400 font-normal"> · </span>
                          {e.customerName}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-ink-400 truncate num" dir="ltr">
                          {e.contractNumber ?? '—'}
                        </div>
                      </div>
                      <ChevronIcon size={14} className={cn('text-ink-300 shrink-0', dir === 'rtl' ? '' : 'rotate-180')} />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusChip
                        size="sm"
                        tone={e.row.status === 'pending_review' ? 'gold' : 'warn'}
                        dot
                        label={t(`admin.holdRequests.status.${e.row.status}`)}
                      />
                      <StatusChip size="sm" tone="neutral" dot={false} label={t(`admin.holdRequests.by.${e.row.requested_by_party}`)} />
                    </div>
                    <div className="flex items-center justify-between text-[11.5px] text-ink-500">
                      <span className="num">
                        {e.hold ? `${formatCurrency(Number(e.hold.held_amount))} · ${t(`disputes.holdBasis.${holdBasisOf(e.hold)}`)}` : '—'}
                      </span>
                      <span className="num">{formatDate(e.row.created_at)}</span>
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </div>
      </Screen>
    </>
  );
}
