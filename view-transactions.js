// Module F: Transaction history + controlled reversal
import { supabase } from './supabase.js';
import { CONFIG } from './config.js';
import { $, esc, toast, formModal, formatIDR, formatKg, formatDateTime, friendlyError, badge, tableHtml, pagerHtml } from './utils.js';

export async function render(root, state) {
  const PS = CONFIG.PAGE_SIZE; let page = 0, status = '', from = '', to = '';
  const canReverse = ['platform_admin', 'org_manager'].includes(state.role);
  root.innerHTML = `<div id="t-wrap"><div class="toolbar">
    <select id="t-status"><option value="">Semua status</option><option value="approved">approved</option><option value="pending">pending</option><option value="rejected">rejected</option><option value="reversed">reversed</option></select>
    <label>Dari <input type="date" id="t-from"></label><label>Sampai <input type="date" id="t-to"></label></div><div class="card" id="t-list"></div></div>`;

  async function load() {
    const box = $('#t-list'); box.innerHTML = '<p class="loading">Memuat…</p>';
    let q = supabase.from('transactions').select(
      'id,reference_no,created_at,total_value,status,reversal_reason,customers(full_name),facilities(name),operator:profiles!operator_id(full_name),transaction_items(gross_weight,tare_weight,net_weight,unit_price_snapshot,materials(name))', { count: 'exact' })
      .eq('organization_id', state.orgId).order('created_at', { ascending: false }).range(page * PS, page * PS + PS - 1);
    if (state.branchId) q = q.eq('facility_id', state.branchId);
    if (status) q = q.eq('status', status);
    if (from) q = q.gte('created_at', `${from}T00:00:00+07:00`);
    if (to) q = q.lte('created_at', `${to}T23:59:59.999+07:00`);
    const { data, count, error } = await q;
    if (error) { box.innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
    const it = (t, f) => (t.transaction_items || []).map(f).join('<br>');
    box.innerHTML = tableHtml(['Referensi', 'Nasabah', 'Cabang', 'Operator', 'Tanggal', 'Material', 'Kotor', 'Tara', 'Bersih', 'Harga (snapshot)', 'Total', 'Status', ...(canReverse ? [''] : [])],
      data.map((t) => [`<span class="mono">${esc(t.reference_no)}</span>`, esc(t.customers?.full_name || '—'), esc(t.facilities?.name || '—'), esc(t.operator?.full_name || '—'), formatDateTime(t.created_at),
        it(t, (i) => esc(i.materials?.name)), it(t, (i) => formatKg(i.gross_weight)), it(t, (i) => formatKg(i.tare_weight)), it(t, (i) => formatKg(i.net_weight)), it(t, (i) => formatIDR(i.unit_price_snapshot)),
        formatIDR(t.total_value), badge(t.status) + (t.reversal_reason ? `<div class="field-hint">${esc(t.reversal_reason)}</div>` : ''),
        ...(canReverse ? [t.status === 'approved' ? `<button class="btn btn-ghost btn-sm" data-rev="${esc(t.id)}">Batalkan</button>` : ''] : [])]), [6, 7, 8, 9, 10]) + pagerHtml(page, count || 0, PS);
  }
  $('#t-status').addEventListener('change', (e) => { status = e.target.value; page = 0; load(); });
  $('#t-from').addEventListener('change', (e) => { from = e.target.value; page = 0; load(); });
  $('#t-to').addEventListener('change', (e) => { to = e.target.value; page = 0; load(); });
  $('#t-list').addEventListener('click', (e) => {
    const p = e.target.closest('[data-page]'); if (p) { page += p.dataset.page === 'next' ? 1 : -1; return load(); }
    const r = e.target.closest('[data-rev]'); if (!r) return;
    formModal({ title: 'Batalkan transaksi', submitText: 'Batalkan transaksi', fields: [{ name: 'reason', label: 'Alasan pembatalan', type: 'textarea', required: true, hint: 'Saldo dompet dan stok dikurangi. Gagal jika saldo/stok sudah terpakai.' }],
      onSubmit: async (v) => { const { error } = await supabase.rpc('reverse_waste_transaction', { p_transaction_id: r.dataset.rev, p_reason: v.reason }); if (error) throw error; toast('Transaksi dibatalkan.', 'success'); load(); } });
  });
  load();
}
