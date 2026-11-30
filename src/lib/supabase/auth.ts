import type { Session, User } from '@supabase/supabase-js';
import { requireSupabase } from './client';
import { clearAppStorage, resetSessionAnchors } from '@/lib/session/storage';
import { cacheClearAll } from '@/lib/cache/memoryCache';
import { clearEventBuffer, logEvent } from '@/lib/observability/log';

export type SignUpInput = {
  email: string;
  password: string;
  fullName: string;
  /** Canonical Saudi mobile (5XXXXXXXX). Required for renter lookups
   *  from the merchant session flow; the DB CHECK constraint enforces
   *  the canonical shape. */
  mobile: string;
  // National ID is deliberately ABSENT: it is contract data, entered by
  // the merchant per rental offer (20260502125100) — never part of the
  // account identity collected at signup.
};

export type SignInInput = {
  email: string;
  password: string;
};

// =====================================================================
// Merchant signup — merchant separation M2. One auth.signUp call whose
// metadata carries the application payload as a CONTROLLED INPUT only:
// the DB's BEFORE INSERT trigger stashes it into a transaction-local
// setting and strips auth metadata down to {account_type, full_name}
// before the row is persisted, then the AFTER INSERT trigger creates
// profile (merchant/pending) + application + draft branches atomically
// with the auth user. Nothing sensitive remains in auth metadata.
// =====================================================================

export type MerchantSignUpBranch = {
  name: string;
  city: string;
  address: string;
  /** Canonical 5XXXXXXXX or omitted. */
  phone?: string | null;
  /** Required HTTPS Google Maps location link. */
  mapUrl: string;
};

export type MerchantSignUpInput = {
  email: string;
  password: string;
  application: {
    companyName: string;
    /** Establishment Unified Number — 700 + 7 digits. */
    unifiedNumber: string;
    authorizedName: string;
    /** Saudi national id, [12] + 9 digits. */
    authorizedNationalId: string;
    /** rental_category enum values — ≥1, applicant-selected. */
    categories: string[];
    /** Canonical 5XXXXXXXX. */
    contactMobile: string;
    /** Defaults to the login email server-side when empty. */
    contactEmail?: string;
    branches: MerchantSignUpBranch[];
    /** Opaque single-use receipt for the quarantined CR-copy upload. */
    docReceipt: string;
  };
};

export async function signUpMerchant({
  email,
  password,
  application,
}: MerchantSignUpInput): Promise<{ user: User | null; session: Session | null }> {
  const sb = requireSupabase();
  resetSessionAnchors();
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: {
      // Confirmation links must return the merchant to the MERCHANT
      // flow (login → pending), never the customer flow — and from a
      // NATIVE build they must point at the deployed web origin
      // (VITE_APP_ORIGIN), never capacitor://localhost.
      emailRedirectTo: `${appWebOrigin()}/merchant/login`,
      data: {
        account_type: 'merchant',
        full_name: application.authorizedName,
        merchant_application: {
          company_name: application.companyName,
          unified_number: application.unifiedNumber,
          authorized_name: application.authorizedName,
          authorized_national_id: application.authorizedNationalId,
          categories: application.categories,
          contact_mobile: application.contactMobile,
          contact_email: application.contactEmail ?? '',
          branches: application.branches.map((b) => ({
            name: b.name,
            city: b.city,
            address: b.address,
            phone: b.phone ?? '',
            map_url: b.mapUrl,
          })),
          doc_receipt: application.docReceipt,
        },
      },
    },
  });
  if (error) throw error;
  return { user: data.user, session: data.session };
}

/** Re-send the signup confirmation email (email-confirmation flows). */
export async function resendSignupConfirmation(email: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.auth.resend({ type: 'signup', email });
  if (error) throw error;
}

/**
 * Bug 2 — verify the numeric email OTP that Supabase Auth sends for
 * signup confirmation (the project's confirmation email template must
 * render `{{ .Token }}`). Uses the officially supported
 * `auth.verifyOtp` email flow — nothing is faked or stored app-side;
 * on success GoTrue marks the email confirmed and returns a session,
 * which flows through onAuthStateChange like any other sign-in.
 * The email/OTP values are never logged (observability logs op names
 * only).
 */
export async function verifyEmailOtp({
  email,
  token,
}: {
  email: string;
  token: string;
}): Promise<{ user: User | null; session: Session | null }> {
  const sb = requireSupabase();
  resetSessionAnchors();
  const { data, error } = await sb.auth.verifyOtp({
    email,
    token,
    type: 'email',
  });
  if (error) throw error;
  return { user: data.user, session: data.session };
}

export async function signUpWithPassword({
  email,
  password,
  fullName,
  mobile,
}: SignUpInput): Promise<{ user: User | null; session: Session | null }> {
  const sb = requireSupabase();
  resetSessionAnchors();
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: fullName, mobile },
    },
  });
  if (error) throw error;
  return { user: data.user, session: data.session };
}

export async function signInWithPassword({
  email,
  password,
}: SignInInput): Promise<{ user: User; session: Session }> {
  const sb = requireSupabase();
  // A new session anchors its timeouts at its own start (see storage.ts).
  resetSessionAnchors();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  if (!data.session || !data.user) {
    throw new Error('Sign-in succeeded but no session was returned.');
  }
  return { user: data.user, session: data.session };
}

/**
 * Phase 1 logout hardening. Two guarantees callers can rely on:
 *
 *   1. The LOCAL session always dies. When the global sign-out (which
 *      revokes the refresh token server-side) fails — offline, Supabase
 *      hiccup — we fall back to a local-scope sign-out instead of
 *      leaving the app authenticated. This function no longer throws
 *      on network failure.
 *   2. Storage is swept. Every app-owned localStorage key (`applux.*`,
 *      `lend.*`, locale preserved) is removed, so no token, demo
 *      profile, or session anchor survives a logout.
 */
export async function signOut(): Promise<void> {
  const sb = requireSupabase();
  try {
    const { error } = await sb.auth.signOut();
    if (error) throw error;
  } catch (err) {
    logEvent('auth_failure', 'warn', { op: 'sign_out_global_fallback' }, err);
    try {
      await sb.auth.signOut({ scope: 'local' });
    } catch {
      // Storage-level failure — the sweep below still clears the
      // persisted session, which is what actually logs the app out.
    }
  } finally {
    clearAppStorage();
    // Memory cache dies with the session (Phase 3A). Runs here as well
    // as on the SIGNED_OUT event so a failed network sign-out (which
    // may not emit the event) still wipes cached rows. This covers the
    // session-timeout sign-out too — useSessionTimeout routes through
    // this function.
    cacheClearAll();
    // Observability ring buffer is session-scoped (Phase 6A).
    clearEventBuffer();
  }
}

/**
 * The canonical WEB origin for links that leave the app (auth emails).
 *
 * Web deploys: `window.location.origin` — each host (app.lend.sa,
 * business.lend.sa, staging) links back to itself.
 *
 * Native (Capacitor) builds: the webview origin is
 * `capacitor://localhost` / `https://localhost` — useless in an email
 * link (and not allow-listable in Supabase's Redirect URLs). Set
 * VITE_APP_ORIGIN to the canonical production web origin
 * (https://app.lend.sa) so email links from the iOS/Android app open
 * the real website. When unset, falls back to the current origin
 * (correct for every web deploy).
 *
 * Every origin used here must be listed under Supabase →
 * Authentication → URL Configuration → Redirect URLs, otherwise
 * Supabase silently falls back to the project's Site URL.
 */
export function appWebOrigin(): string {
  const envOrigin = (import.meta.env.VITE_APP_ORIGIN as string | undefined)?.trim();
  return envOrigin ? envOrigin.replace(/\/+$/, '') : window.location.origin;
}

/** The URL the password-reset email links back to. */
export function passwordResetRedirectUrl(): string {
  return `${appWebOrigin()}/auth/reset-password`;
}

/**
 * Kick off the forgot-password flow. Sends a one-time recovery email
 * to the address provided; the email link points at `redirectTo` and
 * carries the recovery token in the URL hash. Supabase's
 * `detectSessionInUrl: true` (set on the client in client.ts) parses
 * the hash on arrival and emits a PASSWORD_RECOVERY event on
 * onAuthStateChange — that's the cue for the reset-password page to
 * accept the new password.
 *
 * Always resolves successfully (no email-existence leak — Supabase
 * silently no-ops when the email doesn't match a user).
 */
export async function sendPasswordResetEmail({
  email,
  redirectTo,
}: {
  email: string;
  redirectTo: string;
}): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw error;
}

/**
 * Exchange an email-link token hash for a session — called ONLY from
 * the /auth/confirm page on an explicit user click. This is the
 * prefetch-resistant path: the email carries `token_hash` to our own
 * page instead of Supabase's /verify endpoint, so mailbox scanners
 * (Outlook Safe Links etc.) that GET the URL consume nothing; the
 * token is spent exclusively by this POST. The hash is never logged.
 */
export async function confirmEmailLinkToken({
  tokenHash,
  type,
}: {
  tokenHash: string;
  type: 'invite' | 'recovery';
}): Promise<void> {
  const sb = requireSupabase();
  resetSessionAnchors();
  const { error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error) throw error;
}

/**
 * Updates the signed-in user's password. Used by the reset-password
 * page after the recovery link has established a session.
 */
export async function updatePassword(newPassword: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function getCurrentSession(): Promise<Session | null> {
  const sb = requireSupabase();
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data.session;
}
