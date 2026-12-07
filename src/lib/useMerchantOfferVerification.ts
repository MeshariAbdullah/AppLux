import { useEffect, useState } from 'react';
import { fetchMerchantOfferVerification } from '@/lib/supabase';
import { logEvent } from '@/lib/observability/log';
import { useIdentityVerificationConfig } from '@/lib/useIdentityVerificationConfig';
import type { MerchantOfferVerification } from '@/lib/identityVerification';

// =====================================================================
// The merchant's view of the customers' identity verification on a set
// of offers (20260502132400): one batched call for all the ids —
// 'awaiting' («بانتظار التحقق»), 'rejected' (two wordings), 'verified'
// or 'none'. Nothing else reaches the merchant: never the age, the
// kind of document or a number before a contract exists.
//
// Asked only while the server's switch is on; with verification off no
// call is made and the map is empty (the screens are as before).
// =====================================================================

const EMPTY: ReadonlyMap<string, MerchantOfferVerification> = new Map();

export function useMerchantOfferVerification(
  invoiceIds: readonly (string | null | undefined)[],
): ReadonlyMap<string, MerchantOfferVerification> {
  const idv = useIdentityVerificationConfig();
  const on = idv.status === 'ready' && idv.config !== null && idv.config.mode !== 'off';
  const key = Array.from(new Set(invoiceIds.filter((x): x is string => Boolean(x))))
    .sort()
    .join(',');
  const [map, setMap] = useState<ReadonlyMap<string, MerchantOfferVerification>>(EMPTY);

  useEffect(() => {
    if (!on || !key) {
      setMap(EMPTY);
      return;
    }
    let cancelled = false;
    const load = () => {
      fetchMerchantOfferVerification(key.split(','))
        .then((m) => {
          if (!cancelled) setMap(m);
        })
        .catch((err) => {
          logEvent('rpc_failure', 'warn', { op: 'merchant_offer_verification_status' }, err);
        });
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, [on, key]);

  return map;
}
