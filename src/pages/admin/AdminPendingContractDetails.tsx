import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import {
  Button,
  Card,
  EmptyState,
  FormField,
  PageSkeleton,
  SectionHeader,
  Sheet,
  StatusChip,
  Textarea,
} from '@/components/ui';
import { InfoIcon } from '@/components/icons';
import { useI18n, useT } from '@/lib/i18n';
import { logEvent } from '@/lib/observability/log';
import { openExternalUrl } from '@/lib/openExternal';
import { translateError } from '@/lib/errors';
import {
  adminCancelExpiredPendingContract,
  adminGrantLateActivation,
  adminOpenPendingCancellationDecision,
  adminRejectPendingCancellationDecision,
  adminWithdrawPendingCancellationDecision,
  fetchAdminPendingContractBundle,
  getPendingReturnEvidenceUrl,
  useSupabaseAuth,
  type AdminPendingContractBundle,
  type PendingCancellationDecisionRow,
} from '@/lib/supabase';
import {
  CANCELLATION_FINDINGS,
  adminIsParty,
  adminQueueBucket,
  adminQueueBucketTone,
  adminWorkflowInput,
  administratorsRequired,
  approveDecisionAvailability,
  decisionStatusLabelKey,
  decisionStatusTone,
  effectiveDeadline,
  isRetryablePendingWorkflowError,
  isStalePendingWorkflowError,
  lateActivationAvailability,
  openDecisionAvailability,
  pendingWorkflowErrorMessage,
  rejectDecisionAvailability,
  withdrawDecisionAvailability,
  writtenTextError,
  type Availability,
  type CancellationFinding,
  type PendingWorkflowOp,
} from '@/lib/pendingContractWorkflows';

// =====================================================================
// /admin/pending-contracts/:id — one never-activated contract and the
// administrator's steps on it (migration 20260502131450):
//   * open the one bounded late-activation window;
//   * open a cancellation decision with a finding;
//   * withdraw, reject or approve an open decision.
// Every step is a call of the database function that owns the rule. The
// page shows which steps are offered to THIS administrator and why the
// others are not; the database re-checks each one and its refusal is
// shown in words. Nothing is cancelled, released or activated by the
// page itself, and nothing happens automatically.
//
// Administrator-only content — the private basis, the review note, the
// audit trail, the administrators' names — is shown here and nowhere
// else. The two parties read the shareable reason only.
// =====================================================================

type Action = 'grant' | 'open' | 'withdraw' | 'reject' | 'approve';
const OP_OF: Record<Action, PendingWorkflowOp> = {
  grant: 'grantLateActivation',
  open: 'openDecision',
  withdraw: 'withdrawDecision',
  reject: 'rejectDecision',
  approve: 'approveDecision',
};

export default function AdminPendingContractDetails() {
  const { id } = useParams<{ id: string }>();
  const t = useT();
  const { formatDate, locale } = useI18n();
  const { configured, session } = useSupabaseAuth();
  const adminId = session?.user?.id ?? null;
  const formatAt = (d: Date | string | null | undefined) =>
    d ? formatDate(d, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

  const [bundle, setBundle] = useState<AdminPendingContractBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    if (!configured || !id) {
      setBundle(null);
      setLoading(false);
      return;
    }
    try {
      const b = await fetchAdminPendingContractBundle(id);
      setBundle(b);
      setNow(new Date());
      setLoadError(null);
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'fetch_admin_pending_contract' }, err);
      setLoadError(translateError(err, t, 'pendingWorkflows.admin.detail.loadError'));
    } finally {
      setLoading(false);
    }
  }, [configured, id, t]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  // What is offered depends on the clock (deadline, window, rental end).
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // ---- one sheet, five forms ----------------------------------------
  const [action, setAction] = useState<Action | null>(null);
  const [finding, setFinding] = useState<CancellationFinding>('handed_over_and_returned');
  const [textA, setTextA] = useState(''); // reason / private basis / shareable reason
  const [textB, setTextB] = useState(''); // review note (approval only)
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showValidation, setShowValidation] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [openingFile, setOpeningFile] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const input = useMemo(() => (bundle ? adminWorkflowInput(bundle, adminId) : null), [bundle, adminId]);

  const openSheet = (next: Action, presetFinding?: CancellationFinding) => {
    setAction(next);
    if (presetFinding) setFinding(presetFinding);
    setTextA('');
    setTextB('');
    setAcknowledged(false);
    setShowValidation(false);
    setActionError(null);
    setCanRetry(false);
    setNotice(null);
    setStaleNotice(null);
    setNow(new Date());
  };

  if (loading) {
    return (
      <>
        <Header title={t('pendingWorkflows.admin.detail.title')} showBack />
        <Screen padded={false} className="bg-canvas">
          <div className="container-wide pt-5">
            <PageSkeleton rows={4} />
          </div>
        </Screen>
      </>
    );
  }
  if (loadError || !bundle || !input) {
    return (
      <>
        <Header title={t('pendingWorkflows.admin.detail.title')} showBack />
        <Screen padded={false} className="bg-canvas">
          <div className="container-wide pt-5">
            <EmptyState
              tone={loadError ? 'danger' : 'default'}
              icon={<InfoIcon size={22} />}
              title={loadError ?? t('pendingWorkflows.admin.detail.notFound')}
              action={
                <Button
                  size="sm"
                  onClick={() => {
                    setLoading(true);
                    void load();
                  }}
                >
                  {t('pendingWorkflows.retry')}
                </Button>
              }
            />
          </div>
        </Screen>
      </>
    );
  }

  const { contract } = bundle;
  const openDecision = bundle.decisions.find((d) => d.status === 'open') ?? null;
  const pastDecisions = bundle.decisions.filter((d) => d.status !== 'open');
  const bucket = adminQueueBucket({ ...input, hasOpenDecision: openDecision != null }, now);
  const isParty = adminIsParty(input);
  const photosInTime = input.baseDeadline
    ? bundle.receiptPhotos.filter((p) => Date.parse(p.created_at) < input.baseDeadline!.getTime()).length
    : 0;

  const avail = {
    grant: lateActivationAvailability(input, now),
    openNot: openDecisionAvailability(input, 'not_handed_over', now),
    openReturned: openDecisionAvailability(input, 'handed_over_and_returned', now),
    withdraw: withdrawDecisionAvailability(input),
    reject: rejectDecisionAvailability(input),
    approve: approveDecisionAvailability(input, now),
  };

  const who = (userId: string | null | undefined): string => {
    if (!userId) return '—';
    if (userId === adminId) return t('pendingWorkflows.admin.detail.you');
    return bundle.administratorNames[userId] ?? t('pendingWorkflows.admin.detail.anotherAdministrator');
  };
  const merchantName =
    bundle.merchant?.display_name?.[locale] ??
    bundle.merchant?.display_name?.ar ??
    bundle.merchant?.company_name ??
    '—';

  const errA = writtenTextError(textA);
  const errB = action === 'approve' ? writtenTextError(textB) : null;
  const needsAck = action === 'approve' || action === 'grant';
  const formValid = !errA && !errB && (!needsAck || acknowledged);

  const submit = async () => {
    setShowValidation(true);
    if (!action || !formValid || busy) return;
    const op = OP_OF[action];
    setBusy(true);
    setActionError(null);
    setCanRetry(false);
    try {
      if (action === 'grant') {
        await adminGrantLateActivation(contract.id, textA.trim());
      } else if (action === 'open') {
        await adminOpenPendingCancellationDecision({
          contractId: contract.id,
          finding,
          privateBasis: textA.trim(),
        });
      } else if (!openDecision) {
        // The decision the form was opened for is gone — never guess one.
        throw Object.assign(new Error('cancellation decision is not open'), { code: 'P0184' });
      } else if (action === 'withdraw') {
        await adminWithdrawPendingCancellationDecision(openDecision.id, textA.trim());
      } else if (action === 'reject') {
        await adminRejectPendingCancellationDecision(openDecision.id, textA.trim());
      } else {
        await adminCancelExpiredPendingContract({
          decisionId: openDecision.id,
          shareableReason: textA.trim(),
          reviewNote: textB.trim(),
        });
      }
      setNotice(t(`pendingWorkflows.admin.done.${action}`));
      setAction(null);
      await load();
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op }, err);
      const message = pendingWorkflowErrorMessage(op, err, t);
      if (isStalePendingWorkflowError(op, err)) {
        // Somebody else acted, or the contract moved on: close the form,
        // show the present state, and say why the step did not happen.
        setAction(null);
        setStaleNotice(message);
        await load();
      } else {
        setActionError(message);
        setCanRetry(isRetryablePendingWorkflowError(op, err));
      }
    } finally {
      setBusy(false);
    }
  };

  const openEvidence = async (path: string) => {
    setOpeningFile(path);
    setFileError(null);
    const url = await getPendingReturnEvidenceUrl(path);
    setOpeningFile(null);
    if (!url) {
      setFileError(t('pendingWorkflows.party.evidenceOpenError'));
      return;
    }
    openExternalUrl(url);
  };

  const nonHandoverBy = [
    ...new Set(
      bundle.closureRequests.filter((r) => r.kind === 'non_handover').map((r) => r.requested_role),
    ),
  ];

  return (
    <>
      <Header title={t('pendingWorkflows.admin.detail.title')} showBack />
      <Screen
        padded={false}
        className="bg-canvas"
        onRefresh={() => {
          void load();
        }}
      >
        <div
          className="container-wide pt-5 pb-10 space-y-4"
          data-testid="admin-pending-contract"
          data-bucket={bucket}
        >
          {/* Contract */}
          <Card padded className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[15px] font-bold text-ink-900 num" dir="ltr">
                  {contract.contract_number}
                </div>
                <div className="mt-0.5 text-[12.5px] text-ink-500 truncate">
                  {merchantName}
                  <span className="text-ink-300"> · </span>
                  {bundle.customer?.full_name ?? '—'}
                  {bundle.itemName ? (
                    <>
                      <span className="text-ink-300"> · </span>
                      {bundle.itemName}
                    </>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5 shrink-0">
                {/* The contract's own status word. Cancelled stays
                    cancelled — never "returned", whatever the finding. */}
                <StatusChip
                  tone={contract.status === 'pending' ? 'brand' : 'neutral'}
                  dot
                  label={t(`status.contract.${contract.status}`)}
                />
                {bucket !== 'closed' && (
                  <StatusChip
                    size="sm"
                    tone={adminQueueBucketTone(bucket)}
                    label={t(`pendingWorkflows.admin.bucket.${bucket}`)}
                  />
                )}
              </div>
            </div>
            <Facts>
              <Fact label={t('pendingWorkflows.admin.detail.acceptedAt')} value={formatAt(contract.created_at)} />
              <Fact label={t('pendingWorkflows.admin.detail.baseDeadline')} value={formatAt(input.baseDeadline)} />
              {bundle.lateActivation && (
                <Fact
                  label={t('pendingWorkflows.admin.detail.lateWindowUntil')}
                  value={formatAt(bundle.lateActivation.valid_until)}
                />
              )}
              <Fact
                label={t('pendingWorkflows.admin.detail.effectiveDeadline')}
                value={formatAt(effectiveDeadline(input))}
              />
              <Fact label={t('pendingWorkflows.admin.detail.rentalEnd')} value={formatAt(input.rentalEnd)} />
            </Facts>
            {contract.status === 'cancelled' && (
              <div
                className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-3.5 py-3 text-[12.5px] text-ink-700 space-y-1"
                data-testid="admin-pending-cancelled"
              >
                <div className="font-semibold text-ink-900">
                  {t('pendingWorkflows.admin.detail.cancelledTitle')}
                </div>
                {contract.closure_note && (
                  <div>
                    <span className="text-ink-500">{t('pendingWorkflows.admin.detail.shareableReason')}: </span>
                    {contract.closure_note}
                  </div>
                )}
              </div>
            )}
          </Card>

          {isParty && (
            <div
              role="alert"
              className="rounded-xl2 bg-warn-50 ring-1 ring-warn-500/25 px-3.5 py-3 text-[12.5px] text-warn-700"
              data-testid="admin-pending-party"
            >
              {t('pendingWorkflows.unavailable.adminIsParty')}
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="rounded-xl2 bg-success-50 ring-1 ring-success-500/20 px-3.5 py-3 text-[12.5px] text-success-700"
              data-testid="admin-pending-notice"
            >
              {notice}
            </div>
          )}
          {staleNotice && (
            <div
              role="alert"
              className="rounded-xl2 bg-warn-50 ring-1 ring-warn-500/25 px-3.5 py-3 text-[12.5px] text-warn-700 space-y-1"
              data-testid="admin-pending-stale"
            >
              <div>{staleNotice}</div>
              <div className="text-ink-600">{t('pendingWorkflows.admin.detail.refreshed')}</div>
            </div>
          )}

          {/* Recorded evidence — as far as it is readable here */}
          <section>
            <SectionHeader title={t('pendingWorkflows.admin.evidence.title')} />
            <Card padded className="space-y-3">
              <Facts>
                <Fact
                  label={t('pendingWorkflows.admin.evidence.receiptPhotos')}
                  value={t('pendingWorkflows.admin.evidence.receiptPhotosValue', {
                    count: bundle.receiptPhotos.length,
                    inTime: photosInTime,
                  })}
                />
                <Fact
                  label={t('pendingWorkflows.admin.evidence.receiptConfirmed')}
                  value={
                    contract.receipt_photos_confirmed_at
                      ? formatAt(contract.receipt_photos_confirmed_at)
                      : t('pendingWorkflows.admin.evidence.none')
                  }
                />
                <Fact
                  label={t('pendingWorkflows.admin.evidence.handoverRecord')}
                  value={
                    contract.handover_at
                      ? formatAt(contract.handover_at)
                      : t('pendingWorkflows.admin.evidence.none')
                  }
                />
                <Fact
                  label={t('pendingWorkflows.admin.evidence.nonHandoverRequest')}
                  value={
                    nonHandoverBy.length > 0
                      ? nonHandoverBy.map((r) => t(`pendingWorkflows.admin.evidence.role.${r}`)).join(' · ')
                      : t('pendingWorkflows.admin.evidence.none')
                  }
                />
                <Fact
                  label={t('pendingWorkflows.admin.evidence.objection')}
                  value={t(
                    input.nonHandoverObjected
                      ? 'pendingWorkflows.admin.evidence.recorded'
                      : 'pendingWorkflows.admin.evidence.none',
                  )}
                />
              </Facts>

              {bundle.returnConfirmation ? (
                <div
                  className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-3.5 py-3 space-y-2"
                  data-testid="admin-return-confirmation"
                >
                  <div className="text-[12.5px] font-semibold text-ink-900">
                    {t('pendingWorkflows.party.confirmation.title')}
                  </div>
                  <Facts>
                    <Fact
                      label={t('pendingWorkflows.party.confirmation.returnedAt')}
                      value={formatAt(bundle.returnConfirmation.returned_at)}
                    />
                    <Fact
                      label={t('pendingWorkflows.party.confirmation.confirmedAt')}
                      value={formatAt(bundle.returnConfirmation.confirmed_at)}
                    />
                  </Facts>
                  <div className="text-[12px] text-ink-700 leading-relaxed whitespace-pre-wrap">
                    {bundle.returnConfirmation.statement}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {bundle.returnConfirmation.evidence_paths.map((p, i) => (
                      <Button
                        key={p}
                        size="sm"
                        variant="secondary"
                        loading={openingFile === p}
                        onClick={() => void openEvidence(p)}
                      >
                        {t('pendingWorkflows.party.confirmation.file', { n: i + 1 })}
                      </Button>
                    ))}
                  </div>
                  {fileError && (
                    <div role="alert" className="text-[12px] text-danger-600">
                      {fileError}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[12px] text-ink-500">
                  {t('pendingWorkflows.admin.evidence.noReturnConfirmation')}
                </div>
              )}
              <p className="text-[11.5px] text-ink-500 leading-relaxed">
                {t('pendingWorkflows.admin.evidence.notReadable')}
              </p>
            </Card>
          </section>

          {/* Late activation */}
          <section>
            <SectionHeader title={t('pendingWorkflows.admin.late.title')} />
            <Card padded className="space-y-3" data-testid="admin-late-activation">
              <p className="text-[12.5px] text-ink-600 leading-relaxed">
                {t('pendingWorkflows.admin.late.body')}
              </p>
              {bundle.lateActivation ? (
                <Facts>
                  <Fact
                    label={t('pendingWorkflows.admin.late.grantedUntil')}
                    value={formatAt(bundle.lateActivation.valid_until)}
                  />
                  <Fact
                    label={t('pendingWorkflows.admin.late.grantedBy')}
                    value={`${who(bundle.lateActivation.granted_by)} — ${formatAt(bundle.lateActivation.granted_at)}`}
                  />
                  <Fact label={t('pendingWorkflows.admin.late.reason')} value={bundle.lateActivation.reason} />
                </Facts>
              ) : null}
              <ActionRow
                testId="action-grant"
                label={t('pendingWorkflows.admin.late.cta')}
                availability={avail.grant}
                onClick={() => openSheet('grant')}
                t={t}
              />
            </Card>
          </section>

          {/* Cancellation decision */}
          <section>
            <SectionHeader title={t('pendingWorkflows.admin.decision.title')} />
            <Card padded className="space-y-4" data-testid="admin-decision">
              <p className="text-[12.5px] text-ink-600 leading-relaxed">
                {t('pendingWorkflows.admin.decision.body')}
              </p>

              {openDecision ? (
                <div className="space-y-3" data-testid="admin-open-decision">
                  <DecisionCard decision={openDecision} who={who} formatAt={formatAt} t={t} />
                  <p className="text-[12px] text-ink-600 leading-relaxed" data-testid="admin-decision-rule">
                    {t(`pendingWorkflows.admin.decision.rule.${administratorsRequired(openDecision.finding)}`)}
                  </p>
                  <div className="space-y-2.5">
                    <ActionRow
                      testId="action-approve"
                      variant="danger"
                      label={t('pendingWorkflows.admin.decision.approveCta')}
                      availability={avail.approve}
                      onClick={() => openSheet('approve')}
                      t={t}
                    />
                    <ActionRow
                      testId="action-reject"
                      label={t('pendingWorkflows.admin.decision.rejectCta')}
                      availability={avail.reject}
                      onClick={() => openSheet('reject')}
                      t={t}
                    />
                    <ActionRow
                      testId="action-withdraw"
                      label={t('pendingWorkflows.admin.decision.withdrawCta')}
                      availability={avail.withdraw}
                      onClick={() => openSheet('withdraw')}
                      t={t}
                    />
                  </div>
                </div>
              ) : contract.status === 'pending' ? (
                <div className="space-y-2.5">
                  {CANCELLATION_FINDINGS.map((f) => (
                    <div key={f} className="rounded-xl2 ring-1 ring-canvas-200 px-3.5 py-3 space-y-2">
                      <div className="text-[13px] font-semibold text-ink-900">
                        {t(`pendingWorkflows.finding.${f}.title`)}
                      </div>
                      <p className="text-[12px] text-ink-600 leading-relaxed">
                        {t(`pendingWorkflows.finding.${f}.requires`)}
                      </p>
                      <ActionRow
                        testId={`action-open-${f}`}
                        label={t('pendingWorkflows.admin.decision.openCta')}
                        availability={f === 'not_handed_over' ? avail.openNot : avail.openReturned}
                        onClick={() => openSheet('open', f)}
                        t={t}
                      />
                    </div>
                  ))}
                  <p className="text-[11.5px] text-ink-500 leading-relaxed">
                    {t('pendingWorkflows.admin.decision.noThirdFinding')}
                  </p>
                </div>
              ) : (
                <div className="text-[12.5px] text-ink-500">
                  {t('pendingWorkflows.unavailable.notPending')}
                </div>
              )}
            </Card>
          </section>

          {/* Earlier decisions */}
          {pastDecisions.length > 0 && (
            <section>
              <SectionHeader title={t('pendingWorkflows.admin.history.title')} />
              <div className="space-y-2.5" data-testid="admin-past-decisions">
                {pastDecisions.map((d) => (
                  <Card key={d.id} padded>
                    <DecisionCard decision={d} who={who} formatAt={formatAt} t={t} />
                  </Card>
                ))}
              </div>
            </section>
          )}

          {/* Append-only audit trail (administrators only) */}
          {bundle.decisionEvents.length > 0 && (
            <section>
              <SectionHeader title={t('pendingWorkflows.admin.audit.title')} />
              <Card padded className="space-y-3" data-testid="admin-audit-trail">
                <p className="text-[11.5px] text-ink-500 leading-relaxed">
                  {t('pendingWorkflows.admin.audit.confidential')}
                </p>
                <ul className="space-y-2.5">
                  {bundle.decisionEvents.map((e) => (
                    <li key={e.id} className="text-[12px] space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink-900">
                          {t(`pendingWorkflows.admin.audit.event.${e.event}`)}
                          <span className="font-normal text-ink-500">
                            {' — '}
                            {t(`pendingWorkflows.finding.${e.finding}.short`)}
                          </span>
                        </span>
                        <span className="num text-ink-400 shrink-0">{formatAt(e.occurred_at)}</span>
                      </div>
                      <div className="text-ink-500">{who(e.actor)}</div>
                      <div className="text-ink-700 whitespace-pre-wrap">{e.internal_note}</div>
                      {e.shareable_reason && (
                        <div className="text-ink-700">
                          <span className="text-ink-500">
                            {t('pendingWorkflows.admin.detail.shareableReason')}:{' '}
                          </span>
                          {e.shareable_reason}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          )}
        </div>
      </Screen>

      <Sheet
        open={action != null}
        onClose={() => {
          if (!busy) setAction(null);
        }}
        title={action ? t(`pendingWorkflows.admin.form.${action}.title`) : ''}
      >
        {action && (
          <div className="space-y-4 p-1" data-testid={`admin-form-${action}`}>
            <p className="text-[12.5px] text-ink-600 leading-relaxed">
              {action === 'open'
                ? t(`pendingWorkflows.finding.${finding}.title`)
                : t(`pendingWorkflows.admin.form.${action}.body`)}
            </p>
            {action === 'open' && (
              <p className="text-[12px] text-ink-600 leading-relaxed">
                {t(`pendingWorkflows.admin.decision.rule.${administratorsRequired(finding)}`)}
              </p>
            )}

            <FormField
              label={t(`pendingWorkflows.admin.form.${action}.textLabel`)}
              required
              hint={t(`pendingWorkflows.admin.form.${action}.textHint`)}
              error={showValidation && errA ? t(errA) : undefined}
            >
              <Textarea
                value={textA}
                onChange={(e) => setTextA(e.target.value)}
                rows={3}
                maxLength={1000}
                invalid={showValidation && Boolean(errA)}
                data-testid="admin-form-text"
              />
            </FormField>

            {action === 'approve' && (
              <FormField
                label={t('pendingWorkflows.admin.form.approve.noteLabel')}
                required
                hint={t('pendingWorkflows.admin.form.approve.noteHint')}
                error={showValidation && errB ? t(errB) : undefined}
              >
                <Textarea
                  value={textB}
                  onChange={(e) => setTextB(e.target.value)}
                  rows={3}
                  maxLength={1000}
                  invalid={showValidation && Boolean(errB)}
                  data-testid="admin-form-note"
                />
              </FormField>
            )}

            {needsAck && (
              <>
                <label className="flex items-start gap-2.5 text-[12.5px] text-ink-700 leading-relaxed">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                    data-testid="admin-form-acknowledge"
                  />
                  <span>{t(`pendingWorkflows.admin.form.${action}.acknowledge`)}</span>
                </label>
                {showValidation && !acknowledged && (
                  <div className="text-[12px] font-medium text-danger-600">
                    {t('pendingWorkflows.validation.acknowledgeRequired')}
                  </div>
                )}
              </>
            )}

            {actionError && (
              <div
                role="alert"
                className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/20 px-3.5 py-2.5 text-[12.5px] text-danger-700"
                data-testid="admin-form-error"
              >
                {actionError}
              </div>
            )}

            <Button
              block
              variant={action === 'approve' ? 'danger' : 'primary'}
              loading={busy}
              onClick={() => void submit()}
              data-testid="admin-form-submit"
            >
              {canRetry ? t('pendingWorkflows.retry') : t(`pendingWorkflows.admin.form.${action}.submit`)}
            </Button>
          </div>
        )}
      </Sheet>
    </>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="space-y-1.5 text-[12px]">{children}</dl>;
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-ink-500 shrink-0">{label}</dt>
      <dd className="text-ink-800 text-end min-w-0 break-words">{value}</dd>
    </div>
  );
}

/** One step: the button when it is offered to this administrator, and
 *  otherwise the same button disabled with the reason in words. */
function ActionRow({
  label,
  availability,
  onClick,
  variant = 'secondary',
  testId,
  t,
}: {
  label: string;
  availability: Availability;
  onClick: () => void;
  variant?: 'secondary' | 'danger';
  testId: string;
  t: (key: string) => string;
}) {
  return (
    <div className="space-y-1.5" data-testid={testId} data-available={availability.allowed ? 'yes' : 'no'}>
      <Button block size="md" variant={variant} disabled={!availability.allowed} onClick={onClick}>
        {label}
      </Button>
      {!availability.allowed && (
        <div className="text-[11.5px] text-ink-500 leading-relaxed" data-testid={`${testId}-reason`}>
          {t(availability.reasonKey)}
        </div>
      )}
    </div>
  );
}

function DecisionCard({
  decision,
  who,
  formatAt,
  t,
}: {
  decision: PendingCancellationDecisionRow;
  who: (id: string | null | undefined) => string;
  formatAt: (d: string | null | undefined) => string;
  t: (key: string) => string;
}) {
  return (
    <div className="space-y-2" data-testid="decision-card" data-status={decision.status}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-ink-900">
          {t(`pendingWorkflows.finding.${decision.finding}.title`)}
        </span>
        <StatusChip
          size="sm"
          tone={decisionStatusTone(decision.status)}
          dot
          label={t(decisionStatusLabelKey(decision.status))}
        />
      </div>
      <Facts>
        <Fact
          label={t('pendingWorkflows.admin.decision.openedBy')}
          value={`${who(decision.opened_by)} — ${formatAt(decision.opened_at)}`}
        />
        <Fact label={t('pendingWorkflows.admin.decision.privateBasis')} value={decision.private_basis} />
        {decision.status === 'completed' && (
          <>
            <Fact
              label={t('pendingWorkflows.admin.decision.approvedBy')}
              value={`${who(decision.completed_by)} — ${formatAt(decision.completed_at)}`}
            />
            <Fact
              label={t('pendingWorkflows.admin.detail.shareableReason')}
              value={decision.shareable_reason ?? '—'}
            />
            <Fact label={t('pendingWorkflows.admin.decision.reviewNote')} value={decision.review_note ?? '—'} />
          </>
        )}
        {decision.status === 'rejected' && (
          <>
            <Fact
              label={t('pendingWorkflows.admin.decision.rejectedBy')}
              value={`${who(decision.rejected_by)} — ${formatAt(decision.rejected_at)}`}
            />
            <Fact
              label={t('pendingWorkflows.admin.decision.reason')}
              value={decision.rejection_reason ?? '—'}
            />
          </>
        )}
        {decision.status === 'withdrawn' && (
          <>
            <Fact
              label={t('pendingWorkflows.admin.decision.withdrawnBy')}
              value={`${who(decision.withdrawn_by)} — ${formatAt(decision.withdrawn_at)}`}
            />
            <Fact
              label={t('pendingWorkflows.admin.decision.reason')}
              value={decision.withdrawal_reason ?? '—'}
            />
          </>
        )}
      </Facts>
    </div>
  );
}
