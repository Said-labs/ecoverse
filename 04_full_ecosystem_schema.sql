-- ECOVERSE 04_full_ecosystem_schema.sql (additive, aman dijalankan setelah 01-03)
insert into roles(code, description) values
 ('courier','Kurir jemput'),('buyer','Pembeli industri B2B') on conflict do nothing;

alter table buyers add column if not exists user_id uuid references profiles(id);
alter table transactions add column if not exists sorting_tier text;
alter table transactions add column if not exists eco_points int not null default 0;

create table if not exists sorting_quality_tiers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  code text not null, label text not null,
  multiplier numeric(5,4) not null check (multiplier > 0 and multiplier <= 1.15),
  unique (organization_id, code));
insert into sorting_quality_tiers(organization_id, code, label, multiplier)
  select o.id, t.code, t.label, t.m from organizations o,
  (values ('bersih','Bersih Terpilah',1.10),('standar','Standar',1.00),('kotor','Tercampur/Kotor',0.75)) t(code,label,m)
  on conflict do nothing;

create table if not exists citizen_profiles_ext (
  customer_id uuid primary key references customers(id) on delete cascade,
  organization_id uuid not null references organizations(id),
  rt text, rw text,
  eco_points int not null default 0 check (eco_points >= 0),
  eco_tier text not null default 'Pemula Hijau',
  streak_weeks int not null default 0, last_sorted_week date,
  single_use_avoided_count int not null default 0,
  total_sorted_kg numeric(14,3) not null default 0,
  clean_kg numeric(14,3) not null default 0);

create table if not exists pickup_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  customer_id uuid not null references customers(id),
  materials text not null, est_kg numeric(10,2) check (est_kg > 0),
  window_start timestamptz, window_end timestamptz,
  address text not null, notes text,
  status text not null default 'requested'
    check (status in ('requested','assigned','en_route','weighed_and_credited','cancelled')),
  courier_id uuid references profiles(id),
  transaction_id uuid references transactions(id),
  created_at timestamptz not null default now());

create table if not exists zero_waste_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  customer_id uuid not null references customers(id),
  action_type text not null check (action_type in ('refill','tumbler','tas_belanja','tolak_plastik')),
  merchant_code text not null, points int not null check (points > 0),
  created_at timestamptz not null default now());

create table if not exists eco_rewards_catalog (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('cash','bank','ewallet','sembako','pln','refill')),
  cost_idr numeric(14,2) not null default 0 check (cost_idr >= 0),
  cost_points int not null default 0 check (cost_points >= 0),
  is_active boolean not null default true,
  check (cost_idr > 0 or cost_points > 0));
insert into eco_rewards_catalog(organization_id, name, kind, cost_idr, cost_points)
  select o.id, r.n, r.k, r.i, r.p from organizations o,
  (values ('Paket Sembako Hemat','sembako',50000,0),('Token PLN 20rb','pln',20000,0),
          ('Voucher Isi Ulang Sabun','refill',0,100),('Tarik Tunai di TPS','cash',10000,0)) r(n,k,i,p)
  where not exists (select 1 from eco_rewards_catalog c where c.organization_id = o.id);

create table if not exists reward_redemptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  customer_id uuid not null references customers(id),
  reward_id uuid not null references eco_rewards_catalog(id),
  voucher_code text not null unique,
  paid_idr numeric(14,2) not null default 0, paid_points int not null default 0,
  created_at timestamptz not null default now());

create table if not exists community_clean_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  reporter_customer_id uuid not null references customers(id),
  location text not null, description text,
  bounty_points int not null default 20 check (bounty_points > 0),
  status text not null default 'open' check (status in ('open','cleared')),
  cleared_by uuid references profiles(id),
  created_at timestamptz not null default now());

create table if not exists b2b_purchase_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  buyer_id uuid not null references buyers(id),
  warehouse_id uuid not null references warehouses(id),
  material_id uuid not null references materials(id),
  quantity_kg numeric(14,3) not null check (quantity_kg > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  status text not null default 'submitted' check (status in ('submitted','fulfilled','cancelled')),
  sale_id uuid references sales(id),
  certificate_no text unique,
  created_at timestamptz not null default now());

create or replace view v_rt_rw_leaderboard with (security_invoker = true) as
  select organization_id, coalesce(rt,'-') as rt, coalesce(rw,'-') as rw,
         sum(total_sorted_kg) as total_kg,
         round(100 * sum(clean_kg) / nullif(sum(total_sorted_kg),0), 1) as purity_pct,
         sum(single_use_avoided_count) as single_use_avoided
  from citizen_profiles_ext group by organization_id, rt, rw;

create or replace view v_citizen_full_stats with (security_invoker = true) as
  select c.id as customer_id, c.organization_id, c.code, c.full_name,
         coalesce(w.balance,0) as wallet_balance, e.eco_points, e.eco_tier, e.streak_weeks,
         e.total_sorted_kg, e.clean_kg, e.single_use_avoided_count, e.rt, e.rw
  from customers c left join wallets w on w.customer_id = c.id
  left join citizen_profiles_ext e on e.customer_id = c.id;

-- RLS: tulis hanya lewat RPC, kecuali pengajuan jemput & laporan oleh warga
do $$ declare t text; begin
  foreach t in array array['sorting_quality_tiers','citizen_profiles_ext','pickup_requests',
    'zero_waste_actions','eco_rewards_catalog','reward_redemptions','community_clean_reports','b2b_purchase_orders']
  loop execute format('alter table %I enable row level security', t); end loop; end $$;

create policy sqt_read on sorting_quality_tiers for select using (is_member(organization_id));
create policy sqt_write on sorting_quality_tiers for all
  using (has_role(organization_id, array['platform_admin','org_manager']))
  with check (has_role(organization_id, array['platform_admin','org_manager']));
create policy erc_read on eco_rewards_catalog for select using (is_member(organization_id));
create policy erc_write on eco_rewards_catalog for all
  using (has_role(organization_id, array['platform_admin','org_manager']))
  with check (has_role(organization_id, array['platform_admin','org_manager']));
create policy cpe_read on citizen_profiles_ext for select
  using (is_staff(organization_id) or customer_id in (select my_customer_ids()) or is_member(organization_id));
create policy cpe_update_loc on citizen_profiles_ext for update
  using (customer_id in (select my_customer_ids())) with check (customer_id in (select my_customer_ids()));
create policy pr_read on pickup_requests for select using (
  is_staff(organization_id) or has_role(organization_id, array['courier'])
  or customer_id in (select my_customer_ids()));
create policy pr_insert on pickup_requests for insert
  with check (customer_id in (select my_customer_ids()) and status = 'requested');
create policy zwa_read on zero_waste_actions for select
  using (is_staff(organization_id) or customer_id in (select my_customer_ids()));
create policy rr_read on reward_redemptions for select
  using (is_staff(organization_id) or customer_id in (select my_customer_ids()));
create policy ccr_read on community_clean_reports for select using (is_member(organization_id));
create policy ccr_insert on community_clean_reports for insert
  with check (reporter_customer_id in (select my_customer_ids()) and status = 'open');
create policy ccr_clear on community_clean_reports for update
  using (has_role(organization_id, array['platform_admin','org_manager','operator']));
create policy po_read on b2b_purchase_orders for select using (
  is_staff(organization_id) or buyer_id in (select id from buyers where user_id = auth.uid()));
create policy po_insert on b2b_purchase_orders for insert with check (
  status = 'submitted' and buyer_id in (select id from buyers where user_id = auth.uid()));
