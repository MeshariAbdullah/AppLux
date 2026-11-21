// =====================================================================
// Route guard for the two pages that act on a RUNNING rental:
//   /merchant/rentals/:id/close        "Close rental · item received"
//   /merchant/rentals/:id/damage/new   "Report damage or non-return"
//
// Both can be opened by typing the address, from a bookmark or from a
// tab left open — for any contract of the merchant, whatever its state.
// The guard reads the contract's STORED status (rental_contracts.status)
// with a FRESH request when the page opens: not the one-minute page
// cache, and not the status the page derives for display ("due soon",
// "overdue"), which a contract that was never activated also gets.
//
// Only 'active' lets the page through. For pending, cancelled or ended
// the page shows why and offers the way back to the contract's details.
// When the status cannot be read the action is not offered either: the
// guard fails closed.
//
// This is a presentation guard. The database stays the final authority:
// close_rental_contract refuses a contract that is not active, and a
// damage case on a contract that never started is refused as well.
// Demo mode has no contract row and is not guarded (as before).
// =====================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { cacheKeys } from '@/lib/cache/keys';
import { cacheInvalidate } from '@/lib/cache/memoryCache';
import { logEvent } from '@/lib/observability/log';
import { activeRentalRouteBlock, type ActiveRentalRouteBlock } from '@/lib/pendingContractWorkflows';
import { fetchContractById } from '@/lib/supabase';

export type ActiveRentalGuardState =
  /** No contract row exists (demo mode): nothing to verify. */
  | { phase: 'skipped' }
  | { phase: 'checking' }
  | { phase: 'active' }
  | { phase: 'blocked'; reason: ActiveRentalRouteBlock }
  /** The fresh read returned no row: the contract does not exist, or is
   *  not readable for this person. Fail-closed like 'blocked' — the pages
   *  show no form, whatever an earlier (cached) read still holds. */
  | { phase: 'missing' }
  /** The status could not be read: the action is not offered. */
  | { phase: 'error' };

export function useActiveRentalRouteGuard(contractId: string | undefined, enabled: boolean) {
  const [state, setState] = useState<ActiveRentalGuardState>(
    enabled && contractId ? { phase: 'checking' } : { phase: 'skipped' },
  );
  // Only the latest check may write the state (a slow earlier answer
  // must not overwrite a newer one, nor one for another contract).
  const latest = useRef(0);

  /** Reads the stored status now. `soft`: called at submit time — a
   *  failed READ then leaves the page as it is (the database answers the
   *  submit itself); a status that is not 'active' still blocks. */
  const verify = useCallback(
    async (options?: { soft?: boolean }): Promise<ActiveRentalGuardState> => {
      if (!enabled || !contractId) {
        const skipped: ActiveRentalGuardState = { phase: 'skipped' };
        setState(skipped);
        return skipped;
      }
      const ticket = ++latest.current;
      let next: ActiveRentalGuardState;
      try {
        // Deliberately NOT through the page cache.
        const row = await fetchContractById(contractId);
        if (!row) {
          next = { phase: 'missing' };
        } else {
          const reason = activeRentalRouteBlock(row.status);
          next = reason ? { phase: 'blocked', reason } : { phase: 'active' };
        }
      } catch (err) {
        logEvent('rpc_failure', 'warn', { op: 'active_rental_route_guard' }, err);
        next = { phase: 'error' };
      }
      if (next.phase === 'blocked' || next.phase === 'missing') {
        // The cached copy says something else, or soon will: drop it, so
        // the details page the person is sent back to shows this state.
        cacheInvalidate(cacheKeys.contract(contractId));
      }
      if (ticket === latest.current && !(options?.soft && next.phase === 'error')) {
        setState(next);
      }
      return next;
    },
    [contractId, enabled],
  );

  useEffect(() => {
    setState(enabled && contractId ? { phase: 'checking' } : { phase: 'skipped' });
    void verify();
    return () => {
      latest.current += 1; // an answer still on its way is discarded
    };
  }, [verify, enabled, contractId]);

  return { state, verify };
}
