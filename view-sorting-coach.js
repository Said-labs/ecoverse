// Pelatih Pilah Sampah: panduan, lama terurai, simulator penghasilan, catat kebiasaan zero-waste
import { supabase } from './supabase.js';
import { CONFIG } from './config.js';
import { $, esc, toast, formatIDR, formatNumber, friendlyError } from './utils.js';

const GUIDE = [
  { n: 'Botol plastik PET', i: '🧴', y: 450, t: 'Kosongkan, bilas, lepas label, keringkan.' },
  { n: 'Kardus', i: '📦', y: 0.17, t: 'Lipat rata, jaga tetap kering.' },
  { n: 'Kaleng minuman', i: '🥫', y: 200, t: 'Bilas dan pipihkan.' },
  { n: 'Botol kaca', i: '🍾', y: 1000000, t: 'Bilas, jangan dipecahkan.' },
  { n: 'Sachet multilayer', i: '🛍️', y: 500, t: 'Sulit didaur ulang; kurangi pemakaiannya.' },
  { n: 'Kertas HVS', i: '📄', y: 0.5, t: 'Pisahkan dari kertas berminyak.' }
];
const yearsText = (y) => (y < 1 ? `${Math.round(y * 12)} bulan` : `${y.toLocaleString('id-ID')} tahun`);
const ACTIONS = [['refill', '🧼 Isi ulang sabun/air'], ['tumbler', '🥤 Bawa tumbler'], ['tas_belanja', '🛍️ Bawa tas belanja'], ['tolak_plastik', '🚫 Tolak plastik']];

export async function render(root, state) {
  const [mats, prices, tiers, cust] = await Promise.all([
    supabase.from('materials').select('id,name,emission_factor').eq('organization_id', state.orgId).eq('is_active', true).order('name'),
    supabase.from('material_prices').select('material_id,unit_price,facility_id,effective_from').eq('organization_id', state.orgId).eq('is_active', true).is('facility_id', null).order('effective_from', { ascending: false }),
    supabase.from('sorting_quality_tiers').select('code,label,multiplier').eq('organization_id', state.orgId).order('multiplier', { ascending: false }),
    supabase.from('customers').select('id').eq('organization_id', state.orgId).eq('user_id', state.user.id).maybeSingle()
  ]);
  const err = mats.error || prices.error || tiers.error;
  if (err) { root.innerHTML = `<p class="form-error">${esc(friendlyError(err))}</p>`; return; }
  const price = (id) => Number((prices.data.find((p) => p.material_id === id) || {}).unit_price) || 0;

  root.innerHTML = `<div class="eco"><h1>Pelatih Pilah 🧠</h1>
    <section class="eco-progress"><h2>Cari cara memilah</h2>
      <input id="g-q" placeholder="Ketik: botol, kardus, kaleng…" style="width:100%;font-size:1em;padding:.7rem;border-radius:12px;border:2px solid #0b7a3e">
      <div id="g-list"></div></section>
    <section class="eco-progress"><h2>Hitung penghasilan 💰</h2>
      <label>Material <select id="s-mat" style="width:100%;font-size:1em;padding:.6rem">${mats.data.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></label>
      <label>Berat (kg) <input id="s-kg" inputmode="decimal" value="5" style="width:100%;font-size:1em;padding:.6rem"></label>
      <div id="s-out"></div></section>
    ${cust.data ? `<section class="eco-progress"><h2>Catat kebiasaan hijau 🌍</h2>
      <p>Masukkan kode dari mitra (toko isi ulang/kasir) untuk dapat poin.</p>
      <input id="h-code" placeholder="Kode mitra" style="width:100%;font-size:1em;padding:.7rem;margin-bottom:.5rem">
      <div class="eco-grid">${ACTIONS.map(([k, l]) => `<button class="eco-big" data-h="${k}">${l}</button>`).join('')}</div></section>` : ''}</div>`;

  const paintGuide = () => {
    const q = $('#g-q').value.trim().toLowerCase();
    $('#g-list').innerHTML = GUIDE.filter((g) => g.n.toLowerCase().includes(q)).map((g) =>
      `<div class="eco-reward"><div><strong>${g.i} ${esc(g.n)}</strong><div>${esc(g.t)}</div></div><div>⏳ <strong>${yearsText(g.y)}</strong></div></div>`).join('') || '<p>Tidak ditemukan.</p>';
  };
  const paintSim = () => {
    const m = mats.data.find((x) => x.id === $('#s-mat').value); const kg = Number($('#s-kg').value.replace(',', '.'));
    if (!m || !(kg > 0)) { $('#s-out').innerHTML = '<p>Masukkan berat yang benar.</p>'; return; }
    const base = kg * price(m.id); const co2 = kg * Number(m.emission_factor || 0);
    $('#s-out').innerHTML = tiers.data.map((t) => `<div class="eco-reward"><span>${esc(t.label)}</span><strong>${formatIDR(base * Number(t.multiplier))}</strong></div>`).join('') +
      `<p>Kalau bersih, Anda dapat <strong>${formatIDR(base * Number((tiers.data[0] || {}).multiplier || 1) - base * Number((tiers.data[tiers.data.length - 1] || {}).multiplier || 1))}</strong> lebih banyak daripada sampah kotor.</p>
      <p>${co2 > 0 ? `🌱 Perkiraan emisi dihindari: ${formatNumber(co2)} kg CO₂e` : 'Faktor emisi material belum diatur.'}</p><small>${esc(CONFIG.EMISSION.disclaimer)}</small>`;
  };
  $('#g-q').addEventListener('input', paintGuide); $('#s-mat').addEventListener('change', paintSim); $('#s-kg').addEventListener('input', paintSim);
  paintGuide(); paintSim();

  root.querySelectorAll('[data-h]').forEach((b) => b.addEventListener('click', async () => {
    const { data, error } = await supabase.rpc('record_zero_waste_habit', { p_customer_id: cust.data.id, p_action_type: b.dataset.h, p_merchant_code: $('#h-code').value });
    if (error) return toast(friendlyError(error), 'error', 6000);
    toast(`Hebat! +${data} Poin Hijau ⭐`, 'success', 6000); $('#h-code').value = '';
  }));
}
