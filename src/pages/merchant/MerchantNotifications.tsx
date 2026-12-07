import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { EmptyState, PageSkeleton } from '@/components/ui';
import { BellIcon } from '@/components/icons';
import { cn } from '@/lib/cn';
import { logEvent } from '@/lib/observability/log';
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
import {
  offerVerificationNotificationInvoice,
  offerVerificationNotificationKey,
} from '@/lib/identityVerification';
import { formatValidUntil } from '@/lib/offerExpiry';
import {
  RETURN_NOTIFICATION_TYPES,
  merchantReturnNotificationTarget,
  returnNotificationInvoiceId,
  returnNotificationCopyKey,
} from '@/lib/returnResponsePeriod';
import { useI18n, useT } from '@/lib/i18n';
import {
  fetchContractByInvoiceId,
  getSupabase,
  listMyNotifications,
  markNotificationRead,
  useSupabaseAuth,
  type NotificationRow,
} from '@/lib/supabase';

// =====================================================================
// Merchant notification center — /merchant/notifications.
//
// Reuses the existing notifications architecture end to end: the same
// table (RLS scopes rows to the signed-in merchant OWNER user), the
// same read/unread mechanism (read_at is the only mutable column,
// P0140-guarded), the same realtime-INSERT + focus-refetch pattern the
// customer page uses. Copy switches on the deployed 124700 type names;
// dispute rows deep-link the exact case UUID at /merchant/damages/:id.
// A return declaration, its reminder and its final warning open the
// rental they are about (/merchant/rentals/:contractId) — the page on
// which the merchant confirms receipt or objects. Any other row without
// case_id is safely inert (marked read, no navigation).
// No demo data in any mode.
// =====================================================================

export default function MerchantNotifications() {
  const t = useT();
  const { formatDate, formatCurrency, locale } = useI18n();
  const navigate = useNavigate();
  const { configured, session } = useSupabaseAuth();
  const uid = session?.user?.id ?? null;

  const [rows, setRows] = useState<NotificationRow[] | null>(null);
  const [loading, setLoading] = useState<boolean>(() => configured && Boolean(uid));

  const refetch = useCallback(async () => {
    if (!configured || !uid) {
      setRows([]);
      setLoading(false);
      return;
    }
    try {
      setRows(await listMyNotifications());
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'list_merchant_notifications' }, err);
      setRows((prev) => prev ?? []);
    } finally {
      setLoading(false);
    }
  }, [configured, uid]);

  useEffect(() => {
    void refetch();
    const onFocus = () => void refetch();
    window.addEventListener('focus', onFocus);

    // Realtime insertions — optional; focus/mount refetch is the
    // fallback when the channel cannot subscribe.
    let channel: ReturnType<NonNullable<ReturnType<typeof getSupabase>>['channel']> | null =
      null;
    try {
      const sb = configured ? getSupabase() : null;
      if (sb && uid) {
        channel = sb
          .channel('merchant-notifications')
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
      channel = null;
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      try {
        channel?.unsubscribe();
      } catch {
        /* noop */
      }
    };
  }, [configured, uid, refetch]);

  const merchantName = (n: NotificationRow) => {
    const name = n.merchant_display_name;
    const preferred = locale === 'ar' ? name?.ar : name?.en;
    return preferred || name?.ar || name?.en || '';
  };

  const copyKey = (n: NotificationRow) =>
    n.type === 'offer_issued'
      ? 'offerIssued'
      : // 20260502132400 — the customer's identity verification was
        // refused by a rule of acceptance: two wordings, never the
        // customer's data.
        n.type === 'offer_verification_rejected'
        ? offerVerificationNotificationKey(n.metadata)
      : // A cancelled contract (administrator decision) arrives as
        // "contract_closed" with status "cancelled": its own copy —
        // never the closed-rental wording.
        // An automatic closure (via "auto"): the merchant's own copy.
        (n.type as string) === 'contract_closed'
        ? contractClosedNotificationKey(n.metadata, 'merchant')
        : // 20260502132100 — the reminder speaks of the awaited step; a
          // move to Lend after a silence is not "the two rounds ended".
          (n.type as string) === 'dispute_deadline_reminder'
          ? disputeReminderCopyKey(n.metadata, 'merchant')
          : (n.type as string) === 'dispute_moved_to_lend'
            ? movedToLendCopyKey(n.metadata)
            : // 20260502132200 — the claim dropped; a held amount; a request.
              (n.type as string).startsWith('dispute_hold_') || (n.type as string) === 'dispute_claim_dropped'
              ? disputeHoldNotificationKey(n.type as string, n.metadata, 'merchant')
              : // A return declaration / reminder / final warning is worded by the
          // rule in force when it was written (before 20260502131900: review
          // queue, no automatic closure).
          returnNotificationCopyKey(n.type as string, n.created_at);

  const open = (n: NotificationRow) => {
    if (!n.read_at) {
      setRows((prev) =>
        prev?.map((r) =>
          r.id === n.id ? { ...r, read_at: new Date().toISOString() } : r,
        ) ?? prev,
      );
      markNotificationRead(n.id).catch((err) =>
        logEvent('rpc_failure', 'warn', { op: 'mark_notification_read' }, err),
      );
    }
    // Exact case UUID or nothing — never a generic list, never a
    // customer route.
    if (n.case_id) {
      navigate(`/merchant/damages/${n.case_id}`);
      return;
    }
    // A refused identity verification: the offer it is about.
    if (n.type === 'offer_verification_rejected') {
      const offerId = offerVerificationNotificationInvoice(n.invoice_id, n.metadata);
      if (offerId) navigate(`/merchant/approvals/${offerId}`);
      return;
    }
    // A held amount (released / a request): the rental's page.
    const holdContract = disputeHoldNotificationContract(n.type as string, n.metadata);
    if (holdContract) {
      navigate(`/merchant/rentals/${holdContract}`);
      return;
    }
    // A rental closed by the end of its claim: that claim.
    const claimId = claimIdOfClosedNotification(n.metadata);
    if ((n.type as string) === 'contract_closed' && claimId) {
      navigate(`/merchant/damages/${claimId}`);
      return;
    }
    // A return declaration / reminder / final warning: the rental it is
    // about. The server names the rental in the notification
    // (20260502131700); an older notification names only the offer, and
    // the rental is looked up from it (RLS: the merchant's own
    // contracts). If neither resolves, the row stays inert.
    const type = n.type as string;
    const direct = merchantReturnNotificationTarget(type, n.metadata);
    if (direct) {
      navigate(direct);
      return;
    }
    // An automatic closure names its offer: it opens the rental it closed.
    const autoClosed =
      type === 'contract_closed' &&
      contractClosedNotificationKey(n.metadata, 'merchant') === 'contract_auto_closed_merchant';
    if ((RETURN_NOTIFICATION_TYPES as readonly string[]).includes(type) || autoClosed) {
      const invoiceId = returnNotificationInvoiceId(n.invoice_id, n.metadata);
      if (!invoiceId) return;
      fetchContractByInvoiceId(invoiceId)
        .then((c) => {
          if (c?.id) navigate(`/merchant/rentals/${c.id}`);
        })
        .catch((err) =>
          logEvent('rpc_failure', 'warn', { op: 'return_notification_target' }, err),
        );
    }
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
      <Header title={t('notifications.title')} showBack />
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
                      {t(`notifications.${copyKey(n)}.body`, {
                        merchantName: merchantName(n),
                        ...disputeHoldNotificationVars(n.metadata, formatCurrency, (iso) => formatValidUntil(iso, locale) ?? formatDate(iso)),
                      })}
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
