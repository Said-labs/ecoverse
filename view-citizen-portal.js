// Beranda Warga: sederhana untuk lansia & anak — huruf besar, tombol besar, bahasa lugas, bisa dibacakan
import { supabase } from './supabase.js';
import { $, esc, toast, openModal, closeModal, confirmDialog, formatIDR, formatNumber, friendlyError } from './utils.js';

const TIERS = [
  { name: 'Pemula Hijau', at: 0, icon: '🌱' }, { name: 'Pejuang Pilah', at: 20, icon: '🌿' },
  { name: 'Pahlawan Sirkular', at: 100, icon: '🌳' }, { name: 'Duta Zero-Waste', at: 300, icon: '🏆' }
];

const getLarge = () => { try { return localStorage.getItem('ecoverse.large') === '1'; } catch (_) { return false; } };
const setLarge = (on) => {
  document.documentElement.classList.toggle('eco-large', on);
  try { localStorage.setItem('ecoverse.large', on ? '1' : '0'); } catch (_) { /* penyimpanan tidak tersedia */ }
};

function speak(text) {
  if (!('speechSynthesis' in window)) return toast('Perangkat ini belum bisa membacakan suara.', 'warning');
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); u.lang = 'id-ID'; u.rate = 0.9;
  window.speechSynthesis.speak(u);
}

export async function render(root, state) {
  setLarge(getLarge());
  const { data: cust, error: ce } = await supabase.from('customers').select('id,code,full_name')
    .eq('organization_id', state.orgId).eq('user_id', state.user.id).maybeSingle();
  if (ce) { root.innerHTML = `<p class="form-error">${esc(friendlyError(ce))}</p>`; return; }
  if (!cust) { root.innerHTML = '<div class="notice notice-warning eco">Akun Anda belum terdaftar sebagai nasabah. Mohon tanyakan ke petugas TPS.</div>'; return; }

  const { data: s } = await supabase.from('v_citizen_full_stats').select('*').eq('customer_id', cust.id).maybeSingle();
  const st = s || {};
  const kg = Number(st.total_sorted_kg || 0), pts = Number(st.eco_points || 0), bal = Number(st.wallet_balance || 0);
  const idx = TIERS.reduce((a, t, i) => (kg >= t.at ? i : a), 0);
  const cur = TIERS[idx], next = TIERS[idx + 1];
  const pct = next ? Math.min(100, Math.round(((kg - cur.at) / (next.at - cur.at)) * 100)) : 100;
  const firstName = (cust.full_name || '').split(' ')[0];
  const summary = `Halo ${firstName}. Saldo Anda ${formatIDR(bal)}. Poin hijau Anda ${pts}. ` +
    (next ? `Tinggal ${formatNumber(next.at - kg)} kilo lagi untuk menjadi ${next.name}.` : 'Anda sudah di tingkat tertinggi. Hebat!');

  root.innerHTML = `<div class="eco">
    <div class="eco-hello"><div><h1>Halo, ${esc(firstName)}! 👋</h1><div>Kode nasabah: <strong>${esc(cust.code)}</strong></div></div><div class="eco-mascot" aria-hidden="true">♻️</div></div>
    <section class="eco-balance" aria-label="Saldo">
      <small>Uang Anda</small><div class="eco-amount">${formatIDR(bal)}</div>
      <div class="eco-stats">
        <div class="eco-stat"><small>Poin Hijau ⭐</small><strong>${pts}</strong></div>
        <div class="eco-stat"><small>Rajin pilah 🔥</small><strong>${Number(st.streak_weeks || 0)} minggu</strong></div>
      </div></section>
    <section class="eco-progress" aria-label="Tingkat">
      <div><strong>${cur.icon} ${esc(cur.name)}</strong></div>
      <div class="eco-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div>${next ? `Tinggal <strong>${formatNumber(next.at - kg)} kg</strong> lagi jadi ${next.icon} ${esc(next.name)}` : 'Tingkat tertinggi! 🎉'}</div>
    </section>
    <div class="eco-grid">
      <a class="eco-big" href="#/pickups"><span class="eco-ico">🛵</span>Jemput Sampah Saya</a>
      <button class="eco-big" id="eco-reward"><span class="eco-ico">🎁</span>Tukar Hadiah</button>
      <button class="eco-big" id="eco-card"><span class="eco-ico">🪪</span>Kartu Saya</button>
      <a class="eco-big" href="#/transactions"><span class="eco-ico">🧾</span>Riwayat Setoran</a>
    </div>
    <div class="eco-tools">
      <button class="btn btn-secondary" id="eco-say" aria-label="Bacakan ringkasan dengan suara">🔊 Bacakan untuk saya</button>
      <button class="btn btn-secondary" id="eco-loc">📍 RT/RW saya</button>
      <button class="btn btn-secondary" id="eco-size" aria-pressed="${getLarge()}">🔍 Huruf lebih besar</button>
    </div></div>`;

  $('#eco-loc').addEventListener('click', () => {
    const m = openModal({ title: 'RT/RW saya', body: `<div class="eco"><label>RT <input id="loc-rt" value="${esc(st.rt || '')}" inputmode="numeric" style="width:100%;font-size:1em;padding:.6rem"></label><label>RW <input id="loc-rw" value="${esc(st.rw || '')}" inputmode="numeric" style="width:100%;font-size:1em;padding:.6rem"></label></div>`,
      footer: '<button class="btn btn-ghost" data-modal-close>Batal</button><button class="btn btn-primary" id="loc-save">Simpan</button>' });
    m.querySelector('#loc-save').addEventListener('click', async () => {
      const { error } = await supabase.from('citizen_profiles_ext').update({ rt: $('#loc-rt').value.trim() || null, rw: $('#loc-rw').value.trim() || null }).eq('customer_id', cust.id);
      if (error) return toast(friendlyError(error), 'error'); closeModal(); toast('RT/RW tersimpan.', 'success'); render(root, state);
    });
  });
  $('#eco-say').addEventListener('click', () => speak(summary));
  $('#eco-size').addEventListener('click', (e) => { const on = !getLarge(); setLarge(on); e.currentTarget.setAttribute('aria-pressed', String(on)); });

  $('#eco-card').addEventListener('click', () => drawQR(cust.code, openModal({
    title: 'Kartu Nasabah Saya',
    body: `<div class="eco eco-card-id"><div>${esc(cust.full_name)}</div><div class="eco-code">${esc(cust.code)}</div>
      <div id="eco-qr" role="img" aria-label="QR kode nasabah" style="width:200px;margin:.5rem auto"></div><p>Tunjukkan kode ini ke petugas saat menyetor sampah.</p></div>`,
    footer: '<button class="btn btn-primary" data-modal-close>Tutup</button>'
  })));

  $('#eco-reward').addEventListener('click', async () => {
    const { data: items, error } = await supabase.from('eco_rewards_catalog').select('id,name,cost_idr,cost_points')
      .eq('organization_id', state.orgId).eq('is_active', true).order('cost_idr');
    if (error) return toast(friendlyError(error), 'error');
    const can = (r) => bal >= Number(r.cost_idr) && pts >= Number(r.cost_points);
    const price = (r) => [Number(r.cost_idr) > 0 ? formatIDR(r.cost_idr) : '', Number(r.cost_points) > 0 ? `${r.cost_points} poin` : ''].filter(Boolean).join(' + ');
    const m = openModal({
      title: 'Tukar Hadiah 🎁',
      body: `<div class="eco">${(items || []).map((r) => `<div class="eco-reward"><div><strong>${esc(r.name)}</strong><div>${esc(price(r))}</div></div>
        <button class="btn ${can(r) ? 'btn-primary' : 'btn-ghost'}" data-r="${esc(r.id)}" ${can(r) ? '' : 'disabled'}>${can(r) ? 'Tukar' : 'Belum cukup'}</button></div>`).join('') || '<p>Belum ada hadiah.</p>'}</div>`,
      footer: '<button class="btn btn-ghost" data-modal-close>Tutup</button>'
    });
    m.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', async () => {
      const r = items.find((x) => x.id === b.dataset.r);
      if (!(await confirmDialog({ title: 'Yakin tukar?', message: `${r.name} — ${price(r)}`, confirmText: 'Ya, tukar' }))) return;
      const { data: code, error: e } = await supabase.rpc('redeem_eco_reward', { p_customer_id: cust.id, p_reward_id: r.id });
      if (e) return toast(friendlyError(e), 'error', 7000);
      closeModal();
      openModal({ title: 'Berhasil! 🎉', body: `<div class="eco"><p>Tunjukkan kode ini ke petugas:</p><div class="eco-voucher">${esc(code)}</div></div>`,
        footer: '<button class="btn btn-primary" data-modal-close>Selesai</button>' });
      render(root, state);
    }));
  });
}

// QR memakai pustaka qrcode-generator dari CDN; bila offline, kode huruf besar tetap tampil
function drawQR(code, modal) {
  const box = modal.querySelector('#eco-qr'); if (!box) return;
  const paint = () => { try { const q = window.qrcode(0, 'M'); q.addData(code); q.make(); box.innerHTML = q.createSvgTag({ scalable: true, margin: 2 }); } catch (_) { box.hidden = true; } };
  if (window.qrcode) return paint();
  const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
  s.onload = paint; s.onerror = () => { box.hidden = true; }; document.head.appendChild(s);
}
