// Liga Kebersihan RT/RW — papan peringkat lingkungan
import { supabase } from './supabase.js';
import { esc, formatNumber, friendlyError } from './utils.js';

export async function render(root, state) {
  const { data, error } = await supabase.from('v_rt_rw_leaderboard').select('*')
    .eq('organization_id', state.orgId).order('total_kg', { ascending: false }).limit(20);
  if (error) { root.innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
  if (!data.length) { root.innerHTML = '<div class="eco"><p class="empty-state">Belum ada data. Ayo mulai memilah sampah! ♻️</p></div>'; return; }
  const medal = ['🥇', '🥈', '🥉'];
  root.innerHTML = `<div class="eco"><h1>Liga Kebersihan RT/RW 🏆</h1>
    <p>Peringkat lingkungan berdasarkan berat sampah terpilah, kebersihan pilahan, dan kantong plastik yang dihindari.</p>
    ${data.map((r, i) => `<div class="eco-progress" style="${i < 3 ? 'border-color:#ffb703' : ''}">
      <div style="display:flex;justify-content:space-between;gap:.5rem"><strong>${medal[i] || `#${i + 1}`} RT ${esc(r.rt)} / RW ${esc(r.rw)}</strong><strong>${formatNumber(r.total_kg)} kg</strong></div>
      <div class="eco-bar" aria-label="Kebersihan pilahan"><span style="width:${Number(r.purity_pct) || 0}%"></span></div>
      <div>Pilahan bersih: <strong>${Number(r.purity_pct) || 0}%</strong> · Hindari sekali pakai: <strong>${Number(r.single_use_avoided) || 0}x</strong></div></div>`).join('')}</div>`;
}
