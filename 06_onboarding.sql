-- ECOVERSE 06_onboarding.sql (aditif): gabung dengan kode undangan, mitra, bounty laporan sampah
alter table organizations add column if not exists join_code text unique;
update organizations set join_code = upper(substr(md5(id::text || random()::text),1,8)) where join_code is null;
alter table organizations alter column join_code set default upper(substr(md5(gen_random_uuid()::text),1,8));

create table if not exists partner_merchants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  code text not null, name text not null, is_active boolean not null default true,
  unique (organization_id, code));
alter table partner_merchants enable row level security;
create policy pm_read on partner_merchants for select using (is_member(organization_id));
create policy pm_write on partner_merchants for all
  using (has_role(organization_id, array['platform_admin','org_manager']))
  with check (has_role(organization_id, array['platform_admin','org_manager']));

-- Warga & pembeli bergabung sendiri; kurir/staf hanya ditambahkan manajer (add_organization_member)
create or replace function join_organization(p_code text, p_role text, p_full_name text, p_rt text default null, p_rw text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_org uuid; v_cid uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if p_role not in ('customer','buyer') then raise exception 'Peran ini hanya bisa ditambahkan oleh manajer'; end if;
  if coalesce(length(trim(p_full_name)),0) < 2 then raise exception 'Nama wajib diisi'; end if;
  select id into v_org from organizations where join_code = upper(trim(p_code)) and status = 'active';
  if v_org is null then raise exception 'Kode undangan tidak ditemukan'; end if;
  if exists (select 1 from organization_members where organization_id = v_org and user_id = v_uid) then
    raise exception 'Anda sudah tergabung di organisasi ini'; end if;
  insert into organization_members(organization_id, user_id, role_code) values (v_org, v_uid, p_role);
  if p_role = 'customer' then
    insert into customers(organization_id, user_id, code, full_name)
    values (v_org, v_uid, 'NSB-' || upper(substr(md5(v_uid::text || v_org::text),1,4)), trim(p_full_name)) returning id into v_cid;
    insert into wallets(organization_id, customer_id) values (v_org, v_cid);
    insert into citizen_profiles_ext(customer_id, organization_id, rt, rw) values (v_cid, v_org, nullif(trim(p_rt),''), nullif(trim(p_rw),''));
  else
    insert into buyers(organization_id, name, user_id) values (v_org, trim(p_full_name), v_uid);
  end if;
  insert into audit_logs(organization_id, actor_id, action, entity, details)
  values (v_org, v_uid, 'member.joined', 'organization_members', jsonb_build_object('role', p_role));
  return v_org;
end $$;

-- validasi kode mitra (jika organisasi punya daftar mitra aktif)
create or replace function record_zero_waste_habit(p_customer_id uuid, p_action_type text, p_merchant_code text)
returns int language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_pts int; v_code text := upper(trim(coalesce(p_merchant_code,'')));
begin
  select organization_id into v_org from customers where id = p_customer_id and user_id = auth.uid() and status = 'active';
  if v_org is null then raise exception 'Not authorized'; end if;
  if exists (select 1 from partner_merchants where organization_id = v_org and is_active) then
    perform 1 from partner_merchants where organization_id = v_org and is_active and upper(code) = v_code;
    if not found then raise exception 'Kode mitra tidak terdaftar'; end if;
  elsif length(v_code) < 4 then raise exception 'Kode mitra tidak valid'; end if;
  v_pts := case p_action_type when 'refill' then 15 when 'tumbler' then 10 when 'tas_belanja' then 10 when 'tolak_plastik' then 5 else null end;
  if v_pts is null then raise exception 'Jenis aksi tidak dikenal'; end if;
  insert into zero_waste_actions(organization_id, customer_id, action_type, merchant_code, points) values (v_org, p_customer_id, p_action_type, v_code, v_pts);
  insert into citizen_profiles_ext(customer_id, organization_id) values (p_customer_id, v_org) on conflict do nothing;
  update citizen_profiles_ext set eco_points = eco_points + v_pts, single_use_avoided_count = single_use_avoided_count + 1 where customer_id = p_customer_id;
  return v_pts;
end $$;

create or replace function clear_litter_report(p_report_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare r community_clean_reports%rowtype;
begin
  select * into r from community_clean_reports where id = p_report_id for update;
  if not found then raise exception 'Laporan tidak ditemukan'; end if;
  if not has_role(r.organization_id, array['platform_admin','org_manager','operator']) then raise exception 'Not authorized'; end if;
  if r.status <> 'open' then raise exception 'Laporan sudah selesai'; end if;
  update community_clean_reports set status = 'cleared', cleared_by = auth.uid() where id = r.id;
  insert into citizen_profiles_ext(customer_id, organization_id) values (r.reporter_customer_id, r.organization_id) on conflict do nothing;
  update citizen_profiles_ext set eco_points = eco_points + r.bounty_points where customer_id = r.reporter_customer_id;
  insert into audit_logs(organization_id, actor_id, action, entity, entity_id, details)
  values (r.organization_id, auth.uid(), 'litter.cleared', 'community_clean_reports', r.id, jsonb_build_object('bounty', r.bounty_points));
  return r.bounty_points;
end $$;

revoke all on function join_organization(text,text,text,text,text), record_zero_waste_habit(uuid,text,text), clear_litter_report(uuid) from public, anon;
grant execute on function join_organization(text,text,text,text,text), record_zero_waste_habit(uuid,text,text), clear_litter_report(uuid) to authenticated;
