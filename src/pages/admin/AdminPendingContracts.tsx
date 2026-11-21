import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { Button, Card, EmptyState, PageSkeleton, StatusChip } from '@/components/ui';
import { ChevronIcon, ClockIcon, InfoIcon } from '@/components/icons';
import { cn } from '@/lib/cn';
import { useI18n, useT } from '@/lib/i18n';
import { logEvent } from '@/lib/observability/log';
import { translateError } from '@/lib/errors';
import {
  listAdminPendingContracts,
  useSupabaseAuth,
  type AdminPendingContractListItem,
} from '@/lib/supabase';
import {
  ADMIN_QUEUE_BUCKETS,
  activationDeadline,
  adminQueueBucket,
  adminQueueBucketTone,
  adminQueueNeedsAttention,
  decisionStatusLabelKey,
  decisionStatusTone,
  effectiveDeadline,
  type AdminQueueBucket,
} from '@/lib/pendingContractWorkflows';

// =====================================================================
// /admin/pending-contracts — accepted contracts that were never
// activated (migration 20260502131450). LIVE rows only; nothing here is
// seeded. The list is read-only: every decision is taken on the
// contract's own page, by a named function of the database.
//
// A contract is listed while it is pending, and afterwards whenever a
// cancellation decision is on record for it — so the decision and its
// audit trail stay reachable once the contract is cancelled.
// =====================================================================

type Filter = 'attention' | AdminQueueBucket | 'all';
const FILTERS: Filter[] = ['attention', ...ADMIN_QUEUE_BUCKETS, 'all'];

type Entry = AdminPendingContractListItem & {
  bucket: AdminQueueBucket;
  deadline: Date | null;
};

export default function AdminPendingContracts() {
  const t = useT();
  const { formatDate, dir, locale } = useI18n();
  const { configured } = useSupabaseAuth();
  const [items, setItems] = useState<AdminPendingContractListItem[] | null>(null);
  const [loading, setLoading] = useState<boolean>(() => configured);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('attention');
  const [reloadKey, setReloadKey] = useState(0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!configured) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    listAdminPendingContracts()
      .then((rows) => {
        if (cancelled) return;
        setItems(rows);
        setNow(new Date());
      })
      .catch((err) => {
        if (cancelled) return;
        logEvent('rpc_failure', 'warn', { op: 'list_admin_pending_contracts' }, err);
        // Never an empty list in place of a failed read.
        setError(translateError(err, t, 'pendingWorkflows.admin.list.loadError'));
        setItems(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [configured, reloadKey, t]);

  const entries = useMemo<Entry[]>(
    () =>
      (items ?? []).map((item) => {
        const phaseInput = {
          status: item.contract.status,
          baseDeadline: activationDeadline({
            startsAt: item.startsAt,
            acceptedAt: item.contract.created_at,
            startDate: item.contract.start_date,
            endDate: item.contract.end_date,
          }),
          lateActivationUntil: item.lateActivation?.valid_until ?? null,
        };
        return {
          ...item,
          deadline: effectiveDeadline(phaseInput),
          bucket: adminQueueBucket(
            { ...phaseInput, hasOpenDecision: item.decisions.some((d) => d.status === 'open') },
            now,
          ),
        };
      }),
    [items, now],
  );

  const matches = (e: Entry, f: Filter) =>
    f === 'all' ? true : f === 'attention' ? adminQueueNeedsAttention(e.bucket) : e.bucket === f;
  const filtered = useMemo(() => entries.filter((e) => matches(e, filter)), [entries, filter]);

  return (
    <>
      <Header title={t('pendingWorkflows.admin.list.title')} showBack />
      <Screen padded={false} className="bg-canvas" onRefresh={() => setReloadKey((k) => k + 1)}>
        <div className="container-wide pt-5 pb-10 space-y-4" data-testid="admin-pending-contracts">
          <p className="text-[12.5px] text-ink-500 leading-relaxed">
            {t('pendingWorkflows.admin.list.intro')}
          </p>

          <div className="flex gap-2 overflow-x-auto scrollbar-none -mx-1 px-1" role="tablist">
            {FILTERS.map((f) => {
              const active = f === filter;
              return (
                <button
                  key={f}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(f)}
                  className={cn(
                    'h-9 px-4 rounded-full text-[12.5px] font-semibold whitespace-nowrap transition-colors',
                    active ? 'bg-navy-700 text-white' : 'bg-white text-ink-700 ring-1 ring-beige-200',
                  )}
                >
                  {t(`pendingWorkflows.admin.list.filters.${f}`)}{' '}
                  <span dir="ltr" className="num">
                    {entries.filter((e) => matches(e, f)).length}
                  </span>
                </button>
              );
            })}
          </div>

          {loading ? (
            <PageSkeleton rows={4} />
          ) : error ? (
            <EmptyState
              tone="danger"
              icon={<InfoIcon size={22} />}
              title={error}
              action={
                <Button size="sm" onClick={() => setReloadKey((k) => k + 1)}>
                  {t('pendingWorkflows.retry')}
                </Button>
              }
            />
          ) : entries.length === 0 ? (
            <EmptyState icon={<InfoIcon size={22} />} title={t('pendingWorkflows.admin.list.empty')} />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<InfoIcon size={22} />}
              title={t('pendingWorkflows.admin.list.emptyFiltered')}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 items-start [&>*]:min-w-0">
              {filtered.map((e) => {
                const latest = e.decisions[0] ?? null;
                const merchantName =
                  e.merchant?.display_name?.[locale] ??
                  e.merchant?.display_name?.ar ??
                  e.merchant?.company_name ??
                  '—';
                return (
                  <Link
                    key={e.contract.id}
                    to={`/admin/pending-contracts/${e.contract.id}`}
                    className="block"
                    data-testid="admin-pending-row"
                    data-bucket={e.bucket}
                  >
                    <Card padded className="space-y-2.5 transition-transform active:scale-[0.995]">
                      <div className="flex items-center gap-3">
                        <span className="h-10 w-10 shrink-0 rounded-xl bg-canvas-100 ring-1 ring-canvas-200 text-ink-600 grid place-items-center">
                          <ClockIcon size={17} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13.5px] font-semibold text-ink-900 truncate">
                            {merchantName}
                            <span className="text-ink-400 font-normal"> · </span>
                            {e.customerName ?? '—'}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-ink-400 truncate num" dir="ltr">
                            {e.contract.contract_number}
                          </div>
                        </div>
                        <ChevronIcon
                          size={14}
                          className={cn('text-ink-300 shrink-0', dir === 'rtl' ? '' : 'rotate-180')}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusChip
                          size="sm"
                          tone={adminQueueBucketTone(e.bucket)}
                          dot
                          label={
                            // A contract that left "pending" shows its own
                            // status word: cancelled stays cancelled.
                            e.bucket === 'closed'
                              ? t(`status.contract.${e.contract.status}`)
                              : t(`pendingWorkflows.admin.bucket.${e.bucket}`)
                          }
                        />
                        {/* An open decision on a contract that left
                            "pending": the contract's own status stays
                            visible next to it. */}
                        {e.bucket !== 'closed' && e.contract.status !== 'pending' && (
                          <StatusChip
                            size="sm"
                            tone="neutral"
                            label={t(`status.contract.${e.contract.status}`)}
                          />
                        )}
                        {e.returnConfirmation && (
                          <StatusChip
                            size="sm"
                            tone="neutral"
                            label={t('pendingWorkflows.admin.list.returnConfirmed')}
                          />
                        )}
                        {latest && (
                          <StatusChip
                            size="sm"
                            tone={decisionStatusTone(latest.status)}
                            label={`${t(`pendingWorkflows.finding.${latest.finding}.short`)} — ${t(
                              decisionStatusLabelKey(latest.status),
                            )}`}
                          />
                        )}
                      </div>
                      {e.contract.status === 'pending' && (
                        <div className="text-[11.5px] text-ink-500">
                          {t('pendingWorkflows.admin.list.deadline', {
                            at: e.deadline
                              ? formatDate(e.deadline, { dateStyle: 'medium', timeStyle: 'short' })
                              : '—',
                          })}
                        </div>
                      )}
                    </Card>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </Screen>
    </>
  );
}
