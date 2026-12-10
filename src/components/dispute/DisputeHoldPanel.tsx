import { useCallback, useEffect, useRef, useState } from 'react';
import { BadgeCheckIcon, ClockIcon, DocIcon, InfoIcon, XIcon } from '@/components/icons';
import { Button, Card, ConfirmSheet, FormField, SectionHeader, StatusChip, Textarea, type StatusTone } from '@/components/ui';
import { holdBasisOf, holdIsHeld, openHoldRequest } from '@/lib/disputeDeadline';
import { translateError, withSupportId } from '@/lib/errors';
import { formatValidUntil } from '@/lib/offerExpiry';
import { logEvent } from '@/lib/observability/log';
import { useSensitiveFlow } from '@/lib/session/flowGuard';
import { useSupabaseAuth } from '@/lib/supabase';
import { formDraftKey, HOLD_ANSWER_DRAFT, HOLD_REQUEST_DRAFT, type FormDraftSpec } from '@/lib/formDraft';
import { readFormDraft, useFormDraft } from '@/lib/useFormDraft';
import { DraftRestoredNote } from '@/components/system/DraftRestoredNote';
import {
  DISPUTE_DOCUMENTS_MAX,
  DISPUTE_TEXT_MAX,
  DISPUTE_TEXT_MIN,
  disputeDocumentProblem,
  listDisputeHoldRequests,
  merchantReleaseDisputeHold,
  respondToDisputeHoldRequest,
  submitDisputeHoldRequest,
  uploadDisputeDocument,
  type ContractDisputeHoldRow,
  type DisputeHoldDocument,
  type DisputeHoldRequestWithDocuments,
} from '@/lib/supabase';

// =====================================================================
// 20260502132200 — the amount held after a rental "ended in dispute",
// on each party's contract page. Never released automatically:
//   * the merchant: "settled outside the platform" — at once;
//   * either party: a request to update the dispute (a description and
//     at least one document) for Lend to decide; Lend may send it to
//     the other party, who answers within 48 hours.
// Every step is a server function; this panel relays and refetches.
// =====================================================================

type T = (key: string, vars?: Record<string, string | number>) => string;
type Party = 'customer' | 'merchant';

const STATUS_TONE: Record<string, StatusTone> = {
  pending_review: 'brand',
  awaiting_response: 'warn',
  released: 'success',
  rejected: 'neutral',
  closed: 'neutral',
};

export function DisputeHoldPanel({
  t,
  locale,
  viewer,
  contractId,
  hold,
  formatCurrency,
  formatDate,
  onChanged,
}: {
  t: T;
  locale: 'ar' | 'en';
  viewer: Party;
  contractId: string;
  hold: ContractDisputeHoldRow;
  formatCurrency: (n: number) => string;
  formatDate: (d: string) => string;
  /** Refetch the page's own rows (the hold, the eligibility) after a change. */
  onChanged: () => Promise<unknown> | void;
}) {
  const [requests, setRequests] = useState<DisputeHoldRequestWithDocuments[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  // A request being written survives leaving the app (local draft of its
  // description; the documents are files and are not kept): the form
  // opens again with it.
  const draftUserId = useSupabaseAuth().session?.user?.id ?? 'demo';
  const requestDraftKey = formDraftKey(HOLD_REQUEST_DRAFT.form, draftUserId, contractId);
  const [formOpen, setFormOpen] = useState(() => readFormDraft(HOLD_REQUEST_DRAFT, requestDraftKey) !== null);
  useSensitiveFlow(busy);

  const loadRequests = useCallback(async () => {
    const rows = await listDisputeHoldRequests(contractId).catch(() => []);
    setRequests(rows);
    return rows;
  }, [contractId]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const run = async (op: string, fn: () => Promise<void>) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await Promise.all([loadRequests(), onChanged()]);
      return true;
    } catch (err) {
      const eventId = logEvent('dispute_hold_action_failed', 'warn', { op }, err);
      setError(withSupportId(translateError(err, t), eventId));
      await Promise.all([loadRequests(), onChanged()]).catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  };

  const held = holdIsHeld(hold);
  const basis = t(`disputes.holdBasis.${holdBasisOf(hold)}`);
  const amount = formatCurrency(Number(hold.held_amount));
  const open = openHoldRequest(requests ?? []);

  return (
    <Card padded className="space-y-3" data-testid="dispute-hold-panel" data-state={held ? 'held' : 'released'}>
      <SectionHeader title={t('disputeHold.title')} className="mb-0" />
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <div className="text-[11px] text-ink-400">{t(held ? 'disputeHold.heldLabel' : 'disputeHold.releasedLabel')}</div>
          <div className="text-[18px] font-bold text-ink-900 num" dir="ltr" data-testid="dispute-hold-amount">
            {amount}
          </div>
        </div>
        <span className="text-[12px] text-ink-500" data-testid="dispute-hold-basis">
          {basis}
        </span>
      </div>

      {held ? (
        <p className="text-[12.5px] text-ink-600 leading-relaxed" data-testid="dispute-hold-how">
          {t(`disputeHold.how.${viewer}`)}
        </p>
      ) : (
        <div
          className="rounded-xl2 bg-success-50 ring-1 ring-success-500/20 px-3.5 py-2.5 text-[12.5px] text-success-700 leading-relaxed flex gap-2"
          data-testid="dispute-hold-released"
        >
          <BadgeCheckIcon size={15} className="shrink-0 mt-0.5" />
          <span>
            {hold.released_by_party === 'lend'
              ? t('disputeHold.released.lend', { amount, reason: hold.release_reason ?? '' })
              : t(`disputeHold.released.merchant.${viewer}`, { amount })}
            {hold.released_at && <span className="block text-[11px] num mt-0.5">{formatDate(hold.released_at)}</span>}
          </span>
        </div>
      )}

      {error && (
        <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700" data-testid="dispute-hold-error">
          {error}
        </div>
      )}

      {held && viewer === 'merchant' && (
        <>
          <Button size="lg" block disabled={busy} onClick={() => setReleaseOpen(true)} data-testid="merchant-release-button">
            {t('disputeHold.release.button')}
          </Button>
          <ConfirmSheet
            open={releaseOpen}
            onClose={() => setReleaseOpen(false)}
            onConfirm={() => {
              setReleaseOpen(false);
              void run('merchant_release_dispute_hold', () => merchantReleaseDisputeHold(contractId));
            }}
            title={t('disputeHold.release.title')}
            description={t('disputeHold.release.body', { amount })}
            confirmLabel={t('disputeHold.release.confirm')}
            cancelLabel={t('disputeHold.release.cancel')}
            icon={<BadgeCheckIcon size={18} />}
            tone="warn"
            loading={busy}
          />
        </>
      )}

      {held && !open && requests !== null && !formOpen && (
        <button
          type="button"
          disabled={busy}
          onClick={() => setFormOpen(true)}
          className="flex items-center justify-center h-12 w-full rounded-xl2 bg-white text-ink-800 font-bold text-[13.5px] ring-[1.5px] ring-inset ring-canvas-300 hover:bg-canvas-50 transition-colors"
          data-testid="hold-request-open-form"
        >
          {t('disputeHold.request.open')}
        </button>
      )}

      {held && !open && formOpen && (
        <DocumentTextForm
          t={t}
          testid="hold-request-form"
          title={t('disputeHold.request.title')}
          intro={t('disputeHold.request.intro')}
          textLabel={t('disputeHold.request.descriptionLabel')}
          textPlaceholder={t('disputeHold.request.descriptionPlaceholder')}
          filesLabel={t('disputeHold.request.documentsLabel')}
          filesHint={t('disputeHold.request.documentsHint')}
          minFiles={1}
          submitLabel={t('disputeHold.request.submit')}
          cancelLabel={t('disputeHold.request.cancel')}
          busy={busy}
          draftSpec={HOLD_REQUEST_DRAFT}
          draftKey={requestDraftKey}
          onCancel={() => setFormOpen(false)}
          onSubmit={async (text, files) => {
            const ok = await run('submit_dispute_hold_request', async () => {
              const docs = [];
              for (const f of files) docs.push(await uploadDisputeDocument(contractId, viewer, f));
              await submitDisputeHoldRequest(contractId, text, docs);
            });
            if (ok) setFormOpen(false);
            return ok;
          }}
        />
      )}

      {(requests ?? []).map((r) => (
        <RequestCard
          key={r.id}
          t={t}
          locale={locale}
          viewer={viewer}
          request={r}
          formatDate={formatDate}
          busy={busy}
          draftUserId={draftUserId}
          onAnswer={(text, files) =>
            run('respond_to_dispute_hold_request', async () => {
              const docs = [];
              for (const f of files) docs.push(await uploadDisputeDocument(contractId, viewer, f));
              await respondToDisputeHoldRequest(r.id, text, docs);
            })
          }
        />
      ))}
    </Card>
  );
}

function RequestCard({
  t,
  locale,
  viewer,
  request: r,
  formatDate,
  busy,
  draftUserId,
  onAnswer,
}: {
  t: T;
  locale: 'ar' | 'en';
  viewer: Party;
  request: DisputeHoldRequestWithDocuments;
  formatDate: (d: string) => string;
  busy: boolean;
  draftUserId: string;
  onAnswer: (text: string, files: File[]) => Promise<boolean>;
}) {
  const deadline = r.response_deadline ? formatValidUntil(r.response_deadline, locale) ?? formatDate(r.response_deadline) : '';
  const mine = r.requested_by_party === viewer;
  const statusText =
    r.status === 'awaiting_response'
      ? t(`disputeHold.status.awaiting_response.${r.response_party === viewer ? 'you' : 'other'}`, { deadline })
      : r.status === 'rejected'
        ? t('disputeHold.status.rejected', { reason: r.decision_reason ?? '' })
        : r.status === 'released'
          ? t('disputeHold.status.released', { reason: r.decision_reason ?? '' })
          : t(`disputeHold.status.${r.status}`);
  const requestDocs = r.documents.filter((d) => d.stage === 'request');
  const answerDocs = r.documents.filter((d) => d.stage === 'response');
  const awaitingMe = r.status === 'awaiting_response' && r.response_party === viewer;
  return (
    <div className="rounded-xl2 bg-canvas-100 hairline p-3.5 space-y-2" data-testid="hold-request" data-status={r.status}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-ink-900">
          {t(mine ? 'disputeHold.request.byYou' : `disputeHold.request.by.${r.requested_by_party}`)}
        </span>
        <StatusChip size="sm" tone={STATUS_TONE[r.status] ?? 'neutral'} dot={false} label={t(`disputeHold.chip.${r.status}`)} />
      </div>
      <p className="text-[12.5px] text-ink-700 leading-relaxed" data-testid="hold-request-status">
        {statusText}
      </p>
      <p className="text-[12.5px] text-ink-600 leading-relaxed whitespace-pre-line" data-testid="hold-request-description">
        {r.description}
      </p>
      <DocList t={t} docs={requestDocs} />
      <div className="text-[11px] text-ink-400 num">{formatDate(r.created_at)}</div>
      {r.forward_note && (
        <p className="text-[12px] text-ink-600 leading-relaxed" data-testid="hold-request-forward-note">
          {t('disputeHold.request.forwardNote', { note: r.forward_note })}
        </p>
      )}
      {r.response_text && (
        <div className="rounded-xl2 bg-white hairline p-3 space-y-1.5" data-testid="hold-request-answer">
          <div className="text-[12px] font-semibold text-ink-800">
            {t(r.response_party === viewer ? 'disputeHold.answer.yours' : `disputeHold.answer.by.${r.response_party ?? 'customer'}`)}
          </div>
          <p className="text-[12.5px] text-ink-600 leading-relaxed whitespace-pre-line">{r.response_text}</p>
          <DocList t={t} docs={answerDocs} />
        </div>
      )}
      {r.response_lapsed_at && !r.response_text && (
        <p className="text-[12px] text-ink-500 leading-relaxed" data-testid="hold-request-lapsed">
          {t('disputeHold.answer.lapsed')}
        </p>
      )}
      {awaitingMe && (
        <DocumentTextForm
          t={t}
          testid="hold-answer-form"
          title={t('disputeHold.answer.title')}
          intro={t('disputeHold.answer.intro', { deadline })}
          textLabel={t('disputeHold.answer.textLabel')}
          textPlaceholder={t('disputeHold.answer.textPlaceholder')}
          filesLabel={t('disputeHold.answer.documentsLabel')}
          filesHint={t('disputeHold.request.documentsHint')}
          minFiles={0}
          submitLabel={t('disputeHold.answer.submit')}
          busy={busy}
          draftSpec={HOLD_ANSWER_DRAFT}
          draftKey={formDraftKey(HOLD_ANSWER_DRAFT.form, draftUserId, r.id)}
          onSubmit={onAnswer}
        />
      )}
    </div>
  );
}

function DocList({ t, docs }: { t: T; docs: DisputeHoldDocument[] }) {
  if (docs.length === 0) return null;
  return (
    <ul className="space-y-1" data-testid="hold-request-documents">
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

/** A written statement with documents — the request, or the other
 *  party's answer. Text 10–4000 characters; documents PDF / JPEG / PNG /
 *  WEBP, at most 10 MB each, at most 10. */
function DocumentTextForm({
  t,
  testid,
  title,
  intro,
  textLabel,
  textPlaceholder,
  filesLabel,
  filesHint,
  minFiles,
  submitLabel,
  cancelLabel,
  busy,
  draftSpec,
  draftKey,
  onSubmit,
  onCancel,
}: {
  t: T;
  testid: string;
  title: string;
  intro: string;
  textLabel: string;
  textPlaceholder: string;
  filesLabel: string;
  filesHint: string;
  minFiles: number;
  submitLabel: string;
  cancelLabel?: string;
  busy: boolean;
  /** The text survives leaving the app (src/lib/useFormDraft.ts); the
   *  chosen files cannot be kept on the device. */
  draftSpec: FormDraftSpec;
  draftKey: string;
  onSubmit: (text: string, files: File[]) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState('');
  const textField = draftSpec.fields[0];
  const draft = useFormDraft({
    spec: draftSpec,
    key: draftKey,
    values: { [textField]: text },
    onRestore: (d) => {
      const v = d[textField];
      if (typeof v === 'string') setText(v);
    },
  });
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const trimmed = text.trim();
  const textOk = trimmed.length >= DISPUTE_TEXT_MIN && trimmed.length <= DISPUTE_TEXT_MAX;
  const filesOk = files.length >= minFiles && files.length <= DISPUTE_DOCUMENTS_MAX;

  const add = (list: FileList | null) => {
    if (!list) return;
    setFileError(null);
    const next = [...files];
    for (const f of Array.from(list)) {
      const problem = disputeDocumentProblem(f);
      if (problem) {
        setFileError(t(`disputeHold.form.fileProblem.${problem}`, { name: f.name }));
        continue;
      }
      if (next.length >= DISPUTE_DOCUMENTS_MAX) {
        setFileError(t('disputeHold.form.tooMany', { max: DISPUTE_DOCUMENTS_MAX }));
        break;
      }
      next.push(f);
    }
    setFiles(next);
    if (input.current) input.current.value = '';
  };

  return (
    <div className="space-y-3 rounded-xl2 bg-white hairline p-3.5" data-testid={testid}>
      <div className="flex items-center gap-2">
        <InfoIcon size={15} className="text-ink-400 shrink-0" />
        <div className="text-[13px] font-semibold text-ink-900">{title}</div>
      </div>
      <p className="text-[12.5px] text-ink-600 leading-relaxed">{intro}</p>
      {draft.restored && <DraftRestoredNote withFiles onDismiss={draft.dismissRestored} />}
      <FormField label={textLabel} required>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={DISPUTE_TEXT_MAX}
          placeholder={textPlaceholder}
          data-testid={`${testid}-text`}
        />
      </FormField>
      {trimmed.length > 0 && trimmed.length < DISPUTE_TEXT_MIN && (
        <p className="text-[11.5px] text-warn-700">{t('disputeHold.form.textTooShort', { min: DISPUTE_TEXT_MIN })}</p>
      )}
      <div className="space-y-1.5">
        <div className="text-[13px] font-semibold text-ink-800">
          {filesLabel}
          {minFiles > 0 && <span className="ms-1 text-danger-500">*</span>}
        </div>
        <p className="text-[11.5px] text-ink-500">{filesHint}</p>
        <input
          ref={input}
          type="file"
          multiple
          accept="application/pdf,image/jpeg,image/png,image/webp"
          onChange={(e) => add(e.target.files)}
          className="block w-full text-[12px]"
          data-testid={`${testid}-files`}
        />
        {fileError && <p className="text-[11.5px] text-danger-700">{fileError}</p>}
        {files.length > 0 && (
          <ul className="space-y-1">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center gap-2 text-[12px] text-ink-700">
                <DocIcon size={13} className="text-ink-400 shrink-0" />
                <span className="truncate flex-1">{f.name}</span>
                <button
                  type="button"
                  aria-label={t('disputeHold.form.remove')}
                  onClick={() => setFiles(files.filter((_, j) => j !== i))}
                  className="text-ink-400 hover:text-ink-700"
                >
                  <XIcon size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {minFiles > 0 && files.length === 0 && (
          <p className="text-[11.5px] text-ink-500">{t('disputeHold.form.documentRequired')}</p>
        )}
      </div>
      <div className="flex gap-2.5">
        {onCancel && (
          <Button
            variant="secondary"
            className="flex-1"
            disabled={busy}
            onClick={() => {
              draft.clear();
              onCancel();
            }}
          >
            {cancelLabel}
          </Button>
        )}
        <Button
          className="flex-1"
          loading={busy}
          disabled={busy || !textOk || !filesOk}
          onClick={async () => {
            const ok = await onSubmit(trimmed, files);
            if (ok) {
              draft.clear();
              setText('');
              setFiles([]);
            }
          }}
          data-testid={`${testid}-submit`}
        >
          {submitLabel}
        </Button>
      </div>
      <p className="text-[11px] text-ink-400 flex items-center gap-1.5">
        <ClockIcon size={12} className="shrink-0" />
        {t('disputeHold.form.never')}
      </p>
    </div>
  );
}
