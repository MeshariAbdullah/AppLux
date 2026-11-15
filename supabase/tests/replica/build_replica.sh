#!/usr/bin/env bash
# =====================================================================
# From-zero LOCAL replica of the LEND database (never touches a hosted
# project). Requires a local PostgreSQL (16 used here) reachable as a
# superuser through `sudo -u postgres psql`; override with PSQL_SUPER.
#
#   build_replica.sh <db> <last_version> [--history] [--marker] [--prodlike] [--migrations-dir DIR]
#
#   <last_version>  apply migrations up to and including this version
#   --history       create supabase_migrations.schema_migrations with one
#                   (version, name) row per applied migration
#   --marker        create public.environment_marker('staging') exactly as
#                   supabase/maintenance/staging_bootstrap.sql does
#   --prodlike      OLD Supabase default privileges: API roles receive ALL
#                   on new tables / functions / sequences in public (the
#                   production grant model; RLS is the only row gate).
#                   Without it the replica mirrors the staging project,
#                   whose API roles hold only the explicit grants of
#                   20260502130400.
# =====================================================================
set -euo pipefail
DB=$1; LAST=$2; shift 2
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
HISTORY=0; MARKER=0; PROD=0; MIG="$ROOT/supabase/migrations"
while [ $# -gt 0 ]; do
  case $1 in
    --history) HISTORY=1;; --marker) MARKER=1;; --prodlike) PROD=1;;
    --migrations-dir) MIG=$2; shift;;
    *) echo "unknown option $1" >&2; exit 2;;
  esac
  shift
done
SUPER=${PSQL_SUPER:-sudo -u postgres}
P="$SUPER psql -X -q -v ON_ERROR_STOP=1"

$SUPER psql -X -q -c "drop database if exists \"$DB\"" 2>/dev/null
$SUPER createdb "$DB"
$SUPER psql -X -q -c "alter database \"$DB\" set search_path = \"\$user\", public, extensions"
$P -d "$DB" -f - < "$HERE/shim.sql" >/dev/null 2>&1
if [ $PROD = 1 ]; then
  $P -d "$DB" >/dev/null <<SQL
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
SQL
fi
n=0
for f in $(ls "$MIG"/*.sql | sort); do
  v=$(basename "$f" | cut -d_ -f1)
  if [[ "$v" > "$LAST" ]]; then break; fi
  $P -d "$DB" -f - < "$f" >/dev/null 2>/tmp/build_replica_err.$$ || { echo "FAILED at $f" >&2; cat /tmp/build_replica_err.$$ >&2; rm -f /tmp/build_replica_err.$$; exit 1; }
  n=$((n+1))
done
rm -f /tmp/build_replica_err.$$
if [ $HISTORY = 1 ]; then
  $P -d "$DB" >/dev/null <<SQL
create schema if not exists supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
SQL
  for f in $(ls "$MIG"/*.sql | sort); do
    b=$(basename "$f" .sql); v=${b%%_*}; name=${b#*_}
    if [[ "$v" > "$LAST" ]]; then break; fi
    $P -d "$DB" -c "insert into supabase_migrations.schema_migrations (version, name) values ('$v', '$name')" >/dev/null
  done
fi
if [ $MARKER = 1 ]; then
  $P -d "$DB" >/dev/null <<SQL
create table if not exists public.environment_marker (
  env        text        not null check (env in ('staging', 'production')),
  noted_at   timestamptz not null default now(),
  note       text
);
alter table public.environment_marker enable row level security;
insert into public.environment_marker (env, note)
select 'staging', 'local replica — mirrors supabase/maintenance/staging_bootstrap.sql'
where not exists (select 1 from public.environment_marker);
SQL
fi
echo "built $DB: $n migrations (last <= $LAST) history=$HISTORY marker=$MARKER prodlike=$PROD"
