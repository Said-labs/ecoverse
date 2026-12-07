-- ECOVERSE 03_atomic_rpcs.sql (part 1: approve_waste_deposit)
-- Single-item deposit; whole function runs in one transaction (any exception rolls everything back).
create or replace function approve_waste_deposit(
  p_customer_id uuid, p_facility_id uuid, p_warehouse_id uuid, p_material_id uuid,
  p_gross numeric, p_tare numeric, p_idempotency_key uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid; v_role text; v_tx uuid; v_ti uuid; v_lt uuid; v_batch uuid;
  v_net numeric; v_price numeric; v_value numeric;
begin
  -- 1. authenticate
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if p_idempotency_key is null then raise exception 'Idempotency key required'; end if;

  -- 2. idempotency: replay returns the original transaction
  select id into v_tx from transactions where idempotency_key = p_idempotency_key;
  if found then return v_tx; end if;

  -- 3. derive organization server-side from the customer
  select organization_id into v_org from customers where id = p_customer_id and status = 'active';
  if v_org is null then raise exception 'Customer not found or inactive'; end if;

  -- 4. membership + role
  select role_code into v_role from organization_members
   where organization_id = v_org and user_id = v_uid and status = 'active';
  if v_role is null or v_role not in ('platform_admin','org_manager','operator') then
    raise exception 'Not authorized'; end if;

  -- 5. active branch / warehouse / material, all in the same organization
  perform 1 from facilities where id = p_facility_id and organization_id = v_org and status = 'active';
  if not found then raise exception 'Branch not found or inactive'; end if;
  perform 1 from warehouses where id = p_warehouse_id and organization_id = v_org and status = 'active';
  if not found then raise exception 'Warehouse not found or inactive'; end if;
  perform 1 from materials where id = p_material_id and organization_id = v_org and is_active;
  if not found then raise exception 'Material not found or inactive'; end if;

  -- 6. weights
  if p_gross is null or p_gross <= 0 then raise exception 'Gross weight must be > 0'; end if;
  if p_tare is null or p_tare < 0 then raise exception 'Tare weight must be >= 0'; end if;
  v_net := p_gross - p_tare;
  if v_net <= 0 then raise exception 'Net weight must be > 0'; end if;

  -- 7. price: branch override first, else organization default; latest effective
  select unit_price into v_price from material_prices
   where organization_id = v_org and material_id = p_material_id and is_active
     and effective_from <= current_date
     and (facility_id = p_facility_id or facility_id is null)
   order by (facility_id is null), effective_from desc, created_at desc limit 1;
  if v_price is null then raise exception 'No active price for material'; end if;
  v_value := round(v_net * v_price, 2);

  -- 8. lock wallet row (create if missing)
  insert into wallets(organization_id, customer_id) values (v_org, p_customer_id)
    on conflict (customer_id) do nothing;
  perform 1 from wallets where customer_id = p_customer_id for update;

  -- 9. transaction + item + weighing record
  v_tx := gen_random_uuid();
  insert into transactions(id, organization_id, reference_no, customer_id, facility_id,
                           operator_id, idempotency_key, status, total_value)
  values (v_tx, v_org, 'TRX-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(v_tx::text,1,6)),
          p_customer_id, p_facility_id, v_uid, p_idempotency_key, 'approved', v_value);
  insert into transaction_items(transaction_id, material_id, gross_weight, tare_weight,
                                net_weight, unit_price_snapshot, line_value)
  values (v_tx, p_material_id, p_gross, p_tare, v_net, v_price, v_value) returning id into v_ti;
  insert into weighing_records(transaction_item_id, gross_weight, tare_weight, weighed_by)
  values (v_ti, p_gross, p_tare, v_uid);

  -- 10. credit wallet
  update wallets set balance = balance + v_value, updated_at = now() where customer_id = p_customer_id;

  -- 11. balanced double-entry ledger
  insert into ledger_transactions(organization_id, transaction_id, kind, memo, posted_by)
  values (v_org, v_tx, 'deposit', 'Deposit customer ' || p_customer_id::text, v_uid)
  returning id into v_lt;
  insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
    (v_lt, '1200-INVENTORY-CLEARING', v_value, 0),
    (v_lt, '2100-CUSTOMER-WALLET-LIABILITY', 0, v_value);

  -- 12. inventory
  insert into inventory_batches(organization_id, warehouse_id, material_id, quantity_kg)
  values (v_org, p_warehouse_id, p_material_id, v_net)
  on conflict (warehouse_id, material_id)
    do update set quantity_kg = inventory_batches.quantity_kg + excluded.quantity_kg, updated_at = now()
  returning id into v_batch;
  insert into inventory_movements(organization_id, batch_id, movement_type, quantity_kg, transaction_id, created_by)
  values (v_org, v_batch, 'stock_in', v_net, v_tx, v_uid);

  -- 13. audit
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (v_org, v_uid, 'deposit.approved', 'transactions', v_tx,
          jsonb_build_object('net_kg', v_net, 'unit_price', v_price, 'value', v_value));

  return v_tx; -- 14. commit happens when the function returns
exception
  when unique_violation then
    -- concurrent retry with same idempotency key: return the winner
    select id into v_tx from transactions where idempotency_key = p_idempotency_key;
    if v_tx is not null then return v_tx; end if;
    raise;
end $$;

revoke all on function approve_waste_deposit(uuid,uuid,uuid,uuid,numeric,numeric,uuid) from public, anon;
grant execute on function approve_waste_deposit(uuid,uuid,uuid,uuid,numeric,numeric,uuid) to authenticated;

-- ===== part 2 =====

-- Reverse an approved deposit (manager/admin only). Fails if wallet or stock can no longer cover it.
create or replace function reverse_waste_transaction(p_transaction_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); t transactions%rowtype; v_lt uuid; v_batch uuid; v_net numeric; v_wh uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if coalesce(length(trim(p_reason)),0) < 3 then raise exception 'Reversal reason required'; end if;
  select * into t from transactions where id = p_transaction_id for update;
  if not found then raise exception 'Transaction not found'; end if;
  if not has_role(t.organization_id, array['platform_admin','org_manager']) then raise exception 'Not authorized'; end if;
  if t.status <> 'approved' then raise exception 'Only approved transactions can be reversed'; end if;

  perform 1 from wallets where customer_id = t.customer_id for update;
  update wallets set balance = balance - t.total_value, updated_at = now() where customer_id = t.customer_id;
  -- wallets.balance check (>= 0) aborts here if the customer already withdrew the funds

  select m.batch_id, m.quantity_kg into v_batch, v_net
    from inventory_movements m where m.transaction_id = t.id and m.movement_type = 'stock_in' limit 1;
  update inventory_batches set quantity_kg = quantity_kg - v_net, updated_at = now() where id = v_batch;
  -- inventory check (>= 0) aborts here if the stock was already sold
  insert into inventory_movements(organization_id, batch_id, movement_type, quantity_kg, transaction_id, created_by)
  values (t.organization_id, v_batch, 'reversal_out', v_net, t.id, v_uid);

  insert into ledger_transactions(organization_id, transaction_id, kind, memo, posted_by)
  values (t.organization_id, t.id, 'reversal', 'Reversal customer ' || t.customer_id::text, v_uid) returning id into v_lt;
  insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
    (v_lt, '2100-CUSTOMER-WALLET-LIABILITY', t.total_value, 0),
    (v_lt, '1200-INVENTORY-CLEARING', 0, t.total_value);

  update transactions set status = 'reversed', reversal_reason = p_reason, reversed_by = v_uid, reversed_at = now()
   where id = t.id;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (t.organization_id, v_uid, 'transaction.reversed', 'transactions', t.id, jsonb_build_object('reason', p_reason));
end $$;

create or replace function approve_withdrawal(p_withdrawal_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); w withdrawal_requests%rowtype; v_lt uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  select * into w from withdrawal_requests where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  if not has_role(w.organization_id, array['platform_admin','org_manager']) then raise exception 'Not authorized'; end if;
  if w.status <> 'pending' then raise exception 'Withdrawal already decided'; end if;

  perform 1 from wallets where customer_id = w.customer_id for update;
  update wallets set balance = balance - w.amount, updated_at = now() where customer_id = w.customer_id;
  -- check (balance >= 0) rejects amounts above the current balance

  insert into ledger_transactions(organization_id, kind, memo, posted_by)
  values (w.organization_id, 'withdrawal', 'Withdrawal customer ' || w.customer_id::text, v_uid) returning id into v_lt;
  insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
    (v_lt, '2100-CUSTOMER-WALLET-LIABILITY', w.amount, 0),
    (v_lt, '1000-CASH', 0, w.amount);

  update withdrawal_requests set status = 'approved', decided_by = v_uid, decided_at = now() where id = w.id;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (w.organization_id, v_uid, 'withdrawal.approved', 'withdrawal_requests', w.id, jsonb_build_object('amount', w.amount));
end $$;

create or replace function reject_withdrawal(p_withdrawal_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); w withdrawal_requests%rowtype;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  select * into w from withdrawal_requests where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  if not has_role(w.organization_id, array['platform_admin','org_manager']) then raise exception 'Not authorized'; end if;
  if w.status <> 'pending' then raise exception 'Withdrawal already decided'; end if;
  update withdrawal_requests set status = 'rejected', decided_by = v_uid, decided_at = now(), reject_reason = p_reason
   where id = w.id;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (w.organization_id, v_uid, 'withdrawal.rejected', 'withdrawal_requests', w.id, jsonb_build_object('reason', p_reason));
end $$;

create or replace function record_material_sale(
  p_buyer_id uuid, p_warehouse_id uuid, p_material_id uuid,
  p_quantity numeric, p_unit_price numeric, p_idempotency_key uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_org uuid; v_sale uuid; v_lt uuid; v_batch uuid; v_stock numeric; v_value numeric;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  select id into v_sale from sales where idempotency_key = p_idempotency_key;
  if found then return v_sale; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Quantity must be > 0'; end if;
  if p_unit_price is null or p_unit_price < 0 then raise exception 'Invalid price'; end if;

  select organization_id into v_org from warehouses where id = p_warehouse_id and status = 'active';
  if v_org is null then raise exception 'Warehouse not found or inactive'; end if;
  if not has_role(v_org, array['platform_admin','org_manager','warehouse_operator']) then raise exception 'Not authorized'; end if;
  perform 1 from buyers where id = p_buyer_id and organization_id = v_org and status = 'active';
  if not found then raise exception 'Buyer not found or inactive'; end if;
  perform 1 from materials where id = p_material_id and organization_id = v_org and is_active;
  if not found then raise exception 'Material not found or inactive'; end if;

  select id, quantity_kg into v_batch, v_stock from inventory_batches
   where warehouse_id = p_warehouse_id and material_id = p_material_id for update;
  if v_batch is null or v_stock < p_quantity then
    raise exception 'Insufficient stock (available % kg)', coalesce(v_stock, 0); end if;

  v_value := round(p_quantity * p_unit_price, 2);
  insert into sales(organization_id, buyer_id, warehouse_id, idempotency_key, total_value, created_by)
  values (v_org, p_buyer_id, p_warehouse_id, p_idempotency_key, v_value, v_uid) returning id into v_sale;
  insert into sale_items(sale_id, material_id, quantity_kg, unit_price, line_value)
  values (v_sale, p_material_id, p_quantity, p_unit_price, v_value);
  update inventory_batches set quantity_kg = quantity_kg - p_quantity, updated_at = now() where id = v_batch;
  insert into inventory_movements(organization_id, batch_id, movement_type, quantity_kg, created_by)
  values (v_org, v_batch, 'stock_out', p_quantity, v_uid);

  insert into ledger_transactions(organization_id, kind, memo, posted_by)
  values (v_org, 'sale', 'Sale ' || v_sale::text, v_uid) returning id into v_lt;
  insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
    (v_lt, '1000-CASH', v_value, 0), (v_lt, '1200-INVENTORY-CLEARING', 0, v_value);

  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (v_org, v_uid, 'sale.dispatched', 'sales', v_sale, jsonb_build_object('kg', p_quantity, 'value', v_value));
  return v_sale;
exception when unique_violation then
  select id into v_sale from sales where idempotency_key = p_idempotency_key;
  if v_sale is not null then return v_sale; end if;
  raise;
end $$;

-- First-run workspace for a signed-in user with no organization yet.
-- Seeds material CODES/NAMES only (marked as seed in description); prices and emission factors must be set by the manager.
create or replace function bootstrap_ecoverse_workspace(p_org_name text, p_full_name text, p_facility_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_org uuid; v_fac uuid; v_cat uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if coalesce(length(trim(p_org_name)),0) < 2 then raise exception 'Organization name required'; end if;
  if exists (select 1 from organization_members where user_id = v_uid) then
    raise exception 'User already belongs to an organization'; end if;

  insert into profiles(id, full_name) values (v_uid, p_full_name)
    on conflict (id) do update set full_name = excluded.full_name;
  insert into organizations(name) values (trim(p_org_name)) returning id into v_org;
  insert into organization_members(organization_id, user_id, role_code) values (v_org, v_uid, 'org_manager');
  insert into facilities(organization_id, name) values (v_org, coalesce(nullif(trim(p_facility_name),''), 'Cabang Utama'))
    returning id into v_fac;
  insert into warehouses(organization_id, facility_id, name) values (v_org, v_fac, 'Gudang Utama');
  insert into material_categories(organization_id, name) values (v_org, 'Daur Ulang') returning id into v_cat;
  insert into materials(organization_id, category_id, code, name, description)
  select v_org, v_cat, c, n, 'Seed data (bukan data pengguna)' from (values
    ('PET','PET'),('HDPE','HDPE'),('PP','PP'),('CARDBOARD','Kardus'),('PAPER','Kertas'),
    ('ALUMINUM','Aluminium'),('IRON','Besi'),('GLASS','Kaca'),('OTHER','Lainnya')) s(c, n);
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id)
  values (v_org, v_uid, 'workspace.bootstrapped', 'organizations', v_org);
  return v_org;
end $$;

revoke all on function reverse_waste_transaction(uuid,text), approve_withdrawal(uuid), reject_withdrawal(uuid,text),
  record_material_sale(uuid,uuid,uuid,numeric,numeric,uuid), bootstrap_ecoverse_workspace(text,text,text) from public, anon;
grant execute on function reverse_waste_transaction(uuid,text), approve_withdrawal(uuid), reject_withdrawal(uuid,text),
  record_material_sale(uuid,uuid,uuid,numeric,numeric,uuid), bootstrap_ecoverse_workspace(text,text,text) to authenticated;

-- ===== part 3 =====

-- Dashboard aggregates (SECURITY INVOKER: the caller's RLS applies, so users only see their own organization)
create or replace function dashboard_summary(p_org uuid, p_facility uuid default null)
returns jsonb language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'total_kg', coalesce((select sum(i.net_weight) from transaction_items i join transactions t on t.id = i.transaction_id
        where t.organization_id = p_org and t.status = 'approved' and (p_facility is null or t.facility_id = p_facility)), 0),
    'total_value', coalesce((select sum(t.total_value) from transactions t
        where t.organization_id = p_org and t.status = 'approved' and (p_facility is null or t.facility_id = p_facility)), 0),
    'tx_count', (select count(*) from transactions t
        where t.organization_id = p_org and t.status = 'approved' and (p_facility is null or t.facility_id = p_facility)),
    'customers', (select count(*) from customers where organization_id = p_org),
    'inventory_kg', coalesce((select sum(quantity_kg) from inventory_batches where organization_id = p_org), 0),
    'by_material', coalesce((select jsonb_agg(x) from (
        select m.name, sum(i.net_weight) as kg from transaction_items i
        join transactions t on t.id = i.transaction_id join materials m on m.id = i.material_id
        where t.organization_id = p_org and t.status = 'approved' and (p_facility is null or t.facility_id = p_facility)
        group by m.name order by kg desc) x), '[]'::jsonb),
    'trend', coalesce((select jsonb_agg(x order by x.day) from (
        select (t.created_at at time zone 'Asia/Jakarta')::date as day, sum(i.net_weight) as kg
        from transaction_items i join transactions t on t.id = i.transaction_id
        where t.organization_id = p_org and t.status = 'approved' and t.created_at >= now() - interval '14 days'
          and (p_facility is null or t.facility_id = p_facility)
        group by 1) x), '[]'::jsonb)
  ) $$;
grant execute on function dashboard_summary(uuid, uuid) to authenticated;
revoke execute on function dashboard_summary(uuid, uuid) from anon, public;

-- Add an already-registered user (by email) to an organization, optionally linking them to a customer record
create or replace function add_organization_member(p_org uuid, p_email text, p_role text, p_customer_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_user uuid; v_mem uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if not has_role(p_org, array['platform_admin','org_manager']) then raise exception 'Not authorized'; end if;
  if p_role = 'platform_admin' and not has_role(p_org, array['platform_admin']) then raise exception 'Not authorized'; end if;
  if not exists (select 1 from roles where code = p_role) then raise exception 'Invalid role'; end if;
  select id into v_user from auth.users where lower(email) = lower(trim(p_email));
  if v_user is null then raise exception 'User not found: ask them to register first'; end if;
  insert into profiles(id, full_name) values (v_user, trim(p_email)) on conflict (id) do nothing;
  insert into organization_members(organization_id, user_id, role_code) values (p_org, v_user, p_role)
    on conflict (organization_id, user_id) do update set role_code = excluded.role_code, status = 'active'
    returning id into v_mem;
  if p_customer_id is not null then
    update customers set user_id = v_user where id = p_customer_id and organization_id = p_org;
  end if;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (p_org, v_uid, 'member.added', 'organization_members', v_mem, jsonb_build_object('role', p_role));
  return v_mem;
end $$;
revoke all on function add_organization_member(uuid,text,text,uuid) from public, anon;
grant execute on function add_organization_member(uuid,text,text,uuid) to authenticated;
