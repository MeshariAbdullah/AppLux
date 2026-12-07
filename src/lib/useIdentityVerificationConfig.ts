import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { getIdentityVerificationConfig, useSupabaseAuth } from '@/lib/supabase';
import { logEvent } from '@/lib/observability/log';
import type { IdentityVerificationConfig } from '@/lib/identityVerification';

// =====================================================================
// The identity-verification switch as a screen reads it.
//
//   'ready'   — the server answered: config.mode is 'off', 'simulator'
//               or 'live'.
//   'loading' — the answer is on its way.
//   'error'   — the call failed. Nobody guesses a mode: the screens
//               that depend on it say they cannot continue right now.
//
// Without a backend (demo mode) there is no verification: 'ready' with
// mode 'off'. Nothing here reads a build flag or a hostname.
// =====================================================================

const DEMO_OFF: IdentityVerificationConfig = {
  mode: 'off',
  method: 'redirect',
  consentVersion: '',
  consentText: '',
};

export type IdentityVerificationConfigState = {
  status: 'loading' | 'ready' | 'error';
  config: IdentityVerificationConfig | null;
  /** Asks the server again (fresh: drops the cached answer first).
   *  Resolves to the config, or null when the call fails. */
  reload: (fresh?: boolean) => Promise<IdentityVerificationConfig | null>;
};

export function useIdentityVerificationConfig(): IdentityVerificationConfigState {
  const { locale } = useI18n();
  const { configured, session } = useSupabaseAuth();
  const uid = session?.user?.id ?? null;
  const live = configured && Boolean(uid);
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; config: IdentityVerificationConfig | null }>(
    () => (configured ? { status: 'loading', config: null } : { status: 'ready', config: DEMO_OFF }),
  );
  const seq = useRef(0);

  const reload = useCallback(
    async (fresh = false): Promise<IdentityVerificationConfig | null> => {
      if (!configured) {
        setState({ status: 'ready', config: DEMO_OFF });
        return DEMO_OFF;
      }
      if (!live) return null;
      const mine = ++seq.current;
      try {
        const config = await getIdentityVerificationConfig(locale, { fresh });
        if (mine === seq.current) setState({ status: 'ready', config });
        return config;
      } catch (err) {
        logEvent('rpc_failure', 'warn', { op: 'get_identity_verification_config' }, err);
        if (mine === seq.current) setState({ status: 'error', config: null });
        return null;
      }
    },
    [configured, live, locale],
  );

  useEffect(() => {
    if (!configured) {
      setState({ status: 'ready', config: DEMO_OFF });
      return;
    }
    if (!live) {
      setState({ status: 'loading', config: null });
      return;
    }
    setState((prev) => (prev.status === 'ready' && prev.config ? prev : { status: 'loading', config: null }));
    void reload(false);
  }, [configured, live, reload]);

  return { ...state, reload };
}
