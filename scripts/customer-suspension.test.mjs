// =====================================================================
// Customer suspension enforcement (20260502130800) — structural guards:
// the migration's shape, the generated SQL-Editor apply script (no
// drift from the migration, gate before COMMIT, strengthened
// preflight), the client mapping, the customer-shell banner, Review
// gating and locale parity.
// The behavioural proof lives in
//   supabase/tests/customer_suspension_enforcement_test.sql
//   supabase/tests/replica/suspension_race_test.sh
//   supabase/tests/replica/apply_matrix_20260502130800.py
// Run: npm run test:suspension
// =====================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const ar = JSON.parse(read('src/locales/ar.json'));
const en = JSON.parse(read('src/locales/en.json'));
const arabic = (s) => /[؀-ۿ]/.test(s);

const migration = read('supabase/migrations/20260502130800_customer_suspension_enforcement.sql');
// Comment-free SQL: no assertion below may be satisfied by comment text.
const code = migration.replace(/--[^\n]*/g, '');
const apply = read('supabase/maintenance/apply_20260502130800_sql_editor.sql');
const errors = read('src/lib/errors.ts');
const otp = read('src/lib/otp/index.ts');
const wizard = read('src/pages/merchant/MerchantRentalSession.tsx');
const layout = read('src/components/layout/AppLayout.tsx');
const banner = read('src/components/system/SuspendedAccountBanner.tsx');
const review = read('src/pages/Review.tsx');
const photos = read('src/components/review/ReceiptPhotosStep.tsx');

const count = (hay, needle) => hay.split(needle).length - 1;

test('migration: helper locks FOR SHARE, raises P0101, fails closed with P0102, is not client-executable', () => {
  assert.match(code, /create or replace function public\.assert_customer_active\(/);
  assert.match(code, /from public\.profiles p\s+where p\.id = p_user_id\s+for share;/);
  assert.match(code, /if not found then\s+raise exception[^;]*errcode = 'P0102';/);
  assert.match(code, /if v_status = 'suspended' then\s+raise exception[^;]*errcode = 'P0101';/);
  assert.match(code, /revoke all on function public\.assert_customer_active\(uuid, text\) from public;/);
  assert.match(code, /revoke all on function public\.assert_customer_active\(uuid, text\) from anon, authenticated;/);
});

test('migration: guards on every obligation table fire on every insert/update and decide from row values', () => {
  for (const [trg, table, events, fn] of [
    ['rental_invoices_a0_guard_suspended_customer', 'rental_invoices', 'insert or update', 'guard_suspended_customer_invoice'],
    ['rental_contracts_a0_guard_suspended_customer', 'rental_contracts', 'insert or update', 'guard_suspended_customer_contract'],
    ['promissory_notes_a0_guard_suspended_customer', 'promissory_notes', 'insert or update', 'guard_suspended_customer_note'],
    ['renter_otp_challenges_a0_guard_suspended_customer', 'renter_otp_challenges', 'insert', 'guard_suspended_customer_otp'],
  ]) {
    assert.match(
      code,
      new RegExp(`create trigger ${trg}\\s+before ${events} on public\\.${table}\\s+for each row execute function public\\.${fn}\\(\\);`),
      trg,
    );
  }
  // no column lists on the obligation guards: nothing can be sidestepped by the SET list
  assert.doesNotMatch(code, /a0_guard_suspended_customer\s+before insert or update of /);
  // re-pointing an open offer / contract / note, re-opening a closed contract
  assert.equal(count(code, 'new.customer_user_id is distinct from old.customer_user_id'), 3);
  assert.match(code, /if new\.status in \('pending', 'active'\)\s+and \(old\.status not in \('pending', 'active'\)/);
  // an ACTIVE rental is never trapped: receipt/handover gate only while the rental stays pending
  assert.match(code, /if old\.status = 'pending' and new\.status = 'pending' and \(/);
  // notes: creation and a new signature are gated, settlement is not
  assert.match(code, /new\.status = 'signed' and old\.status is distinct from 'signed'/);
  // merchant entry points reject before any side effect
  assert.match(code, /lookup_renter_by_mobile[\s\S]*perform public\.assert_customer_active\(v_customer, 'renter_lookup'\)/);
  assert.match(code, /merchant_start_renter_otp[\s\S]*perform public\.assert_customer_active\(v_customer, 'renter_verification'\)/);
});

test('migration: a customer cannot lift an administrator suspension through the deletion flow', () => {
  assert.match(code, /create table if not exists public\.profile_suspension_holds \(/);
  assert.match(code, /alter table public\.profile_suspension_holds enable row level security;/);
  assert.match(code, /revoke all on table public\.profile_suspension_holds from anon, authenticated;/);
  assert.doesNotMatch(code, /create policy[^;]*profile_suspension_holds/i);
  assert.match(code, /create trigger profiles_zz_track_suspension_hold\s+after update of account_status on public\.profiles/);
  // deletion functions flag their own status writes; cancel restores active only without a hold
  assert.equal(count(code, "perform set_config('lend.account_deletion_write', 'on', true);"), 2);
  assert.equal(count(code, "perform set_config('lend.account_deletion_write', 'off', true);"), 2);
  assert.match(code, /case when v_held then 'suspended'::public\.account_status\s+else 'active'::public\.account_status end/);
  assert.doesNotMatch(code, /account_status\s*=\s*'active'\s*[,;]/, 'no unconditional reactivation');
  // deletion business rules are kept
  for (const c of ['P0070', 'P0071', 'P0072', 'P0130', 'P0131', 'P0132', 'P0133']) {
    assert.ok(code.includes(`errcode = '${c}'`), c);
  }
  // backfill touches only the new table
  assert.match(code, /insert into public\.profile_suspension_holds \(user_id\)\s+select p\.id\s+from public\.profiles p\s+where p\.account_status = 'suspended'\s+and p\.deletion_requested_at is null/);
});

test('migration: definer hardening and scope', () => {
  // every function created or replaced: SECURITY DEFINER, search_path = pg_catalog, pg_temp
  assert.equal(count(code, 'create or replace function public.'), 10);
  assert.equal(count(code, 'security definer\nset search_path = pg_catalog, pg_temp\n'), 10);
  assert.doesNotMatch(code, /set search_path = (public|'')/);
  // no unqualified app/profile types or relations left in the bodies
  assert.doesNotMatch(code, /\s(from|join|into|update)\s+(profiles|rental_contracts|rental_invoices|promissory_notes|damage_cases|renter_otp_challenges|notifications|merchants)\b/);
  assert.doesNotMatch(code, /v_\w+\s+(app_role|account_status)\s*;/, 'unqualified enum type in a declaration');
  // scope: no policy change, no grant on an existing table, no auth/session change, no profile row rewrite
  assert.doesNotMatch(code, /create policy|alter policy|drop policy/i);
  assert.doesNotMatch(code, /grant\s+[^;]*\son\s+(table\s+)?public\./i);
  assert.doesNotMatch(code, /auth\.users|auth\.sessions|refresh_tokens|banned_until/i);
  assert.equal(count(code, 'update public.profiles p'), 2, 'only the two deletion functions write profiles');
});

test('apply script is generated from the migration (no drift) and gates BEFORE commit', () => {
  const generated = execFileSync('bash', ['supabase/maintenance/build_apply_20260502130800.sh', '--stdout'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(generated, apply, 'committed apply script differs from the generator output — rebuild it');
  assert.ok(apply.includes(migration), 'migration body must be embedded verbatim');

  const at = (needle) => {
    const i = apply.indexOf(needle);
    assert.ok(i >= 0, `missing: ${needle}`);
    return i;
  };
  const order = [
    at('begin isolation level repeatable read;'),
    at('do $preflight$'),
    at("select set_config('lend.apply_130800_baseline', (select to_jsonb(b)::text from ("),
    at('-- Migration 20260502130800 — verbatim'),
    at("insert into supabase_migrations.schema_migrations (version, name)\nvalues ('20260502130800', 'customer_suspension_enforcement');"),
    at('do $gate$'),
    at('\ncommit;\n'),
    apply.lastIndexOf('select item, expected, actual, result from ('),
  ];
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] < order[i], `section ${i} out of order`);
  assert.equal(count(apply, '\ncommit;\n'), 1, 'exactly one COMMIT, after the gate');
  // the gate raises (→ rollback) on any failed check
  assert.match(apply, /if coalesce\(array_length\(v_fail, 1\), 0\) > 0 then\s+raise exception E'ABORT \(nothing applied/);
  // the report is the LAST statement
  assert.match(apply.trimEnd(), /\) report\norder by ord;$/);
});

test('apply script preflight: staging marker, exactly 68 total rows, exact chain, not applied, no collisions', () => {
  assert.match(apply, /if v_env_rows <> 1 or v_env is distinct from 'staging' then/);
  assert.match(apply, /select count\(\*\) into v_total from supabase_migrations\.schema_migrations;\s+if v_total <> 68 then/);
  assert.match(apply, /raise exception 'ABORT: migration 20260502130800 is already recorded as applied\.';/);
  const expected = readdirSync(path.join(root, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.split('_')[0])
    .filter((v) => v < '20260502130800')
    .sort();
  assert.equal(expected.length, 68);
  const listed = [...apply.matchAll(/^    '(\d{14})',?$/gm)].map((m) => m[1]);
  assert.deepEqual(listed, expected, 'embedded version chain must equal the repository migrations before 130800');
  assert.match(apply, /ABORT: objects of this migration already exist/);
  assert.match(apply, /has_schema_privilege\('authenticated', 'public', 'create'\)/);
});

test('apply script checks inspect the real catalog objects, not names or comments', () => {
  // P0100: the function BODY, reached through the trigger's tgfoid
  assert.match(apply, /from pg_trigger t join fn f on f\.oid = t\.tgfoid\s+where t\.tgname = 'profiles_guard_privileged_columns'\s+and t\.tgrelid = 'public\.profiles'::regclass and not t\.tgisinternal/);
  assert.match(apply, /new\\\.account_status\\s\+is\\s\+distinct\\s\+from\\s\+old\\\.account_status/);
  // triggers: table, function, enabled state, timing, level, events, column list, WHEN
  for (const piece of [
    "cn.nspname || '.' || c.relname as rel",
    "pn.nspname || '.' || p.proname as fn",
    't.tgenabled::text as enabled',
    '(t.tgtype & 2)',
    '(t.tgtype & 4)',
    '(t.tgtype & 16)',
    'unnest(t.tgattr::int2[])',
    'when t.tgqual is null',
  ]) {
    assert.ok(apply.includes(piece), piece);
  }
  assert.ok(
    apply.includes("'public.rental_invoices|public.guard_suspended_customer_invoice|O|BEFORE|ROW|INSERT,UPDATE|(any)|none|x1'"),
  );
  // every installed function body is compared byte-for-byte (md5) with the migration source
  assert.match(apply, /md5\(replace\(f\.prosrc, E'\\r', ''\)\) = v\.body_md5/);
  assert.equal([...apply.matchAll(/\('[a-z_]+', '[0-9a-f]{32}'\)/g)].length, 20, 'ten bodies pinned (gate + report)');
  assert.doesNotMatch(apply, /create temp(orary)? table/i, 'no temporary objects');
  // function bodies are matched with comments stripped
  assert.ok(apply.includes("regexp_replace(regexp_replace(p.prosrc, '/\\*.*?\\*/', '', 'g'), '--[^\\n]*', '', 'g') as code"));
  // nothing else may change: baseline fingerprints compared inside the gate
  for (const fp of ['policies', 'relation_acls', 'other_functions', 'other_triggers', 'rpc_acls', 'rows_profiles', 'rows_contracts']) {
    assert.match(apply, new RegExp(`fp_after\\.${fp}\\s+is distinct from \\(fp_before->>'${fp}'\\)`), fp);
  }
});

test('client maps P0101 to the suspension copy on both sides', () => {
  assert.match(errors, /if \(code === 'P0101'\) return t\('errors\.customerSuspended'\);/);
  assert.match(otp, /if \(code === 'P0101'\) return new OtpError\('customer_suspended', message\);/);
  assert.match(otp, /\| 'customer_suspended'/);
  assert.match(wizard, /code === 'P0101'/);
  assert.match(wizard, /merchant\.session\.verify\.errors\.customerSuspended/);
  assert.match(wizard, /case 'customer_suspended':/);
});

test('customer shell shows the banner from the DB status and never redirects', () => {
  assert.match(layout, /<SuspendedAccountBanner \/>/);
  const merchantShell = layout.slice(layout.indexOf('export function MerchantAppLayout'));
  assert.doesNotMatch(merchantShell, /SuspendedAccountBanner/, 'merchant shell untouched');
  assert.match(banner, /profile\.account_status === 'suspended'/);
  assert.match(banner, /profile\?\.role === 'customer'/);
  assert.doesNotMatch(banner, /Navigate|navigate\(/);
  for (const key of [
    'title', 'summary', 'details', 'hide', 'noNewRentals', 'existingAccessible',
    'viewContracts', 'contactSupport', 'contactSupportFallback',
  ]) {
    assert.ok(banner.includes(`suspension.banner.${key}`), key);
  }
  assert.match(banner, /to="\/contracts"/);
});

test('Review disables accept/activate for a suspended customer but keeps rejection available', () => {
  assert.match(review, /const suspended = configured && supabaseProfile\?\.account_status === 'suspended';/);
  assert.equal((review.match(/suspended=\{suspended\}/g) || []).length, 2, 'ConfirmStep and ReceiptPhotosStep');
  assert.match(review, /if \(!allAccepted \|\| processing \|\| blocked \|\| suspended\) return;/);
  assert.match(review, /disabled=\{!allAccepted \|\| processing \|\| blocked \|\| suspended\}/);
  assert.match(review, /suspension\.review\.notice/);
  assert.match(review, /\{onRejectRequest && !processing && \(/);
  assert.match(photos, /disabled=\{suspended \|\| \(locked \? finalizing : !canConfirm\)\}/);
  assert.match(photos, /suspension\.review\.photosNotice/);
});

test('locale copy exists in Arabic and English for every new key', () => {
  const walk = (o, prefix = '') =>
    Object.entries(o).flatMap(([k, v]) =>
      typeof v === 'string' ? [[prefix + k, v]] : walk(v, prefix + k + '.'));
  const arKeys = Object.fromEntries(walk(ar.suspension, 'suspension.'));
  const enKeys = Object.fromEntries(walk(en.suspension, 'suspension.'));
  assert.deepEqual(Object.keys(arKeys), Object.keys(enKeys));
  assert.ok(Object.keys(arKeys).length >= 11);
  for (const [k, v] of Object.entries(arKeys)) assert.ok(arabic(v), `ar not arabic: ${k}`);
  for (const [k, v] of Object.entries(enKeys)) assert.ok(!arabic(v), `en has arabic: ${k}`);
  assert.ok(arabic(ar.errors.customerSuspended) && !arabic(en.errors.customerSuspended));
  assert.ok(
    arabic(ar.merchant.session.verify.errors.customerSuspended) &&
      !arabic(en.merchant.session.verify.errors.customerSuspended),
  );
  assert.match(en.suspension.banner.existingAccessible, /contracts/i);
  assert.match(en.suspension.banner.contactSupport, /support/i);
});
