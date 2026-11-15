#!/usr/bin/env bash
# =====================================================================
# Customer suspension — RACE regression (20260502130800), LOCAL replica.
#
# The single-transaction SQL suite can only assert statically that the
# helper locks the profile row FOR SHARE. This script proves the
# ordering with REAL concurrent sessions:
#
#   R1  suspension in flight (uncommitted)  → a concurrent offer insert
#       WAITS and, once the suspension commits, is refused with P0101
#   R2  suspension rolled back              → the waiting insert succeeds
#   R3  acceptance racing a suspension      → waits, then P0101, no contract
#   R4  activation racing a suspension      → waits, then P0101, stays pending
#   R5  merchant lookup + OTP start racing  → wait, then P0101, no challenge
#   R6  obligation already in flight (passed the check, uncommitted)
#       → the admin suspension WAITS for it; the earlier obligation
#       stands, the next one is refused
#   R7  two concurrent issuances for the same customer do not block
#       each other on the profile lock (share locks are compatible)
#   R8  cancel_account_deletion racing an operator suspension, in both
#       orders → the account always ends suspended AND held (a customer
#       can never win the race to lift an administrator's suspension)
#
# usage: suspension_race_test.sh <template_db_with_all_migrations>
# The template is only COPIED (createdb -T); the copy is dropped at the end.
# =====================================================================
set -uo pipefail
TPL=${1:?template database (all migrations applied) required}
SUPER=${PSQL_SUPER:-sudo -u postgres}
DB=race_$$
TMP=$(mktemp -d)
trap '$SUPER psql -X -q -c "drop database if exists $DB" >/dev/null 2>&1; rm -rf "$TMP"' EXIT
$SUPER createdb -T "$TPL" "$DB" || exit 2
$SUPER psql -X -q -c "alter database $DB set search_path = \"\$user\", public, extensions"
Q() { $SUPER psql -X -At -q -d "$DB" "$@"; }
C1=cccc2222-0000-4000-8000-0000000000c1
C2=cccc2222-0000-4000-8000-0000000000c2
OWNER=cccc1111-0000-4000-8000-0000000000a1
MERCH=cccc3333-0000-4000-8000-0000000000a1

Q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "fixture failed"; exit 2; }
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
 ('00000000-0000-0000-0000-000000000000','$OWNER','authenticated','authenticated','race+owner@lend.test',now(),now()),
 ('00000000-0000-0000-0000-000000000000','$C1','authenticated','authenticated','race+c1@lend.test',now(),now()),
 ('00000000-0000-0000-0000-000000000000','$C2','authenticated','authenticated','race+c2@lend.test',now(),now());
update public.profiles set role='merchant', account_status='active', full_name='Race Owner', mobile='500000051' where id='$OWNER';
update public.profiles set role='customer', account_status='active', full_name='Race Customer', mobile='551110051', national_id='1011111151' where id='$C1';
update public.profiles set role='customer', account_status='active', full_name='Race Customer Two', mobile='551110052', national_id='1011111152' where id='$C2';
insert into public.merchants (id, owner_user_id, company_name, commercial_reg_number, display_name, primary_category, city, status) values
 ('$MERCH','$OWNER','Race Co','CR-1010000051','{"ar":"متجر السباق","en":"Race Store"}','dress','الرياض','active');
create function public.race_offer(p_n int) returns uuid language sql as \$f\$
  insert into public.rental_invoices (invoice_number, merchant_id, customer_user_id, status, subtotal_amount, tax_amount, total_amount, original_item_value, lessee_national_id, expires_at)
  values ('INV-RACE-'||lpad(p_n::text, 4, '0'), '$MERCH', '$C1', 'issued', 100, 0, 100, 100, '1011111151', now() + interval '1 hour')
  returning id \$f\$;
SQL

pass=0; fail=0
ok()  { echo "ok:   $1"; pass=$((pass+1)); }
bad() { echo "FAIL: $1"; fail=$((fail+1)); }
status() { Q -c "select account_status from public.profiles where id = '$C1'"; }
set_status() { Q -c "update public.profiles set account_status = '$1' where id = '$C1'" >/dev/null; }
# run SQL in the background as session B after a short delay; record elapsed ms + output
bg() { # name, delay_s, sql
  ( sleep "$2"; s=$(date +%s%N); out=$(Q -c "$3" 2>&1); e=$(( ($(date +%s%N) - s) / 1000000 )); printf '%s\n%s\n' "$e" "$out" > "$TMP/$1" ) &
}
elapsed() { head -1 "$TMP/$1"; }
output()  { tail -n +2 "$TMP/$1"; }
# session A: admin changes the status inside an open transaction, holds it HOLD seconds
admin_tx() { # new_status, hold_s, commit|rollback
  Q -c "begin; update public.profiles set account_status = '$1' where id = '$C1'; select pg_sleep($2); $3;" >/dev/null 2>&1
}

# ---- R1: suspension in flight → concurrent issuance waits, then P0101 --------------------------
set_status active
bg r1 1 "select public.race_offer(1)"
admin_tx suspended 3 commit; wait
if [ "$(elapsed r1)" -ge 1500 ] && output r1 | grep -q "new rental obligations are not permitted" \
   && [ "$(Q -c "select count(*) from public.rental_invoices where invoice_number = 'INV-RACE-0001'")" = "0" ]; then
  ok "R1 issuance waited $(elapsed r1) ms for the in-flight suspension, then was refused (P0101); no offer row"
else bad "R1 elapsed=$(elapsed r1) out=$(output r1 | head -2 | tr '\n' ' ')"; fi

# ---- R2: suspension rolled back → the waiting issuance succeeds ----------------------------------
set_status active
bg r2 1 "select public.race_offer(2)"
admin_tx suspended 3 rollback; wait
if [ "$(elapsed r2)" -ge 1500 ] && [ "$(Q -c "select count(*) from public.rental_invoices where invoice_number = 'INV-RACE-0002'")" = "1" ] \
   && [ "$(status)" = "active" ]; then
  ok "R2 issuance waited $(elapsed r2) ms; the suspension rolled back and the offer was issued"
else bad "R2 elapsed=$(elapsed r2) out=$(output r2 | head -2 | tr '\n' ' ')"; fi
OFFER2=$(Q -c "select id from public.rental_invoices where invoice_number = 'INV-RACE-0002'")

# ---- R3: acceptance racing a suspension → waits, P0101, no contract ------------------------------
set_status active
bg r3 1 "select set_config('request.jwt.claim.sub', '$C1', false); select public.accept_rental_invoice('$OFFER2')"
admin_tx suspended 3 commit; wait
if [ "$(elapsed r3)" -ge 1500 ] && output r3 | grep -q "new rental obligations are not permitted" \
   && [ "$(Q -c "select count(*) from public.rental_contracts where invoice_id = '$OFFER2'")" = "0" ] \
   && [ "$(Q -c "select status from public.rental_invoices where id = '$OFFER2'")" = "issued" ]; then
  ok "R3 acceptance waited $(elapsed r3) ms, then was refused; offer still issued, no contract"
else bad "R3 elapsed=$(elapsed r3) out=$(output r3 | head -3 | tr '\n' ' ')"; fi

# ---- R4: activation racing a suspension → waits, P0101, contract stays pending -------------------
set_status active
CON=$(Q -c "select set_config('request.jwt.claim.sub', '$C1', false)" -c "select public.accept_rental_invoice('$OFFER2')" | tail -1)
Q -c "select set_config('request.jwt.claim.sub', '$C1', false)" \
  -c "insert into public.contract_receipt_photos (contract_id, uploaded_by, storage_path) values ('$CON', '$C1', 'receipts/$CON/race.png')" \
  -c "select public.confirm_contract_receipt_photos('$CON')" >/dev/null
bg r4 1 "select set_config('request.jwt.claim.sub', '$C1', false); select public.activate_rental_without_payment_and_note('$CON')"
admin_tx suspended 3 commit; wait
if [ "$(elapsed r4)" -ge 1500 ] && output r4 | grep -q "new rental obligations are not permitted" \
   && [ "$(Q -c "select status from public.rental_contracts where id = '$CON'")" = "pending" ] \
   && [ "$(Q -c "select used_amount from public.rental_eligibility where user_id = '$C1'")" = "0.00" ]; then
  ok "R4 activation waited $(elapsed r4) ms, then was refused; contract pending, nothing committed to eligibility"
else bad "R4 elapsed=$(elapsed r4) out=$(output r4 | head -3 | tr '\n' ' ') used=$(Q -c "select used_amount from public.rental_eligibility where user_id = '$C1'")"; fi

# ---- R5: merchant lookup + OTP start racing a suspension ------------------------------------------
set_status active
bg r5a 1 "select set_config('request.jwt.claim.sub', '$OWNER', false); select * from public.lookup_renter_by_mobile('551110051')"
bg r5b 1 "select set_config('request.jwt.claim.sub', '$OWNER', false); select public.merchant_start_renter_otp('551110051', 'inapp')"
admin_tx suspended 3 commit; wait
if [ "$(elapsed r5a)" -ge 1500 ] && [ "$(elapsed r5b)" -ge 1500 ] \
   && output r5a | grep -q "new rental obligations are not permitted" && output r5b | grep -q "new rental obligations are not permitted" \
   && [ "$(Q -c "select count(*) from public.renter_otp_challenges where customer_user_id = '$C1'")" = "0" ]; then
  ok "R5 lookup ($(elapsed r5a) ms) and OTP start ($(elapsed r5b) ms) waited, then were refused; no challenge row"
else bad "R5 a=$(elapsed r5a) b=$(elapsed r5b) outa=$(output r5a | head -2 | tr '\n' ' ') outb=$(output r5b | head -2 | tr '\n' ' ')"; fi

# ---- R6: an obligation already in flight makes the suspension wait --------------------------------
set_status active
( Q -c "begin; select public.race_offer(6); select pg_sleep(3); commit;" >/dev/null 2>&1 ) &
sleep 1
s=$(date +%s%N); set_status suspended; e=$(( ($(date +%s%N) - s) / 1000000 )); wait
after=$(Q -c "select public.race_offer(7)" 2>&1)
if [ "$e" -ge 1500 ] && [ "$(status)" = "suspended" ] \
   && [ "$(Q -c "select count(*) from public.rental_invoices where invoice_number = 'INV-RACE-0006'")" = "1" ] \
   && echo "$after" | grep -q "new rental obligations are not permitted"; then
  ok "R6 the suspension waited $e ms for the in-flight issuance; that offer stands, the next one is refused"
else bad "R6 suspend_wait=$e status=$(status) after=$(echo "$after" | head -1)"; fi

# ---- R7: concurrent issuances share the profile lock ----------------------------------------------
set_status active
Q -c "update public.rental_eligibility set limit_amount = 100000 where user_id = '$C1'" >/dev/null
( Q -c "begin; select public.assert_customer_active('$C1', 'race'); select pg_sleep(3); commit;" >/dev/null 2>&1 ) &
sleep 1
s=$(date +%s%N); Q -c "select public.assert_customer_active('$C1', 'race')" >/dev/null 2>&1; rc=$?; e=$(( ($(date +%s%N) - s) / 1000000 ))
s2=$(date +%s%N); Q -c "select full_name from public.profiles where id = '$C1'" >/dev/null; e2=$(( ($(date +%s%N) - s2) / 1000000 )); wait
if [ $rc -eq 0 ] && [ "$e" -lt 1000 ] && [ "$e2" -lt 1000 ]; then
  ok "R7 a second status check ($e ms) and a plain read ($e2 ms) were not blocked by a held share lock"
else bad "R7 rc=$rc check=$e ms read=$e2 ms"; fi

# ---- R8: cancel_account_deletion vs an operator suspension, both orders ---------------------------
state2() { Q -c "select p.account_status || '|' || coalesce(p.deletion_requested_at::text, 'no-marker') || '|' || (select count(*) from public.profile_suspension_holds h where h.user_id = p.id) from public.profiles p where p.id = '$C2'" | sed 's/|20[^|]*|/|marker|/'; }
grace2() { Q -c "delete from public.profile_suspension_holds where user_id = '$C2'" -c "update public.profiles set account_status = 'active', deletion_requested_at = null where id = '$C2'" \
             -c "select set_config('request.jwt.claim.sub', '$C2', false)" -c "select public.request_account_deletion()" >/dev/null; }
# (a) the suspension is in flight when the customer cancels
grace2
[ "$(state2)" = "suspended|marker|0" ] || bad "R8 fixture: expected self-serve grace without a hold, got $(state2)"
bg r8a 1 "select set_config('request.jwt.claim.sub', '$C2', false); select public.cancel_account_deletion()"
Q -c "begin; update public.profiles set account_status = 'suspended' where id = '$C2'; select pg_sleep(3); commit;" >/dev/null 2>&1; wait
if [ "$(elapsed r8a)" -ge 1500 ] && [ "$(state2)" = "suspended|no-marker|1" ]; then
  ok "R8a cancel waited $(elapsed r8a) ms for the in-flight suspension and left the account suspended + held"
else bad "R8a elapsed=$(elapsed r8a) state=$(state2) out=$(output r8a | head -2 | tr '\n' ' ')"; fi
# (b) the cancel is in flight when the operator suspends
grace2
( Q -c "begin; select set_config('request.jwt.claim.sub', '$C2', true); select public.cancel_account_deletion(); select pg_sleep(3); commit;" >/dev/null 2>&1 ) &
sleep 1
s=$(date +%s%N); Q -c "update public.profiles set account_status = 'suspended' where id = '$C2'" >/dev/null; e=$(( ($(date +%s%N) - s) / 1000000 )); wait
if [ "$e" -ge 1500 ] && [ "$(state2)" = "suspended|no-marker|1" ]; then
  ok "R8b the suspension waited $e ms for the in-flight cancel and still ended suspended + held"
else bad "R8b suspend_wait=$e state=$(state2)"; fi

echo "===== suspension race test: $pass passed, $fail failed ====="
[ "$fail" -eq 0 ]
