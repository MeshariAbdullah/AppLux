#!/usr/bin/env python3
"""Apply-script matrix + mutation tests for migration 20260502130800 (LOCAL replica only).

  1. build a data-bearing replica of the state the script expects:
       supabase/tests/replica/build_replica.sh mx_tpl68 20260502130700 --history --marker
       sudo -u postgres psql -d mx_tpl68 -f - < supabase/tests/replica/apply_matrix_fixture.sql
  2. run:
       python3 supabase/tests/replica/apply_matrix_20260502130800.py \
           supabase/maintenance/apply_20260502130800_sql_editor.sql mx_tpl68

usage: apply_matrix_20260502130800.py <apply_script.sql> <template_db> [--only NAME_SUBSTR] [--prefix dbprefix]
Every case runs on a FRESH copy of the template. For an expected abort the
whole database fingerprint (catalog + rows + history) must be unchanged.
Each case runs in two client modes: 'psql' (statement by statement, keeps
going after an error) and 'batch' (the whole file as ONE simple-query
message, the way a SQL editor submits it)."""
import subprocess, sys, re, time

APPLY, TPL = sys.argv[1], sys.argv[2]
ONLY = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else None
PREFIX = sys.argv[sys.argv.index('--prefix') + 1] if '--prefix' in sys.argv else 'mx'
script = open(APPLY, encoding='utf-8').read()

def run(args, inp=None):
    r = subprocess.run(args, input=inp, capture_output=True, text=True)
    return (r.stdout or '') + (r.stderr or '')

def psql(db, sql):
    return run(['sudo', '-u', 'postgres', 'psql', '-X', '-At', '-d', db, '-f', '-'], sql).strip()

def fresh(db):
    run(['sudo', '-u', 'postgres', 'psql', '-X', '-q', '-c', f'drop database if exists {db}'])
    for _ in range(8):
        out = run(['sudo', '-u', 'postgres', 'createdb', '-T', TPL, db])
        if 'ERROR' not in out and 'error' not in out:
            break
        time.sleep(2)
    else:
        raise SystemExit(f'could not create {db}: {out}')
    run(['sudo', '-u', 'postgres', 'psql', '-X', '-q', '-c',
         f'alter database {db} set search_path = "$user", public, extensions'])

FP = r"""
select md5(concat_ws('#',
  (select coalesce(string_agg(version || ':' || coalesce(name,''), ',' order by version), '') from supabase_migrations.schema_migrations),
  (select coalesce(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text,'') || p.proowner::text, ',' order by p.oid::regprocedure::text), '')
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f','p')),
  (select coalesce(string_agg(pg_get_triggerdef(t.oid) || t.tgenabled, ',' order by t.tgrelid::regclass::text, t.tgname), '')
     from pg_trigger t where not t.tgisinternal),
  (select coalesce(string_agg(schemaname || tablename || policyname || cmd || roles::text || coalesce(qual,'') || coalesce(with_check,''), ',' order by schemaname, tablename, policyname), '') from pg_policies),
  (select coalesce(string_agg(c.relname || coalesce(c.relacl::text,'') || c.relrowsecurity || c.relforcerowsecurity, ',' order by c.relname), '')
     from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S')),
  (select coalesce(string_agg(attrelid::regclass::text || attname || attnotnull, ',' order by attrelid::regclass::text, attnum), '')
     from pg_attribute where attnum > 0 and not attisdropped and attrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r')),
  (select coalesce(nspacl::text, '') from pg_namespace where nspname = 'public'),
  (select coalesce(md5(string_agg(p::text, ',' order by id)), '') from public.profiles p),
  (select coalesce(md5(string_agg(i::text, ',' order by id)), '') from public.rental_invoices i),
  (select coalesce(md5(string_agg(c::text, ',' order by id)), '') from public.rental_contracts c),
  (select coalesce(md5(string_agg(n::text, ',' order by id)), '') from public.promissory_notes n),
  (select coalesce(md5(string_agg(e::text, ',' order by user_id)), '') from public.rental_eligibility e),
  (select count(*) from public.renter_otp_challenges), (select count(*) from public.contract_events), (select count(*) from public.notifications),
  (select coalesce((select string_agg(env, ',') from public.environment_marker), 'NO-MARKER'))
));
"""
FP_NOMARKER = FP.replace("(select coalesce((select string_agg(env, ',') from public.environment_marker), 'NO-MARKER'))", "'NO-MARKER'")

MARK = "-- ---------------------------------------------------------------------\n-- Record the migration (CLI-compatible; atomic with the change above)"
assert script.count(MARK) == 1, 'record-migration marker not found exactly once'

def inside(sql):            # extra SQL executed INSIDE the transaction, after the migration body
    return script.replace(MARK, sql.strip() + "\n\n" + MARK, 1)

def swap(a, b):             # exact text sabotage of the script
    assert script.count(a) == 1, f'swap anchor found {script.count(a)}x: {a[:70]!r}'
    return script.replace(a, b, 1)

def cut(a):
    return swap(a, '')

def multi(pairs):           # several exact text sabotages at once
    out = script
    for a, b in pairs:
        assert out.count(a) == 1, f'multi anchor found {out.count(a)}x: {a[:70]!r}'
        out = out.replace(a, b, 1)
    return out

def first(regex, flags=re.S):
    m = re.search(regex, script, flags)
    assert m, f'regex not found: {regex[:70]}'
    return m.group(0)

NOOP_P0100 = """create or replace function public.guard_profile_privileged_columns() returns trigger
language plpgsql set search_path = public as $x$ begin return new; end $x$;"""
WEAK_P0100 = """create or replace function public.guard_profile_privileged_columns() returns trigger
language plpgsql set search_path = public as $x$
begin
  if new.role is distinct from old.role then
    if current_user in ('anon', 'authenticated') and not public.is_admin() then
      raise exception 'changing role is not allowed' using errcode = 'P0100';
    end if;
  end if;
  return new;
end $x$;"""

cases = []
def case(name, expect, regex, prep='', mutated=None, no_marker_fp=False):
    cases.append(dict(name=name, expect=expect, regex=regex, prep=prep, script=mutated or script, nomarker=no_marker_fp))

# ---- the four scenarios the Product Owner named ---------------------------------------------
case('A1 fresh 68-migration replica: successful application', 'commit', r'')
case('A2 duplicate execution (run twice)', 'abort', r'ABORT: migration 20260502130800 is already recorded as applied',
     prep='__APPLY_FIRST__')
case('A3 incorrect history count: 67 rows (one missing)', 'abort', r'ABORT: expected exactly 68 migration-history rows in total, found 67',
     prep="delete from supabase_migrations.schema_migrations where version = '20260502130700';")
case('A4 incorrect history count: 69 rows (unrelated extra)', 'abort', r'ABORT: expected exactly 68 migration-history rows in total, found 69',
     prep="insert into supabase_migrations.schema_migrations (version, name) values ('20990101000000', 'rogue');")
case('A5 68 rows but wrong chain (one replaced)', 'abort', r'ABORT: migration history does not match the expected chain .*missing: 20260502130700; unexpected: 20990101000000',
     prep="update supabase_migrations.schema_migrations set version = '20990101000000' where version = '20260502130700';")
case('A6 missing staging marker (table absent)', 'abort', r'ABORT: environment_marker is MISSING',
     prep='drop table public.environment_marker;', no_marker_fp=True)
case('A7 marker says production', 'abort', r'ABORT: environment_marker is production',
     prep="update public.environment_marker set env = 'production';")
case('A8 marker table empty', 'abort', r'ABORT: environment_marker is MISSING',
     prep='delete from public.environment_marker;')
case('A9 marker has two rows', 'abort', r'ABORT: environment_marker is staging \(2 row',
     prep="insert into public.environment_marker (env, note) values ('staging', 'dup');")
# ---- other preflight conditions --------------------------------------------------------------
case('B1 pre-existing helper function (drift)', 'abort', r'ABORT: objects of this migration already exist .*assert_customer_active',
     prep="create function public.assert_customer_active(p_user_id uuid, p_action text default null) returns void language sql as 'select';")
case('B2 pre-existing trigger with a guard name', 'abort', r'ABORT: objects of this migration already exist .*trigger rental_invoices_a0_guard_suspended_customer',
     prep="create trigger rental_invoices_a0_guard_suspended_customer before insert on public.rental_invoice_items for each row execute function public.set_updated_at();")
case('B3 CREATE on schema public granted to authenticated', 'abort', r'ABORT: PUBLIC / anon / authenticated hold CREATE on schema public',
     prep='grant create on schema public to authenticated;')
case('B4 CREATE on schema public granted to PUBLIC', 'abort', r'ABORT: PUBLIC / anon / authenticated hold CREATE on schema public',
     prep='grant create on schema public to public;')
case('B5 extra overload of lookup_renter_by_mobile', 'abort', r'ABORT: unexpected signatures for the RPCs this migration replaces',
     prep="create function public.lookup_renter_by_mobile(p_mobile text, p_x int) returns int language sql as 'select 1';")
case('B6 merchant_start_renter_otp missing', 'abort', r'ABORT: unexpected signatures for the RPCs this migration replaces',
     prep='drop function public.merchant_start_renter_otp(text, text);')
case('B7 executed by a role that does not own the tables', 'abort', r'ABORT: run this script as the owner of the gated tables',
     prep="do $x$ begin create role mx_other_owner; exception when duplicate_object then null; end $x$; alter table public.promissory_notes owner to mx_other_owner;")
# ---- gate: sabotage of the migration body (must abort BEFORE commit) ---------------------------
case('C1 helper without the FOR SHARE lock', 'abort', r'\[5\] status helper body',
     mutated=swap("   where p.id = p_user_id\n     for share;", "   where p.id = p_user_id;"))
case('C2 helper fails OPEN when the profile is unreadable', 'abort', r'\[5\] status helper body[\s\S]*self-test: an unreadable profile must fail closed',
     mutated=swap(first(r"  if not found then\n    -- Fail closed.*?  end if;\n"), ""))
case('C3 helper raises a different SQLSTATE for suspended', 'abort', r'\[5\] status helper body[\s\S]*self-test: a suspended customer must raise P0101',
     mutated=swap("      'Customer account is suspended — new rental obligations are not permitted (%)',\n      coalesce(p_action, 'rental')\n      using errcode = 'P0101';",
                  "      'Customer account is suspended — new rental obligations are not permitted (%)',\n      coalesce(p_action, 'rental')\n      using errcode = 'P0001';"))
case('C4 helper never raises for suspended (logic inverted)', 'abort', r'self-test: a suspended customer must raise P0101',
     mutated=swap("  if v_status = 'suspended' then\n    raise exception\n      'Customer account is suspended", "  if v_status = 'suspended' and false then\n    raise exception\n      'Customer account is suspended"))
case('C5 helper left executable (revokes removed)', 'abort', r'\[6\] status helper is internal',
     mutated=swap("revoke all on function public.assert_customer_active(uuid, text) from public;\nrevoke all on function public.assert_customer_active(uuid, text) from anon, authenticated;", ""))
case('C6 helper re-granted to authenticated', 'abort', r'\[6\] status helper is internal',
     mutated=inside('grant execute on function public.assert_customer_active(uuid, text) to authenticated;'))
case('C7 helper as SECURITY INVOKER', 'abort', r'\[4\] status helper',
     mutated=inside('alter function public.assert_customer_active(uuid, text) security invoker;'))
case('C8 helper search_path = public', 'abort', r'\[4\] status helper',
     mutated=inside('alter function public.assert_customer_active(uuid, text) set search_path = public;'))
case('C9 invoice guard bound to the WRONG table', 'abort', r'\[7\] guard trigger rental_invoices',
     mutated=multi([("create trigger rental_invoices_a0_guard_suspended_customer\n  before insert or update on public.rental_invoices",
                     "create trigger rental_invoices_a0_guard_suspended_customer\n  before insert or update on public.rental_invoice_items"),
                    ("comment on trigger rental_invoices_a0_guard_suspended_customer on public.rental_invoices is",
                     "comment on trigger rental_invoices_a0_guard_suspended_customer on public.rental_invoice_items is")]))
case('C10 invoice guard AFTER instead of BEFORE', 'abort', r'\[7\] guard trigger rental_invoices',
     mutated=swap("create trigger rental_invoices_a0_guard_suspended_customer\n  before insert or update on public.rental_invoices",
                  "create trigger rental_invoices_a0_guard_suspended_customer\n  after insert or update on public.rental_invoices"))
case('C11 invoice guard points at another function', 'abort', r'\[7\] guard trigger rental_invoices',
     mutated=swap("  for each row execute function public.guard_suspended_customer_invoice();", "  for each row execute function public.set_updated_at();"))
case('C12 contract guard INSERT only (no UPDATE)', 'abort', r'\[8\] guard trigger rental_contracts',
     mutated=swap("create trigger rental_contracts_a0_guard_suspended_customer\n  before insert or update on public.rental_contracts",
                  "create trigger rental_contracts_a0_guard_suspended_customer\n  before insert on public.rental_contracts"))
case('C13 contract guard with a column list', 'abort', r'\[8\] guard trigger rental_contracts',
     mutated=swap("create trigger rental_contracts_a0_guard_suspended_customer\n  before insert or update on public.rental_contracts",
                  "create trigger rental_contracts_a0_guard_suspended_customer\n  before insert or update of status on public.rental_contracts"))
case('C14 contract guard with a WHEN clause', 'abort', r'\[8\] guard trigger rental_contracts',
     mutated=swap("  before insert or update on public.rental_contracts\n  for each row execute function public.guard_suspended_customer_contract();",
                  "  before insert or update on public.rental_contracts\n  for each row when (new.status = 'active') execute function public.guard_suspended_customer_contract();"))
case('C15 contract guard per STATEMENT', 'abort', r'\[8\] guard trigger rental_contracts',
     mutated=swap("  before insert or update on public.rental_contracts\n  for each row execute function public.guard_suspended_customer_contract();",
                  "  before insert or update on public.rental_contracts\n  for each statement execute function public.guard_suspended_customer_contract();"))
case('C16 note guard never created', 'abort', r'\[9\] guard trigger promissory_notes',
     mutated=multi([(first(r"create trigger promissory_notes_a0_guard_suspended_customer\n.*?;\n"), ""),
                    (first(r"comment on trigger promissory_notes_a0_guard_suspended_customer on public\.promissory_notes is\n.*?;\n"), "")]))
case('C17 otp guard DISABLED after creation', 'abort', r'\[10\] guard trigger renter_otp_challenges',
     mutated=inside('alter table public.renter_otp_challenges disable trigger renter_otp_challenges_a0_guard_suspended_customer;'))
case('C18 invoice guard DISABLED after creation', 'abort', r'\[7\] guard trigger rental_invoices',
     mutated=inside('alter table public.rental_invoices disable trigger rental_invoices_a0_guard_suspended_customer;'))
case('C19 a second trigger with a guard name on another table', 'abort', r'\[8\] guard trigger rental_contracts',
     mutated=inside('create trigger rental_contracts_a0_guard_suspended_customer before insert on public.rental_invoice_items for each row execute function public.set_updated_at();'))
case('C20 another BEFORE trigger sorts ahead of the guard', 'abort', r'\[11\] guards fire FIRST',
     mutated=inside('create trigger rental_invoices_a00_first before insert or update on public.rental_invoices for each row execute function public.set_updated_at();'))
case('C21 guard function loses SECURITY DEFINER', 'abort', r'\[12\] guard trigger functions',
     mutated=inside('alter function public.guard_suspended_customer_contract() security invoker;'))
case('C22 guard function search_path = public', 'abort', r'\[12\] guard trigger functions',
     mutated=inside('alter function public.guard_suspended_customer_note() set search_path = public;'))
case('C23 lookup_renter_by_mobile not gated', 'abort', r'\[13\] lookup_renter_by_mobile',
     mutated=swap("  if v_customer is not null then\n    perform public.assert_customer_active(v_customer, 'renter_lookup');\n  end if;", ""))
case('C24 merchant_start_renter_otp not gated', 'abort', r'\[14\] merchant_start_renter_otp',
     mutated=swap("  perform public.assert_customer_active(v_customer, 'renter_verification');\n\n  -- Light throttle", "  -- Light throttle"))
case('C25 lookup search_path without pg_temp pinned', 'abort', r'\[13\] lookup_renter_by_mobile',
     mutated=inside('alter function public.lookup_renter_by_mobile(text) set search_path = public;'))
case('C26 RPC EXECUTE revoked from authenticated (RPC broken)', 'abort', r'\[15\] the four replaced RPCs stay callable',
     mutated=inside('revoke execute on function public.lookup_renter_by_mobile(text) from public, authenticated;'))
case('C27 function owned by another role', 'abort', r'\[16\] all ten functions owned',
     mutated=inside("do $x$ begin create role mx_other_owner; exception when duplicate_object then null; end $x$; alter function public.guard_suspended_customer_otp() owner to mx_other_owner;"))
case('C28 profiles FORCE ROW LEVEL SECURITY', 'abort', r'\[17\] public\.profiles: row security not FORCED',
     mutated=inside('alter table public.profiles force row level security;'))
case('C29 gated column made nullable', 'abort', r'\[18\] gated customer columns are NOT NULL',
     mutated=inside('alter table public.promissory_notes alter column customer_user_id drop not null;'))
case('C30 P0100 trigger DISABLED', 'abort', r'\[19\] P0100 trigger',
     mutated=inside('alter table public.profiles disable trigger profiles_guard_privileged_columns;'))
case('C31 P0100 trigger recreated without the account_status WHEN clause', 'abort', r'\[20\] P0100 trigger WHEN clause',
     mutated=inside('drop trigger profiles_guard_privileged_columns on public.profiles; create trigger profiles_guard_privileged_columns before update on public.profiles for each row when (old.role is distinct from new.role) execute function public.guard_profile_privileged_columns();'))
case('C32 P0100 FUNCTION replaced by a no-op (trigger DDL untouched)', 'abort', r'\[21\] P0100 FUNCTION BODY',
     mutated=inside(NOOP_P0100))
case('C33 P0100 FUNCTION no longer guards account_status', 'abort', r'\[21\] P0100 FUNCTION BODY',
     mutated=inside(WEAK_P0100))
case('C34 P0100 trigger re-pointed at another function', 'abort', r'\[19\] P0100 trigger',
     mutated=inside('drop trigger profiles_guard_privileged_columns on public.profiles; create trigger profiles_guard_privileged_columns before update on public.profiles for each row when (old.role is distinct from new.role or old.account_status is distinct from new.account_status) execute function public.set_updated_at();'))
case('C35 is_admin() returns true for everyone', 'abort', r'\[22\] public\.is_admin\(\)',
     mutated=inside("create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $x$ select true $x$;"))
case('C36 CREATE on public granted during the migration', 'abort', r'\[23\] schema public',
     mutated=inside('grant create on schema public to authenticated;'))
case('C37 history row recorded under a wrong name', 'abort', r'\[2\] 130800 recorded',
     mutated=swap("values ('20260502130800', 'customer_suspension_enforcement');", "values ('20260502130800', 'wrong_name');"))
case('C38 an extra history row slipped in', 'abort', r'\[1\] migration history: total rows',
     mutated=inside("insert into supabase_migrations.schema_migrations (version, name) values ('20990101000000', 'rogue');"))
# ---- gate: collateral changes caught by the baseline fingerprints -------------------------------
case('D1 an RLS policy dropped', 'abort', r'RLS policies changed',
     mutated=inside('drop policy profiles_self_select on public.profiles;'))
case('D2 a table grant added', 'abort', r'table / sequence grants or RLS flags changed',
     mutated=inside('grant insert on public.rental_contracts to authenticated;'))
case('D3 RLS disabled on a table', 'abort', r'table / sequence grants or RLS flags changed',
     mutated=inside('alter table public.rental_eligibility disable row level security;'))
case('D4 an unrelated function changed', 'abort', r'a function outside this migration changed',
     mutated=inside("create or replace function public.set_updated_at() returns trigger language plpgsql as $x$ begin return new; end $x$;"))
case('D5 an unrelated trigger dropped', 'abort', r'a trigger outside this migration changed',
     mutated=inside('drop trigger rental_invoices_eligibility_guard on public.rental_invoices;'))
case('D6 profile rows modified', 'abort', r'profiles rows changed',
     mutated=inside("update public.profiles set account_status = 'active' where account_status = 'suspended';"))
case('D7 invoice rows modified', 'abort', r'rental_invoices rows changed',
     mutated=inside("update public.rental_invoices set status = 'cancelled' where status = 'issued';"))
case('D8 contract rows modified', 'abort', r'rental_contracts rows changed',
     mutated=inside("update public.rental_contracts set handover_at = now() where status = 'active';"))
case('D9 eligibility rows modified', 'abort', r'rental_eligibility rows changed',
     mutated=inside('update public.rental_eligibility set used_amount = 0;'))
case('D10 note rows deleted', 'abort', r'promissory_notes rows changed',
     mutated=inside('delete from public.promissory_notes;'))
case('D11 audit rows inserted', 'abort', r'notifications rows changed',
     mutated=inside("insert into public.notifications (user_id, type) select id, 'offer_issued' from public.profiles limit 1;"))

# ---- suspension holds / deletion-flow integrity ------------------------------------------------
case('B8 pre-existing hold table (drift)', 'abort', r'ABORT: objects of this migration already exist .*table public\.profile_suspension_holds',
     prep='create table public.profile_suspension_holds (user_id uuid primary key);')
case('B9 request_account_deletion overloaded', 'abort', r'ABORT: unexpected signatures for the RPCs this migration replaces',
     prep="create function public.request_account_deletion(p_x int) returns void language sql as 'select';")
case('B10 pre-existing trigger with the hold-trigger name', 'abort', r'ABORT: objects of this migration already exist .*trigger profiles_zz_track_suspension_hold',
     prep='create trigger profiles_zz_track_suspension_hold before insert on public.rental_invoice_items for each row execute function public.set_updated_at();')
case('E1 hold trigger never created', 'abort', r'\[26\] hold trigger on profiles',
     mutated=multi([(first(r"create trigger profiles_zz_track_suspension_hold\n.*?;\n"), ""),
                    (first(r"comment on trigger profiles_zz_track_suspension_hold on public\.profiles is\n.*?;\n"), "")]))
case('E2 hold trigger DISABLED', 'abort', r'\[26\] hold trigger on profiles',
     mutated=inside('alter table public.profiles disable trigger profiles_zz_track_suspension_hold;'))
case('E3 hold trigger without the account_status column list', 'abort', r'\[26\] hold trigger on profiles',
     mutated=swap("  after update of account_status on public.profiles\n  for each row execute function public.track_profile_suspension_hold();",
                  "  after update on public.profiles\n  for each row execute function public.track_profile_suspension_hold();"))
case('E4 hold trigger BEFORE instead of AFTER', 'abort', r'\[26\] hold trigger on profiles',
     mutated=swap("  after update of account_status on public.profiles\n  for each row execute function public.track_profile_suspension_hold();",
                  "  before update of account_status on public.profiles\n  for each row execute function public.track_profile_suspension_hold();"))
case('E5 hold function treats deletion-flow writes as admin writes', 'abort', r'\[27\] hold trigger function',
     mutated=swap(first(r"  if coalesce\(current_setting\('lend\.account_deletion_write', true\), ''\) = 'on' then\n    return null;\n  end if;\n"), ""))
case('E6 hold function lets any signed-in client create / release holds', 'abort', r'\[27\] hold trigger function',
     mutated=swap(first(r"  if auth\.uid\(\) is not null and not public\.is_admin\(\) then\n    return null;\n  end if;\n"), ""))
case('E7 hold function never releases on reactivation', 'abort', r'\[27\] hold trigger function',
     mutated=swap("  elsif new.account_status = 'active' then\n    delete from public.profile_suspension_holds h where h.user_id = new.id;\n", ""))
case('E8 cancel_account_deletion always restores active (legacy behaviour)', 'abort', r'\[29\] cancel_account_deletion',
     mutated=swap("         account_status        = case when v_held then 'suspended'::public.account_status\n                                      else 'active'::public.account_status end,",
                  "         account_status        = 'active',"))
case('E9 cancel_account_deletion without the row lock', 'abort', r'\[29\] cancel_account_deletion',
     mutated=swap("  perform 1 from public.profiles p where p.id = v_uid for update;\n", ""))
case('E10 request_account_deletion does not flag its status write', 'abort', r'\[28\] request_account_deletion',
     mutated=swap("  perform set_config('lend.account_deletion_write', 'on', true);\n  update public.profiles p\n     set deletion_requested_at = coalesce(p.deletion_requested_at, now()),",
                  "  update public.profiles p\n     set deletion_requested_at = coalesce(p.deletion_requested_at, now()),"))
case('E11 request_account_deletion loses a business rule (P0130)', 'abort', r'\[28\] request_account_deletion',
     mutated=swap("    raise exception 'Account has an active rental contract'\n      using errcode = 'P0130';", "    null;"))
case('E12 backfill of existing admin suspensions removed', 'abort', r'\[30\] holds are consistent',
     mutated=swap(first(r"insert into public\.profile_suspension_holds \(user_id\)\nselect p\.id\n.*?on conflict \(user_id\) do nothing;\n"), ""))
case('E13 a hold recorded for an ACTIVE account', 'abort', r'\[30\] holds are consistent',
     mutated=inside("insert into public.profile_suspension_holds (user_id) select id from public.profiles where account_status = 'active' limit 1;"))
case('E14 hold table readable by authenticated', 'abort', r'\[25\] profile_suspension_holds',
     mutated=inside('grant select on public.profile_suspension_holds to authenticated;'))
case('E15 hold table without row security', 'abort', r'\[25\] profile_suspension_holds',
     mutated=inside('alter table public.profile_suspension_holds disable row level security;'))
case('E16 hold table with a policy', 'abort', r'\[25\] profile_suspension_holds',
     mutated=inside('create policy holds_open on public.profile_suspension_holds for select using (true);'))
case('E17 hold function loses SECURITY DEFINER', 'abort', r'\[27\] hold trigger function',
     mutated=inside('alter function public.track_profile_suspension_hold() security invoker;'))
case('E18 a trigger function without its own search_path on a table the hardened RPCs write', 'abort', r'\[31\] trigger functions WITHOUT their own search_path',
     prep="create function public.hosted_only_trg() returns trigger language plpgsql as $x$ begin return new; end $x$; create trigger zz_hosted_only after insert on public.notifications for each row execute function public.hosted_only_trg();")
case('E19 auth.uid() that only resolves with public on the search_path', 'abort', r'self-test: auth\.uid\(\) / canonicalize_saudi_mobile must work under search_path = pg_catalog, pg_temp',
     prep="create or replace function auth.uid() returns uuid language sql stable as $x$ select id from profiles where false $x$;")
case('E20 deletion RPC EXECUTE revoked from authenticated (RPC broken)', 'abort', r'\[15\] the four replaced RPCs stay callable',
     mutated=inside('revoke execute on function public.cancel_account_deletion() from public, authenticated;'))

# ---- byte-level pin of the function bodies (predicates the structural checks do not spell out) ----
case('F1 invoice guard without the re-pointing clause', 'abort', r'\[32\] installed function bodies',
     mutated=swap("     and (tg_op = 'INSERT' or old.status not in ('issued', 'viewed') or v_repointed) then",
                  "     and (tg_op = 'INSERT' or old.status not in ('issued', 'viewed')) then"))
case('F2 contract guard without the re-open clause', 'abort', r'\[32\] installed function bodies',
     mutated=swap("     and (old.status not in ('pending', 'active')\n          or new.customer_user_id is distinct from old.customer_user_id) then",
                  "     and (new.customer_user_id is distinct from old.customer_user_id) then"))
case('F3 note guard without the signature clause', 'abort', r'\[32\] installed function bodies',
     mutated=swap("  if (new.status = 'signed' and old.status is distinct from 'signed')\n", "  if (false)\n"))
case('F4 invoice guard ignoring the viewed state', 'abort', r'\[32\] installed function bodies',
     mutated=swap("  if new.status in ('issued', 'viewed')\n     and (tg_op = 'INSERT'", "  if new.status in ('issued')\n     and (tg_op = 'INSERT'"))
case('F5 merchant lookup role check weakened', 'abort', r'\[32\] installed function bodies',
     mutated=swap("  if v_role is null or v_role not in ('merchant', 'admin') then\n    raise exception 'Only merchants can look up renters'",
                  "  if v_role is null then\n    raise exception 'Only merchants can look up renters'"))
case('F6 contract guard also blocks closure (false positive introduced)', 'abort', r'\[32\] installed function bodies',
     mutated=swap("  if new.status = 'active' and old.status = 'pending' then", "  if new.status in ('active', 'ended') and old.status = 'pending' then"))
case('F7 a body differs only in a comment', 'abort', r'\[32\] installed function bodies',
     mutated=swap("    -- Fail closed: an unreadable status must never pass as \"active\".", "    -- reviewed text altered"))
case('G1 the whole script pasted with CRLF line endings', 'commit', r'', mutated=script.replace('\n', '\r\n'))

results = []
for n, c in enumerate(cases):
    if ONLY and ONLY not in c['name']:
        continue
    for mode in ('psql', 'batch'):
        db = f'{PREFIX}_{n}_{mode}'
        fresh(db)
        if c['prep'] == '__APPLY_FIRST__':
            run(['sudo', '-u', 'postgres', 'psql', '-X', '-d', db, '-f', '-'], script)
        elif c['prep']:
            out = psql(db, c['prep'])
            assert 'ERROR' not in out, f"prep failed for {c['name']}: {out}"
        fp_sql = FP_NOMARKER if c['nomarker'] else FP
        pre = psql(db, fp_sql)
        if mode == 'psql':
            out = run(['sudo', '-u', 'postgres', 'psql', '-X', '-d', db, '-f', '-'], c['script'])
        else:
            out = run(['sudo', '-u', 'postgres', 'psql', '-X', '-d', db, '-c', c['script']])
        post = psql(db, fp_sql)
        hist = psql(db, "select count(*) || '/' || count(*) filter (where version = '20260502130800') from supabase_migrations.schema_migrations")
        applied = hist.endswith('/1')
        if c['expect'] == 'commit':
            fails = len(re.findall(r'\|\s*FAIL\s*$', out, re.M))
            oks = len(re.findall(r'\|\s*OK\s*$', out, re.M))
            ok = applied and fails == 0 and oks >= 32 and 'ERROR' not in out
            detail = f'history={hist} report OK={oks} FAIL={fails}'
        else:
            dup_already = c['prep'] == '__APPLY_FIRST__'
            unchanged = (pre == post)
            matched = re.search(c['regex'], out) is not None
            not_applied = (hist.endswith('/1') if dup_already else not applied)
            ok = unchanged and matched and not_applied
            m = re.search(r'ERROR:\s+(.*)', out)
            detail = f"history={hist} unchanged={unchanged} msg_ok={matched} first_error={(m.group(1)[:110] if m else 'NONE')}"
        results.append((c['name'], mode, ok, detail))
        print(('PASS' if ok else 'FAIL'), '|', mode.ljust(5), '|', c['name'], '|', detail, flush=True)
        run(['sudo', '-u', 'postgres', 'psql', '-X', '-q', '-c', f'drop database if exists {db}'])

bad = [r for r in results if not r[2]]
print(f'\nSUMMARY: {len(results) - len(bad)} of {len(results)} runs behaved as required ({len(cases) if not ONLY else "filtered"} cases x 2 client modes)')
sys.exit(1 if bad else 0)
