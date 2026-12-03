// =====================================================================
// Package 1 — closure-request lifecycle panel, shared by the customer
// contract-tracking page and the merchant rental-details page.
//
// Live (Supabase-configured) mode only: the parent mounts it when a
// live contract row exists. All writes go through the 20260502130600
// SECURITY DEFINER RPCs; nothing here mutates tables directly.
// =====================================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, ConfirmSheet, FormField, Sheet, StatusChip, Textarea } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { logEvent } from '@/lib/observability/log';
import { closureAnswerLateKey, closureGuardErrorKey } from '@/lib/pendingContractWorkflows';
import {
  closureEventLabelKey,
  counterpartyCanAnswer,
  returnDeclarationClaimState,
  returnDeclarationPhase,
} from '@/lib/returnResponsePeriod';
import {
  confirmContractClosure,
  fetchContractById,
  fetchLatestReturnDeclaration,
  fetchLiveClosureRequest,
  listContractEvents,
  objectContractClosure,
  requestContractClosure,
  useSupabaseAuth,
  type ClosureRequestRow,
  type ContractEventRow,
} from '@/lib/supabase';

type Props = {
  role: 'customer' | 'merchant';
  contractId: string;
  /** Parent refetch hook — called after any successful transition. */
  onChanged?: () => void;
  /** Told whether this panel currently offers the party the answer to a
   *  RETURN DECLARATION ("confirm receipt & close" / "object"). The
   *  merchant's rental page then hides its own general close button, so
   *  one action closes the rental, not two with the same meaning. */
  onAnswerOffered?: (offered: boolean) => void;
  /** An unresolved damage / non-return case (open or escalated) exists on
   *  the contract. 20260502132000: that claim IS the merchant's objection
   *  to a return declaration — the case is in the claim path, not under
   *  review. The database refuses to close the rental meanwhile (P0022)
   *  and refuses a new return declaration (P0036): no answer button and
   *  no declare button are offered, and each party is told where the
   *  case stands, with a link to the claim. */
  caseUnresolved?: boolean;
  /** Where this party opens that claim (its own case page). */
  caseHref?: string | null;
  /** The merchant objects to a return declaration by opening a claim:
   *  the page leads to the claim form in objection mode. Without it the
   *  objection button of a return declaration is not shown. */
  onObjectWithClaim?: () => void;
  /** 20260502132100 — the rental already had its one claim (any state):
   *  no objection by a new claim is possible, and the merchant is told
   *  so; the declaration can still be confirmed. */
  claimUsed?: boolean;
};

// 20260502131900 — "your answer came too late" is told once, and it
// survives the page refresh that follows it (both pages refresh by a
// full reload): the key is kept for this tab only and taken on the next
// mount of the same contract's panel.
const LATE_NOTICE_STORE = 'lend.closure.lateNotice';
const LATE_NOTICE_KEYS = ['closure.errors.alreadyClosed', 'closure.errors.alreadyResolved'];
function stashLateNotice(contractId: string, key: string) {
  try {
    window.sessionStorage.setItem(LATE_NOTICE_STORE, JSON.stringify({ contractId, key }));
  } catch {
    /* storage unavailable: the notice is shown until the refresh only */
  }
}
function takeLateNotice(contractId: string): string | null {
  try {
    const raw = window.sessionStorage.getItem(LATE_NOTICE_STORE);
    if (!raw) return null;
    window.sessionStorage.removeItem(LATE_NOTICE_STORE);
    const v = JSON.parse(raw) as { contractId?: unknown; key?: unknown };
    return v.contractId === contractId && typeof v.key === 'string' && LATE_NOTICE_KEYS.includes(v.key) ? v.key : null;
  } catch {
    return null;
  }
}

export function ClosureRequestPanel({
  role,
  contractId,
  onChanged,
  onAnswerOffered,
  caseUnresolved = false,
  caseHref = null,
  onObjectWithClaim,
  claimUsed = false,
}: Props) {
  const { t, formatDate } = useI18n();
  const navigate = useNavigate();
  const formatAt = (iso: string | null | undefined) =>
    iso ? formatDate(iso, { dateStyle: 'short', timeStyle: 'short' }) : '';
  const { session } = useSupabaseAuth();
  const uid = session?.user?.id ?? null;

  const [request, setRequest] = useState<ClosureRequestRow | null>(null);
  /** The latest return declaration, whatever its status (a claim marks it
   *  'objected', which is no longer live). */
  const [declaration, setDeclaration] = useState<ClosureRequestRow | null>(null);
  const [events, setEvents] = useState<ContractEventRow[]>([]);
  const [contractStatus, setContractStatus] = useState<string>('');
  const [closureReason, setClosureReason] = useState<string | null>(null);
  const [closureVia, setClosureVia] = useState<string | null>(null);
  const [closureNote, setClosureNote] = useState<string | null>(null);
  const [endedAt, setEndedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Dictionary key of the "answer came too late" notice, if any. */
  const [lateNotice, setLateNotice] = useState<string | null>(null);

  const [nonHandoverOpen, setNonHandoverOpen] = useState(false);
  const [declareOpen, setDeclareOpen] = useState(false);
  const [declareNote, setDeclareNote] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [objectOpen, setObjectOpen] = useState(false);
  const [objectReason, setObjectReason] = useState('');

  /** Re-reads the panel's state; returns the contract's status as read
   *  (null when the read failed). */
  const load = useCallback(async (): Promise<string | null> => {
    try {
      const [row, req, evts, decl] = await Promise.all([
        fetchContractById(contractId),
        fetchLiveClosureRequest(contractId),
        listContractEvents(contractId),
        // not essential to the panel: a failed read leaves the claim-path
        // wording to what the live request alone shows
        fetchLatestReturnDeclaration(contractId).catch(() => null),
      ]);
      setContractStatus(row?.status ?? '');
      setClosureReason(row?.closure_reason ?? null);
      setClosureVia(row?.closure_via ?? null);
      setClosureNote(row?.closure_note ?? null);
      setEndedAt(row?.ended_at ?? null);
      setRequest(req);
      setDeclaration(decl);
      setEvents(evts);
      setError(null);
      return row?.status ?? '';
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'closure_panel_load' }, err);
      setError(t('closure.errors.load'));
      return null;
    } finally {
      setLoading(false);
    }
  }, [contractId, t]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const key = takeLateNotice(contractId);
    if (key) setLateNotice(key);
  }, [contractId]);

  const act = useCallback(
    async (fn: () => Promise<unknown>, op: string) => {
      setActing(true);
      setError(null);
      try {
        await fn();
        await load();
        onChanged?.();
        return true;
      } catch (err) {
        logEvent('rpc_failure', 'warn', { op }, err);
        // 20260502131900 — the answer came after the request was already
        // resolved (P0031): typically the rental was closed automatically
        // at the end of the response period. The state is re-read and the
        // party is told what the rental is now; the open sheets are
        // closed. No further step is offered. The notice is kept across
        // the page refresh that onChanged performs.
        if (closureAnswerLateKey(err, null)) {
          const statusNow = await load();
          setConfirmOpen(false);
          setObjectOpen(false);
          const lateKey = closureAnswerLateKey(err, statusNow) ?? 'closure.errors.alreadyResolved';
          setLateNotice(lateKey);
          if (onChanged) {
            stashLateNotice(contractId, lateKey);
            onChanged();
          }
          return false;
        }
        // A refusal by the guards of 20260502131450 says which rule
        // applied; the state is re-read, because it usually means the
        // contract moved on. Anything else keeps the general message.
        const guardKey = closureGuardErrorKey(err);
        setError(t(guardKey ?? 'closure.errors.action'));
        if (guardKey) void load().then(() => setError(t(guardKey)));
        return false;
      } finally {
        setActing(false);
      }
    },
    [contractId, load, onChanged, t],
  );

  const isRequester = request != null && uid != null && request.requested_by === uid;
  // The 48-hour response period of a return declaration (20260502131700):
  // inside it, expired without a merchant response, or objected to.
  const phase = returnDeclarationPhase(request);
  const canAnswer = counterpartyCanAnswer(request) && !isRequester;
  const timeline = useMemo(() => events.slice(-6).reverse(), [events]);
  // 20260502132000 — a return declaration and the claims of its rental.
  //   claim_path      an unresolved claim contests the declaration (the
  //                   live one, or the one the claim marked 'objected'):
  //                   in the claim path, not under review; nothing to
  //                   answer here, nothing to declare;
  //   bare_objection  an earlier objection recorded without a claim: the
  //                   merchant is asked to open one.
  const isReturnDeclaration = request?.kind === 'return_declared';
  const contested = request && isReturnDeclaration ? request : declaration;
  const claimState =
    contractStatus === 'active' ? returnDeclarationClaimState(contested, caseUnresolved) : 'none';
  const inClaimPath = claimState === 'claim_path';
  /** The declaration the claim-path card shows (live or 'objected'). */
  const contestedDeclaration = inClaimPath ? contested : null;
  // An unresolved claim without any declaration: the customer cannot
  // declare a return now (P0036) and is told so.
  const claimBlocksDeclaring =
    role === 'customer' && caseUnresolved && contractStatus === 'active' && !inClaimPath && request == null;
  // The confirmation closes the rental, which an unresolved claim
  // forbids: it is offered only without one. "Offered" (for the page's
  // general close button) means this confirmation.
  const canConfirm = canAnswer && !(isReturnDeclaration && caseUnresolved);
  // The objection: a sheet for a non-handover request; for a return
  // declaration the claim form (objection mode) — and none at all once a
  // claim is open, because that claim is the objection.
  const canObject =
    canAnswer &&
    (isReturnDeclaration ? !caseUnresolved && role === 'merchant' && onObjectWithClaim != null : true);
  const answersDeclaration = canConfirm && isReturnDeclaration;
  useEffect(() => {
    onAnswerOffered?.(answersDeclaration);
  }, [answersDeclaration, onAnswerOffered]);

  const showNonHandoverCta =
    !loading && request == null && contractStatus === 'pending';
  const showDeclareCta =
    !loading && request == null && contractStatus === 'active' && role === 'customer' && !caseUnresolved;

  if (
    loading ||
    (!request &&
      !showNonHandoverCta &&
      !showDeclareCta &&
      !inClaimPath &&
      !claimBlocksDeclaring &&
      contractStatus !== 'ended' &&
      contractStatus !== 'cancelled' &&
      timeline.length === 0)
  ) {
    return null;
  }

  return (
    <Card padded className="space-y-4" data-testid="closure-panel">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-bold text-ink-900">{t('closure.title')}</h3>
        {/* An automatic closure (the merchant's 48 hours of silence) reads
            as such — not as a confirmed return. */}
        {contractStatus === 'ended' && closureVia === 'auto' && (
          <StatusChip tone="neutral" dot label={t('closure.status.auto_closed')} />
        )}
        {contractStatus === 'ended' && closureVia !== 'auto' && closureReason && (
          <StatusChip
            tone={closureReason === 'returned' ? 'success' : 'warn'}
            dot
            label={t(`closure.reason.${closureReason}`)}
          />
        )}
        {/* Cancelled is its own outcome — never a closure reason, never
            "returned". */}
        {contractStatus === 'cancelled' && (
          <StatusChip tone="neutral" dot label={t('status.contract.cancelled')} />
        )}
      </div>

      {error && (
        <div className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/20 px-3.5 py-2.5 text-[12.5px] text-danger-700">
          {error}
        </div>
      )}

      {lateNotice && (
        <div
          className="rounded-xl2 bg-warn-50 ring-1 ring-warn-500/25 px-3.5 py-2.5 text-[12.5px] text-warn-700"
          role="status"
          data-testid="closure-late-notice"
        >
          {t(lateNotice)}
        </div>
      )}

      {/* Closed summary */}
      {contractStatus === 'ended' && closureReason && (
        <div className="space-y-1 text-[12.5px] text-ink-600" data-testid="closure-closed-summary">
          {closureVia && <div>{t(`closure.via.${closureVia}`)}</div>}
          {/* how AND when: the time of an automatic closure is part of
              its record for both parties */}
          {closureVia === 'auto' && endedAt && (
            <div className="num" data-testid="closure-closed-at">
              {t('closure.closedAt', { at: formatAt(endedAt) })}
            </div>
          )}
          {closureNote && <div className="text-ink-500">{closureNote}</div>}
        </div>
      )}

      {/* Cancelled summary: the outcome and the reason recorded with
          it (rental_contracts.closure_note). No return / closure-via
          wording — those describe a rental that took place. */}
      {contractStatus === 'cancelled' && (
        <div className="space-y-1 text-[12.5px] text-ink-600">
          <div>{t('closure.cancelled.summary')}</div>
          {closureNote && <div className="text-ink-500">{closureNote}</div>}
        </div>
      )}

      {/* Entry actions */}
      {showNonHandoverCta && (
        <div className="space-y-2">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">
            {t('closure.nonHandover.hint')}
          </p>
          <Button variant="secondary" block onClick={() => setNonHandoverOpen(true)} disabled={acting}>
            {t('closure.nonHandover.cta')}
          </Button>
        </div>
      )}
      {showDeclareCta && (
        <div className="space-y-2">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">
            {t('closure.declareReturn.hint')}
          </p>
          <Button variant="secondary" block onClick={() => setDeclareOpen(true)} disabled={acting}>
            {t('closure.declareReturn.cta')}
          </Button>
        </div>
      )}

      {/* An unresolved claim and no declaration: nothing to declare now. */}
      {claimBlocksDeclaring && (
        <div className="space-y-2" data-testid="closure-claim-blocks-declaring">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">
            {t('closure.claimPath.customerNoDeclaration')}
          </p>
          {caseHref && (
            <Button variant="secondary" block onClick={() => navigate(caseHref)}>
              {t('closure.claimPath.openCase')}
            </Button>
          )}
        </div>
      )}

      {/* A return declaration contested by an unresolved claim: in the
          claim path — not under review, nothing to answer here. */}
      {contestedDeclaration && (
        <div className="space-y-3" data-testid="closure-claim-path">
          <div className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-3.5 py-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-ink-900">
                {t('closure.kind.return_declared')}
              </span>
              <StatusChip tone="warn" dot label={t('closure.status.claim_path')} />
            </div>
            <div className="text-[11.5px] text-ink-500 num">
              {formatAt(contestedDeclaration.created_at)}
            </div>
            {contestedDeclaration.request_note && (
              <div className="text-[12px] text-ink-600">{contestedDeclaration.request_note}</div>
            )}
            <div className="text-[12px] text-warn-700 leading-relaxed" data-testid="closure-claim-path-text">
              {t(`closure.claimPath.${role}`)}
            </div>
          </div>
          {caseHref && (
            <Button variant="secondary" block onClick={() => navigate(caseHref)} data-testid="closure-claim-path-open">
              {t('closure.claimPath.openCase')}
            </Button>
          )}
        </div>
      )}

      {/* Live request */}
      {request && !inClaimPath && (
        <div className="space-y-3">
          <div className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-3.5 py-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-ink-900">
                {t(`closure.kind.${request.kind}`)}
              </span>
              <StatusChip
                tone={request.status === 'admin_review' ? 'warn' : 'brand'}
                dot
                label={t(
                  phase === 'expired_unanswered'
                    ? 'closure.status.response_expired'
                    : `closure.status.${request.status}`,
                )}
              />
            </div>
            <div className="text-[11.5px] text-ink-500 num">
              {formatAt(request.created_at)}
            </div>
            {request.request_note && (
              <div className="text-[12px] text-ink-600">{request.request_note}</div>
            )}
            {/* Inside the 48 hours: the deadline. A declaration recorded
                before the response period existed has none. */}
            {phase === 'awaiting_response' && (
              <div className="text-[12px] text-ink-600" data-testid="closure-deadline">
                {t('closure.deadlineAt', { at: formatAt(request.deadline_at) })}
              </div>
            )}
            {/* 20260502131900 — what the deadline means, to each party in
                its own words: silence closes the rental automatically. */}
            {phase === 'awaiting_response' && (
              <div className="text-[12px] text-ink-600 leading-relaxed" data-testid="closure-deadline-hint">
                {t(`closure.deadlineHint.${role}`)}
              </div>
            )}
            {phase === 'awaiting_no_deadline' && (
              <div className="text-[12px] text-ink-600" data-testid="closure-no-deadline">
                {t('closure.noDeadline')}
              </div>
            )}
            {/* The 48 hours ended without a merchant response and the
                rental was NOT closed automatically (an unresolved case,
                a suspended account, the switch off — or it expired under
                the earlier rule): under review, the rental still open —
                said to each party in its own words. */}
            {phase === 'expired_unanswered' && (
              <div className="text-[12px] text-warn-700 leading-relaxed" data-testid="closure-expired">
                {t(`closure.expired.${role}`, { at: formatAt(request.deadline_at) })}
              </div>
            )}
            {request.status === 'admin_review' && phase !== 'expired_unanswered' && (
              <div className="text-[12px] text-warn-700">{t('closure.adminReviewHint')}</div>
            )}
          </div>

          {/* An earlier objection recorded WITHOUT a claim (before
              20260502132000): the merchant is asked to open one. */}
          {claimState === 'bare_objection' && role === 'merchant' && (
            <div className="space-y-2" data-testid="closure-bare-objection">
              <p className="text-[12.5px] text-warn-700 leading-relaxed">
                {t('closure.bareObjection.merchant')}
              </p>
              {onObjectWithClaim && (
                <Button variant="secondary" block disabled={acting} onClick={onObjectWithClaim}>
                  {t('closure.bareObjection.cta')}
                </Button>
              )}
            </div>
          )}

          {request.status === 'open' && isRequester && (
            <p className="text-[12.5px] text-ink-500">{t('closure.waitingCounterparty')}</p>
          )}

          {canAnswer && isReturnDeclaration && role === 'merchant' && claimUsed && !caseUnresolved && (
            <p className="text-[12.5px] text-ink-500 leading-relaxed" data-testid="closure-claim-used">
              {t('closure.claimUsed')}
            </p>
          )}

          {canAnswer && (canConfirm || canObject) && (
            <div className="flex gap-2" data-testid="closure-answer">
              {canConfirm && (
              <Button
                block
                loading={acting}
                onClick={() => setConfirmOpen(true)}
              >
                {t(`closure.confirm.${request.kind}.cta`)}
              </Button>
              )}
              {canObject && (
              <Button
                variant="secondary"
                block
                disabled={acting}
                onClick={() => {
                  // A return declaration is objected to by a claim: the
                  // claim form, never the free-text sheet (P0035).
                  if (isReturnDeclaration) onObjectWithClaim?.();
                  else setObjectOpen(true);
                }}
              >
                {t('closure.object.cta')}
              </Button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Compact audit timeline */}
      {timeline.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] text-ink-400 uppercase tracking-[0.08em]">
            {t('closure.events.title')}
          </div>
          <ul className="space-y-1">
            {timeline.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="text-ink-600 truncate">
                  {t(closureEventLabelKey(e.event, e.reason))}
                </span>
                <span className="text-ink-400 num shrink-0">{formatAt(e.created_at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Dialogs */}
      <ConfirmSheet
        open={nonHandoverOpen}
        onClose={() => setNonHandoverOpen(false)}
        loading={acting}
        tone="danger"
        title={t('closure.nonHandover.confirmTitle')}
        description={t('closure.nonHandover.confirmBody')}
        confirmLabel={t('closure.nonHandover.confirmCta')}
        cancelLabel={t('common.cancel')}
        onConfirm={async () => {
          const ok = await act(
            () => requestContractClosure({ contractId, kind: 'non_handover' }),
            'request_contract_closure',
          );
          if (ok) setNonHandoverOpen(false);
        }}
      />

      <Sheet open={declareOpen} onClose={() => setDeclareOpen(false)} title={t('closure.declareReturn.sheetTitle')}>
        <div className="space-y-4 p-1">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">
            {t('closure.declareReturn.sheetBody')}
          </p>
          <FormField label={t('closure.declareReturn.noteLabel')} hint={t('common.optional')}>
            <Textarea
              value={declareNote}
              onChange={(e) => setDeclareNote(e.target.value)}
              rows={3}
            />
          </FormField>
          <Button
            block
            loading={acting}
            onClick={async () => {
              const ok = await act(
                () =>
                  requestContractClosure({
                    contractId,
                    kind: 'return_declared',
                    note: declareNote.trim() || null,
                  }),
                'request_contract_closure',
              );
              if (ok) {
                setDeclareOpen(false);
                setDeclareNote('');
              }
            }}
          >
            {t('closure.declareReturn.submit')}
          </Button>
        </div>
      </Sheet>

      <ConfirmSheet
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        loading={acting}
        tone="brand"
        title={t(`closure.confirm.${request?.kind ?? 'non_handover'}.title`)}
        description={t(`closure.confirm.${request?.kind ?? 'non_handover'}.body`)}
        confirmLabel={t(`closure.confirm.${request?.kind ?? 'non_handover'}.cta`)}
        cancelLabel={t('common.cancel')}
        onConfirm={async () => {
          if (!request) return;
          const ok = await act(() => confirmContractClosure(request.id), 'confirm_contract_closure');
          if (ok) setConfirmOpen(false);
        }}
      />

      <Sheet open={objectOpen} onClose={() => setObjectOpen(false)} title={t('closure.object.title')}>
        <div className="space-y-4 p-1">
          <p className="text-[12.5px] text-ink-600 leading-relaxed">{t('closure.object.body')}</p>
          <FormField label={t('closure.object.reasonLabel')}>
            <Textarea
              value={objectReason}
              onChange={(e) => setObjectReason(e.target.value)}
              rows={3}
            />
          </FormField>
          <Button
            block
            variant="danger"
            loading={acting}
            disabled={objectReason.trim() === ''}
            onClick={async () => {
              // never for a return declaration: its objection is a claim
              if (!request || request.kind === 'return_declared') return;
              const ok = await act(
                () => objectContractClosure(request.id, objectReason.trim()),
                'object_contract_closure',
              );
              if (ok) {
                setObjectOpen(false);
                setObjectReason('');
              }
            }}
          >
            {t('closure.object.submit')}
          </Button>
        </div>
      </Sheet>
    </Card>
  );
}
