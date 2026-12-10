import { Suspense, useEffect, type ReactElement } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { AppLayout, MerchantAppLayout, AuthLayout } from '@/components/layout';
import { useT } from '@/lib/i18n';
import { lazyWithReload } from '@/lib/lazyWithReload';
import { resolveDeployEnv, resolveSiteMode } from '@/lib/siteMode';
import { useStore } from '@/lib/store';
import { peekAuthLinkHint, useSupabaseAuth } from '@/lib/supabase';
import { RequireRole } from '@/components/auth/RequireRole';
import { startPushRegistration } from '@/lib/push/registerPush';

// ---------------------------------------------------------------------
// Site mode — resolved ONCE at module load (it cannot change within a
// running page). 'business' (business.lend.sa / VITE_SITE_MODE) keeps
// ONLY the merchant area + shared auth utility routes registered;
// native Capacitor is always 'full'. See src/lib/siteMode.ts.
// ---------------------------------------------------------------------
const SITE_MODE = resolveSiteMode(
  { VITE_SITE_MODE: import.meta.env.VITE_SITE_MODE },
  {
    isNative: Capacitor.isNativePlatform(),
    hostname: typeof window !== 'undefined' ? window.location.hostname : '',
  },
);
const BUSINESS_PORTAL = SITE_MODE === 'business';

// Staging/testing deployments (lendsa.vercel.app, or any deploy with
// VITE_DEPLOY_ENV=staging) carry a small persistent marker so a tester
// can never mistake the environment for production. Native builds and
// the production domains never show it; dev/localhost stays unlabeled.
const DEPLOY_ENV = resolveDeployEnv(
  { VITE_DEPLOY_ENV: import.meta.env.VITE_DEPLOY_ENV },
  {
    isNative: Capacitor.isNativePlatform(),
    hostname: typeof window !== 'undefined' ? window.location.hostname : '',
  },
);

// =====================================================================
// Phase 5B route loading strategy.
//
// EAGER (entry chunk) — the first-paint path for every role: Welcome,
// AuthEntry, Login, Register, Home, RootRedirect, layouts, and guards.
// No role's first screen ever waits on a second chunk request.
//
// LAZY — everything else, grouped by vite.config.ts manualChunks into
// three role chunks (pages-customer-flows / pages-merchant /
// pages-admin) so 40+ pages don't become 40+ requests. All lazy pages
// load through lazyWithReload, which handles the stale-deploy chunk-
// 404 with a one-shot reload; a second failure surfaces the Phase 2
// crash screen. RootRedirect prefetches the signed-in role's group in
// idle time, so the dashboard chunk is usually warm before first tap.
// =====================================================================

import Home from '@/pages/Home';
import Welcome from '@/pages/auth/Welcome';
import AuthEntry from '@/pages/auth/AuthEntry';
import Login from '@/pages/auth/Login';
import Register from '@/pages/auth/Register';

// ---- Lazy: customer flows + secondary auth ----
const Eligibility = lazyWithReload(() => import('@/pages/Eligibility'));
const Stores = lazyWithReload(() => import('@/pages/Stores'));
const StoreDetails = lazyWithReload(() => import('@/pages/StoreDetails'));
const Contracts = lazyWithReload(() => import('@/pages/Contracts'));
const Notifications = lazyWithReload(() => import('@/pages/Notifications'));
const Profile = lazyWithReload(() => import('@/pages/Profile'));
const ProfileInfo = lazyWithReload(() => import('@/pages/ProfileInfo'));
const Scan = lazyWithReload(() => import('@/pages/Scan'));
const Review = lazyWithReload(() => import('@/pages/Review'));
const Approval = lazyWithReload(() => import('@/pages/Approval'));
const Tracking = lazyWithReload(() => import('@/pages/Tracking'));
const InvoiceTracking = lazyWithReload(() => import('@/pages/InvoiceTracking'));
const ContractTracking = lazyWithReload(() => import('@/pages/ContractTracking'));
const DisputeDetails = lazyWithReload(() => import('@/pages/DisputeDetails'));
const MyDisputes = lazyWithReload(() => import('@/pages/MyDisputes'));
const NoteTracking = lazyWithReload(() => import('@/pages/NoteTracking'));
const Diagnostics = lazyWithReload(() => import('@/pages/Diagnostics'));
// 20260502132400 — the Nafath simulator's page (staging only; the page
// itself renders only when the server's switch says 'simulator').
const NafathSimulator = lazyWithReload(() => import('@/pages/sim/NafathSimulator'));
const Nafath = lazyWithReload(() => import('@/pages/auth/Nafath'));
const RegisterSuccess = lazyWithReload(() => import('@/pages/auth/RegisterSuccess'));
const ForgotPassword = lazyWithReload(() => import('@/pages/auth/ForgotPassword'));
const VerifyEmail = lazyWithReload(() => import('@/pages/auth/VerifyEmail'));
const ResetPassword = lazyWithReload(() => import('@/pages/auth/ResetPassword'));
const ConfirmLink = lazyWithReload(() => import('@/pages/auth/ConfirmLink'));

// ---- Lazy: merchant area ----
const MerchantWelcome = lazyWithReload(() => import('@/pages/merchant/MerchantWelcome'));
const MerchantLogin = lazyWithReload(() => import('@/pages/merchant/MerchantLogin'));
const MerchantRegister = lazyWithReload(() => import('@/pages/merchant/MerchantRegister'));
const MerchantPending = lazyWithReload(() => import('@/pages/merchant/MerchantPending'));
const MerchantHome = lazyWithReload(() => import('@/pages/merchant/MerchantHome'));
const MerchantRentals = lazyWithReload(() => import('@/pages/merchant/MerchantRentals'));
const MerchantRentalDetails = lazyWithReload(() => import('@/pages/merchant/MerchantRentalDetails'));
const MerchantRentalContract = lazyWithReload(() => import('@/pages/merchant/MerchantRentalContract'));
const MerchantRentalNote = lazyWithReload(() => import('@/pages/merchant/MerchantRentalNote'));
const MerchantRentalClose = lazyWithReload(() => import('@/pages/merchant/MerchantRentalClose'));
const MerchantApprovals = lazyWithReload(() => import('@/pages/merchant/MerchantApprovals'));
const MerchantOfferDetails = lazyWithReload(() => import('@/pages/merchant/MerchantOfferDetails'));
const MerchantDamages = lazyWithReload(() => import('@/pages/merchant/MerchantDamages'));
const MerchantNotifications = lazyWithReload(() => import('@/pages/merchant/MerchantNotifications'));
const MerchantDamageNew = lazyWithReload(() => import('@/pages/merchant/MerchantDamageNew'));
const MerchantDamageDetails = lazyWithReload(() => import('@/pages/merchant/MerchantDamageDetails'));
const MerchantHistoryPage = lazyWithReload(() => import('@/pages/merchant/MerchantHistoryPage'));
const MerchantProfile = lazyWithReload(() => import('@/pages/merchant/MerchantProfile'));
const MerchantRentalSession = lazyWithReload(() => import('@/pages/merchant/MerchantRentalSession'));

// ---- Lazy: admin area ----
const AdminHome = lazyWithReload(() => import('@/pages/admin/AdminHome'));
const AdminMerchants = lazyWithReload(() => import('@/pages/admin/AdminMerchants'));
const AdminMerchantDetails = lazyWithReload(() => import('@/pages/admin/AdminMerchantDetails'));
const AdminUsers = lazyWithReload(() => import('@/pages/admin/AdminUsers'));
const AdminUserDetails = lazyWithReload(() => import('@/pages/admin/AdminUserDetails'));
const AdminCases = lazyWithReload(() => import('@/pages/admin/AdminCases'));
const AdminCaseDetails = lazyWithReload(() => import('@/pages/admin/AdminCaseDetails'));
const AdminHoldRequests = lazyWithReload(() => import('@/pages/admin/AdminHoldRequests'));
const AdminHoldRequestDetails = lazyWithReload(() => import('@/pages/admin/AdminHoldRequestDetails'));
const AdminIdentityVerifications = lazyWithReload(
  () => import('@/pages/admin/AdminIdentityVerifications'),
);
const AdminPendingContracts = lazyWithReload(
  () => import('@/pages/admin/AdminPendingContracts'),
);
const AdminPendingContractDetails = lazyWithReload(
  () => import('@/pages/admin/AdminPendingContractDetails'),
);
const AdminModulePlaceholder = lazyWithReload(() => import('@/pages/admin/AdminModulePlaceholder'));

function RequireCustomer({ children }: { children: ReactElement }) {
  return (
    <RequireRole role={['customer', 'admin']} fallback="/welcome">
      {children}
    </RequireRole>
  );
}

/**
 * Single role-routing decision point for the whole app.
 *
 * Driven entirely by provider state (`useSupabaseAuth().status` +
 * `.role`). Login / sign-up pages do NOT duplicate this logic — once
 * their post-auth effect sees `status === 'authenticated'`, they
 * navigate to '/' and hand off to this component, which is the only
 * place that maps role → home.
 *
 * Loading window: `status` flips to 'authenticated' as soon as the
 * session is known, but `profileLoading` is still true while the
 * profile row is being fetched. We render a brief spinner in that
 * window instead of falling through to "no profile → /welcome".
 *
 * Failure branches:
 *   - configured, authenticated, profile fetch errored (incl. timeout)
 *     → render a recoverable error view with Retry / Sign out.
 *   - configured, authenticated, profile load finished, profile null
 *     → genuine "this user has no profile row" — go to /welcome.
 */
function RootRedirect() {
  const {
    configured,
    status,
    role,
    profile,
    profileError,
    profileLoading,
    refresh,
    signOut,
  } = useSupabaseAuth();
  const { session: demoSession } = useStore();

  // Phase 5B: warm the signed-in role's page-group chunk in idle time
  // so the first tap after the redirect doesn't wait on a request.
  // Fire-and-forget — a failed prefetch is ignored; on-demand loading
  // through lazyWithReload remains the real path.
  useEffect(() => {
    if (!configured || !role) return;
    const prefetch =
      role === 'admin'
        ? () => import('@/pages/admin/AdminHome')
        : role === 'merchant'
          ? () => import('@/pages/merchant/MerchantHome')
          : () => import('@/pages/Contracts');
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void) => void;
    };
    const idle = w.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 250));
    idle(() => void prefetch().catch(() => {}));
  }, [configured, role]);

  // Invite / password-recovery email links redirect to the Site URL —
  // this route. Before any role-based landing, honor the captured link
  // hint (authLink.ts) and open the set-password form. Expired/used
  // links carry an error hint instead and land on the same page's
  // invalid-link state. Checked ahead of the loading gate so the form
  // shows even while the recovery session is still hydrating.
  if (configured && peekAuthLinkHint()) {
    return <Navigate to="/auth/reset-password" replace />;
  }

  if (!configured) {
    if (BUSINESS_PORTAL) return <Navigate to="/merchant/welcome" replace />;
    return <Navigate to={demoSession ? '/home' : '/welcome'} replace />;
  }
  if (status === 'loading') return <RouteSpinner />;
  if (status !== 'authenticated') {
    return <Navigate to={BUSINESS_PORTAL ? '/merchant/welcome' : '/welcome'} replace />;
  }
  // Only while no profile is loaded: a background refresh of the
  // profile on screen keeps the page (see RequireRole).
  if (profileLoading && !profile) return <RouteSpinner />;
  if (profileError) {
    return <ProfileLoadError onRetry={refresh} onSignOut={signOut} />;
  }
  if (!profile) {
    // Authenticated but profile row missing entirely — push back to
    // the entry screen rather than loop.
    return <Navigate to={BUSINESS_PORTAL ? '/merchant/welcome' : '/welcome'} replace />;
  }
  // Business portal: any authenticated NON-merchant account gets the
  // portal-only screen — never a customer/admin surface (those routes
  // are not even registered in this mode).
  if (BUSINESS_PORTAL && role !== 'merchant') {
    return <BusinessPortalOnly onSignOut={signOut} />;
  }
  if (role === 'merchant') {
    // Merchant separation M2: pending/rejected merchant accounts land
    // on their application-status page, never the dashboard. The
    // account_status flip to 'active' happens only at admin approval.
    return profile.account_status === 'active' ? (
      <Navigate to="/merchant/home" replace />
    ) : (
      <Navigate to="/merchant/pending" replace />
    );
  }
  if (role === 'admin') return <Navigate to="/admin/home" replace />;
  return <Navigate to="/home" replace />;
}

/**
 * Business portal, signed in with a non-merchant account: a clean
 * dead-end explaining this portal is for rental businesses, with the
 * way back (lend.sa) and a sign-out. Rendered by RootRedirect in
 * business mode only — customer/admin routes are unregistered there,
 * so this screen is the ONLY thing such a session can reach.
 */
function BusinessPortalOnly({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const t = useT();
  return (
    <div className="min-h-screen grid place-items-center px-6 py-10 bg-canvas">
      <div className="max-w-sm w-full rounded-xl3 bg-white ring-1 ring-canvas-200 p-6 shadow-soft text-center space-y-3">
        <h1 className="editorial-title text-[20px] text-ink-900">
          {t('business.portalOnly.title')}
        </h1>
        <p className="text-[13px] text-ink-500 leading-relaxed">
          {t('business.portalOnly.body')}
        </p>
        <div className="flex flex-col gap-2 pt-2">
          <a
            href="https://www.lend.sa"
            className="w-full rounded-xl2 bg-lavender-600 text-white text-[13.5px] font-semibold py-2.5 hover:bg-lavender-700"
          >
            {t('business.portalOnly.siteCta')}
          </a>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="w-full text-[12.5px] text-ink-500 underline underline-offset-4 decoration-canvas-300"
          >
            {t('business.portalOnly.signOutCta')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Unmissable-but-unobtrusive staging marker (see DEPLOY_ENV above). */
function StagingBadge() {
  const t = useT();
  return (
    <div
      aria-hidden
      data-testid="staging-badge"
      className="pointer-events-none fixed bottom-2 start-2 z-[70] rounded-full bg-amber-500/90 px-2.5 py-1 text-[10px] font-bold tracking-wide text-white shadow-soft"
    >
      {t('app.stagingBadge')}
    </div>
  );
}

function RouteSpinner() {
  return (
    <div className="min-h-[60vh] grid place-items-center">
      <div className="h-8 w-8 rounded-full border-2 border-canvas-200 border-t-lavender-600 animate-spin" />
    </div>
  );
}

function ProfileLoadError({
  onRetry,
  onSignOut,
}: {
  onRetry: () => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const t = useT();
  return (
    <div className="min-h-screen grid place-items-center px-6 py-10 bg-canvas">
      <div className="max-w-sm w-full rounded-xl3 bg-white ring-1 ring-canvas-200 p-6 shadow-soft text-center space-y-3">
        <h1 className="editorial-title text-[20px] text-ink-900">
          {t('errors.profileLoad.title')}
        </h1>
        <p className="text-[13px] text-ink-500 leading-relaxed">
          {t('errors.profileLoad.body')}
        </p>
        <div className="flex flex-col gap-2 pt-2">
          <button
            type="button"
            onClick={() => void onRetry()}
            className="w-full rounded-xl2 bg-lavender-600 text-white text-[13.5px] font-semibold py-2.5 hover:bg-lavender-700"
          >
            {t('errors.profileLoad.retryCta')}
          </button>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="w-full text-[12.5px] text-ink-500 underline underline-offset-4 decoration-canvas-300"
          >
            {t('errors.profileLoad.signOutCta')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function AppRoutes() {
  const navigate = useNavigate();
  const { configured, status } = useSupabaseAuth();
  // APNs registration — native iOS only (web no-op), once the user is
  // authenticated. Token ownership is server-authoritative.
  useEffect(() => {
    if (!configured || status !== 'authenticated') return;
    void startPushRegistration((to) => navigate(to));
    // Retry on app focus: a no-op when already registered, a recovery
    // path after a transient APNs/startup failure.
    const onFocus = () => void startPushRegistration((to) => navigate(to));
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [configured, status, navigate]);
  return (
    // One Suspense boundary for every lazy route: a loading chunk shows
    // the same RouteSpinner used for auth/profile waits — never a blank
    // screen. Sits INSIDE AppErrorBoundary (App.tsx), so a chunk that
    // fails even after lazyWithReload's one-shot reload renders the
    // crash screen with a support code.
    <Suspense fallback={<RouteSpinner />}>
      {DEPLOY_ENV === 'staging' && <StagingBadge />}
      <Routes>
        <Route path="/" element={<RootRedirect />} />

      <Route element={<AuthLayout />}>
        {/* Customer entry/auth screens — FULL mode only. The business
            portal registers redirects instead, so shared pages that
            link to the customer sign-in (forgot/reset password) land
            on the merchant equivalents without any page branching. */}
        {!BUSINESS_PORTAL && (
          <>
            <Route path="/welcome" element={<Welcome />} />
            <Route path="/auth" element={<AuthEntry />} />
            <Route path="/auth/login" element={<Login />} />
            <Route path="/auth/register" element={<Register />} />
            <Route path="/auth/nafath" element={<Nafath />} />
            <Route path="/auth/success" element={<RegisterSuccess />} />
          </>
        )}
        {BUSINESS_PORTAL && (
          <>
            <Route path="/welcome" element={<Navigate to="/merchant/welcome" replace />} />
            <Route path="/auth/login" element={<Navigate to="/merchant/login" replace />} />
          </>
        )}
        {/* Shared auth utility routes — registered in BOTH modes:
            password recovery and email verification serve merchant
            accounts too (merchant login links forgot-password; the
            reset email may land on either host). */}
        <Route path="/auth/forgot-password" element={<ForgotPassword />} />
        <Route path="/auth/confirm" element={<ConfirmLink />} />
        {/* Bug 2: email-OTP verification. Public — reachable both with
            no session (straight after signup) and with an unverified
            session (guard redirect). */}
        <Route path="/auth/verify-email" element={<VerifyEmail />} />
        <Route path="/auth/reset-password" element={<ResetPassword />} />
        <Route path="/merchant/welcome" element={<MerchantWelcome />} />
        <Route path="/merchant/login" element={<MerchantLogin />} />
        <Route path="/merchant/register" element={<MerchantRegister />} />

        {/* Merchant area — guarded by role */}
        {/* Application-status page: in live mode the applicant is still
            a CUSTOMER until the admin provisions the approved
            application, so the guard must admit customers too — the
            page itself routes provisioned merchants to the dashboard
            and users with no application back to /merchant/welcome. */}
        <Route
          path="/merchant/pending"
          element={
            <RequireRole role={['customer', 'merchant']} fallback="/merchant/welcome">
              <MerchantPending />
            </RequireRole>
          }
        />
        {/* Merchant app area — ONE guarded layout renders the fixed
            MerchantTabBar as the shell's last row on EVERY page below
            (auth/onboarding/pending stay outside and show no nav). */}
        <Route
          element={
            <RequireRole role="merchant" fallback="/merchant/welcome">
              <MerchantAppLayout />
            </RequireRole>
          }
        >
          <Route path="/merchant/home" element={<MerchantHome />} />
          <Route path="/merchant/rentals" element={<MerchantRentals />} />
          <Route path="/merchant/rentals/:id" element={<MerchantRentalDetails />} />
          <Route path="/merchant/rentals/:id/contract" element={<MerchantRentalContract />} />
          <Route path="/merchant/rentals/:id/note" element={<MerchantRentalNote />} />
          <Route path="/merchant/rentals/:id/close" element={<MerchantRentalClose />} />
          <Route path="/merchant/rentals/:id/damage/new" element={<MerchantDamageNew />} />
          <Route path="/merchant/approvals" element={<MerchantApprovals />} />
          <Route path="/merchant/approvals/:id" element={<MerchantOfferDetails />} />
          <Route path="/merchant/damages" element={<MerchantDamages />} />
          <Route path="/merchant/notifications" element={<MerchantNotifications />} />
          <Route path="/merchant/damages/:id" element={<MerchantDamageDetails />} />
          <Route path="/merchant/history" element={<MerchantHistoryPage />} />
          {/* Design D1 — "حسابي" tab: store profile, business info,
              support, sign-out, release line + diagnostics gesture. */}
          <Route path="/merchant/profile" element={<MerchantProfile />} />
          {/* Legacy issuance form RETIRED (data-consistency audit): its
              payload wrote the quantity field into rental_days and forced
              startsAt to "now". No in-app navigation ever pointed here —
              the redirect only covers direct URLs / stale history, and
              the approved wizard below is the single issuance path. */}
          <Route
            path="/merchant/invoice/new"
            element={<Navigate to="/merchant/session/new" replace />}
          />
          <Route path="/merchant/session/new" element={<MerchantRentalSession />} />
        </Route>

        {/* Admin area — guarded by role; FULL mode only (the business
            portal registers no admin routes at all). */}
        {!BUSINESS_PORTAL && (
          <>
        <Route
          path="/admin/home"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminHome />
            </RequireRole>
          }
        />
        <Route
          path="/admin/merchants"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminMerchants />
            </RequireRole>
          }
        />
        <Route
          path="/admin/merchants/:id"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminMerchantDetails />
            </RequireRole>
          }
        />
        <Route
          path="/admin/users"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminUsers />
            </RequireRole>
          }
        />
        <Route
          path="/admin/users/:id"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminUserDetails />
            </RequireRole>
          }
        />
        <Route
          path="/admin/limits"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminModulePlaceholder />
            </RequireRole>
          }
        />
        <Route
          path="/admin/cases"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminCases />
            </RequireRole>
          }
        />
        <Route
          path="/admin/cases/:id"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminCaseDetails />
            </RequireRole>
          }
        />
        {/* 20260502132200 — the parties' requests to update a dispute
            that ended without agreement (the release of a held amount). */}
        <Route
          path="/admin/hold-requests"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminHoldRequests />
            </RequireRole>
          }
        />
        <Route
          path="/admin/hold-requests/:id"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminHoldRequestDetails />
            </RequireRole>
          }
        />
        {/* 20260502132400 — identity verifications through Nafath: the
            monthly counter, the log, and the evidence of consent. */}
        <Route
          path="/admin/identity-verifications"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminIdentityVerifications />
            </RequireRole>
          }
        />
        {/* Legacy deep links (:kind carried no data) — the component
            redirects them to the canonical /admin/cases/:id. */}
        <Route
          path="/admin/cases/:kind/:id"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminCaseDetails />
            </RequireRole>
          }
        />
        {/* Pending-contract workflows (20260502131450): never-activated
            contracts and the administrator's decisions on them. */}
        <Route
          path="/admin/pending-contracts"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminPendingContracts />
            </RequireRole>
          }
        />
        <Route
          path="/admin/pending-contracts/:id"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminPendingContractDetails />
            </RequireRole>
          }
        />
        <Route
          path="/admin/overdue"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminModulePlaceholder />
            </RequireRole>
          }
        />
        <Route
          path="/admin/reports"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminModulePlaceholder />
            </RequireRole>
          }
        />
        <Route
          path="/admin/audit"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminModulePlaceholder />
            </RequireRole>
          }
        />
        <Route
          path="/admin/support"
          element={
            <RequireRole role="admin" fallback="/welcome">
              <AdminModulePlaceholder />
            </RequireRole>
          }
        />
          </>
        )}
      </Route>

      {/* Customer area — FULL mode only. In business mode none of
          these routes exist: deep links fall to the catch-all and the
          customer shell (BottomNav included) can never mount. */}
      {!BUSINESS_PORTAL && (
      <Route
        element={
          <RequireCustomer>
            <AppLayout />
          </RequireCustomer>
        }
      >
        <Route path="/home" element={<Home />} />
        <Route path="/eligibility" element={<Eligibility />} />
        <Route path="/stores" element={<Stores />} />
        <Route path="/stores/:id" element={<StoreDetails />} />
        <Route path="/contracts" element={<Contracts />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/profile/info" element={<ProfileInfo />} />
        <Route path="/scan" element={<Scan />} />
        <Route path="/review/:token" element={<Review />} />
        <Route path="/approval/:token" element={<Approval />} />
        <Route path="/tracking/:token" element={<Tracking />} />
        <Route path="/track/invoice/:id" element={<InvoiceTracking />} />
        <Route path="/track/contract/:id" element={<ContractTracking />} />
        <Route path="/track/note/:id" element={<NoteTracking />} />
        <Route path="/disputes" element={<MyDisputes />} />
        <Route path="/disputes/:id" element={<DisputeDetails />} />
      </Route>
      )}

      {/* Phase 6C hidden diagnostics — reachable by direct URL or the
          seven-tap version-row gesture. Deliberately outside every
          layout and role guard: anonymous visitors get the release +
          connectivity subset, signed-in users additionally see their
          role. The page itself enforces that split. */}
      <Route path="/diagnostics" element={<Diagnostics />} />

      {/* 20260502132400 — the identity-verification SIMULATOR's page.
          Always registered; it renders only when the server's switch is
          'simulator' (staging) and says «غير متاح» otherwise. Outside
          every layout on purpose: it must look nothing like the app's
          verification step, and nothing like Nafath. */}
      <Route path="/sim/nafath" element={<NafathSimulator />} />

      {/* Catch-all. In business mode every unregistered path (all
          customer/admin URLs included) funnels through '/' →
          RootRedirect → the merchant entry or the portal-only screen. */}
      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
