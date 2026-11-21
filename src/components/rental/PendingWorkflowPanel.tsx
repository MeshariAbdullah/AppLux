// =====================================================================
// Pending-contract workflows — what the two PARTIES see and do
// (migration 20260502131450). Mounted by the customer contract-tracking
// page and the merchant rental-details page, next to the closure panel.
//
// Shows: the activation deadline, an administrator's late-activation
// window, the state "deadline passed", the merchant's recorded return
// confirmation, and — for the merchant owner only, after the deadline —
// the form that records "the item is back with me".
//
// It offers ONE write: the merchant's return confirmation (the query
// module's merchantConfirmPendingReturn), after uploading the evidence
// files under the storage policy written for them. It
// cancels nothing, releases nothing and activates nothing. Cancellation
// decisions are administrator-only and are neither read nor shown here:
// the parties learn the outcome from the contract's status, its event
// history and the reason recorded on the contract.
//
// Live (Supabase-configured) mode only, like the closure panel.
// =====================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  Card,
  FormField,
  GregorianDateTimeField,
  Sheet,
  StatusChip,
  Textarea,
} from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { logEvent } from '@/lib/observability/log';
import { openExternalUrl } from '@/lib/openExternal';
import {
  fetchContractById,
  fetchPartyPendingWorkflow,
  getPendingReturnEvidenceUrl,
  merchantConfirmPendingReturn,
  uploadPendingReturnEvidence,
  type PartyPendingWorkflow,
  type RentalContractRow,
} from '@/lib/supabase';
import {
  RETURN_EVIDENCE_MAX_FILES,
  RETURN_EVIDENCE_MIME_TYPES,
  activationDeadline,
  customerCanResumeActivation,
  effectiveDeadline,
  isRetryablePendingWorkflowError,
  isStalePendingWorkflowError,
  merchantReturnConfirmationAvailability,
  partyPendingState,
  partyStateTone,
  pendingWorkflowErrorMessage,
  returnEvidenceFileName,
  returnEvidenceFilesError,
  returnedAtError,
  writtenTextError,
} from '@/lib/pendingContractWorkflows';

type Props = {
  role: 'customer' | 'merchant';
  contractId: string;
  /** Parent refetch hook — called after a successful confirmation. */
  onChanged?: () => void;
};

type EvidenceItem = {
  key: string;
  file: File;
  /** Set once the file is stored. A stored file is not uploaded again
   *  on a retry: it can be neither replaced nor removed. */
  path: string | null;
};

export function PendingWorkflowPanel({ role, contractId, onChanged }: Props) {
  const { t, formatDate, locale } = useI18n();
  const navigate = useNavigate();
  const formatAt = (d: Date | string | null | undefined) =>
    d ? formatDate(d, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

  const [contract, setContract] = useState<RentalContractRow | null>(null);
  const [workflow, setWorkflow] = useState<PartyPendingWorkflow | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // The phase depends on the clock: re-evaluate while the page is open,
  // so a deadline that passes meanwhile changes what is offered.
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    try {
      const row = await fetchContractById(contractId);
      if (!row) {
        setContract(null);
        setWorkflow(null);
        setLoadError(false);
        return;
      }
      const wf = await fetchPartyPendingWorkflow(row.id, row.invoice_id);
      setContract(row);
      setWorkflow(wf);
      setNow(new Date());
      setLoadError(false);
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'pending_workflow_panel_load' }, err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [contractId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const phaseInput = useMemo(() => {
    if (!contract || !workflow) return null;
    return {
      status: contract.status,
      baseDeadline: activationDeadline({
        startsAt: workflow.startsAt,
        acceptedAt: contract.created_at,
        startDate: contract.start_date,
        endDate: contract.end_date,
      }),
      lateActivationUntil: workflow.lateActivation?.valid_until ?? null,
      returnConfirmed: workflow.returnConfirmation != null,
    };
  }, [contract, workflow]);

  // ---- merchant return-confirmation form ---------------------------
  const [formOpen, setFormOpen] = useState(false);
  const [returnedAt, setReturnedAt] = useState('');
  const [statement, setStatement] = useState('');
  const [evidence, setEvidence] = useState<EvidenceItem[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  // A refusal that means the contract moved on: the form closes, the
  // state is re-read, and the reason stays visible on the panel.
  const [staleMessage, setStaleMessage] = useState<string | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [openingFile, setOpeningFile] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadToken = useRef(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

  if (loading) return null;
  if (loadError) {
    return (
      <Card padded className="space-y-3" data-testid="pending-workflow-panel">
        <div role="alert" className="text-[12.5px] text-danger-700">
          {t('pendingWorkflows.party.loadError')}
        </div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setLoading(true);
            void load();
          }}
        >
          {t('pendingWorkflows.retry')}
        </Button>
      </Card>
    );
  }
  if (!contract || !workflow || !phaseInput) return null;

  const state = partyPendingState(phaseInput, now);
  const confirmation = workflow.returnConfirmation;
  // A cancelled contract shows this panel only for the recorded return
  // confirmation; the outcome itself is the closure panel's and the
  // page's own "cancelled" notice. A refusal that has just been shown
  // keeps the panel on screen, so it never disappears without a word.
  const nothingToShow = state === 'none' || (state === 'cancelled' && !confirmation);
  if (nothingToShow && !staleMessage) return null;

  const deadline = effectiveDeadline(phaseInput);
  const canConfirm = merchantReturnConfirmationAvailability({ ...phaseInput, role }, now);
  const canResume =
    workflow.scanToken != null &&
    customerCanResumeActivation(
      {
        ...phaseInput,
        role,
        receiptPhotosConfirmed: contract.receipt_photos_confirmed_at != null,
      },
      now,
    );

  const returnedAtIso = returnedAt ? new Date(returnedAt).toISOString() : null;
  const errReturnedAt = returnedAtError(returnedAtIso, contract.created_at, now);
  const errStatement = writtenTextError(statement);
  const errEvidence = returnEvidenceFilesError(evidence.map((e) => e.file));
  const formValid = !errReturnedAt && !errStatement && !errEvidence && acknowledged;

  const resetForm = () => {
    setReturnedAt('');
    setStatement('');
    setEvidence([]);
    setAcknowledged(false);
    setFormError(null);
    setCanRetry(false);
    setShowValidation(false);
  };

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    // Copied NOW: the input is cleared right after this call, and the
    // FileList is live — read later, inside the state update, it is empty.
    const chosen = Array.from(list);
    setEvidence((prev) => {
      const next = [...prev];
      for (const file of chosen) {
        if (next.length >= RETURN_EVIDENCE_MAX_FILES) break;
        next.push({
          key: `${file.name}-${file.size}-${file.lastModified}-${next.length}`,
          file,
          path: null,
        });
      }
      return next;
    });
  };

  const submit = async () => {
    setShowValidation(true);
    if (!formValid || !returnedAtIso || submitting) return;
    setSubmitting(true);
    setFormError(null);
    setCanRetry(false);
    // 1. Store the files that are not stored yet.
    const items = [...evidence];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.path) continue;
      try {
        const path = await uploadPendingReturnEvidence({
          contractId: contract.id,
          fileName: returnEvidenceFileName(item.file, i, uploadToken.current),
          file: item.file,
          contentType: item.file.type,
        });
        items[i] = { ...item, path };
        setEvidence([...items]);
      } catch (err) {
        logEvent('rpc_failure', 'warn', { op: 'upload_pending_return_evidence' }, err);
        setFormError(pendingWorkflowErrorMessage('uploadReturnEvidence', err, t));
        setCanRetry(isRetryablePendingWorkflowError('uploadReturnEvidence', err));
        setSubmitting(false);
        return;
      }
    }
    // 2. Record the confirmation. Repeating it is safe: an existing
    //    confirmation is returned, nothing is written twice.
    try {
      await merchantConfirmPendingReturn({
        contractId: contract.id,
        returnedAt: returnedAtIso,
        statement: statement.trim(),
        evidencePaths: items.map((it) => it.path as string),
      });
      setFormOpen(false);
      resetForm();
      await load();
      onChanged?.();
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'confirm_pending_return' }, err);
      const message = pendingWorkflowErrorMessage('confirmReturn', err, t);
      if (isStalePendingWorkflowError('confirmReturn', err)) {
        // The contract moved on meanwhile: close the form, say why,
        // and show its present state.
        setFormOpen(false);
        setStaleMessage(message);
        await load();
      } else {
        setFormError(message);
        setCanRetry(isRetryablePendingWorkflowError('confirmReturn', err));
      }
    } finally {
      setSubmitting(false);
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

  return (
    <Card padded className="space-y-4" data-testid="pending-workflow-panel" data-state={state}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-bold text-ink-900">{t('pendingWorkflows.party.title')}</h3>
        {!nothingToShow && (
          <StatusChip
            tone={partyStateTone(state)}
            dot
            label={
              // The contract's own status word for a cancelled contract —
              // never a return or closure label.
              state === 'cancelled'
                ? t('status.contract.cancelled')
                : t(`pendingWorkflows.party.state.${state}.chip`)
            }
          />
        )}
      </div>

      {staleMessage && (
        <div
          role="alert"
          className="rounded-xl2 bg-warn-50 ring-1 ring-warn-500/25 px-3.5 py-2.5 text-[12.5px] text-warn-700"
          data-testid="pending-workflow-stale"
        >
          <div>{staleMessage}</div>
          {onChanged && (
            <button type="button" className="mt-1.5 font-semibold underline" onClick={onChanged}>
              {t('pendingWorkflows.party.refreshPage')}
            </button>
          )}
        </div>
      )}

      {!nothingToShow && state !== 'cancelled' && (
        <p className="text-[12.5px] text-ink-600 leading-relaxed" data-testid="pending-workflow-body">
          {t(`pendingWorkflows.party.state.${state}.${role}`, { at: formatAt(deadline) })}
        </p>
      )}

      {/* Customer: the ordinary activation is still open — the way back
          into it. The administrator never activates. */}
      {canResume && (
        <Button
          block
          onClick={() => navigate(`/review/${workflow.scanToken}`)}
          data-testid="pending-workflow-resume"
        >
          {t('pendingWorkflows.party.resumeActivation')}
        </Button>
      )}

      {/* The merchant's recorded return confirmation (both parties). */}
      {confirmation && (
        <div
          className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-3.5 py-3 space-y-2"
          data-testid="pending-return-confirmation"
        >
          <div className="text-[12.5px] font-semibold text-ink-900">
            {t('pendingWorkflows.party.confirmation.title')}
          </div>
          <dl className="space-y-1 text-[12px] text-ink-600">
            <div className="flex justify-between gap-3">
              <dt>{t('pendingWorkflows.party.confirmation.returnedAt')}</dt>
              <dd className="num text-ink-800">{formatAt(confirmation.returned_at)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>{t('pendingWorkflows.party.confirmation.confirmedAt')}</dt>
              <dd className="num text-ink-800">{formatAt(confirmation.confirmed_at)}</dd>
            </div>
          </dl>
          <div className="text-[12px] text-ink-700 leading-relaxed whitespace-pre-wrap">
            {confirmation.statement}
          </div>
          <div className="flex flex-wrap gap-2">
            {confirmation.evidence_paths.map((p, i) => (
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
          <p className="text-[11.5px] text-ink-500 leading-relaxed">
            {t('pendingWorkflows.party.confirmation.permanent')}
          </p>
        </div>
      )}

      {/* Merchant owner, after the deadline, once. */}
      {role === 'merchant' && canConfirm.allowed && (
        <div className="space-y-2">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">
            {t('pendingWorkflows.party.confirmReturn.hint')}
          </p>
          <Button
            variant="secondary"
            block
            onClick={() => {
              setNow(new Date());
              setFormOpen(true);
            }}
            data-testid="pending-return-open-form"
          >
            {t('pendingWorkflows.party.confirmReturn.cta')}
          </Button>
        </div>
      )}

      <Sheet
        open={formOpen}
        onClose={() => {
          if (!submitting) setFormOpen(false);
        }}
        title={t('pendingWorkflows.party.confirmReturn.sheetTitle')}
      >
        <div className="space-y-4 p-1" data-testid="pending-return-form">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">
            {t('pendingWorkflows.party.confirmReturn.sheetBody')}
          </p>

          <FormField
            label={t('pendingWorkflows.party.confirmReturn.returnedAtLabel')}
            required
            error={showValidation && errReturnedAt ? t(errReturnedAt) : undefined}
          >
            <GregorianDateTimeField
              value={returnedAt}
              onValueChange={setReturnedAt}
              locale={locale}
              t={t}
              invalid={showValidation && Boolean(errReturnedAt)}
            />
          </FormField>

          <FormField
            label={t('pendingWorkflows.party.confirmReturn.statementLabel')}
            required
            hint={t('pendingWorkflows.party.confirmReturn.statementHint')}
            error={showValidation && errStatement ? t(errStatement) : undefined}
          >
            <Textarea
              value={statement}
              onChange={(e) => setStatement(e.target.value)}
              rows={3}
              maxLength={1000}
              invalid={showValidation && Boolean(errStatement)}
              data-testid="pending-return-statement"
            />
          </FormField>

          <FormField
            label={t('pendingWorkflows.party.confirmReturn.evidenceLabel')}
            required
            hint={t('pendingWorkflows.party.confirmReturn.evidenceHint')}
            error={showValidation && errEvidence ? t(errEvidence) : undefined}
          >
            <ul className="space-y-1.5">
              {evidence.map((item) => (
                <li
                  key={item.key}
                  className="flex items-center justify-between gap-2 rounded-xl bg-canvas-100 px-3 py-2 text-[12px]"
                >
                  <span className="truncate text-ink-800" dir="auto">
                    {item.file.name}
                  </span>
                  {item.path ? (
                    <StatusChip
                      size="sm"
                      tone="success"
                      label={t('pendingWorkflows.party.confirmReturn.evidenceStored')}
                    />
                  ) : (
                    <button
                      type="button"
                      className="shrink-0 text-[12px] font-semibold text-danger-600"
                      disabled={submitting}
                      onClick={() => setEvidence((prev) => prev.filter((e) => e.key !== item.key))}
                    >
                      {t('pendingWorkflows.party.confirmReturn.evidenceRemove')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {evidence.length < RETURN_EVIDENCE_MAX_FILES && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="mt-2"
                disabled={submitting}
                onClick={() => fileInputRef.current?.click()}
              >
                {t('pendingWorkflows.party.confirmReturn.evidenceAdd')}
              </Button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={RETURN_EVIDENCE_MIME_TYPES.join(',')}
              className="hidden"
              aria-label={t('pendingWorkflows.party.confirmReturn.evidenceLabel')}
              data-testid="pending-return-files"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </FormField>

          <label className="flex items-start gap-2.5 text-[12.5px] text-ink-700 leading-relaxed">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              data-testid="pending-return-acknowledge"
            />
            <span>{t('pendingWorkflows.party.confirmReturn.acknowledge')}</span>
          </label>
          {showValidation && !acknowledged && (
            <div className="text-[12px] font-medium text-danger-600">
              {t('pendingWorkflows.validation.acknowledgeRequired')}
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/20 px-3.5 py-2.5 text-[12.5px] text-danger-700"
              data-testid="pending-return-error"
            >
              {formError}
            </div>
          )}

          <Button block loading={submitting} onClick={() => void submit()} data-testid="pending-return-submit">
            {canRetry
              ? t('pendingWorkflows.retry')
              : t('pendingWorkflows.party.confirmReturn.submit')}
          </Button>
        </div>
      </Sheet>
    </Card>
  );
}
