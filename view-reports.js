// Module J: Reports with CSV export + transparent environmental estimates
import { supabase } from './supabase.js';
import { CONFIG } from './config.js';
import { $, esc, exportCSV, formatIDR, formatKg, formatNumber, friendlyError, tableHtml } from './utils.js';

export async function render(root, state) {
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date(); const start = new Date(Date.now() - 29 * 864e5);
  root.innerHTML = `<div id="r-wrap"><div class="toolbar"><label>Dari <input type="date" id="r-from" value="${iso(start)}"></label><label>Sampai <input type="date" id="r-to" value="${iso(today)}"></label>
    <button class="btn btn-primary" id="r-go">Terapkan</button></div><div id="r-body"></div></div>`;
  const sections = [];

  async function run() {
    const from = `${$('#r-from').value}T00:00:00+07:00`, to = `${$('#r-to').value}T23:59:59.999+07:00`;
    const body = $('#r-body'); body.innerHTML = '<p class="loading">Menyusun laporan…</p>'; sections.length = 0;
    let dq = supabase.from('transaction_items').select('net_weight,line_value,materials(name,emission_factor),transactions!inner(reference_no,created_at,status,organization_id,facility_id,customers(full_name))')
      .eq('transactions.organization_id', state.orgId).eq('transactions.status', 'approved').gte('transactions.created_at', from).lte('transactions.created_at', to).range(0, 4999);
    if (state.branchId) dq = dq.eq('transactions.facility_id', state.branchId);
    const [dep, cust, inv, sal, wal, wd] = await Promise.all([dq,
      supabase.from('customers').select('id,status,created_at').eq('organization_id', state.orgId),
      supabase.from('inventory_batches').select('quantity_kg,warehouses(name),materials(name)').eq('organization_id', state.orgId),
      supabase.from('sales').select('created_at,total_value,buyers(name),sale_items(quantity_kg,materials(name))').eq('organization_id', state.orgId).gte('created_at', from).lte('created_at', to).range(0, 4999),
      supabase.from('wallets').select('balance,customers(full_name,code)').eq('organization_id', state.orgId),
      supabase.from('withdrawal_requests').select('amount,status').eq('organization_id', state.orgId).eq('status', 'approved').gte('created_at', from).lte('created_at', to)]);
    const err = [dep, cust, inv, sal, wal, wd].find((r) => r.error); if (err) { body.innerHTML = `<p class="form-error">${esc(friendlyError(err.error))}</p>`; return; }

    const sum = (a, f) => a.reduce((s, x) => s + Number(f(x) || 0), 0);
    const group = (a, kf, vf) => { const m = new Map(); a.forEach((x) => { const k = kf(x) || '—'; m.set(k, (m.get(k) || 0) + Number(vf(x) || 0)); }); return [...m.entries()]; };
    const D = dep.data, totalKg = sum(D, (i) => i.net_weight), totalVal = sum(D, (i) => i.line_value), salesVal = sum(sal.data, (s) => s.total_value);
    const truncated = D.length >= 1000 || sal.data.length >= 1000;
    const byMat = [...new Map(D.map((i) => [i.materials?.name, 0])).keys()].map((n) => [n, sum(D.filter((i) => i.materials?.name === n), (i) => i.net_weight), sum(D.filter((i) => i.materials?.name === n), (i) => i.line_value)]);
    const byCust = [...new Set(D.map((i) => i.transactions.customers?.full_name))].map((n) => [n || '—', sum(D.filter((i) => i.transactions.customers?.full_name === n), (i) => i.net_weight), sum(D.filter((i) => i.transactions.customers?.full_name === n), (i) => i.line_value)]);
    const co2 = [...new Set(D.map((i) => i.materials?.name))].map((n) => { const rows = D.filter((i) => i.materials?.name === n); const f = Number(rows[0]?.materials?.emission_factor || 0); const kg = sum(rows, (i) => i.net_weight); return [n || '—', kg, f, kg * f]; });
    const noFactor = co2.filter((r) => r[2] === 0).map((r) => r[0]);
    const addSection = (title, headers, rows, file, nums = []) => sections.push({ title, headers, rows, file, nums });

    addSection('Ringkasan setoran per material', ['Material', 'Berat bersih (kg)', 'Nilai (Rp)'], byMat, 'setoran-material.csv', [1, 2]);
    addSection('Ringkasan per nasabah', ['Nasabah', 'Berat bersih (kg)', 'Nilai (Rp)'], byCust, 'setoran-nasabah.csv', [1, 2]);
    addSection('Detail setoran', ['Referensi', 'Tanggal', 'Nasabah', 'Material', 'Berat bersih (kg)', 'Nilai (Rp)'], D.map((i) => [i.transactions.reference_no, i.transactions.created_at, i.transactions.customers?.full_name || '', i.materials?.name || '', i.net_weight, i.line_value]), 'setoran-detail.csv', [4, 5]);
    addSection('Stok saat ini', ['Gudang', 'Material', 'Jumlah (kg)'], inv.data.map((b) => [b.warehouses?.name, b.materials?.name, b.quantity_kg]), 'stok.csv', [2]);
    addSection('Penjualan', ['Tanggal', 'Pembeli', 'Material', 'Jumlah (kg)', 'Total (Rp)'], sal.data.map((s) => [s.created_at, s.buyers?.name, s.sale_items.map((i) => i.materials?.name).join('; '), sum(s.sale_items, (i) => i.quantity_kg), s.total_value]), 'penjualan.csv', [3, 4]);
    addSection('Saldo dompet nasabah', ['Nasabah', 'Saldo (Rp)'], wal.data.map((w) => [w.customers ? `${w.customers.code} — ${w.customers.full_name}` : '—', w.balance]), 'dompet.csv', [1]);
    addSection('Estimasi dampak lingkungan (operasional)', ['Material', 'Berat (kg)', 'Faktor emisi', 'Estimasi kg CO2e dihindari'], co2, 'dampak-lingkungan.csv', [1, 2, 3]);

    body.innerHTML = `${truncated ? '<div class="notice notice-warning">Data mencapai batas 1000 baris per kueri dan mungkin terpotong. Persempit rentang tanggal.</div>' : ''}
      <div class="grid-kpi"><div class="kpi-card"><div class="kpi-label">Total setoran</div><div class="kpi-value">${formatKg(totalKg)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Nilai ekonomi setoran</div><div class="kpi-value">${formatIDR(totalVal)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Penjualan material</div><div class="kpi-value">${formatIDR(salesVal)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Penarikan disetujui</div><div class="kpi-value">${formatIDR(sum(wd.data, (w) => w.amount))}</div></div>
      <div class="kpi-card"><div class="kpi-label">Nasabah (aktif / baru)</div><div class="kpi-value">${formatNumber(cust.data.filter((c) => c.status === 'active').length)} / ${formatNumber(cust.data.filter((c) => c.created_at >= from && c.created_at <= to).length)}</div></div></div>
      ${sections.map((s, i) => `<div class="card" style="margin-bottom:16px"><div class="page-head"><h2 class="card-title">${esc(s.title)}</h2><button class="btn btn-secondary btn-sm" data-csv="${i}">Ekspor CSV</button></div>
        ${i === sections.length - 1 ? `<div class="notice notice-warning">${esc(CONFIG.EMISSION.method)} ${esc(CONFIG.EMISSION.disclaimer)}${noFactor.length ? ` Faktor emisi belum diatur untuk: ${esc(noFactor.join(', '))}.` : ''}</div>` : ''}
        ${tableHtml(s.headers, s.rows.slice(0, 50).map((r) => r.map((c, ci) => (typeof c === 'number' && s.nums.includes(ci) ? formatNumber(c) : esc(c ?? '')))), s.nums)}${s.rows.length > 50 ? `<p class="field-hint">Menampilkan 50 dari ${s.rows.length} baris. CSV memuat semuanya.</p>` : ''}</div>`).join('')}`;
  }
  $('#r-go').addEventListener('click', run);
  $('#r-body').addEventListener('click', (e) => { const b = e.target.closest('[data-csv]'); if (b) { const s = sections[Number(b.dataset.csv)]; exportCSV(s.file, s.headers, s.rows); } });
  run();
}
