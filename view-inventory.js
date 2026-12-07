// Module H: Inventory overview, batches, movements, low-stock warnings
import { supabase } from './supabase.js';
import { CONFIG } from './config.js';
import { $, esc, formatKg, formatDateTime, friendlyError, optionsHtml, badge, tableHtml, kpiCard } from './utils.js';

export async function render(root, state) {
  root.innerHTML = '<div id="i-wrap"><p class="loading">Memuat…</p></div>';
  const [inv, mv] = await Promise.all([
    supabase.from('inventory_batches').select('id,warehouse_id,material_id,quantity_kg,updated_at,warehouses(name),materials(code,name)').eq('organization_id', state.orgId).order('updated_at', { ascending: false }),
    supabase.from('inventory_movements').select('id,movement_type,quantity_kg,created_at,transaction_id,inventory_batches(warehouse_id,warehouses(name),materials(name))').eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(100)]);
  if (inv.error || mv.error) { $('#i-wrap').innerHTML = `<p class="form-error">${esc(friendlyError(inv.error || mv.error))}</p>`; return; }
  let wh = '';
  function paint() {
    const batches = inv.data.filter((b) => !wh || b.warehouse_id === wh);
    const moves = mv.data.filter((m) => !wh || m.inventory_batches?.warehouse_id === wh);
    const low = batches.filter((b) => Number(b.quantity_kg) < CONFIG.LOW_STOCK_KG);
    $('#i-body').innerHTML = `
      <div class="grid-kpi">${kpiCard('Total stok', formatKg(batches.reduce((a, b) => a + Number(b.quantity_kg), 0)))}${kpiCard('Jenis material', String(new Set(batches.map((b) => b.material_id)).size))}${kpiCard('Stok rendah', String(low.length), `ambang < ${CONFIG.LOW_STOCK_KG} kg`)}</div>
      ${low.length ? `<div class="notice notice-warning">Stok rendah: ${low.map((b) => `${esc(b.materials?.name)} @ ${esc(b.warehouses?.name)} (${formatKg(b.quantity_kg)})`).join('; ')}</div>` : ''}
      <div class="card"><h2 class="card-title">Stok per gudang &amp; batch</h2>${tableHtml(['Gudang', 'Material', 'Jumlah', 'Status', 'Diperbarui'], batches.map((b) => [
        esc(b.warehouses?.name), esc(`${b.materials?.code} — ${b.materials?.name}`), formatKg(b.quantity_kg), Number(b.quantity_kg) < CONFIG.LOW_STOCK_KG ? badge('low', 'Stok rendah') : badge('active', 'Cukup'), formatDateTime(b.updated_at)]), [2])}</div>
      <div class="card" style="margin-top:16px"><h2 class="card-title">Riwayat pergerakan stok (100 terakhir)</h2>${tableHtml(['Waktu', 'Gudang', 'Material', 'Jenis', 'Jumlah'], moves.map((m) => [
        formatDateTime(m.created_at), esc(m.inventory_batches?.warehouses?.name), esc(m.inventory_batches?.materials?.name), badge(m.movement_type === 'stock_in' ? 'approved' : 'pending', m.movement_type), formatKg(m.quantity_kg)]), [4])}
        <p class="field-hint">Stok masuk dibuat otomatis oleh setoran; stok keluar oleh penjualan dan pembatalan transaksi. Penyesuaian stok manual belum tersedia.</p></div>`;
  }
  $('#i-wrap').innerHTML = `<div class="toolbar"><select id="i-wh">${optionsHtml(state.warehouses, (w) => w.id, (w) => w.name, '', 'Semua gudang')}</select></div><div id="i-body"></div>`;
  $('#i-wh').addEventListener('change', (e) => { wh = e.target.value; paint(); });
  paint();
}
