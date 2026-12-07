// Marketplace B2B: stok gudang, Purchase Order, pemenuhan PO, sertifikat ESG yang bisa dicetak
import { supabase } from './supabase.js';
import { CONFIG } from './config.js';
import { $, esc, toast, openModal, confirmDialog, formatIDR, formatKg, formatDate, friendlyError, badge, tableHtml } from './utils.js';

const MANAGE = ['platform_admin', 'org_manager', 'warehouse_operator'];

export async function render(root, state) {
  const isBuyer = state.role === 'buyer', canManage = MANAGE.includes(state.role);
  const [stock, buyer] = await Promise.all([
    supabase.from('v_current_inventory').select('*').eq('organization_id', state.orgId).gt('quantity_kg', 0),
    isBuyer ? supabase.from('buyers').select('id,name').eq('organization_id', state.orgId).eq('user_id', state.user.id).maybeSingle() : Promise.resolve({ data: null })
  ]);
  if (stock.error || buyer.error) { root.innerHTML = `<p class="form-error">${esc(friendlyError(stock.error || buyer.error))}</p>`; return; }
  if (isBuyer && !buyer.data) { root.innerHTML = '<div class="notice notice-warning">Akun Anda belum dihubungkan ke data pembeli. Hubungi pengelola.</div>'; return; }

  async function loadOrders() {
    let q = supabase.from('b2b_purchase_orders').select('id,quantity_kg,unit_price,status,certificate_no,created_at,material_id,warehouse_id,buyers(name),materials(name,emission_factor),warehouses(name)')
      .eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(100);
    if (isBuyer) q = q.eq('buyer_id', buyer.data.id);
    const { data, error } = await q;
    if (error) { $('#po-list').innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
    $('#po-list').innerHTML = data.length ? tableHtml(['Tanggal', 'Pembeli', 'Material', 'Jumlah', 'Nilai', 'Status', ''], data.map((o) => [
      formatDate(o.created_at), esc(o.buyers?.name || ''), esc(o.materials?.name || ''), formatKg(o.quantity_kg), formatIDR(o.quantity_kg * o.unit_price),
      badge(o.status === 'fulfilled' ? 'approved' : o.status === 'cancelled' ? 'rejected' : 'pending', o.status),
      o.status === 'submitted' && canManage ? `<button class="btn btn-primary btn-sm" data-ful="${esc(o.id)}">Penuhi</button>`
        : o.certificate_no ? `<button class="btn btn-secondary btn-sm" data-cert="${esc(o.id)}">Sertifikat</button>` : ''])) : '<p class="empty-state">Belum ada PO.</p>';
    $('#po-list').querySelectorAll('[data-ful]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: 'Penuhi PO?', message: 'Stok gudang akan berkurang dan penjualan dicatat.' }))) return;
      const { error: e } = await supabase.rpc('fulfill_b2b_order', { p_order_id: b.dataset.ful });
      if (e) return toast(friendlyError(e), 'error', 7000);
      toast('PO dipenuhi. Sertifikat ESG diterbitkan.', 'success'); loadOrders();
    }));
    $('#po-list').querySelectorAll('[data-cert]').forEach((b) => b.addEventListener('click', () => {
      const o = data.find((x) => x.id === b.dataset.cert); const co2 = o.quantity_kg * Number(o.materials?.emission_factor || 0);
      openModal({ title: 'Sertifikat Ketertelusuran Material', size: 'lg', body: `<div class="cert">
        <h2>SERTIFIKAT KETERTELUSURAN MATERIAL & EMISI DIHINDARI</h2><p>No. <strong>${esc(o.certificate_no)}</strong></p>
        <p>Penerima: <strong>${esc(o.buyers?.name || '')}</strong><br>Material: <strong>${esc(o.materials?.name || '')}</strong><br>Jumlah: <strong>${formatKg(o.quantity_kg)}</strong><br>Asal gudang: ${esc(o.warehouses?.name || '')}<br>Tanggal: ${formatDate(o.created_at)}</p>
        <p>Perkiraan emisi dihindari: <strong>${co2 > 0 ? co2.toLocaleString('id-ID') + ' kg CO₂e' : 'faktor emisi belum diatur'}</strong></p>
        <small>${esc(CONFIG.EMISSION.method)} ${esc(CONFIG.EMISSION.disclaimer)}</small></div>`,
        footer: '<button class="btn btn-ghost" data-modal-close>Tutup</button><button class="btn btn-primary" id="cert-print">Cetak</button>' })
        .querySelector('#cert-print').addEventListener('click', () => window.print());
    }));
  }

  root.innerHTML = `<div class="card"><h2 class="card-title">Stok tersedia</h2>${stock.data.length ? tableHtml(['Gudang', 'Material', 'Stok'], stock.data.map((s) => [esc(s.warehouse_name), esc(s.material_name), formatKg(s.quantity_kg)])) : '<p class="empty-state">Belum ada stok.</p>'}</div>
    ${isBuyer ? `<form class="card form" id="po-form" novalidate><h2 class="card-title">Ajukan Purchase Order</h2>
      <label class="field"><span>Stok *</span><select id="po-stock">${stock.data.map((s, i) => `<option value="${i}">${esc(s.warehouse_name)} — ${esc(s.material_name)} (${formatKg(s.quantity_kg)})</option>`).join('')}</select></label>
      <div class="form-row"><label class="field"><span>Jumlah (kg) *</span><input id="po-kg" inputmode="decimal"></label>
      <label class="field"><span>Harga tawar per kg (IDR) *</span><input id="po-price" inputmode="decimal"></label></div>
      <button class="btn btn-primary" type="submit">Kirim PO</button></form>` : ''}
    <div class="card"><h2 class="card-title">Purchase Order</h2><div id="po-list"></div></div>`;

  if (isBuyer) $('#po-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const s = stock.data[Number($('#po-stock').value)]; const kg = Number($('#po-kg').value.replace(',', '.')); const pr = Number($('#po-price').value.replace(',', '.'));
    if (!s || !(kg > 0) || !(pr >= 0) || kg > Number(s.quantity_kg)) return toast('Periksa jumlah (tidak boleh melebihi stok) dan harga.', 'error');
    const { error } = await supabase.from('b2b_purchase_orders').insert({ organization_id: state.orgId, buyer_id: buyer.data.id, warehouse_id: s.warehouse_id, material_id: s.material_id, quantity_kg: kg, unit_price: pr });
    if (error) return toast(friendlyError(error), 'error');
    toast('PO terkirim.', 'success'); $('#po-form').reset(); loadOrders();
  });
  await loadOrders();
}
