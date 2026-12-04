import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { Button, Card, ConfirmSheet, EmptyState, FormField, PageSkeleton, SectionHeader, StatusChip, Textarea } from '@/components/ui';
import { AlertIcon, BadgeCheckIcon, DocIcon, GavelIcon, InfoIcon } from '@/components/icons';
import { holdBasisOf, holdIsHeld } from '@/lib/disputeDeadline';
import { translateError, withSupportId } from '@/lib/errors';
import { useI18n, useT } from '@/lib/i18n';
import { formatValidUntil } from '@/lib/offerExpiry';
import { logEvent } from '@/lib/observability/log';
import { useSensitiveFlow } from '@/lib/session/flowGuard';
import {
  adminDecideDisputeHoldRequest,
  fetchContractById,
  fetchContractDisputeHold,
  fetchDisputeCase,
  fetchDisputeHoldRequest,
  fetchMerchant,
  fetchProfile,
  listDisputeHoldDecisions,
  useSupabaseAuth,
  type ContractDisputeHoldRow,
  type DamageCaseRow,
  type DisputeHoldDecisionRow,
  type DisputeHoldDocument,
  type DisputeHoldRequestWithDocuments,
  type RentalContractRow,
} from '@/lib/supabase';

// =====================================================================
// /admin/hold-requests/:id — 20260502132200. One request to update a
// dispute: the rental, the parties, the held amount and its basis, the
// claim, the description and documents, the other party's answer, and
// Lend's decisions. Three decisions: release (reason shared with both
// parties), send to the other party (48 hours), refuse (reason shared).
// =====================================================================

type Bundle = {
  request: DisputeHoldRequestWithDocuments;
  contract: RentalContractRow | null;
  hold: ContractDisputeHoldRow | null;
  kase: DamageCaseRow | null;
  customerName: string;
  merchantName: string;
  decisions: DisputeHoldDecisionRow[];
};

export default function AdminHoldRequestDetails() {
  const t = useT();
  const { formatCurrency, formatDate, locale } = useI18n();
  const { id } = useParams();
  const { configured } = useSupabaseAuth();
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<'release' | 'forward' | 'reject' | null>(null);
  useSensitiveFlow(busy);

  const load = useCallback(async (): Promise<Bundle | null> => {
    if (!configured || !id) return null;
    const request = await fetchDisputeHoldRequest(id).catch(() => null);
    if (!request) return null;
    const [contract, hold, decisions] = await Promise.all([
      fetchContractById(request.contract_id).catch(() => null),
      fetchContractDisputeHold(request.contract_id).catch(() => null),
      listDisputeHoldDecisions(request.contract_id).catch(() => []),
    ]);
    const [kase, customer, merchant] = await Promise.all([
      hold ? fetchDisputeCase(hold.case_id).catch(() => null) : Promise.resolve(null),
      contract ? fetchProfile(contract.customer_user_id).catch(() => null) : Promise.resolve(null),
      contract ? fetchMerchant(contract.merchant_id).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      request,
      contract,
      hold,
      kase,
      customerName: customer?.full_name ?? '—',
      merchantName: merchant?.display_name?.[locale] ?? merchant?.display_name?.ar ?? merchant?.company_name ?? '—',
      decisions,
    };
  }, [configured, id, locale]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .then((b) => {
        if (!cancelled) setBundle(b);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const decide = async (decision: 'release' | 'forward' | 'reject') => {
    if (!bundle || busy) return;
    setBusy(true);
    setError(null);
    try {
      await adminDecideDisputeHoldRequest(bundle.request.id, decision, reason.trim() || null);
      setReason('');
      setBundle(await load());
    } catch (err) {
      const eventId = logEvent('dispute_hold_decision_failed', 'warn', { decision }, err);
      setError(withSupportId(translateError(err, t), eventId));
      setBundle(await load().catch(() => bundle));
    } finally {
      setBusy(false);
    }
  };

  if (loading || !bundle) {
    return (
      <>
        <Header title={t('admin.holdRequests.detailTitle')} showBack />
        <Screen className="bg-canvas">
          {loading ? (
            <PageSkeleton rows={4} />
          ) : (
            <EmptyState tone="warn" icon={<AlertIcon size={22} />} title={t('admin.holdRequests.notFound')} />
          )}
        </Screen>
      </>
    );
  }

  const { request: r, contract, hold, kase, customerName, merchantName, decisions } = bundle;
  const deadline = r.response_deadline ? formatValidUntil(r.response_deadline, locale) ?? formatDate(r.response_deadline) : '';
  const pending = r.status === 'pending_review';
  const reasonOk = reason.trim().length > 0;
  const held = holdIsHeld(hold);

  return (
    <>
      <Header title={t('admin.holdRequests.detailTitle')} showBack />
      <Screen padded={false} className="bg-canvas">
        <div className="container-wide pt-5 pb-10 space-y-3.5" data-testid="admin-hold-request" data-status={r.status}>
          <Card padded className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <SectionHeader title={t('admin.holdRequests.rental')} className="mb-0" />
              <StatusChip
                size="sm"
                tone={pending ? 'gold' : r.status === 'awaiting_response' ? 'warn' : r.status === 'released' ? 'success' : 'neutral'}
                dot
                label={t(`admin.holdRequests.status.${r.status}`)}
              />
            </div>
            <Fact label={t('admin.holdRequests.contract')} value={<span className="num" dir="ltr">{contract?.contract_number ?? '—'}</span>} />
            <Fact label={t('admin.holdRequests.customer')} value={customerName} />
            <Fact label={t('admin.holdRequests.merchant')} value={merchantName} />
            {hold && (
              <Fact
                label={t('admin.holdRequests.held')}
                value={
                  <span className="num" data-testid="admin-hold-amount">
                    {formatCurrency(Number(hold.held_amount))} · {t(`disputes.holdBasis.${holdBasisOf(hold)}`)}
                    {!held && ` · ${t('admin.holdRequests.alreadyReleased')}`}
                  </span>
                }
              />
            )}
            {kase && (
              <Fact
                label={t('admin.holdRequests.claim')}
                value={
                  <Link to={`/admin/cases/${kase.id}`} className="text-lavender-700 underline num" dir="ltr">
                    {kase.case_number}
                  </Link>
                }
              />
            )}
          </Card>

          <Card padded className="space-y-2">
            <SectionHeader title={t(`admin.holdRequests.by.${r.requested_by_party}`)} className="mb-0" />
            <p className="text-[12.5px] text-ink-700 leading-relaxed whitespace-pre-line" data-testid="admin-hold-description">
              {r.description}
            </p>
            <Docs t={t} docs={r.documents.filter((d) => d.stage === 'request')} />
            <div className="text-[11px] text-ink-400 num">{formatDate(r.created_at)}</div>
          </Card>

          {(r.forwarded_at || r.response_text || r.response_lapsed_at) && (
            <Card padded className="space-y-2" data-testid="admin-hold-answer">
              <SectionHeader title={t(`admin.holdRequests.answerOf.${r.response_party ?? 'customer'}`)} className="mb-0" />
              {r.forward_note && (
                <p className="text-[12px] text-ink-500">{t('admin.holdRequests.forwardNote', { note: r.forward_note })}</p>
              )}
              {r.response_text ? (
                <>
                  <p className="text-[12.5px] text-ink-700 leading-relaxed whitespace-pre-line">{r.response_text}</p>
                  <Docs t={t} docs={r.documents.filter((d) => d.stage === 'response')} />
                  {r.responded_at && <div className="text-[11px] text-ink-400 num">{formatDate(r.responded_at)}</div>}
                </>
              ) : r.response_lapsed_at ? (
                <p className="text-[12.5px] text-ink-600" data-testid="admin-hold-lapsed">{t('admin.holdRequests.lapsed')}</p>
              ) : (
                <p className="text-[12.5px] text-ink-600">{t('admin.holdRequests.awaiting', { deadline })}</p>
              )}
            </Card>
          )}

          {error && (
            <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700" data-testid="admin-hold-error">
              {error}
            </div>
          )}

          {pending && held && (
            <Card padded className="space-y-3" data-testid="admin-hold-decide">
              <SectionHeader title={t('admin.holdRequests.decide.title')} className="mb-0" />
              <p className="text-[12.5px] text-ink-600 leading-relaxed">{t('admin.holdRequests.decide.intro')}</p>
              <FormField label={t('admin.holdRequests.decide.reasonLabel')}>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={2000}
                  placeholder={t('admin.holdRequests.decide.reasonPlaceholder')}
                  data-testid="admin-hold-reason"
                />
              </FormField>
              <p className="text-[11.5px] text-ink-500 leading-relaxed">{t('admin.holdRequests.decide.shared')}</p>
              <div className="grid gap-2">
                <Button block disabled={busy || !reasonOk} onClick={() => setConfirm('release')} data-testid="admin-hold-release">
                  {t('admin.holdRequests.decide.release')}
                </Button>
                {!r.forwarded_at && (
                  <Button variant="secondary" block disabled={busy} onClick={() => setConfirm('forward')} data-testid="admin-hold-forward">
                    {t('admin.holdRequests.decide.forward')}
                  </Button>
                )}
                <Button variant="secondary" block disabled={busy || !reasonOk} onClick={() => setConfirm('reject')} data-testid="admin-hold-reject">
                  {t('admin.holdRequests.decide.reject')}
                </Button>
              </div>
              <ConfirmSheet
                open={confirm !== null}
                onClose={() => setConfirm(null)}
                onConfirm={() => {
                  const d = confirm;
                  setConfirm(null);
                  if (d) void decide(d);
                }}
                title={confirm ? t(`admin.holdRequests.confirm.${confirm}.title`) : ''}
                description={
                  confirm
                    ? t(`admin.holdRequests.confirm.${confirm}.body`, {
                        amount: hold ? formatCurrency(Number(hold.held_amount)) : '',
                      })
                    : ''
                }
                confirmLabel={t('admin.holdRequests.confirm.confirm')}
                cancelLabel={t('admin.holdRequests.confirm.cancel')}
                icon={confirm === 'release' ? <BadgeCheckIcon size={18} /> : <GavelIcon size={18} />}
                tone="warn"
                loading={busy}
              />
            </Card>
          )}

          {(r.status === 'released' || r.status === 'rejected' || r.status === 'closed') && (
            <Card padded className="space-y-1.5" data-testid="admin-hold-outcome">
              <div className="text-[13px] font-semibold text-ink-900">{t(`admin.holdRequests.outcome.${r.status}`)}</div>
              {r.decision_reason && <p className="text-[12.5px] text-ink-600">{r.decision_reason}</p>}
              {r.decided_at && <div className="text-[11px] text-ink-400 num">{formatDate(r.decided_at)}</div>}
            </Card>
          )}

          {decisions.length > 0 && (
            <Card padded className="space-y-2" data-testid="admin-hold-decisions">
              <SectionHeader title={t('admin.holdRequests.history')} className="mb-0" />
              <ul className="space-y-1.5">
                {decisions.map((d) => (
                  <li key={d.id} className="text-[12px] text-ink-700 flex flex-wrap gap-x-2">
                    <span className="font-semibold">{t(`admin.holdRequests.decision.${d.decision}`)}</span>
                    <span className="text-ink-400 num">{formatDate(d.created_at)}</span>
                    {d.reason && <span className="w-full text-ink-500">{d.reason}</span>}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <p className="text-[11.5px] text-ink-400 flex items-start gap-1.5">
            <InfoIcon size={12} className="shrink-0 mt-0.5" />
            {t('admin.holdRequests.privacy')}
          </p>
        </div>
      </Screen>
    </>
  );
}

function Fact({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 text-[12.5px]">
      <span className="text-ink-500 shrink-0">{label}</span>
      <span className="text-ink-900 font-medium text-end min-w-0">{value}</span>
    </div>
  );
}

function Docs({ t, docs }: { t: (k: string) => string; docs: DisputeHoldDocument[] }) {
  if (docs.length === 0) return null;
  return (
    <ul className="space-y-1" data-testid="admin-hold-documents">
      {docs.map((d) => (
        <li key={d.id} className="flex items-center gap-2 text-[12px]">
          <DocIcon size={13} className="text-ink-400 shrink-0" />
          {d.url ? (
            <a href={d.url} target="_blank" rel="noreferrer" className="text-lavender-700 underline truncate">
              {d.file_name || t('disputeHold.document')}
            </a>
          ) : (
            <span className="text-ink-500 truncate">{d.file_name || t('disputeHold.document')}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
