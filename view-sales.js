// Module I: Buyers + material sales
import { supabase } from './supabase.js';
import { $, esc, uuid, toast, formModal, openModal, closeModal, formatIDR, formatKg, formatDateTime, friendlyError, optionsHtml, badge, tableHtml } from './utils.js';
import { validateStock, validatePrice, parseDecimal } from './validation.js';

export async function render(root, state) {
  const canSell = ['platform_admin', 'org_manager', 'warehouse_operator'].includes(state.role);
  root.innerHTML = '<div id="s-wrap"><p class="loading">Memuat…</p></div>';
  let key = uuid(), busy = false;

  async function load() {
    const [by, inv, sl] = await Promise.all([
      supabase.from('buyers').select('id,name,phone,address,status').eq('organization_id', state.orgId).order('name'),
      supabase.from('inventory_batches').select('warehouse_id,material_id,quantity_kg,warehouses(name),materials(name)').eq('organization_id', state.orgId).gt('quantity_kg', 0),
      supabase.from('sales').select('id,created_at,total_value,status,buyers(name),warehouses(name),sale_items(quantity_kg,unit_price,materials(name))').eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(50)]);
    const err = by.error || inv.error || sl.error; if (err) { $('#s-wrap').innerHTML = `<p class="form-error">${esc(friendlyError(err))}</p>`; return; }
    const buyers = by.data, stock = inv.data;
    $('#s-wrap').innerHTML = `
      ${canSell ? `<div class="grid-2"><form class="card form" id="s-form" novalidate><h2 class="card-title">Penjualan baru</h2>
        <label class="field"><span>Pembeli *</span><select id="s-buyer">${optionsHtml(buyers.filter((b) => b.status === 'active'), (b) => b.id, (b) => b.name, '', '— pilih pembeli —')}</select></label>
        <label class="field"><span>Gudang *</span><select id="s-wh">${optionsHtml(state.warehouses, (w) => w.id, (w) => w.name, '', '— pilih gudang —')}</select></label>
        <label class="field"><span>Material *</span><select id="s-mat"></select></label>
        <div class="form-row"><label class="field"><span>Jumlah (kg) *</span><input id="s-qty" inputmode="decimal"></label><label class="field"><span>Harga jual / kg (Rp) *</span><input id="s-price" inputmode="decimal"></label></div>
        <div class="calc-panel" id="s-calc"></div><p class="form-error" id="s-err" hidden></p><button class="btn btn-primary" id="s-submit" type="submit">Konfirmasi pengiriman</button></form>
        <div class="card"><div class="page-head"><h2 class="card-title">Pembeli</h2><button class="btn btn-secondary btn-sm" id="b-add">+ Pembeli</button></div>${tableHtml(['Nama', 'Telepon', 'Status', ''], buyers.map((b) => [esc(b.name), esc(b.phone || '—'), badge(b.status), `<button class="btn btn-ghost btn-sm" data-b="${esc(b.id)}">Ubah</button>`]))}</div></div>` : ''}
      <div class="card" style="margin-top:16px"><h2 class="card-title">Riwayat penjualan</h2>${tableHtml(['Tanggal', 'Pembeli', 'Gudang', 'Material', 'Jumlah', 'Total', 'Status'], sl.data.map((s) => [
        formatDateTime(s.created_at), esc(s.buyers?.name), esc(s.warehouses?.name), esc(s.sale_items.map((i) => i.materials?.name).join(', ')), formatKg(s.sale_items.reduce((a, i) => a + Number(i.quantity_kg), 0)), formatIDR(s.total_value), badge(s.status)]), [4, 5])}</div>`;
    if (!canSell) return;

    const avail = () => stock.find((b) => b.warehouse_id === $('#s-wh').value && b.material_id === $('#s-mat').value)?.quantity_kg || 0;
    const calc = () => {
      const q = validateStock(avail(), $('#s-qty').value), p = validatePrice($('#s-price').value);
      const total = q.ok && p.ok ? Math.round(q.quantity * p.price * 100) / 100 : null;
      $('#s-calc').innerHTML = `<div class="calc-row"><span>Stok tersedia</span><strong>${formatKg(avail())}</strong></div><div class="calc-row is-total"><span>Total penjualan</span><span>${total === null ? '—' : formatIDR(total)}</span></div>${$('#s-qty').value && !q.ok ? `<div class="field-error">${esc(q.error)}</div>` : ''}`;
      return { q, p, total };
    };
    const matOptions = () => {
      const items = stock.filter((b) => b.warehouse_id === $('#s-wh').value);
      $('#s-mat').innerHTML = optionsHtml(items, (b) => b.material_id, (b) => `${b.materials?.name} (${b.quantity_kg} kg)`, '', '— pilih material —'); calc();
    };
    $('#s-wh').addEventListener('change', matOptions); matOptions();
    ['#s-mat', '#s-qty', '#s-price'].forEach((s) => $(s).addEventListener('input', calc));
    $('#s-form').addEventListener('submit', async (e) => {
      e.preventDefault(); if (busy) return;
      const err = $('#s-err'); err.hidden = true;
      const { q, p, total } = calc();
      const msg = !$('#s-buyer').value ? 'Pilih pembeli.' : !$('#s-wh').value ? 'Pilih gudang.' : !$('#s-mat').value ? 'Pilih material.' : !q.ok ? q.error : !p.ok ? p.error : null;
      if (msg) { err.textContent = msg; err.hidden = false; return; }
      busy = true; $('#s-submit').disabled = true;
      const { error } = await supabase.rpc('record_material_sale', { p_buyer_id: $('#s-buyer').value, p_warehouse_id: $('#s-wh').value, p_material_id: $('#s-mat').value, p_quantity: q.quantity, p_unit_price: p.price, p_idempotency_key: key });
      busy = false;
      if (error) { err.textContent = friendlyError(error); err.hidden = false; $('#s-submit').disabled = false; return; }
      key = uuid(); toast(`Penjualan tercatat: ${formatIDR(total)}.`, 'success'); load();
    });
    const buyerForm = (b = {}) => formModal({ title: b.id ? 'Ubah pembeli' : 'Tambah pembeli', fields: [
      { name: 'name', label: 'Nama', value: b.name, required: true }, { name: 'phone', label: 'Telepon', value: b.phone }, { name: 'address', label: 'Alamat', type: 'textarea', value: b.address },
      { name: 'active', label: 'Aktif', type: 'checkbox', value: b.id ? b.status === 'active' : true }],
    onSubmit: async (v) => {
      const row = { name: v.name, phone: v.phone, address: v.address, status: v.active ? 'active' : 'inactive' };
      const r = b.id ? await supabase.from('buyers').update(row).eq('id', b.id) : await supabase.from('buyers').insert({ ...row, organization_id: state.orgId });
      if (r.error) throw r.error; load();
    } });
    $('#b-add').addEventListener('click', () => buyerForm());
    $('#s-wrap').querySelectorAll('[data-b]').forEach((btn) => btn.addEventListener('click', () => buyerForm(buyers.find((x) => x.id === btn.dataset.b))));
  }
  load();
}
