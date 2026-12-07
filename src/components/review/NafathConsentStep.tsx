import { useEffect, useRef, useState } from 'react';
import { Button, Card } from '@/components/ui';
import { ShieldIcon } from '@/components/icons';
import { useT } from '@/lib/i18n';
import { PRIVACY_POLICY_URL } from '@/lib/legalLinks';

// =====================================================================
// The explicit consent before any identity verification through Nafath
// (20260502132400, Product Owner 2026-12-07).
//
//   * The sentence the customer agrees to is the SERVER's text in
//     force, shown verbatim (the server records exactly that text and
//     its version with the consent, and refuses a consent to an older
//     version).
//   * The box starts unticked. Nothing is called and nothing is opened
//     before the customer ticks it AND presses the button.
//   * What is shared and why is listed, with the privacy paragraph and
//     a link to the privacy policy.
// =====================================================================

const SHARED_ITEM_KEYS = [
  'idv.consent.shared.name',
  'idv.consent.shared.nationalId',
  'idv.consent.shared.dateOfBirth',
  'idv.consent.shared.idExpiry',
  'idv.consent.shared.nationality',
] as const;

export function NafathConsentStep({
  consentText,
  resetKey,
  busy,
  error,
  onAgree,
  onBack,
}: {
  /** The consent text in force, from the server — never reworded. */
  consentText: string;
  /** Changes whenever the consent must be asked afresh (a retry, a
   *  changed text): the box is unticked again. */
  resetKey: number;
  busy: boolean;
  error: string | null;
  /** Called inside the click (the caller may open a window there). */
  onAgree: () => void;
  onBack: () => void;
}) {
  const t = useT();
  const [agreed, setAgreed] = useState(false);
  useEffect(() => {
    setAgreed(false);
  }, [resetKey, consentText]);
  // The step replaces the accept step in place: start reading at its title.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.scrollIntoView({ block: 'start' });
  }, [resetKey]);

  return (
    <div ref={rootRef} className="space-y-4 scroll-mt-4" data-testid="nafath-consent">
      <Card padded>
        <div className="flex items-start gap-3">
          <span className="h-11 w-11 shrink-0 rounded-2xl bg-lavender-50 text-lavender-700 grid place-items-center ring-1 ring-lavender-200">
            <ShieldIcon size={20} />
          </span>
          <div className="min-w-0">
            <h2 className="editorial-title text-[18px] text-ink-900 leading-snug">
              {t('idv.consent.title')}
            </h2>
            <p className="mt-2 text-[12.5px] text-ink-500 leading-relaxed">
              {t('idv.consent.intro')}
            </p>
          </div>
        </div>
      </Card>

      <Card padded className="space-y-3" data-testid="nafath-consent-shared">
        <div className="text-[13px] font-semibold text-ink-900">
          {t('idv.consent.sharedTitle')}
        </div>
        <ul className="list-disc ps-5 space-y-1 text-[13px] text-ink-700 leading-relaxed">
          {SHARED_ITEM_KEYS.map((k) => (
            <li key={k}>{t(k)}</li>
          ))}
        </ul>
        <p className="text-[12.5px] font-semibold text-ink-700">{t('idv.consent.sharedWhy')}</p>
        <p className="text-[12px] text-ink-500 leading-relaxed" data-testid="nafath-privacy-paragraph">
          {t('idv.privacy.paragraph')}
        </p>
        <a
          href={PRIVACY_POLICY_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="nafath-privacy-link"
          className="inline-block text-[12.5px] font-bold text-lavender-700 underline underline-offset-2"
        >
          {t('idv.consent.privacyLink')}
        </a>
      </Card>

      <Card padded>
        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            data-testid="nafath-consent-checkbox"
            className="mt-1 h-5 w-5 shrink-0 accent-lavender-600"
            checked={agreed}
            disabled={busy}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <span className="text-[13.5px] font-semibold text-ink-900 leading-relaxed" data-testid="nafath-consent-text">
            {consentText}
          </span>
        </label>
      </Card>

      {error && (
        <div
          role="alert"
          data-testid="nafath-consent-error"
          className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700 leading-relaxed"
        >
          {error}
        </div>
      )}

      <div className="space-y-2.5">
        <Button
          variant="primary"
          size="lg"
          block
          data-testid="nafath-consent-continue"
          disabled={!agreed || busy}
          loading={busy}
          onClick={() => {
            if (!agreed || busy) return;
            onAgree();
          }}
        >
          {t('idv.consent.continueCta')}
        </Button>
        <button
          type="button"
          data-testid="nafath-consent-back"
          disabled={busy}
          onClick={onBack}
          className="w-full h-11 rounded-xl2 bg-white text-navy-700 font-bold text-[13.5px] ring-[1.5px] ring-inset ring-beige-300 hover:bg-beige-50 transition-colors disabled:opacity-60"
        >
          {t('idv.consent.backCta')}
        </button>
      </div>
    </div>
  );
}
