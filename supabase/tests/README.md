# Database tests

SQL assertion suites run against a **local** replay of `supabase/migrations`
(never against production). Each suite aborts on the first failed assertion
(`\set ON_ERROR_STOP on`); reaching the final `===== … PASSED =====` banner
means every assertion held.

## Suites

- `merchant_onboarding_schema_test.sql` — unified-number format/uniqueness,
  `commercial_reg_number` nullability, multi-activity tables, branch
  `map_url` https/Google constraint, `merchant_documents` scope + review
  constraints, private bucket + 5 MB limit, and quarantine-ticket orphan
  listing / finalize (Commit A migrations 20260502123900 + 124000).
- `merchant_signup_claim_test.sql` — the signup trigger's merchant branch
  end-to-end: unified number, `categories[]` → activities, branch map URL,
  and the **atomic** CR-document receipt claim (happy path, missing /
  expired / already-claimed receipt aborts, invalid map/unified aborts,
  and — critically — a failed signup does **not** consume the receipt so a
  retry is idempotent).
- `customer_suspension_enforcement_test.sql` — customer suspension
  enforcement (20260502130800). With `profiles.account_status = 'suspended'`
  every new-obligation path is refused with `P0101` from the DB status:
  merchant lookup / OTP start, direct or privileged offer insert,
  draft→issued, acceptance, receipt confirmation, handover, both
  activation RPCs, promissory-note creation and signature, direct
  contract / note insert, status flips, re-opening a closed contract and
  re-pointing an open offer / contract / note at the suspended customer.
  Rejecting offers, reading own rows under RLS, dispute objection /
  evidence / settlement, return declaration and mutual non-handover
  closure stay allowed and nothing is mutated by blocked attempts. A
  customer cannot lift an administrator's suspension through the
  deletion flow (`profile_suspension_holds`), while the ordinary
  request → cancel round trip still restores `active`. Also asserted:
  P0100 (trigger and function body), fail-closed `P0102`, temp-schema
  decoys, definer `search_path`, trigger binding / events / firing
  order, RLS policy counts and grants. Runs on both grant models (see
  the replica section); grant literals are asserted on the staging model.

## Hosted-faithful replica, race test and apply-script matrix

`supabase/tests/replica/` holds local-only tooling (never run against a
hosted project; needs a local PostgreSQL reachable as a superuser via
`sudo -u postgres psql`, override with `PSQL_SUPER`):

- `build_replica.sh <db> <last_version> [--history] [--marker] [--prodlike]`
  builds a database from zero: `shim.sql` (API roles, `extensions` schema
  with pgcrypto, `auth` / `storage` stand-ins), then the migration chain.
  Without `--prodlike` it mirrors the staging project (API roles hold only
  the explicit grants of 20260502130400); with it, the old Supabase
  default privileges (API roles hold ALL on tables, RLS is the only row
  gate — the production model).
- `suspension_race_test.sh <template_db>` — real concurrent sessions: an
  in-flight suspension makes issuance, acceptance, activation, lookup and
  OTP start wait and then fail with `P0101`; an in-flight obligation makes
  the suspension wait; cancel-deletion can never win against a suspension.
- `apply_matrix_20260502130800.py <apply_script> <template_db>` — runs the
  SQL-Editor apply script on fresh copies of a 68-migration replica
  (`apply_matrix_fixture.sql` adds fictional rows) in two client modes:
  successful application, duplicate execution, wrong history count / chain,
  missing or wrong staging marker, name collisions, and ~75 sabotages of
  the migration or of surrounding objects. Every abort must leave the
  whole database fingerprint unchanged.

```
supabase/tests/replica/build_replica.sh lend69 20260502130800
sudo -u postgres psql -d lend69 -v ON_ERROR_STOP=1 -f supabase/tests/customer_suspension_enforcement_test.sql
supabase/tests/replica/suspension_race_test.sh lend69
supabase/tests/replica/build_replica.sh mx_tpl68 20260502130700 --history --marker
sudo -u postgres psql -d mx_tpl68 -f supabase/tests/replica/apply_matrix_fixture.sql
python3 supabase/tests/replica/apply_matrix_20260502130800.py \
    supabase/maintenance/apply_20260502130800_sql_editor.sql mx_tpl68
```

The apply script is generated: after any change to the migration run
`supabase/maintenance/build_apply_20260502130800.sh`
(`npm run test:suspension` fails on drift).

## Known legacy suite failures (not caused by 20260502130800)

Measured on from-zero replicas, each suite on its own fresh database:

- `registration_otp_test.sql` fails at line 43 (`profiles_pkey` duplicate)
  on the 68-migration state as well: it inserts into `auth.users` — the
  signup trigger already creates the profile — and then inserts the same
  profile again. Suite defect; the product paths are unaffected.
- Running all suites sequentially in ONE database additionally fails
  `merchant_signup_claim_test.sql`, `pgcrypto_digest_schema_fix_test.sql`
  and `upload_receipt_lifecycle_test.sql`: earlier suites commit fixtures
  and `teq` / `traises` helpers with different parameter names. Each
  passes alone, so run every suite against a freshly built replica.
- On a `--prodlike` replica `closure_lifecycle_test.sql` and
  `dispute_resolution_contract_independence_test.sql` stop at assertions
  that encode the staging grant model (`contract_events` client grants).

## Edge Function CORS

- `edge_cors_test.mjs` — extracts the inlined CORS block from
  `merchant-doc-upload/index.ts` (a self-contained single file for the
  Dashboard editor), transpiles it with esbuild, and asserts the browser
  CORS contract: OPTIONS preflight → 200, `authorization` /
  `x-client-info` / `apikey` / `content-type` all allowed, POST/OPTIONS
  methods, CORS headers on both success and error responses, and that the
  file re-introduces no shared import. Run with
  `node supabase/tests/edge_cors_test.mjs`.

## Running locally

Replay the migration chain into a scratch Postgres, then:

```
psql -d lend -v ON_ERROR_STOP=1 -f supabase/tests/merchant_onboarding_schema_test.sql
psql -d lend -v ON_ERROR_STOP=1 -f supabase/tests/merchant_signup_claim_test.sql
```

Fixtures use dedicated test UUIDs (`11111111-…`, `22222222-…`) and rely on
the signup trigger to create profiles from `auth.users` inserts, so run each
suite against a freshly replayed database.

## pgcrypto schema (important)

Supabase installs `pgcrypto` in the **`extensions`** schema. Before replaying,
create it there so the schema-qualified `extensions.digest(...)` calls (and
the 42883 regression guard) resolve exactly as in production:

```
create schema if not exists extensions;
create extension pgcrypto with schema extensions;   -- BEFORE the migration chain
```

- `pgcrypto_digest_schema_fix_test.sql` — PG SHA-256 hex equals the
  Edge/Web-Crypto output, the ASCII token hash is unchanged vs the old
  `digest(text,…)`, a fresh receipt is found by the status RPC and claimed
  by the signup trigger with no `function digest(...) does not exist`
  (42883), invalid receipts are rejected, and no unqualified `digest(` call
  remains in the three functions.
