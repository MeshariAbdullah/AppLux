// =====================================================================
// What the merchant sees instead of the "close rental" / "report
// damage" form when the contract's stored status does not allow it, or
// could not be verified (see src/lib/useActiveRentalRouteGuard.ts).
// Always with the way back to the contract's details; `replace`, so the
// browser's Back button does not return to the refused page.
// =====================================================================
import { useNavigate } from 'react-router-dom';
import { Header, Screen } from '@/components/layout';
import { Button, EmptyState } from '@/components/ui';
import { AlertIcon, InfoIcon } from '@/components/icons';
import { useT } from '@/lib/i18n';
import type { ActiveRentalGuardState } from '@/lib/useActiveRentalRouteGuard';

type Props = {
  contractId: string;
  title: string;
  state: Extract<ActiveRentalGuardState, { phase: 'blocked' | 'missing' | 'error' | 'checking' }>;
  onRetry: () => void;
};

export function ActiveRentalRouteNotice({ contractId, title, state, onRetry }: Props) {
  const t = useT();
  const navigate = useNavigate();
  const back = () => navigate(`/merchant/rentals/${contractId}`, { replace: true });

  if (state.phase === 'checking') {
    return (
      <>
        <Header title={title} showBack />
        <Screen className="bg-canvas">
          <div
            className="min-h-[40vh] grid place-items-center"
            data-testid="active-rental-route-checking"
            role="status"
            aria-label={t('merchant.rental.routeGuard.checking')}
          >
            <span className="h-7 w-7 rounded-full border-2 border-canvas-200 border-t-lavender-600 animate-spin" />
          </div>
        </Screen>
      </>
    );
  }

  if (state.phase === 'missing') {
    // The fresh read returned no row: the contract was removed, or it is
    // no longer readable for this person. Nothing the page still holds
    // from an earlier read is shown. Its details page has nothing to
    // show either, so the way back is the list of rentals.
    return (
      <>
        <Header title={title} showBack />
        <Screen className="bg-canvas">
          <div data-testid="active-rental-route-missing">
            <EmptyState
              tone="warn"
              icon={<AlertIcon size={22} />}
              title={t('merchant.rental.routeGuard.missing.title')}
              description={t('merchant.rental.routeGuard.missing.body')}
              action={
                <Button size="sm" onClick={() => navigate('/merchant/rentals', { replace: true })}>
                  {t('merchant.rental.routeGuard.backToList')}
                </Button>
              }
            />
          </div>
        </Screen>
      </>
    );
  }

  if (state.phase === 'error') {
    return (
      <>
        <Header title={title} showBack />
        <Screen className="bg-canvas">
          <div data-testid="active-rental-route-unverified">
            <EmptyState
              tone="warn"
              icon={<AlertIcon size={22} />}
              title={t('merchant.rental.routeGuard.unverified.title')}
              description={t('merchant.rental.routeGuard.unverified.body')}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" onClick={onRetry}>
                    {t('merchant.rental.routeGuard.retry')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={back}>
                    {t('merchant.rental.routeGuard.back')}
                  </Button>
                </div>
              }
            />
          </div>
        </Screen>
      </>
    );
  }

  return (
    <>
      <Header title={title} showBack />
      <Screen className="bg-canvas">
        <div data-testid="active-rental-route-blocked" data-reason={state.reason}>
          <EmptyState
            tone={state.reason === 'pending' ? 'warn' : 'default'}
            icon={<InfoIcon size={22} />}
            title={t(`merchant.rental.routeGuard.blocked.${state.reason}.title`)}
            description={t(`merchant.rental.routeGuard.blocked.${state.reason}.body`)}
            action={
              <Button size="sm" onClick={back} data-testid="active-rental-route-back">
                {t('merchant.rental.routeGuard.back')}
              </Button>
            }
          />
        </div>
      </Screen>
    </>
  );
}
