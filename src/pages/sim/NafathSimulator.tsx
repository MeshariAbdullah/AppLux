import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useI18n, useT } from '@/lib/i18n';
import { fetchSimulatorPersonas, runSimulatorAction, useSupabaseAuth } from '@/lib/supabase';
import { logEvent } from '@/lib/observability/log';
import { useIdentityVerificationConfig } from '@/lib/useIdentityVerificationConfig';
import {
  SIMULATOR_ACTIONS,
  SIMULATOR_PERSONA_LABEL_KEYS,
  safeReturnPath,
  type SimulatorAction,
  type SimulatorPersona,
} from '@/lib/identityVerification';
import { cn } from '@/lib/cn';

// =====================================================================
// /sim/nafath — the Nafath SIMULATOR's page (staging only).
//
// It plays the provider for trials: the tester picks a fictional person
// and an outcome, the simulator (Edge Function nafath-simulator) records
// that answer, and the review page finishes the attempt exactly as it
// will with the real provider.
//
//   * The route is always registered, but the page renders ONLY when
//     the server's switch says mode 'simulator' (the database refuses
//     that mode outside staging, and the function answers 403 anywhere
//     else). Otherwise: «غير متاح».
//   * It must never be mistaken for Nafath: a hazard-striped banner on
//     every screen says it is a simulator with fictional identities,
//     and nothing here imitates the provider's look, name or logo.
//   * No real identity is typed or shown here.
// =====================================================================

const STRIPES =
  'repeating-linear-gradient(135deg, #facc15 0 14px, #111827 14px 28px)';

function SimulatorBanner() {
  const t = useT();
  return (
    <div className="sticky top-0 z-30" data-testid="sim-banner" role="note">
      <div aria-hidden className="h-2 w-full" style={{ backgroundImage: STRIPES }} />
      <div className="w-full bg-[#111827] text-[#fde047] text-center font-extrabold text-[14px] leading-relaxed px-4 py-2.5">
        {t('nafathSim.banner')}
      </div>
      <div aria-hidden className="h-2 w-full" style={{ backgroundImage: STRIPES }} />
    </div>
  );
}

function Unavailable() {
  const t = useT();
  return (
    <div className="min-h-[100dvh] bg-[#f3f4f6] grid place-items-center px-6" data-testid="sim-unavailable">
      <div className="text-center space-y-2">
        <div className="text-[20px] font-extrabold text-[#111827]">{t('nafathSim.unavailable')}</div>
        <div className="text-[13px] text-[#4b5563]">{t('nafathSim.unavailableBody')}</div>
      </div>
    </div>
  );
}

export default function NafathSimulator() {
  const t = useT();
  const { locale } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { configured, session } = useSupabaseAuth();
  const signedIn = configured && Boolean(session?.user?.id);
  const idv = useIdentityVerificationConfig();

  const attemptId = params.get('attempt');
  const returnPath = useMemo(() => safeReturnPath(params.get('return')), [params]);
  const isSimulator = signedIn && idv.status === 'ready' && idv.config?.mode === 'simulator';

  const [personas, setPersonas] = useState<SimulatorPersona[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [persona, setPersona] = useState<string | null>(null);
  const [running, setRunning] = useState<SimulatorAction | null>(null);
  const [actionError, setActionError] = useState(false);

  useEffect(() => {
    if (!isSimulator || !attemptId) return;
    let cancelled = false;
    setLoadFailed(false);
    setPersonas(null);
    fetchSimulatorPersonas(attemptId)
      .then((list) => {
        if (!cancelled) setPersonas(list);
      })
      .catch((err) => {
        logEvent('rpc_failure', 'warn', { op: 'nafath_simulator_personas' }, err);
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isSimulator, attemptId, reloadKey]);

  // Not signed in, the switch unreadable, or any mode but 'simulator'.
  if (!signedIn || idv.status === 'error') return <Unavailable />;
  if (idv.status === 'loading') {
    return (
      <div className="min-h-[100dvh] bg-[#f3f4f6] grid place-items-center">
        <span className="h-7 w-7 rounded-full border-2 border-[#d1d5db] border-t-[#111827] animate-spin" />
      </div>
    );
  }
  if (!isSimulator) return <Unavailable />;

  const goBack = () => navigate(returnPath ?? '/home', { replace: true });

  const run = async (action: SimulatorAction) => {
    if (!attemptId || running) return;
    const needsPersona = action === 'approve' || action === 'approve_duplicate';
    if (needsPersona && !persona) return;
    setRunning(action);
    setActionError(false);
    try {
      await runSimulatorAction(attemptId, action, persona);
      goBack();
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'nafath_simulator_action', action }, err);
      setActionError(true);
      setRunning(null);
    }
  };

  const personaLabel = (p: SimulatorPersona) => {
    const fromServer = locale === 'en' ? p.labelEn ?? p.labelAr : p.labelAr ?? p.labelEn;
    if (fromServer) return fromServer;
    const key = SIMULATOR_PERSONA_LABEL_KEYS[p.id];
    return key ? t(key) : p.id;
  };

  return (
    <div className="min-h-[100dvh] bg-[#f3f4f6] text-[#111827]" data-testid="sim-page">
      <SimulatorBanner />
      <main className="mx-auto w-full max-w-[560px] px-4 py-6 space-y-5">
        <header className="space-y-1.5">
          <h1 className="text-[20px] font-extrabold">{t('nafathSim.title')}</h1>
          <p className="text-[13px] text-[#4b5563] leading-relaxed">{t('nafathSim.intro')}</p>
        </header>

        {!attemptId ? (
          <div className="border-2 border-dashed border-[#9ca3af] bg-white px-4 py-4 text-[13px]" data-testid="sim-missing-attempt">
            {t('nafathSim.missingAttempt')}
          </div>
        ) : (
          <>
            <section className="border-2 border-dashed border-[#9ca3af] bg-white px-4 py-4 space-y-3">
              <h2 className="text-[14px] font-extrabold">{t('nafathSim.personaTitle')}</h2>
              {loadFailed ? (
                <div className="space-y-2 text-[13px]" role="alert" data-testid="sim-load-failed">
                  <div>{t('nafathSim.loadFailed')}</div>
                  <button
                    type="button"
                    onClick={() => setReloadKey((k) => k + 1)}
                    className="font-bold underline underline-offset-2"
                  >
                    {t('nafathSim.reload')}
                  </button>
                </div>
              ) : personas === null ? (
                <div className="h-10 grid place-items-center">
                  <span className="h-5 w-5 rounded-full border-2 border-[#d1d5db] border-t-[#111827] animate-spin" />
                </div>
              ) : (
                <div className="space-y-2" role="radiogroup" aria-label={t('nafathSim.personaTitle')}>
                  {personas.map((p) => {
                    const selected = persona === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`sim-persona-${p.id}`}
                        disabled={running !== null}
                        onClick={() => setPersona(p.id)}
                        className={cn(
                          'w-full text-start px-3.5 py-3 text-[13.5px] font-semibold border-2 transition-colors',
                          selected
                            ? 'border-[#111827] bg-[#fef9c3]'
                            : 'border-[#d1d5db] bg-white hover:bg-[#f9fafb]',
                        )}
                      >
                        {personaLabel(p)}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="border-2 border-dashed border-[#9ca3af] bg-white px-4 py-4 space-y-3">
              <h2 className="text-[14px] font-extrabold">{t('nafathSim.outcomeTitle')}</h2>
              <div className="grid grid-cols-1 gap-2">
                {SIMULATOR_ACTIONS.map((action) => {
                  const needsPersona = action === 'approve' || action === 'approve_duplicate';
                  return (
                    <button
                      key={action}
                      type="button"
                      data-testid={`sim-action-${action}`}
                      disabled={running !== null || (needsPersona && !persona)}
                      onClick={() => void run(action)}
                      className="w-full px-3.5 py-3 text-[13.5px] font-extrabold border-2 border-[#111827] bg-[#111827] text-white disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {t(`nafathSim.action.${action}`)}
                    </button>
                  );
                })}
              </div>
              {actionError && (
                <div className="text-[13px] font-semibold text-[#b91c1c]" role="alert" data-testid="sim-action-error">
                  {t('nafathSim.actionFailed')}
                </div>
              )}
            </section>
          </>
        )}

        <button
          type="button"
          data-testid="sim-back"
          disabled={running !== null}
          onClick={goBack}
          className="w-full px-3.5 py-3 text-[13px] font-bold border-2 border-[#9ca3af] bg-white text-[#374151]"
        >
          {t('nafathSim.backCta')}
        </button>
        <p className="text-center text-[12px] font-bold text-[#6b7280]" data-testid="sim-footer">
          {t('nafathSim.footer')}
        </p>
      </main>
    </div>
  );
}
