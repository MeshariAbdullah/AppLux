-- =====================================================================
-- Customer suspension enforcement (20260502130800)
-- =====================================================================
-- Product Owner decision (Package 2 readiness review):
--   "A suspended customer must NOT initiate or enter new rental
--    obligations, but must retain the ability to view and resolve
--    existing contractual obligations."
--
-- Before this migration profiles.account_status = 'suspended' had NO
-- effect on a customer: no RPC, trigger or policy consulted it, so a
-- suspended customer could still accept offers and activate rentals,
-- and merchants could still verify the customer and issue new offers
-- (verified read-only on staging before this fix).
--
-- Enforcement model — server-side, at the DATA level, from the CURRENT
-- profiles.account_status (never frontend state, never JWT claims):
--
--   assert_customer_active(p_user_id, p_action)      SECURITY DEFINER
--     Reads profiles.account_status FOR SHARE and raises SQLSTATE
--     P0101 when it is 'suspended'. The share lock orders every check
--     after an in-flight admin suspension (the admin's profiles UPDATE
--     holds the row lock): a lookup / issuance / acceptance /
--     activation racing the suspension waits for it to commit and then
--     evaluates the committed status. FAIL-CLOSED: when the profile
--     row cannot be read at all the helper raises P0102 instead of
--     passing silently (every gated column is NOT NULL with a foreign
--     key to profiles, so a missing row can only mean the status is
--     not verifiable). EXECUTE is revoked from PUBLIC / anon /
--     authenticated: client roles cannot call it directly.
--
--   BEFORE ROW triggers (named a0_ so they fire FIRST) on every table
--   where a new obligation or exposure is created. They fire on EVERY
--   insert and update and decide from the OLD/NEW row values, so the
--   rule holds for RPCs, direct PostgREST writes under RLS (including
--   projects whose API roles hold broad table privileges) and any
--   future workflow alike — it does not depend on which columns a
--   statement happens to list:
--     rental_invoices        offer entering issued/viewed (merchant
--                            issuance, incl. the wizard's direct
--                            insert), offer entering accepted, and an
--                            open offer re-pointed at another customer
--     rental_contracts       any new contract row (acceptance);
--                            pending → active (activation); a closed
--                            contract re-opened; an open contract
--                            re-pointed at another customer; receipt
--                            confirmation / handover evidence that
--                            advances a PENDING rental
--     promissory_notes       a new note, a note newly signed, or an
--                            unsettled note re-pointed at another
--                            customer (a note is a financial
--                            obligation of the renter)
--     renter_otp_challenges  merchant renter verification, the first
--                            step of a merchant-initiated rental
--
--   RPC-level early rejection on the two merchant entry points
--   (lookup_renter_by_mobile, merchant_start_renter_otp): a merchant
--   starting a session is told at once and no challenge row,
--   notification or SMS job is created. A verification that was opened
--   BEFORE the suspension can still be completed; the offer insert is
--   then refused by the trigger. Every other new-exposure RPC
--   (accept_rental_invoice, confirm_contract_receipt_photos,
--   record_contract_handover, activate_rental_without_payment_and_note,
--   record_rental_payment, record_nafath_signing,
--   verify_and_activate_rental) is covered atomically by the triggers:
--   the rejected write rolls the whole RPC back, nothing partial
--   persists.
--
-- A suspension the customer cannot lift
--   account_status = 'suspended' has two sources: an administrator and
--   the self-serve deletion grace window (request_account_deletion).
--   cancel_account_deletion() used to set the account back to 'active'
--   whenever a deletion marker existed — and the marker could be set by
--   request_account_deletion() on an ALREADY suspended account (or
--   written directly), so a customer could undo an administrator's
--   suspension. Now:
--     * profile_suspension_holds records "suspended by an administrator
--       / operator". It is maintained ONLY by a trigger on
--       profiles.account_status writes that do not come from the two
--       deletion functions (they flag their own writes), is invisible
--       to API roles, and is backfilled for accounts that are
--       suspended without a deletion marker today.
--     * cancel_account_deletion() restores 'active' only when no hold
--       exists; otherwise the account stays suspended. Nothing else
--       about the deletion flow changes: any customer may still
--       request and cancel deletion under the existing P0130–P0133
--       rules.
--   Accounts that are deletion-pending when this migration runs are
--   treated as self-suspended; re-issue the suspension to hold one.
--
-- Deliberately NOT blocked (resolution of pre-existing obligations):
--   authentication and read access (RLS untouched); reject_rental_
--   invoice; request_contract_closure (return declaration / non-
--   handover) and the confirm / object paths; every dispute action
--   (customer_accept_claim, customer_object_to_claim, respond_to_
--   settlement_proposal, respond_to_lend_proposal, evidence uploads);
--   closure transitions (status → ended / cancelled) including the
--   note settlement they perform; anything on an ACTIVE contract. A
--   suspension never traps an active rental.
--
-- Known consequences of the rule (no code path lifts them on purpose):
--   * a PENDING contract whose receipt photos were confirmed before
--     the suspension cannot be activated, nor closed through the
--     non-handover path, until the account is reactivated;
--   * the guards run BEFORE row security, so a caller holding INSERT
--     on a gated table can tell P0101 from an RLS denial for a
--     customer id it already knows (one bit; the same holds for the
--     existing eligibility guard, and merchants learn the status by
--     mobile through the lookup by design).
--
-- Definer hardening: every function created or replaced here runs with
--   search_path = pg_catalog, pg_temp and references every relation,
--   type and function outside pg_catalog by schema. pg_temp is pinned
--   LAST, so temporary objects cannot stand in for real ones, and
--   schema public is not on the path, so objects created there cannot
--   capture an operator or function call.
--
-- Unchanged: RLS policies, table grants, P0100 (guard_profile_
--   privileged_columns — only admins change account_status),
--   assert_merchant_active / P0110 (merchant enforcement), existing
--   contracts, eligibility rows and history. No existing row is
--   modified (the only rows written are the backfilled holds).
--   Sessions are NOT revoked and no Auth ban is applied (PO decision).
--
-- Error contract: SQLSTATE P0101 = customer suspended (the client maps
-- it to errors.customerSuspended); P0102 = customer status could not
-- be verified (fail-closed, not expected in normal operation). Both
-- were unused before this migration.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Reusable status helper
-- ---------------------------------------------------------------------
create or replace function public.assert_customer_active(
  p_user_id uuid,
  p_action  text default null
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_status public.account_status;
begin
  if p_user_id is null then
    -- No customer to verify. Every gated column is NOT NULL, so a
    -- NULL here is rejected by the table constraint right after.
    return;
  end if;

  -- FOR SHARE serializes this check against a concurrent admin UPDATE
  -- of the same profile row: a suspension in flight commits first and
  -- the committed status is what gets evaluated.
  select p.account_status
    into v_status
    from public.profiles p
   where p.id = p_user_id
     for share;

  if not found then
    -- Fail closed: an unreadable status must never pass as "active".
    raise exception
      'Customer account status cannot be verified — action refused (%)',
      coalesce(p_action, 'rental')
      using errcode = 'P0102';
  end if;

  if v_status = 'suspended' then
    raise exception
      'Customer account is suspended — new rental obligations are not permitted (%)',
      coalesce(p_action, 'rental')
      using errcode = 'P0101';
  end if;
end;
$$;

revoke all on function public.assert_customer_active(uuid, text) from public;
revoke all on function public.assert_customer_active(uuid, text) from anon, authenticated;

comment on function public.assert_customer_active(uuid, text) is
  'Suspension gate (20260502130800): raises P0101 when profiles.account_status of the given customer is suspended and P0102 when the status cannot be read (fail closed). Reads the row FOR SHARE so the check is ordered after an in-flight admin suspension. Not directly executable by PUBLIC / anon / authenticated; called from the a0_guard_suspended_customer triggers and the merchant renter entry points.';

-- ---------------------------------------------------------------------
-- 2. Data-level guards (bypass-proof: RPCs, direct writes, future flows)
-- ---------------------------------------------------------------------
create or replace function public.guard_suspended_customer_invoice()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_repointed boolean;
begin
  v_repointed := tg_op = 'UPDATE'
                 and new.customer_user_id is distinct from old.customer_user_id;

  -- Offer ENTERING a customer-reviewable state = merchant issuance
  -- (same predicate as enforce_customer_eligibility), or an open offer
  -- re-pointed at another customer. issued → viewed is not an entry,
  -- so a suspended customer can still open an offer to reject it.
  if new.status in ('issued', 'viewed')
     and (tg_op = 'INSERT' or old.status not in ('issued', 'viewed') or v_repointed) then
    perform public.assert_customer_active(new.customer_user_id, 'offer_issue');
  end if;

  -- Offer entering accepted = a new contractual obligation.
  if new.status = 'accepted'
     and (tg_op = 'INSERT' or old.status is distinct from 'accepted' or v_repointed) then
    perform public.assert_customer_active(new.customer_user_id, 'offer_accept');
  end if;

  return new;
end;
$$;

drop trigger if exists rental_invoices_a0_guard_suspended_customer on public.rental_invoices;
create trigger rental_invoices_a0_guard_suspended_customer
  before insert or update on public.rental_invoices
  for each row execute function public.guard_suspended_customer_invoice();

comment on trigger rental_invoices_a0_guard_suspended_customer on public.rental_invoices is
  'Suspension gate (20260502130800): no offer may be issued to, re-pointed at, or accepted by a suspended customer. Fires first (a0) on every insert/update and decides from OLD/NEW values, so the business error (P0101) wins over supersession/eligibility errors and no column list can be sidestepped. Rejection, expiry, cancellation and supersession transitions are untouched.';

create or replace function public.guard_suspended_customer_contract()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    -- A contract row is born at acceptance: a new obligation.
    perform public.assert_customer_active(new.customer_user_id, 'contract_create');
    return new;
  end if;

  -- An OPEN contract (pending / active) that was closed before, or is
  -- re-pointed at another customer, is a new obligation for that
  -- customer.
  if new.status in ('pending', 'active')
     and (old.status not in ('pending', 'active')
          or new.customer_user_id is distinct from old.customer_user_id) then
    perform public.assert_customer_active(new.customer_user_id, 'contract_open');
  end if;

  -- Activation: pending → active commits exposure (used_amount).
  if new.status = 'active' and old.status = 'pending' then
    perform public.assert_customer_active(new.customer_user_id, 'contract_activate');
  end if;

  -- Receipt confirmation / handover evidence that advances a rental
  -- which stays PENDING. Nothing here fires for an ACTIVE contract or
  -- for a closure transition — an active rental is never trapped.
  if old.status = 'pending' and new.status = 'pending' and (
       (new.receipt_photos_confirmed_at is not null and old.receipt_photos_confirmed_at is null)
    or (new.handover_at is not null and old.handover_at is null)
  ) then
    perform public.assert_customer_active(new.customer_user_id, 'contract_handover');
  end if;

  return new;
end;
$$;

drop trigger if exists rental_contracts_a0_guard_suspended_customer on public.rental_contracts;
create trigger rental_contracts_a0_guard_suspended_customer
  before insert or update on public.rental_contracts
  for each row execute function public.guard_suspended_customer_contract();

comment on trigger rental_contracts_a0_guard_suspended_customer on public.rental_contracts is
  'Suspension gate (20260502130800): a suspended customer gets no new contract, no activation, no re-opened or re-pointed open contract, and no receipt-confirmation/handover on a pending rental. Closure transitions (→ ended / cancelled) and every update of an active contract are untouched.';

create or replace function public.guard_suspended_customer_note()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    -- A promissory note is a financial obligation of the renter.
    perform public.assert_customer_active(new.customer_user_id, 'note_create');
    return new;
  end if;

  -- The renter's signature, or an unsettled note re-pointed at another
  -- customer. Settlement / default bookkeeping (closure) is untouched.
  if (new.status = 'signed' and old.status is distinct from 'signed')
     or (new.status in ('pending', 'signed')
         and new.customer_user_id is distinct from old.customer_user_id) then
    perform public.assert_customer_active(new.customer_user_id, 'note_sign');
  end if;

  return new;
end;
$$;

drop trigger if exists promissory_notes_a0_guard_suspended_customer on public.promissory_notes;
create trigger promissory_notes_a0_guard_suspended_customer
  before insert or update on public.promissory_notes
  for each row execute function public.guard_suspended_customer_note();

comment on trigger promissory_notes_a0_guard_suspended_customer on public.promissory_notes is
  'Suspension gate (20260502130800): no promissory note may be created for, newly signed by, or re-pointed at a suspended customer. Settlement and default transitions performed by contract closure are untouched.';

create or replace function public.guard_suspended_customer_otp()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.assert_customer_active(new.customer_user_id, 'renter_verification');
  return new;
end;
$$;

drop trigger if exists renter_otp_challenges_a0_guard_suspended_customer on public.renter_otp_challenges;
create trigger renter_otp_challenges_a0_guard_suspended_customer
  before insert on public.renter_otp_challenges
  for each row execute function public.guard_suspended_customer_otp();

comment on trigger renter_otp_challenges_a0_guard_suspended_customer on public.renter_otp_challenges is
  'Suspension gate (20260502130800): no renter-verification challenge can be opened for a suspended customer (merchant-initiated rental session).';

-- ---------------------------------------------------------------------
-- 3. Merchant entry points — early rejection, before any side effect
-- ---------------------------------------------------------------------
-- lookup_renter_by_mobile: body unchanged except the gate. Declared
-- VOLATILE now (was STABLE) because the gate takes a row share lock;
-- the client calls it via POST, so nothing changes for callers.
create or replace function public.lookup_renter_by_mobile(p_mobile text)
returns table(id uuid, has_nafath boolean)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_role      public.app_role;
  v_canonical text;
  v_customer  uuid;
begin
  select p.role into v_role from public.profiles p where p.id = auth.uid();
  if v_role is null or v_role not in ('merchant', 'admin') then
    raise exception 'Only merchants can look up renters' using errcode = 'P0030';
  end if;

  v_canonical := public.canonicalize_saudi_mobile(p_mobile);
  if v_canonical is null then
    return;
  end if;

  select p.id into v_customer
    from public.profiles p
   where p.mobile = v_canonical
     and p.role = 'customer'
   limit 1;

  -- Suspension gate (20260502130800): the merchant learns at the very
  -- first step that no rental session can be opened for this customer.
  if v_customer is not null then
    perform public.assert_customer_active(v_customer, 'renter_lookup');
  end if;

  return query
  select p.id, (p.nafath_verified_at is not null)
    from public.profiles p
   where p.id = v_customer;
end;
$$;

comment on function public.lookup_renter_by_mobile(text) is
  'Merchant renter lookup by Saudi mobile (existence + Nafath flag only). Raises P0101 when the matched customer is suspended (20260502130800) so no rental session starts for a suspended account.';

-- merchant_start_renter_otp: body unchanged except the gate, placed
-- right after the customer is resolved and BEFORE the throttle, the
-- challenge insert, the notification and any SMS dispatch.
create or replace function public.merchant_start_renter_otp(
  p_mobile   text,
  p_delivery text default 'inapp'
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_role      public.app_role;
  v_canonical text;
  v_customer  uuid;
  v_code      text;
begin
  select p.role into v_role from public.profiles p where p.id = auth.uid();
  if v_role is null or v_role not in ('merchant', 'admin') then
    raise exception 'Only merchants can start renter verification' using errcode = 'P0030';
  end if;

  if p_delivery not in ('inapp', 'sms') then
    raise exception 'Invalid delivery mode' using errcode = 'P0190';
  end if;

  v_canonical := public.canonicalize_saudi_mobile(p_mobile);
  if v_canonical is null then
    raise exception 'Invalid mobile format' using errcode = 'P0190';
  end if;

  -- profiles_mobile_customer_unique guarantees at most one match.
  select p.id into v_customer
    from public.profiles p
   where p.mobile = v_canonical and p.role = 'customer';
  if v_customer is null then
    raise exception 'No customer account for this mobile' using errcode = 'P0191';
  end if;

  -- Suspension gate (20260502130800): refuse before any side effect.
  perform public.assert_customer_active(v_customer, 'renter_verification');

  -- Light throttle: at most one new challenge per merchant+customer
  -- every 15 seconds (double-tap / spam guard).
  if exists (
    select 1 from public.renter_otp_challenges c
     where c.created_by = auth.uid()
       and c.customer_user_id = v_customer
       and c.created_at > now() - interval '15 seconds'
  ) then
    raise exception 'Verification code was just issued — wait a moment'
      using errcode = 'P0192';
  end if;

  -- Cryptographically random 6-digit code (pgcrypto). 24 random bits
  -- mod 1e6 — the residual modulo bias is negligible for a 5-attempt,
  -- 10-minute one-time code.
  v_code := lpad(
    ((('x' || encode(extensions.gen_random_bytes(3), 'hex'))::bit(24)::int) % 1000000)::text,
    6, '0');

  -- Supersede any previous open (unverified, unused) challenge for
  -- this pair — exactly one code is live at a time.
  update public.renter_otp_challenges c
     set superseded_at = now()
   where c.created_by = auth.uid()
     and c.customer_user_id = v_customer
     and c.verified_at is null
     and c.superseded_at is null;

  -- code_hash is the verification baseline; code_inapp is the
  -- TEMPORARY plaintext copy for in-app delivery (see table comment).
  insert into public.renter_otp_challenges
    (customer_user_id, mobile, code_hash, code_inapp, expires_at, created_by)
  values (
    v_customer,
    v_canonical,
    encode(extensions.digest(convert_to(v_code, 'UTF8'), 'sha256'), 'hex'),
    v_code,
    now() + interval '10 minutes',
    auth.uid()
  );

  -- In-app delivery: nudge the customer to open the app — exactly one
  -- notification (→ one push job) per created challenge, code-free.
  if p_delivery = 'inapp' then
    insert into public.notifications (user_id, type, merchant_display_name)
    values (
      v_customer,
      'renter_otp_ready',
      (select m.display_name from public.merchants m
        where m.owner_user_id = auth.uid() limit 1)
    );
  end if;
end;
$$;

comment on function public.merchant_start_renter_otp(text, text) is
  'Opens a renter-verification challenge for the customer registered under the mobile. Raises P0101 for a suspended customer before any side effect (20260502130800).';

-- ---------------------------------------------------------------------
-- 4. A suspension the customer cannot lift (deletion-flow integrity)
-- ---------------------------------------------------------------------
create table if not exists public.profile_suspension_holds (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  held_at timestamptz not null default now(),
  -- the administrator who issued the suspension; NULL for operator
  -- (SQL / service) writes and for the backfill below
  held_by uuid
);

alter table public.profile_suspension_holds enable row level security;
-- No policies and no grants on purpose: invisible to every API role.
revoke all on table public.profile_suspension_holds from public;
revoke all on table public.profile_suspension_holds from anon, authenticated;

comment on table public.profile_suspension_holds is
  'Suspension holds (20260502130800): one row per account suspended by an administrator or operator. Maintained only by the profiles_zz_track_suspension_hold trigger; read by cancel_account_deletion() so cancelling a self-serve deletion request can never lift an administrator''s suspension. No API-role access.';

create or replace function public.track_profile_suspension_hold()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  -- The self-serve deletion functions flag their own status writes:
  -- those never create or lift a hold.
  if coalesce(current_setting('lend.account_deletion_write', true), '') = 'on' then
    return null;
  end if;

  -- A signed-in non-admin can only re-send an unchanged status (every
  -- real change is refused by P0100): never a hold, never a release.
  if auth.uid() is not null and not public.is_admin() then
    return null;
  end if;

  -- Administrator (API) or operator (SQL / service role) write.
  if new.account_status = 'suspended' then
    insert into public.profile_suspension_holds (user_id, held_by)
    values (new.id, auth.uid())
    on conflict (user_id) do nothing;
  elsif new.account_status = 'active' then
    delete from public.profile_suspension_holds h where h.user_id = new.id;
  end if;

  return null;
end;
$$;

drop trigger if exists profiles_zz_track_suspension_hold on public.profiles;
create trigger profiles_zz_track_suspension_hold
  after update of account_status on public.profiles
  for each row execute function public.track_profile_suspension_hold();

comment on trigger profiles_zz_track_suspension_hold on public.profiles is
  'Suspension holds (20260502130800): fires whenever a statement writes account_status (even with an unchanged value, so an administrator can hold an account that is already suspended by a pending deletion). Records a hold on suspend and removes it on reactivation; writes flagged by the self-serve deletion functions are ignored.';

-- Accounts suspended WITHOUT a deletion marker today were suspended by
-- an administrator: hold them. (Inserts into the new table only.)
insert into public.profile_suspension_holds (user_id)
select p.id
  from public.profiles p
 where p.account_status = 'suspended'
   and p.deletion_requested_at is null
on conflict (user_id) do nothing;

-- request_account_deletion: business rules unchanged (P0070–P0072,
-- P0130–P0133). The only functional change is the flag around the
-- status write, so the hold trigger knows this is the self-serve flow.
create or replace function public.request_account_deletion()
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_role public.app_role;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = 'P0070';
  end if;

  -- Lock the caller's row: blocker checks + stamp are atomic, and
  -- concurrent request/cancel calls serialize instead of interleaving.
  select p.role into v_role
    from public.profiles p
   where p.id = v_uid
     for update;

  if v_role is null then
    raise exception 'Profile not found' using errcode = 'P0071';
  end if;

  if v_role <> 'customer' then
    raise exception 'Self-serve deletion is for customer accounts only'
      using errcode = 'P0072';
  end if;

  -- ------- business-rule guards (server-side source of truth) -------

  -- Active rental (overdue rentals are still status 'active').
  if exists (
    select 1 from public.rental_contracts c
     where c.customer_user_id = v_uid and c.status = 'active'
  ) then
    raise exception 'Account has an active rental contract'
      using errcode = 'P0130';
  end if;

  -- Accepted contract not yet activated (receipt-photo step pending).
  if exists (
    select 1 from public.rental_contracts c
     where c.customer_user_id = v_uid and c.status = 'pending'
  ) then
    raise exception 'Account has a rental contract awaiting activation'
      using errcode = 'P0131';
  end if;

  -- Open / escalated damage or non-return case.
  if exists (
    select 1 from public.damage_cases d
     where d.customer_user_id = v_uid and d.status in ('open', 'escalated')
  ) then
    raise exception 'Account has an open damage case'
      using errcode = 'P0132';
  end if;

  -- Unsettled signed financial obligation.
  if exists (
    select 1 from public.promissory_notes n
     where n.customer_user_id = v_uid and n.status in ('signed', 'defaulted')
  ) then
    raise exception 'Account has an unsettled financial obligation'
      using errcode = 'P0133';
  end if;

  perform set_config('lend.account_deletion_write', 'on', true);
  update public.profiles p
     set deletion_requested_at = coalesce(p.deletion_requested_at, now()),
         account_status        = 'suspended',
         updated_at            = now()
   where p.id = v_uid;
  perform set_config('lend.account_deletion_write', 'off', true);
end;
$$;

-- cancel_account_deletion: clears the request as before, but restores
-- 'active' ONLY when no administrator hold exists. The row lock first,
-- then the hold lookup, so an administrator's suspension committing
-- concurrently is always seen.
create or replace function public.cancel_account_deletion()
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_held boolean;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = 'P0070';
  end if;

  perform 1 from public.profiles p where p.id = v_uid for update;

  v_held := exists (
    select 1 from public.profile_suspension_holds h where h.user_id = v_uid
  );

  perform set_config('lend.account_deletion_write', 'on', true);
  update public.profiles p
     set deletion_requested_at = null,
         account_status        = case when v_held then 'suspended'::public.account_status
                                      else 'active'::public.account_status end,
         updated_at            = now()
   where p.id = v_uid
     and p.deletion_requested_at is not null;
  perform set_config('lend.account_deletion_write', 'off', true);
end;
$$;

-- PostgREST: function bodies/volatility changed; refresh the schema cache.
notify pgrst, 'reload schema';
