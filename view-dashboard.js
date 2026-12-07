// Module A: Dashboard
import { supabase } from './supabase.js';
import { esc, formatIDR, formatKg, formatNumber, formatDateTime, friendlyError, kpiCard, badge, tableHtml } from './utils.js';

export async function render(root, state) {
  root.innerHTML = '<p class="loading">Memuat dasbor…</p>';
  let recentQ = supabase.from('transactions').select('id,reference_no,total_value,created_at,status,customers(full_name),transaction_items(net_weight,materials(name))')
    .eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(8);
  if (state.branchId) recentQ = recentQ.eq('facility_id', state.branchId);
  const canAudit = ['platform_admin', 'org_manager'].includes(state.role);
  const [sum, recent, audit] = await Promise.all([
    supabase.rpc('dashboard_summary', { p_org: state.orgId, p_facility: state.branchId || null }),
    recentQ,
    canAudit ? supabase.from('audit_logs').select('id,action,created_at,details').eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(6) : Promise.resolve({ data: null })]);
  if (sum.error || recent.error) { root.innerHTML = `<p class="form-error">${esc(friendlyError(sum.error || recent.error))}</p>`; return; }
  const s = sum.data;
  const maxMat = Math.max(1, ...s.by_material.map((m) => Number(m.kg)));
  const maxDay = Math.max(1, ...s.trend.map((d) => Number(d.kg)));
  root.innerHTML = `
    <div class="grid-kpi">
      ${kpiCard('Total terkumpul', formatKg(s.total_kg), 'transaksi approved')}
      ${kpiCard('Nasabah', formatNumber(s.customers))}
      ${kpiCard('Transaksi setoran', formatNumber(s.tx_count))}
      ${kpiCard('Nilai ekonomi', formatIDR(s.total_value))}
      ${kpiCard('Stok gudang', formatKg(s.inventory_kg), 'semua gudang')}
    </div>
    <div class="grid-2">
      <div class="card"><h2 class="card-title">Distribusi material (kg)</h2>${s.by_material.length ? `<div class="bar-list">${s.by_material.map((m) =>
        `<div class="bar-row"><span>${esc(m.name)}</span><div class="bar-track"><div class="bar-fill" style="width:${(Number(m.kg) / maxMat * 100).toFixed(1)}%"></div></div><span class="num">${formatKg(m.kg)}</span></div>`).join('')}</div>` : '<p class="empty-state">Belum ada setoran.</p>'}</div>
      <div class="card"><h2 class="card-title">Tren setoran 14 hari (kg)</h2>${s.trend.length ? `<div class="trend-chart">${s.trend.map((d) =>
        `<div class="trend-col" title="${esc(d.day)}: ${formatKg(d.kg)}"><div class="trend-bar" style="height:${(Number(d.kg) / maxDay * 130).toFixed(0)}px"></div><span>${esc(String(d.day).slice(8))}</span></div>`).join('')}</div>` : '<p class="empty-state">Belum ada setoran dalam 14 hari terakhir.</p>'}</div>
    </div>
    <div class="card"><h2 class="card-title">Transaksi terbaru</h2>${tableHtml(['Referensi', 'Tanggal', 'Nasabah', 'Material', 'Nilai', 'Status'], recent.data.map((t) => [
      `<span class="mono">${esc(t.reference_no)}</span>`, formatDateTime(t.created_at), esc(t.customers?.full_name || '—'),
      esc((t.transaction_items || []).map((i) => `${i.materials?.name} ${formatKg(i.net_weight)}`).join(', ')), formatIDR(t.total_value), badge(t.status)]), [4])}</div>
    ${audit.data ? `<div class="card" style="margin-top:16px"><h2 class="card-title">Aktivitas operasional terbaru</h2>${tableHtml(['Waktu', 'Aksi'], audit.data.map((a) => [formatDateTime(a.created_at), esc(a.action)]))}</div>` : ''}`;
}
