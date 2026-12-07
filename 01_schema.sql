-- ECOVERSE 01_schema.sql : normalized schema, 25 core entities + 2 views
-- RLS is enabled on every table here; with no policies (02_rls_policies.sql) access is denied by default.
create extension if not exists pgcrypto;

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text, phone text, created_at timestamptz not null default now());

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null, country text not null default 'ID', currency text not null default 'IDR',
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now());

create table roles (code text primary key, description text);
insert into roles(code, description) values
 ('platform_admin','Platform administrator'),('org_manager','Organization manager'),
 ('operator','Waste-bank operator'),('warehouse_operator','Warehouse operator'),('customer','Customer');

create table organization_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  role_code text not null references roles(code),
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now(),
  unique (organization_id, user_id));

create table facilities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null, address text,
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now(),
  unique (id, organization_id));

create table warehouses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  facility_id uuid references facilities(id),
  name text not null,
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now());

create table customers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id uuid references profiles(id),
  code text not null, full_name text not null, phone text, address text,
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now(),
  unique (organization_id, code));

create table material_categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null, unique (organization_id, name));

create table materials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  category_id uuid references material_categories(id),
  code text not null, name text not null, unit text not null default 'kg',
  emission_factor numeric(10,4) not null default 0 check (emission_factor >= 0), -- kg CO2e avoided per kg (operational estimate)
  description text, is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organization_id, code));

create table material_prices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  material_id uuid not null references materials(id),
  facility_id uuid references facilities(id), -- null = organization default
  unit_price numeric(14,2) not null check (unit_price > 0),
  effective_from date not null default current_date,
  is_active boolean not null default true,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now());
create index on material_prices (material_id, facility_id, effective_from desc);

create table waste_submissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  customer_id uuid not null references customers(id),
  facility_id uuid not null references facilities(id),
  idempotency_key uuid unique,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  submitted_by uuid references profiles(id),
  created_at timestamptz not null default now());

create table waste_items (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references waste_submissions(id) on delete cascade,
  material_id uuid not null references materials(id),
  declared_weight numeric(12,3) not null check (declared_weight > 0));

create table transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  reference_no text not null unique,
  customer_id uuid not null references customers(id),
  facility_id uuid not null references facilities(id),
  operator_id uuid not null references profiles(id),
  submission_id uuid references waste_submissions(id),
  idempotency_key uuid not null unique,
  status text not null default 'approved' check (status in ('pending','approved','rejected','reversed')),
  total_value numeric(14,2) not null check (total_value >= 0),
  reversal_reason text, reversed_by uuid references profiles(id), reversed_at timestamptz,
  created_at timestamptz not null default now());
create index on transactions (organization_id, created_at desc);

create table transaction_items (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references transactions(id) on delete cascade,
  material_id uuid not null references materials(id),
  gross_weight numeric(12,3) not null check (gross_weight > 0),
  tare_weight numeric(12,3) not null check (tare_weight >= 0),
  net_weight numeric(12,3) not null check (net_weight > 0),
  unit_price_snapshot numeric(14,2) not null check (unit_price_snapshot > 0),
  line_value numeric(14,2) not null,
  check (net_weight = gross_weight - tare_weight));

create table weighing_records (
  id uuid primary key default gen_random_uuid(),
  transaction_item_id uuid not null references transaction_items(id) on delete cascade,
  gross_weight numeric(12,3) not null, tare_weight numeric(12,3) not null,
  net_weight numeric(12,3) generated always as (gross_weight - tare_weight) stored,
  weighed_by uuid references profiles(id), weighed_at timestamptz not null default now());

create table wallets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  customer_id uuid not null unique references customers(id),
  balance numeric(14,2) not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now());

create table ledger_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  transaction_id uuid references transactions(id),
  kind text not null check (kind in ('deposit','reversal','withdrawal','sale')),
  memo text, posted_by uuid references profiles(id),
  posted_at timestamptz not null default now());

create table ledger_entries (
  id uuid primary key default gen_random_uuid(),
  ledger_transaction_id uuid not null references ledger_transactions(id) on delete cascade,
  account_code text not null, -- 1200-INVENTORY-CLEARING, 2100-CUSTOMER-WALLET-LIABILITY
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  check ((debit = 0) <> (credit = 0)));

create table inventory_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  warehouse_id uuid not null references warehouses(id),
  material_id uuid not null references materials(id),
  quantity_kg numeric(14,3) not null default 0 check (quantity_kg >= 0),
  updated_at timestamptz not null default now(),
  unique (warehouse_id, material_id));

create table inventory_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  batch_id uuid not null references inventory_batches(id),
  movement_type text not null check (movement_type in ('stock_in','stock_out','reversal_out')),
  quantity_kg numeric(14,3) not null check (quantity_kg > 0),
  transaction_id uuid references transactions(id),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now());

create table buyers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null, phone text, address text,
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now());

create table sales (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  buyer_id uuid not null references buyers(id),
  warehouse_id uuid not null references warehouses(id),
  idempotency_key uuid unique,
  total_value numeric(14,2) not null check (total_value >= 0),
  status text not null default 'dispatched' check (status in ('dispatched','cancelled')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now());

create table sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references sales(id) on delete cascade,
  material_id uuid not null references materials(id),
  quantity_kg numeric(14,3) not null check (quantity_kg > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  line_value numeric(14,2) not null);

create table withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  customer_id uuid not null references customers(id),
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references profiles(id), decided_at timestamptz, reject_reason text,
  created_at timestamptz not null default now());

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id),
  actor_id uuid, action text not null, entity text, entity_id uuid, details jsonb,
  created_at timestamptz not null default now());

-- Audit logs are append-only
create function audit_logs_immutable() returns trigger language plpgsql as
$$ begin raise exception 'audit_logs is immutable'; end $$;
create trigger trg_audit_immutable before update or delete on audit_logs
  for each row execute function audit_logs_immutable();

-- Views (security_invoker so RLS of the caller applies)
create view v_current_inventory with (security_invoker = true) as
  select b.organization_id, b.warehouse_id, w.name as warehouse_name, b.material_id,
         m.code as material_code, m.name as material_name, b.quantity_kg
  from inventory_batches b join warehouses w on w.id = b.warehouse_id
  join materials m on m.id = b.material_id;

create view v_wallet_reconciliation with (security_invoker = true) as
  select w.organization_id, w.customer_id, w.balance as wallet_balance,
         coalesce((select sum(e.credit - e.debit) from ledger_entries e
                   join ledger_transactions lt on lt.id = e.ledger_transaction_id
                   where lt.organization_id = w.organization_id
                     and e.account_code = '2100-CUSTOMER-WALLET-LIABILITY'
                     and lt.memo like '%' || w.customer_id::text || '%'), 0) as ledger_balance
  from wallets w;

-- Enable RLS everywhere (policies come in 02_rls_policies.sql)
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop; end $$;
