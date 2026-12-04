import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { EmptyState, PageSkeleton } from '@/components/ui';
import { BellIcon } from '@/components/icons';
import { cn } from '@/lib/cn';
import {
  claimIdOfClosedNotification,
  contractClosedDisputeAmounts,
  contractClosedNotificationKey,
} from '@/lib/pendingContractWorkflows';
import {
  disputeHoldNotificationContract,
  disputeHoldNotificationKey,
  disputeHoldNotificationVars,
  disputeReminderCopyKey,
  movedToLendCopyKey,
} from '@/lib/disputeDeadline';
import { formatValidUntil } from '@/lib/offerExpiry';
import { useI18n, useT } from '@/lib/i18n';
import { logEvent } from '@/lib/observability/log';
import {
  getSupabase,
  listMyNotifications,
  markNotificationRead,
  useSupabaseAuth,
  type NotificationRow,
} from '@/lib/supabase';

// =====================================================================
// Customer notifications — real rows from public.notifications
// (20260502123400). The page was previously a static empty state.
//
// * Live mode: fetch on mount + refetch on window focus (the required
//   refresh/polling fallback), plus a best-effort realtime INSERT
//   subscription when the platform provides it.
// * Tap: optimistic mark-as-read (RLS-scoped, worst case 0 rows),
//   then deep-link into the offer review flow via the PUBLIC scan
//   token (/review/:token) — never an internal UUID.
// * Demo mode keeps the calm empty state — no fake notifications.
// =====================================================================

export default function Notifications() {
  const t = useT();
  const { locale, formatDate, formatCurrency } = useI18n();
  const navigate = useNavigate();
  const { configured, session } = useSupabaseAuth();

  const [rows, setRows] = useState<NotificationRow[] | null>(null);
  const [loading, setLoading] = useState(configured);

  const refetch = useCallback(async () => {
    if (!configured) return;
    try {
      setRows(await listMyNotifications());
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'list_notifications' }, err);
      // Keep whatever we had; a transient failure must not blank the list.
      setRows((prev) => prev ?? []);
    } finally {
      setLoading(false);
    }
  }, [configured]);

  useEffect(() => {
    void refetch();
    if (!configured) return;
    // Refresh fallback: refetch whenever the tab regains focus.
    const onFocus = () => void refetch();
    window.addEventListener('focus', onFocus);

    // Preferred path: realtime INSERTs (guarded — works only where the
    // notifications table is in the realtime publication).
    const sb = getSupabase();
    const uid = session?.user?.id;
    let channel: ReturnType<NonNullable<typeof sb>['channel']> | null = null;
    try {
      if (sb && uid) {
        channel = sb
          .channel('customer-notifications')
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'notifications',
              filter: `user_id=eq.${uid}`,
            },
            () => void refetch(),
          )
          .subscribe();
      }
    } catch {
      channel = null; // realtime unavailable — focus/mount refetch covers it
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      if (channel && sb) void sb.removeChannel(channel);
    };
  }, [configured, refetch, session?.user?.id]);

  const merchantName = (n: NotificationRow) => {
    const name = n.merchant_display_name;
    const preferred = locale === 'ar' ? name?.ar : name?.en;
    return preferred || name?.ar || name?.en || '';
  };

  // Copy key per notification type. Dispute types (20260502124700)
  // reuse localized notifications.<type>.{title,body}; offer_issued
  // keeps its historical key.
  const copyKey = (n: NotificationRow) =>
    n.type === 'offer_issued'
      ? 'offerIssued'
      : // A cancelled contract (administrator decision) arrives as
        // "contract_closed" with status "cancelled": its own copy —
        // never the closed-rental wording.
        (n.type as string) === 'contract_closed'
        ? contractClosedNotificationKey(n.metadata)
        : // 20260502132100 — the reminder speaks of the awaited step; a
          // move to Lend after a silence is not "the two rounds ended".
          (n.type as string) === 'dispute_deadline_reminder'
          ? disputeReminderCopyKey(n.metadata, 'customer')
          : (n.type as string) === 'dispute_moved_to_lend'
            ? movedToLendCopyKey(n.metadata)
            : // 20260502132200 — the claim dropped; a held amount released;
              // a request to update the dispute sent on or refused.
              (n.type as string).startsWith('dispute_hold_') || (n.type as string) === 'dispute_claim_dropped'
              ? disputeHoldNotificationKey(n.type as string, n.metadata, 'customer')
              : n.type;

  // The body; a rental ended in dispute names what stays held and what
  // was released (amounts carried by the notification), when it can.
  const bodyText = (n: NotificationRow) => {
    const key = copyKey(n);
    if (key === 'contract_closed_dispute_unresolved') {
      const a = contractClosedDisputeAmounts(n.metadata);
      return a
        ? t('notifications.contract_closed_dispute_unresolved.body', {
            held: formatCurrency(a.held),
            released: formatCurrency(a.released),
          })
        : t('notifications.contract_closed_dispute_unresolved.bodyPlain');
    }
    return t(`notifications.${key}.body`, {
      merchantName: merchantName(n),
      ...disputeHoldNotificationVars(n.metadata, formatCurrency, (iso) => formatValidUntil(iso, locale) ?? formatDate(iso)),
    });
  };

  const open = (n: NotificationRow) => {
    if (!n.read_at) {
      // Optimistic — the row flips locally; the DB write is RLS-safe.
      setRows((prev) =>
        prev?.map((r) =>
          r.id === n.id ? { ...r, read_at: new Date().toISOString() } : r,
        ) ?? prev,
      );
      markNotificationRead(n.id).catch((err) =>
        logEvent('rpc_failure', 'warn', { op: 'mark_notification_read' }, err),
      );
    }
    // Deep links: dispute notifications open the exact case by its
    // canonical UUID; offers keep the public review-token route.
    if (n.case_id) {
      navigate(`/disputes/${n.case_id}`);
      return;
    }
    // A held amount (released / a request): the rental's page.
    const holdContract = disputeHoldNotificationContract(n.type as string, n.metadata);
    if (holdContract) {
      navigate(`/track/contract/${holdContract}`);
      return;
    }
    // A rental closed by the end of its claim: that claim.
    const claimId = claimIdOfClosedNotification(n.metadata);
    if ((n.type as string) === 'contract_closed' && claimId) {
      navigate(`/disputes/${claimId}`);
      return;
    }
    navigate(n.scan_token ? `/review/${n.scan_token}` : '/contracts');
  };

  const empty = (
    <EmptyState
      tone="gold"
      icon={<BellIcon size={22} />}
      title={t('notifications.empty')}
      description={t('app.tagline')}
    />
  );

  return (
    <>
      <Header title={t('notifications.title')} />
      <Screen className="bg-canvas" onRefresh={refetch}>
        {!configured ? (
          empty
        ) : loading ? (
          <PageSkeleton rows={3} />
        ) : !rows || rows.length === 0 ? (
          empty
        ) : (
          <div className="rounded-[14px] bg-white ring-1 ring-beige-200 px-[18px]">
            {rows.map((n, i) => (
              <div key={n.id}>
                {i > 0 && <div className="h-px bg-beige-100" />}
                <button
                  type="button"
                  onClick={() => open(n)}
                  className="flex w-full items-start gap-3 py-3.5 text-start hover:bg-beige-50 transition-colors"
                >
                  <span
                    className={cn(
                      'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                      n.read_at ? 'bg-canvas-200' : 'bg-green-600',
                    )}
                    aria-label={n.read_at ? undefined : t('notifications.unread')}
                  />
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        'block text-[13.5px] tracking-tight',
                        n.read_at
                          ? 'font-semibold text-ink-600'
                          : 'font-bold text-ink-900',
                      )}
                    >
                      {t(`notifications.${copyKey(n)}.title`)}
                    </span>
                    <span className="mt-0.5 block text-[12.5px] text-ink-500 leading-relaxed">
                      {bodyText(n)}
                    </span>
                    <span className="mt-1 block text-[11px] text-ink-400 num">
                      {formatDate(n.created_at)}
                    </span>
                  </span>
                </button>
              </div>
            ))}
          </div>
        )}
      </Screen>
    </>
  );
}
