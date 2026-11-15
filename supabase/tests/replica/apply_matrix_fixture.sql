-- Fictional rows for the apply-script matrix (committed): three
-- customers (one suspended by an operator WITH an active contract, one
-- in the self-serve deletion grace window), a merchant, an open offer,
-- a pending contract, a note. Built through the real RPC paths on the
-- 68-migration state, i.e. BEFORE 20260502130800 is applied.
\set ON_ERROR_STOP on
begin;
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
 ('00000000-0000-0000-0000-000000000000','aaaa1111-0000-4000-8000-0000000000a1','authenticated','authenticated','mx+owner@lend.test',now(),now()),
 ('00000000-0000-0000-0000-000000000000','aaaa1111-0000-4000-8000-0000000000a9','authenticated','authenticated','mx+admin@lend.test',now(),now()),
 ('00000000-0000-0000-0000-000000000000','aaaa2222-0000-4000-8000-0000000000c1','authenticated','authenticated','mx+c1@lend.test',now(),now()),
 ('00000000-0000-0000-0000-000000000000','aaaa2222-0000-4000-8000-0000000000c2','authenticated','authenticated','mx+c2@lend.test',now(),now()),
 ('00000000-0000-0000-0000-000000000000','aaaa2222-0000-4000-8000-0000000000c3','authenticated','authenticated','mx+c3@lend.test',now(),now());
update public.profiles set role='merchant', account_status='active', full_name='MX Owner', mobile='500000061' where id='aaaa1111-0000-4000-8000-0000000000a1';
update public.profiles set role='admin', account_status='active', full_name='MX Admin', mobile='500000069' where id='aaaa1111-0000-4000-8000-0000000000a9';
update public.profiles set role='customer', account_status='active', full_name='MX Customer One', mobile='551110061', national_id='1011111161' where id='aaaa2222-0000-4000-8000-0000000000c1';
update public.profiles set role='customer', account_status='active', full_name='MX Customer Two', mobile='551110062', national_id='1011111162' where id='aaaa2222-0000-4000-8000-0000000000c2';
update public.profiles set role='customer', account_status='active', full_name='MX Customer Three', mobile='551110063', national_id='1011111163' where id='aaaa2222-0000-4000-8000-0000000000c3';
insert into public.merchants (id, owner_user_id, company_name, commercial_reg_number, display_name, primary_category, city, status) values
 ('aaaa3333-0000-4000-8000-0000000000a1','aaaa1111-0000-4000-8000-0000000000a1','MX Co','CR-1010000061','{"ar":"متجر المصفوفة","en":"MX Store"}','dress','الرياض','active');
do $$
declare v_inv uuid; v_con uuid;
begin
  -- C1: active contract through the real path, then an open offer
  perform set_config('request.jwt.claim.sub', '', false);
  insert into public.rental_invoices (invoice_number, merchant_id, customer_user_id, status, subtotal_amount, tax_amount, total_amount, original_item_value, lessee_national_id, expires_at)
  values ('INV-MX-0001', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000c1', 'issued', 300, 0, 300, 1000, '1011111161', now() + interval '2 days') returning id into v_inv;
  perform set_config('request.jwt.claim.sub', 'aaaa2222-0000-4000-8000-0000000000c1', false);
  v_con := public.accept_rental_invoice(v_inv);
  insert into public.contract_receipt_photos (contract_id, uploaded_by, storage_path) values (v_con, 'aaaa2222-0000-4000-8000-0000000000c1', 'receipts/'||v_con||'/mx.png');
  perform public.confirm_contract_receipt_photos(v_con);
  perform public.activate_rental_without_payment_and_note(v_con);
  perform set_config('request.jwt.claim.sub', '', false);
  insert into public.rental_invoices (invoice_number, merchant_id, customer_user_id, status, subtotal_amount, tax_amount, total_amount, original_item_value, lessee_national_id, expires_at)
  values ('INV-MX-0002', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000c1', 'issued', 300, 0, 300, 1000, '1011111161', now() + interval '2 days');
  -- C2: pending contract + pending note
  insert into public.rental_invoices (invoice_number, merchant_id, customer_user_id, status, subtotal_amount, tax_amount, total_amount, original_item_value, lessee_national_id, expires_at)
  values ('INV-MX-0003', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000c2', 'issued', 300, 0, 300, 1000, '1011111162', now() + interval '2 days') returning id into v_inv;
  perform set_config('request.jwt.claim.sub', 'aaaa2222-0000-4000-8000-0000000000c2', false);
  perform public.accept_rental_invoice(v_inv);
  perform public.record_rental_payment(v_inv);
  perform set_config('request.jwt.claim.sub', '', false);
  -- C3 is in the self-serve deletion grace window (suspended WITH a marker)
  perform set_config('request.jwt.claim.sub', 'aaaa2222-0000-4000-8000-0000000000c3', false);
  perform public.request_account_deletion();
  perform set_config('request.jwt.claim.sub', '', false);
  -- C1 is suspended AFTER its obligations exist
  update public.profiles set account_status = 'suspended' where id = 'aaaa2222-0000-4000-8000-0000000000c1';
end $$;
commit;
