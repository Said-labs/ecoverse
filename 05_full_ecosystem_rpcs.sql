-- ECOVERSE 05_full_ecosystem_rpcs.sql (additive). Bagian 1: setoran v2, alur jemput, kebiasaan zero-waste.
create or replace function approve_waste_deposit_v2(
  p_customer_id uuid, p_facility_id uuid, p_warehouse_id uuid, p_material_id uuid,
  p_gross numeric, p_tare numeric, p_tier_code text, p_pickup_id uuid, p_idempotency_key uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_org uuid; v_tx uuid; v_ti uuid; v_lt uuid; v_batch uuid;
  v_net numeric; v_price numeric; v_mult numeric; v_value numeric; v_base numeric;
  v_points int; v_week date := date_trunc('week', current_date)::date; e citizen_profiles_ext%rowtype;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if p_idempotency_key is null then raise exception 'Idempotency key required'; end if;
  select id into v_tx from transactions where idempotency_key = p_idempotency_key;
  if found then return v_tx; end if;

  select organization_id into v_org from customers where id = p_customer_id and status = 'active';
  if v_org is null then raise exception 'Customer not found or inactive'; end if;
  if not has_role(v_org, array['platform_admin','org_manager','operator']) then raise exception 'Not authorized'; end if;
  perform 1 from facilities where id = p_facility_id and organization_id = v_org and status = 'active';
  if not found then raise exception 'Branch not found or inactive'; end if;
  perform 1 from warehouses where id = p_warehouse_id and organization_id = v_org and status = 'active';
  if not found then raise exception 'Warehouse not found or inactive'; end if;
  perform 1 from materials where id = p_material_id and organization_id = v_org and is_active;
  if not found then raise exception 'Material not found or inactive'; end if;

  select multiplier into v_mult from sorting_quality_tiers where organization_id = v_org and code = p_tier_code;
  if v_mult is null then raise exception 'Sorting tier not found'; end if;
  if p_gross is null or p_gross <= 0 then raise exception 'Gross weight must be > 0'; end if;
  if p_tare is null or p_tare < 0 or p_gross - p_tare <= 0 then raise exception 'Invalid weights'; end if;
  v_net := p_gross - p_tare;

  select unit_price into v_price from material_prices
   where organization_id = v_org and material_id = p_material_id and is_active and effective_from <= current_date
     and (facility_id = p_facility_id or facility_id is null)
   order by (facility_id is null), effective_from desc, created_at desc limit 1;
  if v_price is null then raise exception 'No active price for material'; end if;
  v_base := round(v_net * v_price, 2);
  v_value := round(v_net * v_price * v_mult, 2);
  v_points := floor(v_net * 10);

  insert into wallets(organization_id, customer_id) values (v_org, p_customer_id) on conflict (customer_id) do nothing;
  perform 1 from wallets where customer_id = p_customer_id for update;

  v_tx := gen_random_uuid();
  insert into transactions(id, organization_id, reference_no, customer_id, facility_id, operator_id,
                           idempotency_key, status, total_value, sorting_tier, eco_points)
  values (v_tx, v_org, 'TRX-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(v_tx::text,1,6)),
          p_customer_id, p_facility_id, v_uid, p_idempotency_key, 'approved', v_value, p_tier_code, v_points);
  insert into transaction_items(transaction_id, material_id, gross_weight, tare_weight, net_weight, unit_price_snapshot, line_value)
  values (v_tx, p_material_id, p_gross, p_tare, v_net, round(v_price * v_mult, 2), v_value) returning id into v_ti;
  insert into weighing_records(transaction_item_id, gross_weight, tare_weight, weighed_by) values (v_ti, p_gross, p_tare, v_uid);

  update wallets set balance = balance + v_value, updated_at = now() where customer_id = p_customer_id;
  insert into ledger_transactions(organization_id, transaction_id, kind, memo, posted_by)
  values (v_org, v_tx, 'deposit', 'Deposit customer ' || p_customer_id::text, v_uid) returning id into v_lt;
  insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
    (v_lt, '1200-INVENTORY-CLEARING', v_value, 0), (v_lt, '2100-CUSTOMER-WALLET-LIABILITY', 0, v_value);

  insert into inventory_batches(organization_id, warehouse_id, material_id, quantity_kg)
  values (v_org, p_warehouse_id, p_material_id, v_net)
  on conflict (warehouse_id, material_id) do update
    set quantity_kg = inventory_batches.quantity_kg + excluded.quantity_kg, updated_at = now()
  returning id into v_batch;
  insert into inventory_movements(organization_id, batch_id, movement_type, quantity_kg, transaction_id, created_by)
  values (v_org, v_batch, 'stock_in', v_net, v_tx, v_uid);

  -- eco-points, streak mingguan, eco-tier
  insert into citizen_profiles_ext(customer_id, organization_id) values (p_customer_id, v_org) on conflict do nothing;
  select * into e from citizen_profiles_ext where customer_id = p_customer_id for update;
  update citizen_profiles_ext set
    eco_points = eco_points + v_points,
    total_sorted_kg = total_sorted_kg + v_net,
    clean_kg = clean_kg + case when p_tier_code = 'bersih' then v_net else 0 end,
    streak_weeks = case when e.last_sorted_week = v_week then e.streak_weeks
                        when e.last_sorted_week = v_week - 7 then e.streak_weeks + 1 else 1 end,
    last_sorted_week = v_week,
    eco_tier = case when e.total_sorted_kg + v_net >= 300 then 'Duta Zero-Waste'
                    when e.total_sorted_kg + v_net >= 100 then 'Pahlawan Sirkular'
                    when e.total_sorted_kg + v_net >= 20  then 'Pejuang Pilah' else 'Pemula Hijau' end
  where customer_id = p_customer_id;

  if p_pickup_id is not null then
    update pickup_requests set status = 'weighed_and_credited', transaction_id = v_tx
     where id = p_pickup_id and organization_id = v_org and customer_id = p_customer_id
       and status in ('assigned','en_route');
    if not found then raise exception 'Pickup tidak valid untuk setoran ini'; end if;
  end if;

  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (v_org, v_uid, 'deposit.approved_v2', 'transactions', v_tx,
    jsonb_build_object('net_kg', v_net, 'tier', p_tier_code, 'multiplier', v_mult,
      'value', v_value, 'rupiah_diff_vs_standard', v_value - v_base, 'eco_points', v_points));
  return v_tx;
exception when unique_violation then
  select id into v_tx from transactions where idempotency_key = p_idempotency_key;
  if v_tx is not null then return v_tx; end if;
  raise;
end $$;

create or replace function claim_and_update_pickup(p_pickup_id uuid, p_action text)
returns text language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); p pickup_requests%rowtype;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  select * into p from pickup_requests where id = p_pickup_id for update;
  if not found then raise exception 'Pickup not found'; end if;
  if not has_role(p.organization_id, array['courier','operator','org_manager','platform_admin']) then
    raise exception 'Not authorized'; end if;
  if p_action = 'claim' and p.status = 'requested' then
    update pickup_requests set status = 'assigned', courier_id = v_uid where id = p.id;
  elsif p_action = 'en_route' and p.status = 'assigned' and p.courier_id = v_uid then
    update pickup_requests set status = 'en_route' where id = p.id;
  elsif p_action = 'cancel' and p.status in ('requested','assigned') then
    update pickup_requests set status = 'cancelled' where id = p.id;
  else raise exception 'Transisi % tidak valid dari status %', p_action, p.status; end if;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (p.organization_id, v_uid, 'pickup.' || p_action, 'pickup_requests', p.id, null);
  return (select status from pickup_requests where id = p.id);
end $$;

create or replace function record_zero_waste_habit(p_customer_id uuid, p_action_type text, p_merchant_code text)
returns int language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_pts int;
begin
  select organization_id into v_org from customers where id = p_customer_id and user_id = auth.uid() and status = 'active';
  if v_org is null then raise exception 'Not authorized'; end if;
  if coalesce(length(trim(p_merchant_code)),0) < 4 then raise exception 'Kode mitra tidak valid'; end if;
  v_pts := case p_action_type when 'refill' then 15 when 'tumbler' then 10 when 'tas_belanja' then 10
                              when 'tolak_plastik' then 5 else null end;
  if v_pts is null then raise exception 'Jenis aksi tidak dikenal'; end if;
  insert into zero_waste_actions(organization_id, customer_id, action_type, merchant_code, points)
  values (v_org, p_customer_id, p_action_type, trim(p_merchant_code), v_pts);
  insert into citizen_profiles_ext(customer_id, organization_id) values (p_customer_id, v_org) on conflict do nothing;
  update citizen_profiles_ext set eco_points = eco_points + v_pts,
    single_use_avoided_count = single_use_avoided_count + 1 where customer_id = p_customer_id;
  return v_pts;
end $$;

revoke all on function approve_waste_deposit_v2(uuid,uuid,uuid,uuid,numeric,numeric,text,uuid,uuid),
  claim_and_update_pickup(uuid,text), record_zero_waste_habit(uuid,text,text) from public, anon;
grant execute on function approve_waste_deposit_v2(uuid,uuid,uuid,uuid,numeric,numeric,text,uuid,uuid),
  claim_and_update_pickup(uuid,text), record_zero_waste_habit(uuid,text,text) to authenticated;

-- ===== Bagian 2: penukaran reward & pemenuhan PO B2B =====
create or replace function redeem_eco_reward(p_customer_id uuid, p_reward_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_org uuid; r eco_rewards_catalog%rowtype; v_code text; v_lt uuid;
begin
  select organization_id into v_org from customers where id = p_customer_id and user_id = auth.uid() and status = 'active';
  if v_org is null then raise exception 'Not authorized'; end if;
  select * into r from eco_rewards_catalog where id = p_reward_id and organization_id = v_org and is_active;
  if not found then raise exception 'Reward tidak tersedia'; end if;

  insert into wallets(organization_id, customer_id) values (v_org, p_customer_id) on conflict (customer_id) do nothing;
  perform 1 from wallets where customer_id = p_customer_id for update;
  insert into citizen_profiles_ext(customer_id, organization_id) values (p_customer_id, v_org) on conflict do nothing;
  perform 1 from citizen_profiles_ext where customer_id = p_customer_id for update;

  -- check constraint (>= 0) pada saldo/poin menggagalkan penukaran jika tidak cukup
  if r.cost_idr > 0 then
    update wallets set balance = balance - r.cost_idr, updated_at = now() where customer_id = p_customer_id;
    insert into ledger_transactions(organization_id, kind, memo, posted_by)
    values (v_org, 'withdrawal', 'Reward ' || r.name || ' customer ' || p_customer_id::text, auth.uid()) returning id into v_lt;
    insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
      (v_lt, '2100-CUSTOMER-WALLET-LIABILITY', r.cost_idr, 0), (v_lt, '1000-CASH', 0, r.cost_idr);
  end if;
  if r.cost_points > 0 then
    update citizen_profiles_ext set eco_points = eco_points - r.cost_points where customer_id = p_customer_id;
  end if;

  v_code := 'VCH-' || upper(substr(md5(gen_random_uuid()::text), 1, 8));
  insert into reward_redemptions(organization_id, customer_id, reward_id, voucher_code, paid_idr, paid_points)
  values (v_org, p_customer_id, r.id, v_code, r.cost_idr, r.cost_points);
  insert into audit_logs(organization_id, actor_id, action, entity, details)
  values (v_org, auth.uid(), 'reward.redeemed', 'reward_redemptions',
          jsonb_build_object('reward', r.name, 'idr', r.cost_idr, 'points', r.cost_points, 'voucher', v_code));
  return v_code;
end $$;

create or replace function fulfill_b2b_order(p_order_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); o b2b_purchase_orders%rowtype; v_batch uuid; v_qty numeric;
  v_sale uuid := gen_random_uuid(); v_lt uuid; v_value numeric; v_cert text;
begin
  select * into o from b2b_purchase_orders where id = p_order_id for update;
  if not found then raise exception 'PO tidak ditemukan'; end if;
  if not has_role(o.organization_id, array['platform_admin','org_manager','warehouse_operator']) then
    raise exception 'Not authorized'; end if;
  if o.status <> 'submitted' then raise exception 'PO sudah diproses'; end if;

  select id, quantity_kg into v_batch, v_qty from inventory_batches
   where warehouse_id = o.warehouse_id and material_id = o.material_id for update;
  if v_batch is null or v_qty < o.quantity_kg then raise exception 'Stok gudang tidak cukup'; end if;

  v_value := round(o.quantity_kg * o.unit_price, 2);
  update inventory_batches set quantity_kg = quantity_kg - o.quantity_kg, updated_at = now() where id = v_batch;
  insert into inventory_movements(organization_id, batch_id, movement_type, quantity_kg, created_by)
  values (o.organization_id, v_batch, 'stock_out', o.quantity_kg, v_uid);

  insert into sales(id, organization_id, buyer_id, warehouse_id, total_value, created_by)
  values (v_sale, o.organization_id, o.buyer_id, o.warehouse_id, v_value, v_uid);
  insert into sale_items(sale_id, material_id, quantity_kg, unit_price, line_value)
  values (v_sale, o.material_id, o.quantity_kg, o.unit_price, v_value);
  insert into ledger_transactions(organization_id, kind, memo, posted_by)
  values (o.organization_id, 'sale', 'Penjualan PO ' || o.id::text, v_uid) returning id into v_lt;
  insert into ledger_entries(ledger_transaction_id, account_code, debit, credit) values
    (v_lt, '1000-CASH', v_value, 0), (v_lt, '1200-INVENTORY-CLEARING', 0, v_value);

  v_cert := 'ESG-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(md5(o.id::text), 1, 6));
  update b2b_purchase_orders set status = 'fulfilled', sale_id = v_sale, certificate_no = v_cert where id = o.id;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (o.organization_id, v_uid, 'b2b.fulfilled', 'b2b_purchase_orders', o.id,
          jsonb_build_object('kg', o.quantity_kg, 'value', v_value, 'certificate', v_cert));
  return v_cert;
end $$;

revoke all on function redeem_eco_reward(uuid,uuid), fulfill_b2b_order(uuid) from public, anon;
grant execute on function redeem_eco_reward(uuid,uuid), fulfill_b2b_order(uuid) to authenticated;
