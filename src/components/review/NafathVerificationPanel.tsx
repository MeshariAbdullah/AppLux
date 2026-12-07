import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card } from '@/components/ui';
import { AlertIcon, ClockIcon, XIcon } from '@/components/icons';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/cn';
import {
  formatCountdown,
  secondsLeft,
  type IdentityVerificationMethod,
  type NafathResultView,
} from '@/lib/identityVerification';

// =====================================================================
// The customer's verification through Nafath on the review page
// (20260502132400): the waiting panel while an attempt is open, and
// the result of an attempt that ended without a contract.
//
// The offer stays open to its own expiry whatever an attempt ends in
// (the database decides); a new attempt always goes through the
// consent again.
// =====================================================================

export function NafathWaitingPanel({
  expiresAt,
  method,
  displayNumber,
  checking,
  notice,
  simulatorHref,
  onCheckNow,
  onRetry,
  onTimeUp,
}: {
  expiresAt: string | null;
  method: IdentityVerificationMethod;
  /** Future method (matching a number in the Nafath application). */
  displayNumber: string | null;
  checking: boolean;
  /** A plain line under the buttons (e.g. "not completed yet"). */
  notice: string | null;
  /** Staging simulator only: the way back to the simulator's page. */
  simulatorHref: string | null;
  onCheckNow: () => void;
  onRetry: () => void;
  /** The attempt's time has passed (called once). */
  onTimeUp: () => void;
}) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const left = secondsLeft(expiresAt, now);
  const timeUp = Boolean(expiresAt) && left <= 0;
  useEffect(() => {
    if (timeUp) onTimeUp();
    // onTimeUp is the caller's stable handler; fire on the flip only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeUp]);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.scrollIntoView({ block: 'start' });
  }, []);

  return (
    <div ref={rootRef} className="space-y-4 scroll-mt-4" data-testid="nafath-waiting">
      <Card padded className="space-y-3 text-center">
        <span className="mx-auto h-12 w-12 rounded-2xl bg-lavender-50 text-lavender-700 grid place-items-center ring-1 ring-lavender-200">
          <ClockIcon size={22} />
        </span>
        <h2 className="editorial-title text-[18px] text-ink-900 leading-snug">
          {t('idv.waiting.title')}
        </h2>
        <p className="text-[12.5px] text-ink-500 leading-relaxed">{t('idv.waiting.body')}</p>
        {method === 'push_number' && displayNumber && (
          <div className="rounded-xl2 bg-canvas-100 ring-1 ring-canvas-200 px-4 py-3" data-testid="nafath-display-number">
            <div className="text-[12.5px] text-ink-600 leading-relaxed">{t('idv.waiting.pushHint')}</div>
            <div className="mt-1 text-[34px] font-bold text-ink-900 num tracking-[0.12em]" dir="ltr">
              {displayNumber}
            </div>
          </div>
        )}
        {expiresAt && (
          <div className="text-[12.5px] font-semibold text-warn-700" data-testid="nafath-time-left" aria-live="off">
            {t('idv.waiting.timeLeft')}{' '}
            <span className="num" dir="ltr">
              {formatCountdown(left)}
            </span>
          </div>
        )}
      </Card>

      <div className="space-y-2.5">
        <Button
          variant="primary"
          size="lg"
          block
          data-testid="nafath-check-now"
          loading={checking}
          disabled={checking}
          onClick={onCheckNow}
        >
          {t('idv.waiting.checkNowCta')}
        </Button>
        {simulatorHref && (
          <Link
            to={simulatorHref}
            data-testid="nafath-open-simulator"
            className="flex items-center justify-center h-11 w-full rounded-xl2 bg-white text-ink-900 font-bold text-[13.5px] ring-[1.5px] ring-inset ring-lavender-200 hover:bg-lavender-50 transition-colors"
          >
            {t('idv.waiting.openSimulatorCta')}
          </Link>
        )}
        <button
          type="button"
          data-testid="nafath-retry"
          disabled={checking}
          onClick={onRetry}
          className="w-full h-11 rounded-xl2 bg-white text-navy-700 font-bold text-[13.5px] ring-[1.5px] ring-inset ring-beige-300 hover:bg-beige-50 transition-colors disabled:opacity-60"
        >
          {t('idv.retryCta')}
        </button>
        {notice && (
          <p className="text-center text-[12px] text-ink-500 leading-relaxed" role="status" data-testid="nafath-waiting-notice">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}

export function NafathResultPanel({
  view,
  reasonKey,
  onRetry,
  onBackToOffer,
  onHome,
}: {
  view: NafathResultView;
  /** The server's status/reason, for the browser tests and support. */
  reasonKey: string;
  onRetry: () => void;
  onBackToOffer: () => void;
  onHome: () => void;
}) {
  const t = useT();
  const danger = view.tone === 'danger';
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.scrollIntoView({ block: 'start' });
  }, [reasonKey]);
  return (
    <div ref={rootRef} className="space-y-4 scroll-mt-4" data-testid="nafath-result" data-reason={reasonKey}>
      <Card padded className="space-y-3 text-center">
        <span
          className={cn(
            'mx-auto h-12 w-12 rounded-2xl grid place-items-center ring-1',
            danger ? 'bg-danger-50 text-danger-600 ring-danger-500/20' : 'bg-warn-50 text-warn-700 ring-warn-500/25',
          )}
        >
          {danger ? <XIcon size={22} /> : <AlertIcon size={22} />}
        </span>
        <h2 className="editorial-title text-[18px] text-ink-900 leading-snug">
          {t(view.offerEnded ? 'idv.result.titleOfferEnded' : 'idv.result.title')}
        </h2>
        <p className="text-[13.5px] text-ink-700 leading-relaxed" data-testid="nafath-result-message">
          {t(view.messageKey)}
        </p>
      </Card>

      <div className="space-y-2.5">
        {view.retry === 'primary' && (
          <Button variant="primary" size="lg" block data-testid="nafath-retry" onClick={onRetry}>
            {t('idv.retryCta')}
          </Button>
        )}
        {view.offerEnded ? (
          <Button variant="primary" size="lg" block data-testid="nafath-home" onClick={onHome}>
            {t('eligibility.backHome')}
          </Button>
        ) : (
          <Button
            variant={view.retry === 'primary' ? 'secondary' : 'primary'}
            size="lg"
            block
            data-testid="nafath-back-to-offer"
            onClick={onBackToOffer}
          >
            {t('idv.result.backToOfferCta')}
          </Button>
        )}
        {view.retry === 'secondary' && (
          <button
            type="button"
            data-testid="nafath-retry"
            onClick={onRetry}
            className="w-full h-10 text-[12.5px] font-semibold text-ink-500 underline underline-offset-2"
          >
            {t('idv.retryCta')}
          </button>
        )}
      </div>
    </div>
  );
}
