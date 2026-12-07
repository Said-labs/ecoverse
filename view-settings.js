// Module K: Organization settings, branches, warehouses, users & roles, audit log
import { supabase } from './supabase.js';
import { ROLE_LABELS } from './config.js';
import { $, esc, toast, formModal, formatDateTime, friendlyError, badge, tableHtml } from './utils.js';

export async function render(root, state) {
  root.innerHTML = '<div id="st-wrap"><p class="loading">Memuat…</p></div>';
  const roleOpts = Object.entries(ROLE_LABELS).filter(([k]) => k !== 'platform_admin' || state.role === 'platform_admin').map(([value, label]) => ({ value, label }));

  async function load() {
    const [org, fac, wh, mem, cu, au] = await Promise.all([
      supabase.from('organizations').select('id,name,country,currency').eq('id', state.orgId).single(),
      supabase.from('facilities').select('id,name,address,status').eq('organization_id', state.orgId).order('name'),
      supabase.from('warehouses').select('id,name,facility_id,status,facilities(name)').eq('organization_id', state.orgId).order('name'),
      supabase.from('organization_members').select('id,user_id,role_code,status,profiles(full_name)').eq('organization_id', state.orgId).order('created_at'),
      supabase.from('customers').select('id,code,full_name').eq('organization_id', state.orgId).eq('status', 'active').order('full_name').limit(1000),
      supabase.from('audit_logs').select('id,action,entity,created_at,details').eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(100)]);
    const err = [org, fac, wh, mem, cu, au].find((r) => r.error); if (err) { $('#st-wrap').innerHTML = `<p class="form-error">${esc(friendlyError(err.error))}</p>`; return; }
    const o = org.data;
    $('#st-wrap').innerHTML = `
      <div class="card"><div class="page-head"><h2 class="card-title">Profil organisasi</h2><button class="btn btn-secondary btn-sm" id="o-edit">Ubah</button></div>
        <p><strong>${esc(o.name)}</strong> · ${esc(o.country)} · ${esc(o.currency)}</p></div>
      <div class="card" style="margin-top:16px"><div class="page-head"><h2 class="card-title">Cabang</h2><button class="btn btn-primary btn-sm" id="f-add">+ Cabang</button></div>
        ${tableHtml(['Nama', 'Alamat', 'Status', ''], fac.data.map((f) => [esc(f.name), esc(f.address || '—'), badge(f.status), `<button class="btn btn-ghost btn-sm" data-f="${esc(f.id)}">Ubah</button>`]))}</div>
      <div class="card" style="margin-top:16px"><div class="page-head"><h2 class="card-title">Gudang</h2><button class="btn btn-primary btn-sm" id="w-add">+ Gudang</button></div>
        ${tableHtml(['Nama', 'Cabang', 'Status', ''], wh.data.map((w) => [esc(w.name), esc(w.facilities?.name || '—'), badge(w.status), `<button class="btn btn-ghost btn-sm" data-w="${esc(w.id)}">Ubah</button>`]))}</div>
      <div class="card" style="margin-top:16px"><div class="page-head"><h2 class="card-title">Pengguna &amp; peran</h2><button class="btn btn-primary btn-sm" id="m-add">+ Tambah pengguna</button></div>
        ${tableHtml(['Nama', 'Peran', 'Status', ''], mem.data.map((m) => [esc(m.profiles?.full_name || m.user_id), esc(ROLE_LABELS[m.role_code] || m.role_code), badge(m.status),
          m.user_id === state.user.id ? '<span class="field-hint">Anda</span>' : `<button class="btn btn-ghost btn-sm" data-m="${esc(m.id)}">Ubah</button>`]))}
        <p class="field-hint">Pengguna harus mendaftar sendiri terlebih dahulu; tambahkan lewat email mereka. Untuk peran Nasabah, tautkan ke data nasabah.</p></div>
      <div class="card" style="margin-top:16px"><h2 class="card-title">Log audit (100 terakhir, tidak dapat diubah)</h2>${tableHtml(['Waktu', 'Aksi', 'Entitas', 'Detail'], au.data.map((a) => [formatDateTime(a.created_at), esc(a.action), esc(a.entity || ''), `<span class="mono">${esc(a.details ? JSON.stringify(a.details) : '')}</span>`]))}</div>`;

    $('#o-edit').addEventListener('click', () => formModal({ title: 'Profil organisasi', fields: [{ name: 'name', label: 'Nama organisasi', value: o.name, required: true }],
      onSubmit: async (v) => { const { error } = await supabase.from('organizations').update({ name: v.name }).eq('id', o.id); if (error) throw error; toast('Disimpan.', 'success'); load(); } }));

    const facForm = (f = {}) => formModal({ title: f.id ? 'Ubah cabang' : 'Tambah cabang', fields: [
      { name: 'name', label: 'Nama', value: f.name, required: true }, { name: 'address', label: 'Alamat', value: f.address }, { name: 'active', label: 'Aktif', type: 'checkbox', value: f.id ? f.status === 'active' : true }],
    onSubmit: async (v) => { const row = { name: v.name, address: v.address, status: v.active ? 'active' : 'inactive' };
      const r = f.id ? await supabase.from('facilities').update(row).eq('id', f.id) : await supabase.from('facilities').insert({ ...row, organization_id: state.orgId }); if (r.error) throw r.error; load(); } });
    $('#f-add').addEventListener('click', () => facForm());
    const whForm = (w = {}) => formModal({ title: w.id ? 'Ubah gudang' : 'Tambah gudang', fields: [
      { name: 'name', label: 'Nama', value: w.name, required: true },
      { name: 'facility_id', label: 'Cabang', type: 'select', value: w.facility_id, placeholder: '— semua cabang —', options: fac.data.map((f) => ({ value: f.id, label: f.name })) },
      { name: 'active', label: 'Aktif', type: 'checkbox', value: w.id ? w.status === 'active' : true }],
    onSubmit: async (v) => { const row = { name: v.name, facility_id: v.facility_id || null, status: v.active ? 'active' : 'inactive' };
      const r = w.id ? await supabase.from('warehouses').update(row).eq('id', w.id) : await supabase.from('warehouses').insert({ ...row, organization_id: state.orgId }); if (r.error) throw r.error; load(); } });
    $('#w-add').addEventListener('click', () => whForm());
    $('#m-add').addEventListener('click', () => formModal({ title: 'Tambah pengguna', fields: [
      { name: 'email', label: 'Email (sudah terdaftar)', type: 'email', required: true },
      { name: 'role', label: 'Peran', type: 'select', required: true, options: roleOpts, value: 'operator' },
      { name: 'customer_id', label: 'Tautkan ke nasabah (untuk peran Nasabah)', type: 'select', placeholder: '— tidak —', options: cu.data.map((c) => ({ value: c.id, label: `${c.code} — ${c.full_name}` })) }],
    onSubmit: async (v) => { const { error } = await supabase.rpc('add_organization_member', { p_org: state.orgId, p_email: v.email, p_role: v.role, p_customer_id: v.customer_id || null }); if (error) throw error; toast('Pengguna ditambahkan.', 'success'); load(); } }));

    $('#st-wrap').querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => facForm(fac.data.find((x) => x.id === b.dataset.f))));
    $('#st-wrap').querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => whForm(wh.data.find((x) => x.id === b.dataset.w))));
    $('#st-wrap').querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => {
      const m = mem.data.find((x) => x.id === b.dataset.m);
      formModal({ title: `Ubah ${m.profiles?.full_name || 'pengguna'}`, fields: [
        { name: 'role', label: 'Peran', type: 'select', value: m.role_code, options: roleOpts },
        { name: 'active', label: 'Aktif', type: 'checkbox', value: m.status === 'active' }],
      onSubmit: async (v) => { const { error } = await supabase.from('organization_members').update({ role_code: v.role, status: v.active ? 'active' : 'inactive' }).eq('id', m.id); if (error) throw error; toast('Disimpan.', 'success'); load(); } });
    }));
  }
  load();
}
