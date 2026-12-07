// Module B: Customers
import { supabase } from './supabase.js';
import { CONFIG } from './config.js';
import { $, esc, toast, openModal, formModal, formatIDR, formatKg, formatDate, formatDateTime, friendlyError, debounce, badge, tableHtml, pagerHtml } from './utils.js';

export async function render(root, state) {
  const PS = CONFIG.PAGE_SIZE;
  let page = 0, q = '', status = '';
  root.innerHTML = `
    <div class="page-head"><div class="toolbar">
      <input class="search-input" id="c-q" placeholder="Cari nama, kode, atau telepon…" aria-label="Cari nasabah">
      <select id="c-status" aria-label="Filter status"><option value="">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option></select></div>
      <button class="btn btn-primary" id="c-add">+ Nasabah</button></div>
    <div class="card" id="c-list"></div>`;

  async function load() {
    const box = $('#c-list'); box.innerHTML = '<p class="loading">Memuat…</p>';
    let qy = supabase.from('customers').select('id,code,full_name,phone,address,status,created_at', { count: 'exact' })
      .eq('organization_id', state.orgId).order('full_name').range(page * PS, page * PS + PS - 1);
    if (status) qy = qy.eq('status', status);
    const s = q.replace(/[%,()*\\]/g, ' ').trim();
    if (s) qy = qy.or(`full_name.ilike.%${s}%,code.ilike.%${s}%,phone.ilike.%${s}%`);
    const { data, count, error } = await qy;
    if (error) { box.innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
    box.innerHTML = tableHtml(['Kode', 'Nama', 'Telepon', 'Status', 'Aksi'], data.map((c) => [
      `<span class="mono">${esc(c.code)}</span>`, esc(c.full_name), esc(c.phone || '—'), badge(c.status, c.status === 'active' ? 'Aktif' : 'Nonaktif'),
      `<button class="btn btn-ghost btn-sm" data-act="view" data-id="${esc(c.id)}">Detail</button>
       <button class="btn btn-ghost btn-sm" data-act="edit" data-id="${esc(c.id)}">Ubah</button>
       <button class="btn btn-ghost btn-sm" data-act="toggle" data-id="${esc(c.id)}">${c.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}</button>`])) + pagerHtml(page, count || 0, PS);
    box._rows = data;
  }

  const form = (c = {}) => [
    { name: 'code', label: 'Kode nasabah', value: c.code || `NSB-${Date.now().toString(36).toUpperCase().slice(-6)}`, required: true },
    { name: 'full_name', label: 'Nama lengkap', value: c.full_name, required: true },
    { name: 'phone', label: 'Telepon', value: c.phone },
    { name: 'address', label: 'Alamat', type: 'textarea', value: c.address }];

  async function detail(c) {
    const [w, rec, tx] = await Promise.all([
      supabase.from('wallets').select('balance').eq('customer_id', c.id).maybeSingle(),
      supabase.from('v_wallet_reconciliation').select('wallet_balance,ledger_balance').eq('customer_id', c.id).maybeSingle(),
      supabase.from('transactions').select('reference_no,created_at,total_value,status,transaction_items(net_weight,materials(name))').eq('customer_id', c.id).order('created_at', { ascending: false }).limit(20)]);
    const bal = Number(w.data?.balance || 0); const led = rec.data ? Number(rec.data.ledger_balance) : 0;
    openModal({
      title: `${c.full_name} (${c.code})`, size: 'lg',
      body: `<div class="grid-2"><div class="kpi-card"><div class="kpi-label">Saldo dompet</div><div class="kpi-value">${formatIDR(bal)}</div>
        <div class="kpi-sub">Buku besar: ${formatIDR(led)} ${Math.abs(bal - led) < 0.005 ? '✓ cocok' : '⚠ selisih'}</div></div>
        <div><p><strong>Telepon:</strong> ${esc(c.phone || '—')}</p><p><strong>Alamat:</strong> ${esc(c.address || '—')}</p><p><strong>Terdaftar:</strong> ${formatDate(c.created_at)}</p></div></div>
        <h3>Riwayat setoran</h3>` + tableHtml(['Referensi', 'Tanggal', 'Material', 'Berat bersih', 'Nilai', 'Status'], (tx.data || []).map((t) => [
          `<span class="mono">${esc(t.reference_no)}</span>`, formatDateTime(t.created_at),
          esc((t.transaction_items || []).map((i) => i.materials?.name).join(', ')), formatKg((t.transaction_items || []).reduce((a, i) => a + Number(i.net_weight), 0)),
          formatIDR(t.total_value), badge(t.status)]), [3, 4])
    });
  }

  $('#c-q').addEventListener('input', debounce((e) => { q = e.target.value; page = 0; load(); }));
  $('#c-status').addEventListener('change', (e) => { status = e.target.value; page = 0; load(); });
  $('#c-add').addEventListener('click', () => formModal({ title: 'Tambah nasabah', fields: form(), onSubmit: async (v) => {
    const { error } = await supabase.from('customers').insert({ ...v, organization_id: state.orgId });
    if (error) throw error; toast('Nasabah ditambahkan.', 'success'); load();
  } }));
  $('#c-list').addEventListener('click', async (e) => {
    const p = e.target.closest('[data-page]'); if (p) { page += p.dataset.page === 'next' ? 1 : -1; return load(); }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const c = $('#c-list')._rows.find((r) => r.id === b.dataset.id); if (!c) return;
    if (b.dataset.act === 'view') return detail(c);
    if (b.dataset.act === 'edit') return formModal({ title: 'Ubah nasabah', fields: form(c), onSubmit: async (v) => {
      const { error } = await supabase.from('customers').update(v).eq('id', c.id); if (error) throw error; toast('Perubahan disimpan.', 'success'); load(); } });
    const next = c.status === 'active' ? 'inactive' : 'active';
    const { error } = await supabase.from('customers').update({ status: next }).eq('id', c.id);
    if (error) toast(friendlyError(error), 'error'); else { toast(`Nasabah ${next === 'active' ? 'diaktifkan' : 'dinonaktifkan'}.`, 'success'); load(); }
  });
  load();
}
