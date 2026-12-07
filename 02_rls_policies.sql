-- ECOVERSE 02_rls_policies.sql
-- Membership is derived server-side from auth.uid(). No INSERT/UPDATE/DELETE policies exist for
-- wallets, ledger_*, transactions, transaction_items, weighing_records, inventory_*, sales, sale_items,
-- audit_logs: those tables can only be changed through SECURITY DEFINER RPCs (03_atomic_rpcs.sql).

create or replace function is_member(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from organization_members
                 where organization_id = p_org and user_id = auth.uid() and status = 'active') $$;

create or replace function has_role(p_org uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from organization_members
                 where organization_id = p_org and user_id = auth.uid()
                   and status = 'active' and role_code = any(p_roles)) $$;

create or replace function is_staff(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select has_role(p_org, array['platform_admin','org_manager','operator','warehouse_operator']) $$;

create or replace function my_customer_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from customers where user_id = auth.uid() $$;

revoke all on function is_member(uuid), has_role(uuid,text[]), is_staff(uuid), my_customer_ids() from public, anon;
grant execute on function is_member(uuid), has_role(uuid,text[]), is_staff(uuid), my_customer_ids() to authenticated;

-- profiles
create policy profiles_self_read on profiles for select using (id = auth.uid());
create policy profiles_peer_read on profiles for select using (
  exists (select 1 from organization_members a join organization_members b
          on a.organization_id = b.organization_id
          where a.user_id = auth.uid() and b.user_id = profiles.id and a.status = 'active'
            and a.role_code in ('platform_admin','org_manager')));
create policy profiles_self_update on profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- organizations / members (writes only by manager/admin; creation goes through bootstrap RPC)
create policy org_read on organizations for select using (is_member(id));
create policy org_update on organizations for update
  using (has_role(id, array['platform_admin','org_manager'])) with check (has_role(id, array['platform_admin','org_manager']));
create policy members_read on organization_members for select using (
  user_id = auth.uid() or has_role(organization_id, array['platform_admin','org_manager']));
create policy members_write on organization_members for all
  using (has_role(organization_id, array['platform_admin','org_manager']))
  with check (has_role(organization_id, array['platform_admin','org_manager']));
create policy roles_read on roles for select to authenticated using (true);

-- Catalog-style tables: any member reads, managers write
do $$ declare t text; begin
  foreach t in array array['facilities','warehouses','material_categories','materials','material_prices'] loop
    execute format('create policy %I on %I for select using (is_member(organization_id))', t||'_read', t);
    execute format('create policy %I on %I for all using (has_role(organization_id, array[''platform_admin'',''org_manager''])) with check (has_role(organization_id, array[''platform_admin'',''org_manager'']))', t||'_write', t);
  end loop; end $$;

-- customers: staff read all in org, customer reads self; managers + operators write
create policy customers_read on customers for select using (is_staff(organization_id) or user_id = auth.uid());
create policy customers_write on customers for all
  using (has_role(organization_id, array['platform_admin','org_manager','operator']))
  with check (has_role(organization_id, array['platform_admin','org_manager','operator']));

-- transactions & children: staff all, customer own (read only)
create policy tx_read on transactions for select using (is_staff(organization_id) or customer_id in (select my_customer_ids()));
create policy txi_read on transaction_items for select using (exists (select 1 from transactions t where t.id = transaction_id));
create policy wr_read on weighing_records for select using (exists (select 1 from transaction_items i where i.id = transaction_item_id));

-- wallets: staff + owner read; no direct writes
create policy wallets_read on wallets for select using (is_staff(organization_id) or customer_id in (select my_customer_ids()));

-- ledger: staff read only
create policy lt_read on ledger_transactions for select using (is_staff(organization_id));
create policy le_read on ledger_entries for select using (exists (select 1 from ledger_transactions l where l.id = ledger_transaction_id));

-- inventory, buyers, sales, submissions: staff read; buyers writable by manager/warehouse_operator
create policy ib_read on inventory_batches for select using (is_staff(organization_id));
create policy im_read on inventory_movements for select using (is_staff(organization_id));
create policy sales_read on sales for select using (is_staff(organization_id));
create policy si_read on sale_items for select using (exists (select 1 from sales s where s.id = sale_id));
create policy ws_read on waste_submissions for select using (is_staff(organization_id) or customer_id in (select my_customer_ids()));
create policy wi_read on waste_items for select using (exists (select 1 from waste_submissions s where s.id = submission_id));
create policy buyers_read on buyers for select using (is_staff(organization_id));
create policy buyers_write on buyers for all
  using (has_role(organization_id, array['platform_admin','org_manager','warehouse_operator']))
  with check (has_role(organization_id, array['platform_admin','org_manager','warehouse_operator']));

-- withdrawals: customer inserts own pending request not exceeding balance; staff read; decisions via RPC only
create policy wd_read on withdrawal_requests for select using (
  has_role(organization_id, array['platform_admin','org_manager']) or customer_id in (select my_customer_ids()));
create policy wd_insert on withdrawal_requests for insert with check (
  customer_id in (select my_customer_ids()) and status = 'pending' and decided_by is null
  and amount <= coalesce((select balance from wallets w where w.customer_id = withdrawal_requests.customer_id), 0)
  and organization_id = (select organization_id from customers c where c.id = withdrawal_requests.customer_id));

-- audit logs: managers/admins read only
create policy audit_read on audit_logs for select using (has_role(organization_id, array['platform_admin','org_manager']));

-- Defense in depth: strip direct write grants on RPC-only tables
revoke insert, update, delete on wallets, ledger_transactions, ledger_entries, transactions,
  transaction_items, weighing_records, inventory_batches, inventory_movements, sales, sale_items,
  waste_submissions, waste_items, audit_logs from anon, authenticated;
revoke insert, update, delete on withdrawal_requests from anon;
revoke update, delete on withdrawal_requests from authenticated;

-- (added) users may create only their own profile row; needed so managers can later add them to an organization
create policy profiles_self_insert on profiles for insert with check (id = auth.uid());
