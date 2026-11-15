-- =====================================================================
-- ONE-SHOT SQL-Editor apply of migration 20260502130800 (lend-test ONLY)
-- =====================================================================
-- GENERATED FILE — do not edit by hand. Rebuild with
--   supabase/maintenance/build_apply_20260502130800.sh
-- from supabase/migrations/20260502130800_customer_suspension_enforcement.sql (embedded verbatim).
--
-- Customer suspension enforcement: a suspended customer can neither
-- initiate nor enter new rental obligations (merchant lookup / OTP /
-- offer issuance, acceptance, receipt confirmation, handover,
-- activation, promissory notes) while keeping full access to view and
-- resolve existing contracts, offers and disputes. Enforced from the
-- CURRENT profiles.account_status at the data level. Error codes P0101
-- (suspended) and P0102 (status not verifiable, fail closed). A
-- customer can no longer lift an administrator's suspension through
-- the account-deletion flow (new table profile_suspension_holds,
-- backfilled; cancel_account_deletion respects it). No RLS policy, no
-- grant on an existing table, no existing row, no session and no Auth
-- state is changed.
--
-- Copy-paste this WHOLE file into the lend-test SQL Editor
-- (project ref hdwqavrwjwfgtdyjemfz — the project NAMED "lend-staging"
-- is LIVE PRODUCTION, never run this there) and run it once.
--
-- Structure — everything between BEGIN and COMMIT is ONE transaction:
--   1. fail-closed PREFLIGHT (nothing has changed yet): staging marker,
--      exactly 68 history rows in total, the exact expected version
--      chain 20260502120000..20260502130700, 20260502130800 not
--      recorded, no pre-existing object with the new names, the four
--      replaced RPCs present with their single signature, executing
--      role owns the tables, no CREATE on schema public for API roles;
--   2. BASELINE fingerprints of everything this migration must NOT
--      touch (policies, table ACLs + RLS flags, all other functions and
--      triggers, business rows), kept in a transaction-local setting;
--   3. the committed migration SQL, verbatim;
--   4. the CLI-compatible history INSERT;
--   5. CRITICAL GATE before COMMIT: every state check, the baseline
--      comparison and a live self-test of the helper. ANY failure
--      raises, the transaction rolls back and NOTHING is applied;
--   6. COMMIT;
--   7. the final read-only validation report (the same state checks) —
--      every row must say OK (INFO rows are informational).
--
-- If the script stops with "ABORT …", nothing was changed: fix the
-- reported condition and run the whole file again.
-- REPEATABLE READ keeps the before/after fingerprints on one snapshot,
-- so concurrent app traffic cannot cause a false abort; lock_timeout
-- makes the script give up cleanly instead of queueing behind a long
-- transaction.
-- =====================================================================

begin isolation level repeatable read;
set local lock_timeout = '15s';

do $preflight$
declare
  v_env      text;
  v_env_rows int;
  v_total    int;
  v_missing  text;
  v_extra    text;
  v_dup      int;
  v_found    text;
  v_expected text[] := array[
    '20260502120000',
    '20260502120100',
    '20260502120200',
    '20260502120300',
    '20260502120400',
    '20260502120500',
    '20260502120600',
    '20260502120700',
    '20260502120800',
    '20260502120900',
    '20260502121000',
    '20260502121100',
    '20260502121200',
    '20260502121300',
    '20260502121400',
    '20260502121500',
    '20260502121600',
    '20260502121700',
    '20260502121800',
    '20260502121900',
    '20260502122000',
    '20260502122100',
    '20260502122200',
    '20260502122300',
    '20260502122400',
    '20260502122500',
    '20260502122600',
    '20260502122700',
    '20260502122800',
    '20260502122900',
    '20260502123000',
    '20260502123100',
    '20260502123200',
    '20260502123300',
    '20260502123400',
    '20260502123500',
    '20260502123600',
    '20260502123700',
    '20260502123800',
    '20260502123900',
    '20260502124000',
    '20260502124100',
    '20260502124200',
    '20260502124300',
    '20260502124400',
    '20260502124500',
    '20260502124600',
    '20260502124700',
    '20260502124800',
    '20260502124900',
    '20260502125000',
    '20260502125100',
    '20260502125200',
    '20260502125300',
    '20260502125400',
    '20260502125500',
    '20260502125600',
    '20260502125700',
    '20260502125800',
    '20260502125900',
    '20260502130000',
    '20260502130100',
    '20260502130200',
    '20260502130300',
    '20260502130400',
    '20260502130500',
    '20260502130600',
    '20260502130700'
  ];
begin
  -- staging marker: the table must exist, hold exactly one row, 'staging'
  begin
    select min(env), count(*) into v_env, v_env_rows from public.environment_marker;
  exception when undefined_table then
    v_env := null; v_env_rows := 0;
  end;
  if v_env_rows <> 1 or v_env is distinct from 'staging' then
    raise exception
      'ABORT: environment_marker is % (% row(s)) — this script may only run on the staging database (lend-test).',
      coalesce(v_env, 'MISSING'), v_env_rows;
  end if;

  -- migration history: not yet applied, exact total, exact chain
  select count(*) into v_dup
    from supabase_migrations.schema_migrations where version = '20260502130800';
  if v_dup <> 0 then
    raise exception 'ABORT: migration 20260502130800 is already recorded as applied.';
  end if;
  select count(*) into v_total from supabase_migrations.schema_migrations;
  if v_total <> 68 then
    raise exception
      'ABORT: expected exactly 68 migration-history rows in total, found %.', v_total;
  end if;
  select string_agg(e, ', ' order by e) into v_missing
    from unnest(v_expected) e
   where not exists (select 1 from supabase_migrations.schema_migrations m where m.version = e);
  select string_agg(m.version, ', ' order by m.version) into v_extra
    from supabase_migrations.schema_migrations m
   where m.version <> all (v_expected);
  if v_missing is not null or v_extra is not null then
    raise exception
      'ABORT: migration history does not match the expected chain 20260502120000..20260502130700 (missing: %; unexpected: %).',
      coalesce(v_missing, 'none'), coalesce(v_extra, 'none');
  end if;
  -- no pre-existing object may carry the names this migration creates
  select string_agg(x, ', ' order by x) into v_found from (
    select 'function public.' || p.proname as x
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('assert_customer_active', 'guard_suspended_customer_invoice',
                         'guard_suspended_customer_contract', 'guard_suspended_customer_note',
                         'guard_suspended_customer_otp', 'track_profile_suspension_hold')
    union all
    select 'trigger ' || t.tgname from pg_trigger t
     where t.tgname like '%\_a0\_guard\_suspended\_customer'
        or t.tgname = 'profiles_zz_track_suspension_hold'
    union all
    select 'table public.profile_suspension_holds'
     where to_regclass('public.profile_suspension_holds') is not null
  ) s;
  if v_found is not null then
    raise exception
      'ABORT: objects of this migration already exist although it is not recorded as applied: %.', v_found;
  end if;

  -- the four RPCs this migration replaces must exist with exactly these signatures
  select string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ' | ' order by p.proname)
    into v_found
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                       'request_account_deletion', 'cancel_account_deletion');
  if v_found is distinct from 'cancel_account_deletion() | lookup_renter_by_mobile(p_mobile text) | merchant_start_renter_otp(p_mobile text, p_delivery text) | request_account_deletion()' then
    raise exception
      'ABORT: unexpected signatures for the RPCs this migration replaces: %.', coalesce(v_found, 'MISSING');
  end if;

  -- the executing role must own the gated tables (definer functions it
  -- creates must be able to read every profile; CREATE TRIGGER needs it)
  select string_agg(c.relname, ', ' order by c.relname) into v_found
    from pg_class c
   where c.oid in ('public.profiles'::regclass, 'public.rental_invoices'::regclass,
                   'public.rental_contracts'::regclass, 'public.promissory_notes'::regclass,
                   'public.renter_otp_challenges'::regclass)
     and pg_get_userbyid(c.relowner) <> current_user;
  if v_found is not null then
    raise exception
      'ABORT: run this script as the owner of the gated tables (current_user = %; not owned: %).',
      current_user, v_found;
  end if;

  -- definer functions resolving in public are only safe while API
  -- roles cannot create objects there
  if has_schema_privilege('public', 'public', 'create')
     or has_schema_privilege('anon', 'public', 'create')
     or has_schema_privilege('authenticated', 'public', 'create') then
    raise exception
      'ABORT: PUBLIC / anon / authenticated hold CREATE on schema public — SECURITY DEFINER functions would be hijackable. Revoke it before applying.';
  end if;

  raise notice 'Preflight OK: staging marker, exactly 68 history rows matching the expected chain, 20260502130800 not applied, no name collisions, replaced RPCs present, schema public not client-writable.';
end $preflight$;

-- ---------------------------------------------------------------------
-- Baseline fingerprints — everything this migration must NOT touch.
-- Kept in a transaction-local setting (no temporary object, nothing to
-- clean up) and compared again inside the critical gate before COMMIT.
-- ---------------------------------------------------------------------
select set_config('lend.apply_130800_baseline', (select to_jsonb(b)::text from (
select
  (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s', schemaname, tablename, policyname,
            cmd, roles::text, coalesce(qual, ''), coalesce(with_check, '')), E'\n'
            order by schemaname, tablename, policyname), ''))
     from pg_policies where schemaname in ('public', 'storage')) as policies,
  (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s', c.relname, c.relkind, coalesce(c.relacl::text, ''),
            c.relrowsecurity, c.relforcerowsecurity), E'\n' order by c.relname), ''))
     from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S')
      and c.relname <> 'profile_suspension_holds') as relation_acls,
  (select md5(coalesce(string_agg(format('%s(%s)|%s|%s|%s', p.proname, pg_get_function_identity_arguments(p.oid),
            md5(pg_get_functiondef(p.oid)), coalesce(p.proacl::text, ''), pg_get_userbyid(p.proowner)), E'\n'
            order by p.proname, pg_get_function_identity_arguments(p.oid)), ''))
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
      and p.proname not in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                            'request_account_deletion', 'cancel_account_deletion',
                            'assert_customer_active', 'guard_suspended_customer_invoice',
                            'guard_suspended_customer_contract', 'guard_suspended_customer_note',
                            'guard_suspended_customer_otp', 'track_profile_suspension_hold')) as other_functions,
  (select md5(coalesce(string_agg(format('%s|%s|%s', pg_get_triggerdef(t.oid), t.tgenabled, t.tgfoid::regprocedure), E'\n'
            order by t.tgrelid::regclass::text, t.tgname), ''))
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
      and t.tgname not like '%\_a0\_guard\_suspended\_customer'
      and t.tgname <> 'profiles_zz_track_suspension_hold') as other_triggers,
  (select coalesce(string_agg(format('%s|%s|%s', p.proname, coalesce(p.proacl::text, ''), pg_get_userbyid(p.proowner)), ' ;; '
            order by p.proname), '')
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                        'request_account_deletion', 'cancel_account_deletion')) as rpc_acls,
  (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
            id::text || role::text || account_status::text || updated_at::text, 0)), 0))
     from public.profiles) as rows_profiles,
  (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
            id::text || status::text || customer_user_id::text || updated_at::text, 0)), 0))
     from public.rental_invoices) as rows_invoices,
  (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
            id::text || status::text || customer_user_id::text || updated_at::text
            || coalesce(handover_at::text, '-') || coalesce(receipt_photos_confirmed_at::text, '-'), 0)), 0))
     from public.rental_contracts) as rows_contracts,
  (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
            id::text || status::text || customer_user_id::text || updated_at::text, 0)), 0))
     from public.promissory_notes) as rows_notes,
  (select format('%s|%s|%s', count(*), coalesce(sum(limit_amount), 0), coalesce(sum(used_amount), 0))
     from public.rental_eligibility) as rows_eligibility,
  (select count(*)::text from public.renter_otp_challenges) as rows_otp,
  (select count(*)::text from public.contract_events) as rows_events,
  (select count(*)::text from public.notifications) as rows_notifications
) b), true) is not null as baseline_captured;

-- ---------------------------------------------------------------------
-- Migration 20260502130800 — verbatim
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- Record the migration (CLI-compatible; atomic with the change above)
-- ---------------------------------------------------------------------
insert into supabase_migrations.schema_migrations (version, name)
values ('20260502130800', 'customer_suspension_enforcement');

-- ---------------------------------------------------------------------
-- CRITICAL GATE — runs BEFORE COMMIT. Any failed check raises, the
-- transaction rolls back and nothing of this script is applied.
-- ---------------------------------------------------------------------
do $gate$
declare
  chk      record;
  fp_before jsonb;
  fp_after  record;
  v_fail   text[] := '{}';
  v_n      int := 0;
  v_id     uuid;
  v_state  text;
begin
  -- (a) state checks (the same list as the final report)
  for chk in
with trg as (
  select t.tgname,
         cn.nspname || '.' || c.relname as rel,
         pn.nspname || '.' || p.proname as fn,
         t.tgenabled::text as enabled,
         case when (t.tgtype & 64) <> 0 then 'INSTEAD'
              when (t.tgtype & 2)  <> 0 then 'BEFORE' else 'AFTER' end as timing,
         case when (t.tgtype & 1) <> 0 then 'ROW' else 'STATEMENT' end as lvl,
         concat_ws(',',
           case when (t.tgtype & 4)  <> 0 then 'INSERT'   end,
           case when (t.tgtype & 8)  <> 0 then 'DELETE'   end,
           case when (t.tgtype & 16) <> 0 then 'UPDATE'   end,
           case when (t.tgtype & 32) <> 0 then 'TRUNCATE' end) as events,
         coalesce((select string_agg(a.attname, ',' order by a.attname)
                     from unnest(t.tgattr::int2[]) k
                     join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = k), '(any)') as cols,
         case when t.tgqual is null then 'none' else 'WHEN' end as whenc,
         pg_get_triggerdef(t.oid) as def
    from pg_trigger t
    join pg_class c      on c.oid = t.tgrelid
    join pg_namespace cn on cn.oid = c.relnamespace
    join pg_proc p       on p.oid = t.tgfoid
    join pg_namespace pn on pn.oid = p.pronamespace
   where not t.tgisinternal
),
fn as (
  select p.oid, p.proname,
         pg_get_function_identity_arguments(p.oid) as args,
         p.prosecdef, case when p.prosecdef then 'definer' else 'INVOKER' end as sec,
         p.provolatile::text as vol,
         coalesce(array_to_string(p.proconfig, ';'), '(none)') as config,
         pg_get_userbyid(p.proowner) as owner,
         p.prosrc,
         -- body with comments removed: a check must never be satisfied by comment text
         regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g') as code
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
),
trg_line(tgname, line) as (
  select g.tgname,
         coalesce((select string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s',
                            t.rel, t.fn, t.enabled, t.timing, t.lvl, t.events, t.cols, t.whenc),
                            ' ;; ' order by t.rel) || '|x' || count(*)
                     from trg t where t.tgname = g.tgname), 'MISSING')
    from (values ('rental_invoices_a0_guard_suspended_customer'),
                 ('rental_contracts_a0_guard_suspended_customer'),
                 ('promissory_notes_a0_guard_suspended_customer'),
                 ('renter_otp_challenges_a0_guard_suspended_customer'),
                 ('profiles_zz_track_suspension_hold'),
                 ('profiles_guard_privileged_columns')) g(tgname)
),
checks(ord, item, expected, actual) as (
  select 1, 'migration history: total rows (prior chain + this one)', '69',
         (select count(*)::text from supabase_migrations.schema_migrations)
  union all
  select 2, '130800 recorded exactly once with its name', '1',
         (select count(*)::text from supabase_migrations.schema_migrations
           where version = '20260502130800' and name = 'customer_suspension_enforcement')
  union all
  select 3, 'environment marker', 'staging x1',
         (select coalesce(min(env), 'MISSING') || ' x' || count(*) from public.environment_marker)
  union all
  select 4, 'status helper: one signature, definer, volatile, search_path = pg_catalog, pg_temp',
         'p_user_id uuid, p_action text|definer|v|search_path=pg_catalog, pg_temp|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s', args, sec, vol, config), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'assert_customer_active')
  union all
  select 5, 'status helper body: locks public.profiles FOR SHARE, raises P0101 when suspended, fails closed with P0102', 'intact',
         (select case when bool_and(
                    code ~* 'from\s+public\.profiles\s+p\s+where\s+p\.id\s*=\s*p_user_id\s+for\s+share\s*;'
                and code ~* 'if\s+not\s+found\s+then\s+raise\s+exception[^;]*errcode\s*=\s*''P0102''\s*;'
                and code ~* 'if\s+v_status\s*=\s*''suspended''\s+then\s+raise\s+exception[^;]*errcode\s*=\s*''P0101''\s*;')
                      then 'intact' else 'WEAKENED' end
            from fn where proname = 'assert_customer_active')
  union all
  select 6, 'status helper is internal (PUBLIC / anon / authenticated cannot execute)', 'internal',
         (select case when bool_or(has_function_privilege('public', oid, 'execute')
                                or has_function_privilege('anon', oid, 'execute')
                                or has_function_privilege('authenticated', oid, 'execute'))
                      then 'EXPOSED' else 'internal' end
            from fn where proname = 'assert_customer_active')
  union all
  select 7, 'guard trigger rental_invoices: table, function, enabled, timing, events',
         'public.rental_invoices|public.guard_suspended_customer_invoice|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1',
         (select line from trg_line where tgname = 'rental_invoices_a0_guard_suspended_customer')
  union all
  select 8, 'guard trigger rental_contracts: table, function, enabled, timing, events',
         'public.rental_contracts|public.guard_suspended_customer_contract|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1',
         (select line from trg_line where tgname = 'rental_contracts_a0_guard_suspended_customer')
  union all
  select 9, 'guard trigger promissory_notes: table, function, enabled, timing, events',
         'public.promissory_notes|public.guard_suspended_customer_note|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1',
         (select line from trg_line where tgname = 'promissory_notes_a0_guard_suspended_customer')
  union all
  select 10, 'guard trigger renter_otp_challenges: table, function, enabled, timing, events',
         'public.renter_otp_challenges|public.guard_suspended_customer_otp|O|BEFORE|ROW|INSERT|(any)|none|x1',
         (select line from trg_line where tgname = 'renter_otp_challenges_a0_guard_suspended_customer')
  union all
  select 11, 'guards fire FIRST among enabled BEFORE ROW triggers (insert / update)',
         'public.promissory_notes:a0/a0 public.rental_contracts:a0/a0 public.rental_invoices:a0/a0 public.renter_otp_challenges:a0/-',
         (select string_agg(rel || ':' || first_ins || '/' || first_upd, ' ' order by rel)
            from (select rel,
                         coalesce(case when (min(tgname) filter (where events like '%INSERT%'))::text
                                            like '%\_a0\_guard\_suspended\_customer' then 'a0'
                                       else (min(tgname) filter (where events like '%INSERT%'))::text end, '-') as first_ins,
                         coalesce(case when (min(tgname) filter (where events like '%UPDATE%'))::text
                                            like '%\_a0\_guard\_suspended\_customer' then 'a0'
                                       else (min(tgname) filter (where events like '%UPDATE%'))::text end, '-') as first_upd
                    from trg
                   where timing = 'BEFORE' and lvl = 'ROW' and enabled in ('O', 'A')
                     and rel in ('public.rental_invoices', 'public.rental_contracts',
                                 'public.promissory_notes', 'public.renter_otp_challenges')
                   group by rel) x)
  union all
  select 12, 'guard trigger functions: definer, search_path = pg_catalog, pg_temp, call the helper (4)', '4',
         (select count(*)::text from fn
           where proname in ('guard_suspended_customer_invoice', 'guard_suspended_customer_contract',
                             'guard_suspended_customer_note', 'guard_suspended_customer_otp')
             and prosecdef and config = 'search_path=pg_catalog, pg_temp' and args = ''
             and code ~ 'perform\s+public\.assert_customer_active\(new\.customer_user_id')
  union all
  select 13, 'lookup_renter_by_mobile: one signature, definer, volatile, search_path = pg_catalog, pg_temp, gated',
         'p_mobile text|definer|v|search_path=pg_catalog, pg_temp|gated|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s|%s', args, sec, vol, config,
                    case when code ~ 'perform\s+public\.assert_customer_active\(v_customer' then 'gated' else 'NOT GATED' end), ' ;; ')
                  || '|x' || count(*), 'MISSING')
            from fn where proname = 'lookup_renter_by_mobile')
  union all
  select 14, 'merchant_start_renter_otp: one signature, definer, search_path = pg_catalog, pg_temp, gated before any write',
         'p_mobile text, p_delivery text|definer|search_path=pg_catalog, pg_temp|gated-first|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s', args, sec, config,
                    case when position('perform public.assert_customer_active(v_customer' in code) > 0
                          and position('perform public.assert_customer_active(v_customer' in code)
                              < position('update public.renter_otp_challenges' in code)
                          and position('perform public.assert_customer_active(v_customer' in code)
                              < position('insert into public.renter_otp_challenges' in code)
                          and position('perform public.assert_customer_active(v_customer' in code)
                              < position('insert into public.notifications' in code)
                         then 'gated-first' else 'NOT GATED FIRST' end), ' ;; ')
                  || '|x' || count(*), 'MISSING')
            from fn where proname = 'merchant_start_renter_otp')
  union all
  select 15, 'the four replaced RPCs stay callable by authenticated (not broken)', 'true/true/true/true',
         (select string_agg(has_function_privilege('authenticated', oid, 'execute')::text, '/' order by proname)
            from fn where proname in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                                      'request_account_deletion', 'cancel_account_deletion'))
  union all
  select 16, 'all ten functions owned by the owner of public.profiles (definer can read every profile)', '10',
         (select count(*)::text from fn
           where proname in ('assert_customer_active', 'guard_suspended_customer_invoice',
                             'guard_suspended_customer_contract', 'guard_suspended_customer_note',
                             'guard_suspended_customer_otp', 'track_profile_suspension_hold',
                             'lookup_renter_by_mobile', 'merchant_start_renter_otp',
                             'request_account_deletion', 'cancel_account_deletion')
             and owner = (select pg_get_userbyid(c.relowner) from pg_class c
                           where c.oid = 'public.profiles'::regclass))
  union all
  select 17, 'public.profiles: row security not FORCED on the owner', 'not forced',
         (select case when c.relforcerowsecurity then 'FORCED' else 'not forced' end
            from pg_class c where c.oid = 'public.profiles'::regclass)
  union all
  select 18, 'gated customer columns are NOT NULL (invoices, contracts, notes, otp)', '4',
         (select count(*)::text from pg_attribute a
           where a.attname = 'customer_user_id' and a.attnotnull and not a.attisdropped
             and a.attrelid in ('public.rental_invoices'::regclass, 'public.rental_contracts'::regclass,
                                'public.promissory_notes'::regclass, 'public.renter_otp_challenges'::regclass))
  union all
  select 19, 'P0100 trigger profiles_guard_privileged_columns: table, function, enabled, timing, events',
         'public.profiles|public.guard_profile_privileged_columns|O|BEFORE|ROW|UPDATE|(any)|WHEN|x1',
         (select line from trg_line where tgname = 'profiles_guard_privileged_columns')
  union all
  select 20, 'P0100 trigger WHEN clause still covers role and account_status', 'covers both',
         (select case when bool_and(def ~* 'old\.role\s+IS\s+DISTINCT\s+FROM\s+new\.role'
                                and def ~* 'old\.account_status\s+IS\s+DISTINCT\s+FROM\s+new\.account_status')
                      then 'covers both' else 'WEAKENED' end
            from trg where tgname = 'profiles_guard_privileged_columns' and rel = 'public.profiles')
  union all
  select 21, 'P0100 FUNCTION BODY (via tgfoid): compares account_status and role, client roles, admin check, raises P0100', 'intact',
         (select case when count(*) = 1 and bool_and(
                    f.code ~* 'if\s+new\.role\s+is\s+distinct\s+from\s+old\.role\s+or\s+new\.account_status\s+is\s+distinct\s+from\s+old\.account_status\s+then'
                and f.code ~* 'if\s+current_user\s+in\s*\(\s*''anon''\s*,\s*''authenticated''\s*\)\s+and\s+not\s+public\.is_admin\(\)\s+then\s+raise\s+exception[^;]*errcode\s*=\s*''P0100''\s*;')
                      then 'intact' else 'WEAKENED' end
            from pg_trigger t join fn f on f.oid = t.tgfoid
           where t.tgname = 'profiles_guard_privileged_columns'
             and t.tgrelid = 'public.profiles'::regclass and not t.tgisinternal)
  union all
  select 22, 'public.is_admin(): definer, keyed on auth.uid() and role = admin', 'intact',
         (select case when count(*) = 1 and bool_and(prosecdef
                    and code ~* 'from\s+public\.profiles\s+where\s+id\s*=\s*auth\.uid\(\)\s+and\s+role\s*=\s*''admin''')
                      then 'intact' else 'WEAKENED' end
            from fn where proname = 'is_admin')
  union all
  select 23, 'schema public: no CREATE for PUBLIC / anon / authenticated', 'none',
         (select case when has_schema_privilege('public', 'public', 'create')
                        or has_schema_privilege('anon', 'public', 'create')
                        or has_schema_privilege('authenticated', 'public', 'create')
                      then 'CREATE GRANTED' else 'none' end)
  union all
  select 24, 'Package 1 close path intact (single signature)', 'p_contract_id uuid, p_note text',
         (select string_agg(args, ' | ') from fn where proname = 'close_rental_contract')
  union all
  select 25, 'profile_suspension_holds: RLS on, no policies, closed to API roles, FK to profiles (cascade), same owner',
         'rls=on|policies=0|api=none|fk=cascade|owner=ok',
         (select format('rls=%s|policies=%s|api=%s|fk=%s|owner=%s',
                   case when c.relrowsecurity then 'on' else 'OFF' end,
                   (select count(*) from pg_policies
                     where schemaname = 'public' and tablename = 'profile_suspension_holds'),
                   case when has_table_privilege('public', c.oid, 'select,insert,update,delete,truncate,references,trigger')
                          or has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
                          or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate,references,trigger')
                        then 'OPEN' else 'none' end,
                   coalesce((select string_agg(case when k.confrelid = 'public.profiles'::regclass and k.confdeltype = 'c'
                                                    then 'cascade' else 'OTHER' end, ',')
                               from pg_constraint k where k.conrelid = c.oid and k.contype = 'f'), 'MISSING'),
                   case when c.relowner = (select o.relowner from pg_class o where o.oid = 'public.profiles'::regclass)
                        then 'ok' else 'OTHER' end)
            from pg_class c where c.oid = to_regclass('public.profile_suspension_holds'))
  union all
  select 26, 'hold trigger on profiles: table, function, enabled, timing, events, column',
         'public.profiles|public.track_profile_suspension_hold|O|AFTER|ROW|UPDATE|account_status|none|x1',
         (select line from trg_line where tgname = 'profiles_zz_track_suspension_hold')
  union all
  select 27, 'hold trigger function: definer, path, ignores deletion-flow writes and non-admin clients, holds on suspend, releases on active',
         'definer|search_path=pg_catalog, pg_temp|intact|x1',
         (select coalesce(string_agg(format('%s|%s|%s', sec, config,
                    case when code ~* 'if\s+coalesce\(current_setting\(''lend\.account_deletion_write'',\s*true\),\s*''''\)\s*=\s*''on''\s+then\s+return\s+null\s*;'
                          and code ~* 'if\s+auth\.uid\(\)\s+is\s+not\s+null\s+and\s+not\s+public\.is_admin\(\)\s+then\s+return\s+null\s*;'
                          and code ~* 'if\s+new\.account_status\s*=\s*''suspended''\s+then\s+insert\s+into\s+public\.profile_suspension_holds'
                          and code ~* 'elsif\s+new\.account_status\s*=\s*''active''\s+then\s+delete\s+from\s+public\.profile_suspension_holds'
                         then 'intact' else 'WEAKENED' end), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'track_profile_suspension_hold')
  union all
  select 28, 'request_account_deletion: definer, path, P0070–P0072 + P0130–P0133 rules kept, status write flagged as self-serve',
         '|definer|search_path=pg_catalog, pg_temp|rules-kept|flagged|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s|%s', args, sec, config,
                    case when (select bool_and(code ~ ('errcode\s*=\s*''' || e || ''''))
                                 from unnest(array['P0070','P0071','P0072','P0130','P0131','P0132','P0133']) e)
                          and code ~* 'from\s+public\.profiles\s+p\s+where\s+p\.id\s*=\s*v_uid\s+for\s+update\s*;'
                         then 'rules-kept' else 'RULES CHANGED' end,
                    case when code ~* 'perform\s+set_config\(''lend\.account_deletion_write'',\s*''on'',\s*true\)\s*;\s*update\s+public\.profiles\s+p\s+set\s+deletion_requested_at\s*=\s*coalesce\(p\.deletion_requested_at,\s*now\(\)\),\s*account_status\s*=\s*''suspended'',\s*updated_at\s*=\s*now\(\)\s+where\s+p\.id\s*=\s*v_uid\s*;\s*perform\s+set_config\(''lend\.account_deletion_write'',\s*''off'',\s*true\)\s*;'
                         then 'flagged' else 'NOT FLAGGED' end), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'request_account_deletion')
  union all
  select 29, 'cancel_account_deletion: definer, path, locks the row, restores active ONLY without a hold, status write flagged',
         '|definer|search_path=pg_catalog, pg_temp|hold-aware|flagged|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s|%s', args, sec, config,
                    case when code ~* 'perform\s+1\s+from\s+public\.profiles\s+p\s+where\s+p\.id\s*=\s*v_uid\s+for\s+update\s*;\s*v_held\s*:=\s*exists\s*\(\s*select\s+1\s+from\s+public\.profile_suspension_holds\s+h\s+where\s+h\.user_id\s*=\s*v_uid\s*\)\s*;'
                          and code ~* 'account_status\s*=\s*case\s+when\s+v_held\s+then\s+''suspended''::public\.account_status\s+else\s+''active''::public\.account_status\s+end'
                          and code !~* 'account_status\s*=\s*''active''\s*[,;]'
                         then 'hold-aware' else 'ALWAYS ACTIVE' end,
                    case when code ~* 'perform\s+set_config\(''lend\.account_deletion_write'',\s*''on'',\s*true\)\s*;\s*update\s+public\.profiles\s+p'
                          and code ~* 'and\s+p\.deletion_requested_at\s+is\s+not\s+null\s*;\s*perform\s+set_config\(''lend\.account_deletion_write'',\s*''off'',\s*true\)\s*;'
                         then 'flagged' else 'NOT FLAGGED' end), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'cancel_account_deletion')
  union all
  select 30, 'holds are consistent: every account suspended without a deletion marker is held; no hold on a non-suspended account',
         'unheld=0|stray=0',
         (select format('unheld=%s|stray=%s',
                   (select count(*) from public.profiles p
                     where p.account_status = 'suspended' and p.deletion_requested_at is null
                       and not exists (select 1 from public.profile_suspension_holds h where h.user_id = p.id)),
                   (select count(*) from public.profile_suspension_holds h
                      join public.profiles p on p.id = h.user_id
                     where p.account_status <> 'suspended')))
  union all
  select 31, 'trigger functions WITHOUT their own search_path on tables written by the hardened functions (they inherit pg_catalog, pg_temp)',
         'set_updated_at',
         (select coalesce(string_agg(distinct p.proname::text, ',' order by p.proname::text), '(none)')
            from pg_trigger t join pg_proc p on p.oid = t.tgfoid
           where not t.tgisinternal
             and t.tgrelid in ('public.profiles'::regclass, 'public.renter_otp_challenges'::regclass,
                               'public.notifications'::regclass, to_regclass('public.profile_suspension_holds'))
             and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg
                              where cfg like 'search_path=%'))
  union all
  select 32, 'installed function bodies are byte-identical to the reviewed migration source (md5 of pg_proc.prosrc, line-ending insensitive)',
         'identical x10',
         (select coalesce(string_agg(e.proname, ',' order by e.proname) filter (where not e.matches), 'identical') || ' x' || count(*)
            from (select v.proname,
                         exists (select 1 from fn f
                                  where f.proname = v.proname
                                    and md5(replace(f.prosrc, E'\r', '')) = v.body_md5) as matches
                    from (values ('assert_customer_active', '88d2261d31bd9f5ff55c763931e68995'),
                         ('guard_suspended_customer_invoice', '7b7e3f8f5dd4242b07a9177b476ce3a2'),
                         ('guard_suspended_customer_contract', '8bf98f4e3aede09dd2dcdc5579566622'),
                         ('guard_suspended_customer_note', '625029222aaf293b1ab612043a431feb'),
                         ('guard_suspended_customer_otp', '8f66b97205819dd6c1e196a8e1663b96'),
                         ('lookup_renter_by_mobile', 'b487498a3567221214f90c99a6ab5766'),
                         ('merchant_start_renter_otp', '6b264ee3e4658810e0583527cb3cb4dc'),
                         ('track_profile_suspension_hold', 'ee62f5addbed24727e0300db6f698c8b'),
                         ('request_account_deletion', 'bd7caeb1906caa8f02b4b8e85bc25820'),
                         ('cancel_account_deletion', '6546fe38cbce6569c8af3a957d010a08')) v(proname, body_md5)) e)
)
    select ord, item, expected, coalesce(actual, '(null)') as actual from checks order by ord
  loop
    v_n := v_n + 1;
    if chk.expected is distinct from chk.actual then
      v_fail := v_fail || format('[%s] %s — expected "%s", got "%s"', chk.ord, chk.item, chk.expected, chk.actual);
    end if;
  end loop;

  -- (b) nothing else was touched: recompute the baseline fingerprints
  fp_before := nullif(current_setting('lend.apply_130800_baseline', true), '')::jsonb;
  if fp_before is null then
    v_fail := v_fail || 'baseline fingerprints were not captured'::text;
    fp_before := '{}'::jsonb;
  end if;
  select
    (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s', schemaname, tablename, policyname,
              cmd, roles::text, coalesce(qual, ''), coalesce(with_check, '')), E'\n'
              order by schemaname, tablename, policyname), ''))
       from pg_policies where schemaname in ('public', 'storage')) as policies,
    (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s', c.relname, c.relkind, coalesce(c.relacl::text, ''),
              c.relrowsecurity, c.relforcerowsecurity), E'\n' order by c.relname), ''))
       from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S')
        and c.relname <> 'profile_suspension_holds') as relation_acls,
    (select md5(coalesce(string_agg(format('%s(%s)|%s|%s|%s', p.proname, pg_get_function_identity_arguments(p.oid),
              md5(pg_get_functiondef(p.oid)), coalesce(p.proacl::text, ''), pg_get_userbyid(p.proowner)), E'\n'
              order by p.proname, pg_get_function_identity_arguments(p.oid)), ''))
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
        and p.proname not in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                              'request_account_deletion', 'cancel_account_deletion',
                              'assert_customer_active', 'guard_suspended_customer_invoice',
                              'guard_suspended_customer_contract', 'guard_suspended_customer_note',
                              'guard_suspended_customer_otp', 'track_profile_suspension_hold')) as other_functions,
    (select md5(coalesce(string_agg(format('%s|%s|%s', pg_get_triggerdef(t.oid), t.tgenabled, t.tgfoid::regprocedure), E'\n'
              order by t.tgrelid::regclass::text, t.tgname), ''))
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
        and t.tgname not like '%\_a0\_guard\_suspended\_customer'
        and t.tgname <> 'profiles_zz_track_suspension_hold') as other_triggers,
    (select coalesce(string_agg(format('%s|%s|%s', p.proname, coalesce(p.proacl::text, ''), pg_get_userbyid(p.proowner)), ' ;; '
              order by p.proname), '')
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                          'request_account_deletion', 'cancel_account_deletion')) as rpc_acls,
    (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
              id::text || role::text || account_status::text || updated_at::text, 0)), 0))
       from public.profiles) as rows_profiles,
    (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
              id::text || status::text || customer_user_id::text || updated_at::text, 0)), 0))
       from public.rental_invoices) as rows_invoices,
    (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
              id::text || status::text || customer_user_id::text || updated_at::text
              || coalesce(handover_at::text, '-') || coalesce(receipt_photos_confirmed_at::text, '-'), 0)), 0))
       from public.rental_contracts) as rows_contracts,
    (select format('%s|%s', count(*), coalesce(sum(hashtextextended(
              id::text || status::text || customer_user_id::text || updated_at::text, 0)), 0))
       from public.promissory_notes) as rows_notes,
    (select format('%s|%s|%s', count(*), coalesce(sum(limit_amount), 0), coalesce(sum(used_amount), 0))
       from public.rental_eligibility) as rows_eligibility,
    (select count(*)::text from public.renter_otp_challenges) as rows_otp,
    (select count(*)::text from public.contract_events) as rows_events,
    (select count(*)::text from public.notifications) as rows_notifications
  into fp_after;

  if fp_after.policies         is distinct from (fp_before->>'policies')         then v_fail := v_fail || 'RLS policies changed during the migration'::text; end if;
  if fp_after.relation_acls    is distinct from (fp_before->>'relation_acls')    then v_fail := v_fail || 'table / sequence grants or RLS flags changed during the migration'::text; end if;
  if fp_after.other_functions  is distinct from (fp_before->>'other_functions')  then v_fail := v_fail || 'a function outside this migration changed (definition, ACL or owner)'::text; end if;
  if fp_after.other_triggers   is distinct from (fp_before->>'other_triggers')   then v_fail := v_fail || 'a trigger outside this migration changed (definition or enabled state)'::text; end if;
  if fp_after.rpc_acls         is distinct from (fp_before->>'rpc_acls')         then v_fail := v_fail || 'EXECUTE grants / owner of the four replaced RPCs changed'::text; end if;
  if fp_after.rows_profiles    is distinct from (fp_before->>'rows_profiles')    then v_fail := v_fail || 'profiles rows changed'::text; end if;
  if fp_after.rows_invoices    is distinct from (fp_before->>'rows_invoices')    then v_fail := v_fail || 'rental_invoices rows changed'::text; end if;
  if fp_after.rows_contracts   is distinct from (fp_before->>'rows_contracts')   then v_fail := v_fail || 'rental_contracts rows changed'::text; end if;
  if fp_after.rows_notes       is distinct from (fp_before->>'rows_notes')       then v_fail := v_fail || 'promissory_notes rows changed'::text; end if;
  if fp_after.rows_eligibility is distinct from (fp_before->>'rows_eligibility') then v_fail := v_fail || 'rental_eligibility rows changed'::text; end if;
  if fp_after.rows_otp         is distinct from (fp_before->>'rows_otp')         then v_fail := v_fail || 'renter_otp_challenges rows changed'::text; end if;
  if fp_after.rows_events      is distinct from (fp_before->>'rows_events')      then v_fail := v_fail || 'contract_events rows changed'::text; end if;
  if fp_after.rows_notifications is distinct from (fp_before->>'rows_notifications') then v_fail := v_fail || 'notifications rows changed'::text; end if;
  v_n := v_n + 13;

  -- (c) live self-test of the helper (read-only; row share locks only)
  begin
    perform public.assert_customer_active(null, 'selftest');
  exception when others then
    v_fail := v_fail || format('self-test: NULL customer must be a no-op, got %s', sqlstate);
  end;

  v_state := null;
  begin
    perform public.assert_customer_active(gen_random_uuid(), 'selftest');
    v_state := 'passed silently';
  exception
    when sqlstate 'P0102' then v_state := 'P0102';
    when others then v_state := sqlstate;
  end;
  if v_state <> 'P0102' then
    v_fail := v_fail || format('self-test: an unreadable profile must fail closed with P0102, got "%s"', v_state);
  end if;

  select p.id into v_id from public.profiles p
   where p.role = 'customer' and p.account_status = 'suspended' order by p.id limit 1;
  if found then
    v_state := null;
    begin
      perform public.assert_customer_active(v_id, 'selftest');
      v_state := 'passed silently';
    exception
      when sqlstate 'P0101' then v_state := 'P0101';
      when others then v_state := sqlstate;
    end;
    if v_state <> 'P0101' then
      v_fail := v_fail || format('self-test: a suspended customer must raise P0101, got "%s"', v_state);
    end if;
  end if;

  select p.id into v_id from public.profiles p
   where p.role = 'customer' and p.account_status = 'active' order by p.id limit 1;
  if found then
    begin
      perform public.assert_customer_active(v_id, 'selftest');
    exception when others then
      v_fail := v_fail || format('self-test: an active customer must pass, got %s', sqlstate);
    end;
  end if;
  -- the hardened functions call these two with search_path = pg_catalog,
  -- pg_temp; neither sets its own path, so prove they resolve under it
  v_state := current_setting('search_path');
  begin
    perform set_config('search_path', 'pg_catalog, pg_temp', true);
    perform auth.uid();
    perform public.canonicalize_saudi_mobile('0551110000');
  exception when others then
    v_fail := v_fail || format('self-test: auth.uid() / canonicalize_saudi_mobile must work under search_path = pg_catalog, pg_temp, got %s (%s)', sqlstate, sqlerrm);
  end;
  perform set_config('search_path', v_state, true);
  v_n := v_n + 5;

  if coalesce(array_length(v_fail, 1), 0) > 0 then
    raise exception E'ABORT (nothing applied — the transaction is rolled back): % of % critical checks failed:\n - %',
      array_length(v_fail, 1), v_n, array_to_string(v_fail, E'\n - ');
  end if;
  raise notice 'Critical gate OK: % checks passed — committing.', v_n;
end $gate$;

commit;

-- =====================================================================
-- Final validation report — read-only. Every row must say OK
-- (INFO rows are informational). This is the last statement on purpose
-- so the SQL Editor shows it.
-- =====================================================================
with trg as (
  select t.tgname,
         cn.nspname || '.' || c.relname as rel,
         pn.nspname || '.' || p.proname as fn,
         t.tgenabled::text as enabled,
         case when (t.tgtype & 64) <> 0 then 'INSTEAD'
              when (t.tgtype & 2)  <> 0 then 'BEFORE' else 'AFTER' end as timing,
         case when (t.tgtype & 1) <> 0 then 'ROW' else 'STATEMENT' end as lvl,
         concat_ws(',',
           case when (t.tgtype & 4)  <> 0 then 'INSERT'   end,
           case when (t.tgtype & 8)  <> 0 then 'DELETE'   end,
           case when (t.tgtype & 16) <> 0 then 'UPDATE'   end,
           case when (t.tgtype & 32) <> 0 then 'TRUNCATE' end) as events,
         coalesce((select string_agg(a.attname, ',' order by a.attname)
                     from unnest(t.tgattr::int2[]) k
                     join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = k), '(any)') as cols,
         case when t.tgqual is null then 'none' else 'WHEN' end as whenc,
         pg_get_triggerdef(t.oid) as def
    from pg_trigger t
    join pg_class c      on c.oid = t.tgrelid
    join pg_namespace cn on cn.oid = c.relnamespace
    join pg_proc p       on p.oid = t.tgfoid
    join pg_namespace pn on pn.oid = p.pronamespace
   where not t.tgisinternal
),
fn as (
  select p.oid, p.proname,
         pg_get_function_identity_arguments(p.oid) as args,
         p.prosecdef, case when p.prosecdef then 'definer' else 'INVOKER' end as sec,
         p.provolatile::text as vol,
         coalesce(array_to_string(p.proconfig, ';'), '(none)') as config,
         pg_get_userbyid(p.proowner) as owner,
         p.prosrc,
         -- body with comments removed: a check must never be satisfied by comment text
         regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g') as code
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
),
trg_line(tgname, line) as (
  select g.tgname,
         coalesce((select string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s',
                            t.rel, t.fn, t.enabled, t.timing, t.lvl, t.events, t.cols, t.whenc),
                            ' ;; ' order by t.rel) || '|x' || count(*)
                     from trg t where t.tgname = g.tgname), 'MISSING')
    from (values ('rental_invoices_a0_guard_suspended_customer'),
                 ('rental_contracts_a0_guard_suspended_customer'),
                 ('promissory_notes_a0_guard_suspended_customer'),
                 ('renter_otp_challenges_a0_guard_suspended_customer'),
                 ('profiles_zz_track_suspension_hold'),
                 ('profiles_guard_privileged_columns')) g(tgname)
),
checks(ord, item, expected, actual) as (
  select 1, 'migration history: total rows (prior chain + this one)', '69',
         (select count(*)::text from supabase_migrations.schema_migrations)
  union all
  select 2, '130800 recorded exactly once with its name', '1',
         (select count(*)::text from supabase_migrations.schema_migrations
           where version = '20260502130800' and name = 'customer_suspension_enforcement')
  union all
  select 3, 'environment marker', 'staging x1',
         (select coalesce(min(env), 'MISSING') || ' x' || count(*) from public.environment_marker)
  union all
  select 4, 'status helper: one signature, definer, volatile, search_path = pg_catalog, pg_temp',
         'p_user_id uuid, p_action text|definer|v|search_path=pg_catalog, pg_temp|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s', args, sec, vol, config), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'assert_customer_active')
  union all
  select 5, 'status helper body: locks public.profiles FOR SHARE, raises P0101 when suspended, fails closed with P0102', 'intact',
         (select case when bool_and(
                    code ~* 'from\s+public\.profiles\s+p\s+where\s+p\.id\s*=\s*p_user_id\s+for\s+share\s*;'
                and code ~* 'if\s+not\s+found\s+then\s+raise\s+exception[^;]*errcode\s*=\s*''P0102''\s*;'
                and code ~* 'if\s+v_status\s*=\s*''suspended''\s+then\s+raise\s+exception[^;]*errcode\s*=\s*''P0101''\s*;')
                      then 'intact' else 'WEAKENED' end
            from fn where proname = 'assert_customer_active')
  union all
  select 6, 'status helper is internal (PUBLIC / anon / authenticated cannot execute)', 'internal',
         (select case when bool_or(has_function_privilege('public', oid, 'execute')
                                or has_function_privilege('anon', oid, 'execute')
                                or has_function_privilege('authenticated', oid, 'execute'))
                      then 'EXPOSED' else 'internal' end
            from fn where proname = 'assert_customer_active')
  union all
  select 7, 'guard trigger rental_invoices: table, function, enabled, timing, events',
         'public.rental_invoices|public.guard_suspended_customer_invoice|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1',
         (select line from trg_line where tgname = 'rental_invoices_a0_guard_suspended_customer')
  union all
  select 8, 'guard trigger rental_contracts: table, function, enabled, timing, events',
         'public.rental_contracts|public.guard_suspended_customer_contract|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1',
         (select line from trg_line where tgname = 'rental_contracts_a0_guard_suspended_customer')
  union all
  select 9, 'guard trigger promissory_notes: table, function, enabled, timing, events',
         'public.promissory_notes|public.guard_suspended_customer_note|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1',
         (select line from trg_line where tgname = 'promissory_notes_a0_guard_suspended_customer')
  union all
  select 10, 'guard trigger renter_otp_challenges: table, function, enabled, timing, events',
         'public.renter_otp_challenges|public.guard_suspended_customer_otp|O|BEFORE|ROW|INSERT|(any)|none|x1',
         (select line from trg_line where tgname = 'renter_otp_challenges_a0_guard_suspended_customer')
  union all
  select 11, 'guards fire FIRST among enabled BEFORE ROW triggers (insert / update)',
         'public.promissory_notes:a0/a0 public.rental_contracts:a0/a0 public.rental_invoices:a0/a0 public.renter_otp_challenges:a0/-',
         (select string_agg(rel || ':' || first_ins || '/' || first_upd, ' ' order by rel)
            from (select rel,
                         coalesce(case when (min(tgname) filter (where events like '%INSERT%'))::text
                                            like '%\_a0\_guard\_suspended\_customer' then 'a0'
                                       else (min(tgname) filter (where events like '%INSERT%'))::text end, '-') as first_ins,
                         coalesce(case when (min(tgname) filter (where events like '%UPDATE%'))::text
                                            like '%\_a0\_guard\_suspended\_customer' then 'a0'
                                       else (min(tgname) filter (where events like '%UPDATE%'))::text end, '-') as first_upd
                    from trg
                   where timing = 'BEFORE' and lvl = 'ROW' and enabled in ('O', 'A')
                     and rel in ('public.rental_invoices', 'public.rental_contracts',
                                 'public.promissory_notes', 'public.renter_otp_challenges')
                   group by rel) x)
  union all
  select 12, 'guard trigger functions: definer, search_path = pg_catalog, pg_temp, call the helper (4)', '4',
         (select count(*)::text from fn
           where proname in ('guard_suspended_customer_invoice', 'guard_suspended_customer_contract',
                             'guard_suspended_customer_note', 'guard_suspended_customer_otp')
             and prosecdef and config = 'search_path=pg_catalog, pg_temp' and args = ''
             and code ~ 'perform\s+public\.assert_customer_active\(new\.customer_user_id')
  union all
  select 13, 'lookup_renter_by_mobile: one signature, definer, volatile, search_path = pg_catalog, pg_temp, gated',
         'p_mobile text|definer|v|search_path=pg_catalog, pg_temp|gated|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s|%s', args, sec, vol, config,
                    case when code ~ 'perform\s+public\.assert_customer_active\(v_customer' then 'gated' else 'NOT GATED' end), ' ;; ')
                  || '|x' || count(*), 'MISSING')
            from fn where proname = 'lookup_renter_by_mobile')
  union all
  select 14, 'merchant_start_renter_otp: one signature, definer, search_path = pg_catalog, pg_temp, gated before any write',
         'p_mobile text, p_delivery text|definer|search_path=pg_catalog, pg_temp|gated-first|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s', args, sec, config,
                    case when position('perform public.assert_customer_active(v_customer' in code) > 0
                          and position('perform public.assert_customer_active(v_customer' in code)
                              < position('update public.renter_otp_challenges' in code)
                          and position('perform public.assert_customer_active(v_customer' in code)
                              < position('insert into public.renter_otp_challenges' in code)
                          and position('perform public.assert_customer_active(v_customer' in code)
                              < position('insert into public.notifications' in code)
                         then 'gated-first' else 'NOT GATED FIRST' end), ' ;; ')
                  || '|x' || count(*), 'MISSING')
            from fn where proname = 'merchant_start_renter_otp')
  union all
  select 15, 'the four replaced RPCs stay callable by authenticated (not broken)', 'true/true/true/true',
         (select string_agg(has_function_privilege('authenticated', oid, 'execute')::text, '/' order by proname)
            from fn where proname in ('lookup_renter_by_mobile', 'merchant_start_renter_otp',
                                      'request_account_deletion', 'cancel_account_deletion'))
  union all
  select 16, 'all ten functions owned by the owner of public.profiles (definer can read every profile)', '10',
         (select count(*)::text from fn
           where proname in ('assert_customer_active', 'guard_suspended_customer_invoice',
                             'guard_suspended_customer_contract', 'guard_suspended_customer_note',
                             'guard_suspended_customer_otp', 'track_profile_suspension_hold',
                             'lookup_renter_by_mobile', 'merchant_start_renter_otp',
                             'request_account_deletion', 'cancel_account_deletion')
             and owner = (select pg_get_userbyid(c.relowner) from pg_class c
                           where c.oid = 'public.profiles'::regclass))
  union all
  select 17, 'public.profiles: row security not FORCED on the owner', 'not forced',
         (select case when c.relforcerowsecurity then 'FORCED' else 'not forced' end
            from pg_class c where c.oid = 'public.profiles'::regclass)
  union all
  select 18, 'gated customer columns are NOT NULL (invoices, contracts, notes, otp)', '4',
         (select count(*)::text from pg_attribute a
           where a.attname = 'customer_user_id' and a.attnotnull and not a.attisdropped
             and a.attrelid in ('public.rental_invoices'::regclass, 'public.rental_contracts'::regclass,
                                'public.promissory_notes'::regclass, 'public.renter_otp_challenges'::regclass))
  union all
  select 19, 'P0100 trigger profiles_guard_privileged_columns: table, function, enabled, timing, events',
         'public.profiles|public.guard_profile_privileged_columns|O|BEFORE|ROW|UPDATE|(any)|WHEN|x1',
         (select line from trg_line where tgname = 'profiles_guard_privileged_columns')
  union all
  select 20, 'P0100 trigger WHEN clause still covers role and account_status', 'covers both',
         (select case when bool_and(def ~* 'old\.role\s+IS\s+DISTINCT\s+FROM\s+new\.role'
                                and def ~* 'old\.account_status\s+IS\s+DISTINCT\s+FROM\s+new\.account_status')
                      then 'covers both' else 'WEAKENED' end
            from trg where tgname = 'profiles_guard_privileged_columns' and rel = 'public.profiles')
  union all
  select 21, 'P0100 FUNCTION BODY (via tgfoid): compares account_status and role, client roles, admin check, raises P0100', 'intact',
         (select case when count(*) = 1 and bool_and(
                    f.code ~* 'if\s+new\.role\s+is\s+distinct\s+from\s+old\.role\s+or\s+new\.account_status\s+is\s+distinct\s+from\s+old\.account_status\s+then'
                and f.code ~* 'if\s+current_user\s+in\s*\(\s*''anon''\s*,\s*''authenticated''\s*\)\s+and\s+not\s+public\.is_admin\(\)\s+then\s+raise\s+exception[^;]*errcode\s*=\s*''P0100''\s*;')
                      then 'intact' else 'WEAKENED' end
            from pg_trigger t join fn f on f.oid = t.tgfoid
           where t.tgname = 'profiles_guard_privileged_columns'
             and t.tgrelid = 'public.profiles'::regclass and not t.tgisinternal)
  union all
  select 22, 'public.is_admin(): definer, keyed on auth.uid() and role = admin', 'intact',
         (select case when count(*) = 1 and bool_and(prosecdef
                    and code ~* 'from\s+public\.profiles\s+where\s+id\s*=\s*auth\.uid\(\)\s+and\s+role\s*=\s*''admin''')
                      then 'intact' else 'WEAKENED' end
            from fn where proname = 'is_admin')
  union all
  select 23, 'schema public: no CREATE for PUBLIC / anon / authenticated', 'none',
         (select case when has_schema_privilege('public', 'public', 'create')
                        or has_schema_privilege('anon', 'public', 'create')
                        or has_schema_privilege('authenticated', 'public', 'create')
                      then 'CREATE GRANTED' else 'none' end)
  union all
  select 24, 'Package 1 close path intact (single signature)', 'p_contract_id uuid, p_note text',
         (select string_agg(args, ' | ') from fn where proname = 'close_rental_contract')
  union all
  select 25, 'profile_suspension_holds: RLS on, no policies, closed to API roles, FK to profiles (cascade), same owner',
         'rls=on|policies=0|api=none|fk=cascade|owner=ok',
         (select format('rls=%s|policies=%s|api=%s|fk=%s|owner=%s',
                   case when c.relrowsecurity then 'on' else 'OFF' end,
                   (select count(*) from pg_policies
                     where schemaname = 'public' and tablename = 'profile_suspension_holds'),
                   case when has_table_privilege('public', c.oid, 'select,insert,update,delete,truncate,references,trigger')
                          or has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
                          or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate,references,trigger')
                        then 'OPEN' else 'none' end,
                   coalesce((select string_agg(case when k.confrelid = 'public.profiles'::regclass and k.confdeltype = 'c'
                                                    then 'cascade' else 'OTHER' end, ',')
                               from pg_constraint k where k.conrelid = c.oid and k.contype = 'f'), 'MISSING'),
                   case when c.relowner = (select o.relowner from pg_class o where o.oid = 'public.profiles'::regclass)
                        then 'ok' else 'OTHER' end)
            from pg_class c where c.oid = to_regclass('public.profile_suspension_holds'))
  union all
  select 26, 'hold trigger on profiles: table, function, enabled, timing, events, column',
         'public.profiles|public.track_profile_suspension_hold|O|AFTER|ROW|UPDATE|account_status|none|x1',
         (select line from trg_line where tgname = 'profiles_zz_track_suspension_hold')
  union all
  select 27, 'hold trigger function: definer, path, ignores deletion-flow writes and non-admin clients, holds on suspend, releases on active',
         'definer|search_path=pg_catalog, pg_temp|intact|x1',
         (select coalesce(string_agg(format('%s|%s|%s', sec, config,
                    case when code ~* 'if\s+coalesce\(current_setting\(''lend\.account_deletion_write'',\s*true\),\s*''''\)\s*=\s*''on''\s+then\s+return\s+null\s*;'
                          and code ~* 'if\s+auth\.uid\(\)\s+is\s+not\s+null\s+and\s+not\s+public\.is_admin\(\)\s+then\s+return\s+null\s*;'
                          and code ~* 'if\s+new\.account_status\s*=\s*''suspended''\s+then\s+insert\s+into\s+public\.profile_suspension_holds'
                          and code ~* 'elsif\s+new\.account_status\s*=\s*''active''\s+then\s+delete\s+from\s+public\.profile_suspension_holds'
                         then 'intact' else 'WEAKENED' end), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'track_profile_suspension_hold')
  union all
  select 28, 'request_account_deletion: definer, path, P0070–P0072 + P0130–P0133 rules kept, status write flagged as self-serve',
         '|definer|search_path=pg_catalog, pg_temp|rules-kept|flagged|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s|%s', args, sec, config,
                    case when (select bool_and(code ~ ('errcode\s*=\s*''' || e || ''''))
                                 from unnest(array['P0070','P0071','P0072','P0130','P0131','P0132','P0133']) e)
                          and code ~* 'from\s+public\.profiles\s+p\s+where\s+p\.id\s*=\s*v_uid\s+for\s+update\s*;'
                         then 'rules-kept' else 'RULES CHANGED' end,
                    case when code ~* 'perform\s+set_config\(''lend\.account_deletion_write'',\s*''on'',\s*true\)\s*;\s*update\s+public\.profiles\s+p\s+set\s+deletion_requested_at\s*=\s*coalesce\(p\.deletion_requested_at,\s*now\(\)\),\s*account_status\s*=\s*''suspended'',\s*updated_at\s*=\s*now\(\)\s+where\s+p\.id\s*=\s*v_uid\s*;\s*perform\s+set_config\(''lend\.account_deletion_write'',\s*''off'',\s*true\)\s*;'
                         then 'flagged' else 'NOT FLAGGED' end), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'request_account_deletion')
  union all
  select 29, 'cancel_account_deletion: definer, path, locks the row, restores active ONLY without a hold, status write flagged',
         '|definer|search_path=pg_catalog, pg_temp|hold-aware|flagged|x1',
         (select coalesce(string_agg(format('%s|%s|%s|%s|%s', args, sec, config,
                    case when code ~* 'perform\s+1\s+from\s+public\.profiles\s+p\s+where\s+p\.id\s*=\s*v_uid\s+for\s+update\s*;\s*v_held\s*:=\s*exists\s*\(\s*select\s+1\s+from\s+public\.profile_suspension_holds\s+h\s+where\s+h\.user_id\s*=\s*v_uid\s*\)\s*;'
                          and code ~* 'account_status\s*=\s*case\s+when\s+v_held\s+then\s+''suspended''::public\.account_status\s+else\s+''active''::public\.account_status\s+end'
                          and code !~* 'account_status\s*=\s*''active''\s*[,;]'
                         then 'hold-aware' else 'ALWAYS ACTIVE' end,
                    case when code ~* 'perform\s+set_config\(''lend\.account_deletion_write'',\s*''on'',\s*true\)\s*;\s*update\s+public\.profiles\s+p'
                          and code ~* 'and\s+p\.deletion_requested_at\s+is\s+not\s+null\s*;\s*perform\s+set_config\(''lend\.account_deletion_write'',\s*''off'',\s*true\)\s*;'
                         then 'flagged' else 'NOT FLAGGED' end), ' ;; ') || '|x' || count(*), 'MISSING')
            from fn where proname = 'cancel_account_deletion')
  union all
  select 30, 'holds are consistent: every account suspended without a deletion marker is held; no hold on a non-suspended account',
         'unheld=0|stray=0',
         (select format('unheld=%s|stray=%s',
                   (select count(*) from public.profiles p
                     where p.account_status = 'suspended' and p.deletion_requested_at is null
                       and not exists (select 1 from public.profile_suspension_holds h where h.user_id = p.id)),
                   (select count(*) from public.profile_suspension_holds h
                      join public.profiles p on p.id = h.user_id
                     where p.account_status <> 'suspended')))
  union all
  select 31, 'trigger functions WITHOUT their own search_path on tables written by the hardened functions (they inherit pg_catalog, pg_temp)',
         'set_updated_at',
         (select coalesce(string_agg(distinct p.proname::text, ',' order by p.proname::text), '(none)')
            from pg_trigger t join pg_proc p on p.oid = t.tgfoid
           where not t.tgisinternal
             and t.tgrelid in ('public.profiles'::regclass, 'public.renter_otp_challenges'::regclass,
                               'public.notifications'::regclass, to_regclass('public.profile_suspension_holds'))
             and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg
                              where cfg like 'search_path=%'))
  union all
  select 32, 'installed function bodies are byte-identical to the reviewed migration source (md5 of pg_proc.prosrc, line-ending insensitive)',
         'identical x10',
         (select coalesce(string_agg(e.proname, ',' order by e.proname) filter (where not e.matches), 'identical') || ' x' || count(*)
            from (select v.proname,
                         exists (select 1 from fn f
                                  where f.proname = v.proname
                                    and md5(replace(f.prosrc, E'\r', '')) = v.body_md5) as matches
                    from (values ('assert_customer_active', '88d2261d31bd9f5ff55c763931e68995'),
                         ('guard_suspended_customer_invoice', '7b7e3f8f5dd4242b07a9177b476ce3a2'),
                         ('guard_suspended_customer_contract', '8bf98f4e3aede09dd2dcdc5579566622'),
                         ('guard_suspended_customer_note', '625029222aaf293b1ab612043a431feb'),
                         ('guard_suspended_customer_otp', '8f66b97205819dd6c1e196a8e1663b96'),
                         ('lookup_renter_by_mobile', 'b487498a3567221214f90c99a6ab5766'),
                         ('merchant_start_renter_otp', '6b264ee3e4658810e0583527cb3cb4dc'),
                         ('track_profile_suspension_hold', 'ee62f5addbed24727e0300db6f698c8b'),
                         ('request_account_deletion', 'bd7caeb1906caa8f02b4b8e85bc25820'),
                         ('cancel_account_deletion', '6546fe38cbce6569c8af3a957d010a08')) v(proname, body_md5)) e)
)
select item, expected, actual, result from (
  select ord, item, expected, coalesce(actual, '(null)') as actual,
         case when expected is not distinct from actual then 'OK' else 'FAIL' end as result
    from checks
  union all
  select 900, 'customer accounts currently suspended (informational — no existing row was modified)', '-',
         (select count(*)::text from public.profiles where role = 'customer' and account_status = 'suspended'),
         'INFO'
  union all
  select 901, 'administrator holds recorded (informational — backfilled for accounts suspended without a deletion marker)', '-',
         (select count(*)::text from public.profile_suspension_holds),
         'INFO'
  union all
  select 902, 'accounts in the self-serve deletion grace window (informational — not held; re-issue the suspension to hold one)', '-',
         (select count(*)::text from public.profiles where deletion_requested_at is not null),
         'INFO'
) report
order by ord;
