// Modul Setoran: keranjang timbang multi-material, scan QR warga, tier kualitas, struk + WhatsApp.
import { supabase } from './supabase.js';
import { $, esc, uuid, toast, openModal, closeModal, formatIDR, formatKg, formatDateTime, friendlyError, isNetworkError, optionsHtml, badge, tableHtml } from './utils.js';
import { validateWeights } from './validation.js';
import { enqueueOfflineDeposit, getOfflineDeposits, removeOfflineDeposit } from './db-offline.js';
import { openQRScanner } from './qr-scanner.js';

const ICONS = [[/plastik|pet|botol plastik/i, '🧴'], [/kardus|kertas|karton/i, '📦'], [/kaleng|besi|logam|alumunium/i, '🥫'], [/kaca|beling/i, '🍾']];
const icon = (n) => (ICONS.find(([r]) => r.test(n)) || [null, '♻️'])[1];

function ensureStyle() {
  if (document.getElementById('dep-style')) return;
  const s = document.createElement('style'); s.id = 'dep-style';
  s.textContent = '.tier-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.tier-card{border:2px solid #d1d5db;border-radius:14px;padding:10px 6px;background:#fff;min-height:64px;text-align:center;font-weight:600;cursor:pointer}.tier-card small{display:block;font-weight:500;color:#6b7280}.tier-card.is-on{border-color:#059669;background:#ecfdf5}.cart-row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid #e5e7eb}.cart-row button{min-height:40px}';
  document.head.appendChild(s);
}

function waLink(phone, r) {
  const d = String(phone || '').replace(/\D/g, '');
  const n = d.startsWith('0') ? '62' + d.slice(1) : d;
  const lines = [`*STRUK SETORAN ECOVERSE*`, `No: ${r.ref}`, formatDateTime(r.date), `Nasabah: ${r.name}`, '',
    ...r.items.map((i) => `${i.icon} ${i.name}: ${formatKg(i.net)} = ${formatIDR(i.line)}`), '',
    `Sortir: ${r.tier} (${Math.round(r.mult * 100)}%)`, `*TOTAL: ${formatIDR(r.total)}*`, 'Terima kasih sudah memilah sampah! ♻️'];
  return `https://wa.me/${n}?text=${encodeURIComponent(lines.join('\n'))}`;
}

export async function render(root, state) {
  ensureStyle();
  if (!state.branchId) {
    root.innerHTML = '<div class="notice notice-warning">Pilih cabang di bagian atas untuk mencatat setoran.</div>';
    return;
  }
  const [cust, mat, pr, tr] = await Promise.all([
    supabase.from('customers').select('id,code,full_name,phone,status').eq('organization_id', state.orgId).eq('status', 'active').order('full_name').limit(1000),
    supabase.from('materials').select('id,code,name,is_active').eq('organization_id', state.orgId).eq('is_active', true).order('name'),
    supabase.from('material_prices').select('material_id,facility_id,unit_price,effective_from,created_at').eq('organization_id', state.orgId).eq('is_active', true),
    supabase.from('sorting_quality_tiers').select('code,label,multiplier').eq('organization_id', state.orgId).order('multiplier', { ascending: false })
  ]);
  const fail = cust.error || mat.error || pr.error || tr.error;
  if (fail) { root.innerHTML = `<p class="form-error">${esc(friendlyError(fail))}</p>`; return; }
  const customers = cust.data, materials = mat.data, prices = pr.data, tiers = tr.data || [];
  const qs = new URLSearchParams(location.hash.split('?')[1] || '');
  let pickupId = qs.get('pickup');
  const warehouses = state.warehouses.filter((w) => !w.facility_id || w.facility_id === state.branchId);
  const branchName = state.branches.find((b) => b.id === state.branchId)?.name || '';
  let key = uuid(); let submitting = false; const cart = [];
  let tierCode = tiers.some((t) => t.code === 'standar') ? 'standar' : (tiers[0] && tiers[0].code) || 'standar';

  root.innerHTML = `
    <div class="grid-2">
      <div class="card form">
        <h2 class="card-title">Setoran baru — ${esc(branchName)}</h2>
        <div class="field"><span>1. Siapa yang menyetor? *</span>
          <div class="form-row"><select id="d-customer">${optionsHtml(customers, (c) => c.id, (c) => `${c.code} — ${c.full_name}`, '', '— pilih nasabah —')}</select>
          <button type="button" class="btn btn-secondary" id="d-scan" style="min-height:46px">📷 Scan QR Warga</button></div></div>
        <label class="field"><span>Penjemputan terkait (kalau ada)</span><select id="d-pickup"><option value="">— tidak ada —</option></select></label>
        <div class="field"><span>2. Kualitas pilahan *</span><div class="tier-grid" id="d-tiers"></div></div>
        <div class="field"><span>3. Timbang sampah (bisa lebih dari satu jenis)</span>
          <select id="d-material">${optionsHtml(materials, (m) => m.id, (m) => `${icon(m.name)} ${m.name}`, '', '— pilih jenis sampah —')}</select></div>
        <div class="form-row">
          <label class="field"><span>Berat kotor (kg)</span><input id="d-gross" inputmode="decimal" autocomplete="off"></label>
          <label class="field"><span>Berat wadah/tara (kg)</span><input id="d-tare" inputmode="decimal" value="0" autocomplete="off"></label></div>
        <button type="button" class="btn btn-secondary btn-block" id="d-add" style="min-height:46px">➕ Tambah ke keranjang</button>
      </div>
      <div class="card">
        <h2 class="card-title">🛒 Keranjang timbang</h2>
        <div id="d-cart"></div>
        <label class="field" style="margin-top:12px"><span>4. Simpan ke gudang *</span><select id="d-warehouse">${optionsHtml(warehouses, (w) => w.id, (w) => w.name, warehouses.length === 1 ? warehouses[0].id : '', '— pilih gudang —')}</select></label>
        <div class="calc-panel"><div class="calc-row"><span>Total berat bersih</span><strong id="d-kg">0 kg</strong></div>
          <div class="calc-row is-total"><span>Total untuk warga</span><span id="d-total">Rp 0</span></div></div>
        <button type="button" class="btn btn-primary btn-block" id="d-submit" style="min-height:46px;margin-top:12px">Tinjau &amp; konfirmasi</button>
        <h3 class="card-title" style="margin-top:20px">Draft offline (belum masuk saldo)</h3><div id="d-pending"></div>
      </div>
    </div>`;

  const pickPrice = (materialId) => {
    const today = new Date().toISOString().slice(0, 10);
    const list = prices.filter((p) => p.material_id === materialId && p.effective_from <= today && (!p.facility_id || p.facility_id === state.branchId));
    list.sort((a, b) => (!!a.facility_id === !!b.facility_id ? (b.effective_from + b.created_at).localeCompare(a.effective_from + a.created_at) : a.facility_id ? -1 : 1));
    return list[0] ? Number(list[0].unit_price) : null;
  };
  const tier = () => tiers.find((t) => t.code === tierCode) || { code: tierCode, label: 'Standar', multiplier: 1 };
  const mult = () => Number(tier().multiplier);
  const lineVal = (i) => Math.round(i.net * i.price * mult() * 100) / 100; // sama dengan pembulatan server
  const total = () => cart.reduce((s, i) => s + lineVal(i), 0);
  const totalKg = () => cart.reduce((s, i) => s + i.net, 0);
  const customer = () => customers.find((c) => c.id === $('#d-customer').value);

  const paint = () => {
    $('#d-tiers').innerHTML = tiers.map((t) => {
      const p = Math.round((Number(t.multiplier) - 1) * 100);
      return `<button type="button" class="tier-card${t.code === tierCode ? ' is-on' : ''}" data-tier="${esc(t.code)}">${esc(t.label)}<small>${p > 0 ? '+' + p + '%' : p < 0 ? p + '%' : 'harga normal'}</small></button>`;
    }).join('');
    $('#d-tiers').querySelectorAll('[data-tier]').forEach((b) => b.addEventListener('click', () => { tierCode = b.dataset.tier; paint(); }));
    $('#d-cart').innerHTML = cart.length ? cart.map((i, n) => `<div class="cart-row"><div>${icon(i.material.name)} <strong>${esc(i.material.name)}</strong><br><small>${formatKg(i.net)} × ${formatIDR(i.price)}/kg</small></div>
      <div style="text-align:right"><strong>${formatIDR(lineVal(i))}</strong><br><button type="button" class="btn btn-ghost btn-sm" data-rm="${n}">Hapus</button></div></div>`).join('')
      : '<p class="empty-state">Keranjang masih kosong. Pilih jenis sampah, isi berat, lalu tekan “Tambah ke keranjang”.</p>';
    $('#d-cart').querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { cart.splice(Number(b.dataset.rm), 1); paint(); }));
    $('#d-kg').textContent = formatKg(totalKg()); $('#d-total').textContent = formatIDR(total());
  };

  $('#d-add').addEventListener('click', () => {
    const material = materials.find((m) => m.id === $('#d-material').value);
    if (!material) return toast('Pilih jenis sampah dulu.', 'error');
    const price = pickPrice(material.id);
    if (!(price > 0)) return toast('Belum ada harga aktif untuk jenis sampah ini.', 'error');
    const w = validateWeights($('#d-gross').value, $('#d-tare').value);
    if (!w.ok) return toast(Object.values(w.errors)[0], 'error');
    if (cart.length >= 30) return toast('Maksimal 30 jenis per setoran.', 'error');
    cart.push({ material, gross: w.gross, tare: w.tare, net: w.net, price });
    $('#d-gross').value = ''; $('#d-tare').value = '0'; $('#d-material').value = ''; paint();
  });

  const loadPickups = async () => {
    const cid = $('#d-customer').value; const sel = $('#d-pickup');
    sel.innerHTML = '<option value="">— tidak ada —</option>'; if (!cid) return;
    const { data } = await supabase.from('pickup_requests').select('id,materials,est_kg').eq('organization_id', state.orgId).eq('customer_id', cid).in('status', ['assigned', 'en_route']);
    (data || []).forEach((p) => sel.insertAdjacentHTML('beforeend', `<option value="${esc(p.id)}">${esc(p.materials)} (~${esc(p.est_kg ?? '?')} kg)</option>`));
    if (pickupId && (data || []).some((p) => p.id === pickupId)) sel.value = pickupId; else pickupId = null;
  };
  $('#d-pickup').addEventListener('change', (e) => { pickupId = e.target.value || null; });
  $('#d-customer').addEventListener('change', () => { pickupId = null; loadPickups(); });
  $('#d-scan').addEventListener('click', () => openQRScanner((code) => {
    const c = customers.find((x) => x.code.toUpperCase() === code);
    if (!c) return toast(`Kode ${code} tidak ditemukan di organisasi ini.`, 'error', 6000);
    $('#d-customer').value = c.id; pickupId = null; loadPickups();
    toast(`Nasabah: ${c.full_name}`, 'success');
  }));
  if (qs.get('customer')) $('#d-customer').value = qs.get('customer');

  const reset = () => { cart.length = 0; key = uuid(); pickupId = null; $('#d-customer').value = ''; loadPickups(); paint(); };

  async function saveOffline(c, wh) {
    await enqueueOfflineDeposit({
      idempotency_key: key, user_id: state.user.id, organization_id: state.orgId, customer_id: c.id, customer_name: c.full_name,
      facility_id: state.branchId, warehouse_id: wh, tier_code: tierCode, pickup_id: pickupId || null, estimated_value: total(),
      items: cart.map((i) => ({ material_id: i.material.id, material_name: i.material.name, gross: i.gross, tare: i.tare }))
    });
    window.dispatchEvent(new CustomEvent('ecoverse:pending-changed'));
    toast('Disimpan sebagai draft offline. Belum masuk saldo sampai tersinkron.', 'warning', 7000);
    reset(); await paintPending();
  }

  function showReceipt(c, r) {
    const m = openModal({
      title: 'Struk Setoran',
      body: `<div class="cert"><h2>ECOVERSE — STRUK SETORAN</h2><p>No: <strong>${esc(r.ref)}</strong><br>${formatDateTime(r.date)}<br>Nasabah: ${esc(r.name)} (${esc(c.code)})</p>
        ${r.items.map((i) => `<p>${i.icon} ${esc(i.name)}<br>${formatKg(i.net)} → <strong>${formatIDR(i.line)}</strong></p>`).join('')}
        <p>Sortir: ${esc(r.tier)} (${Math.round(r.mult * 100)}%)</p><h2>TOTAL ${formatIDR(r.total)}</h2></div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Tutup</button><button class="btn btn-secondary" id="rc-print">🖨️ Cetak struk</button>
        <a class="btn btn-primary" id="rc-wa" target="_blank" rel="noopener" href="${esc(waLink(c.phone, r))}">📲 Kirim Struk WhatsApp</a>`
    });
    m.querySelector('#rc-print').addEventListener('click', () => window.print());
  }

  async function confirmDeposit(c, wh) {
    if (submitting) return; submitting = true;
    const btn = $('#d-confirm'); if (btn) btn.disabled = true;
    const snap = { name: c.full_name, date: new Date(), tier: tier().label, mult: mult(), total: total(),
      items: cart.map((i) => ({ icon: icon(i.material.name), name: i.material.name, net: i.net, line: lineVal(i) })) };
    try {
      if (!navigator.onLine) { closeModal(); await saveOffline(c, wh); return; }
      const { data, error } = await supabase.rpc('approve_multi_item_deposit', {
        p_customer_id: c.id, p_facility_id: state.branchId, p_warehouse_id: wh, p_tier_code: tierCode,
        p_items: cart.map((i) => ({ material_id: i.material.id, gross: i.gross, tare: i.tare })),
        p_pickup_id: pickupId || null, p_idempotency_key: key
      });
      if (error) {
        if (isNetworkError(error)) { closeModal(); await saveOffline(c, wh); return; } // kunci sama => aman diulang
        toast(friendlyError(error), 'error', 7000); if (btn) btn.disabled = false; return;
      }
      const { data: tx } = await supabase.from('transactions').select('reference_no,total_value').eq('id', data).maybeSingle();
      snap.ref = tx ? tx.reference_no : '-'; if (tx) snap.total = Number(tx.total_value);
      reset(); closeModal(); toast('Setoran tercatat. Saldo warga sudah bertambah.', 'success', 5000);
      showReceipt(c, snap);
    } finally { submitting = false; }
  }

  $('#d-submit').addEventListener('click', () => {
    const c = customer(); const wh = $('#d-warehouse').value;
    if (!c) return toast('Pilih nasabah atau scan QR warga dulu.', 'error');
    if (!cart.length) return toast('Keranjang masih kosong.', 'error');
    if (!wh) return toast('Pilih gudang tujuan.', 'error');
    const m = openModal({
      title: 'Konfirmasi setoran',
      body: `<div class="calc-panel"><div class="calc-row"><span>Nasabah</span><strong>${esc(c.full_name)}</strong></div>
        ${cart.map((i) => `<div class="calc-row"><span>${icon(i.material.name)} ${esc(i.material.name)} (${formatKg(i.net)})</span><strong>${formatIDR(lineVal(i))}</strong></div>`).join('')}
        <div class="calc-row"><span>Pilahan</span><strong>${esc(tier().label)} (${Math.round(mult() * 100)}%)</strong></div>
        <div class="calc-row is-total"><span>Total</span><span>${formatIDR(total())}</span></div></div>
        <p class="field-hint">Setelah dikonfirmasi, saldo warga dan stok gudang bertambah. Koreksi hanya lewat pembatalan transaksi.</p>`,
      footer: '<button class="btn btn-ghost" data-modal-close>Periksa lagi</button><button class="btn btn-primary" id="d-confirm">Konfirmasi setoran</button>'
    });
    m.querySelector('#d-confirm').addEventListener('click', () => confirmDeposit(c, wh));
  });

  async function paintPending() {
    const box = $('#d-pending'); if (!box) return;
    let list = [];
    try { list = (await getOfflineDeposits()).filter((d) => d.user_id === state.user.id && d.organization_id === state.orgId); }
    catch (e) { box.innerHTML = `<p class="field-error">${esc(e.message)}</p>`; return; }
    if (!list.length) { box.innerHTML = '<p class="empty-state">Tidak ada draft menunggu sinkron.</p>'; return; }
    box.innerHTML = tableHtml(['Nasabah', 'Isi', 'Status', ''], list.map((d) => [
      esc(d.customer_name || '-'), Array.isArray(d.items) ? `${d.items.length} jenis` : esc(d.material_name || '-'),
      badge(d.status === 'pending_sync' ? 'pending_sync' : 'rejected', d.status) + (d.last_error ? `<div class="field-error">${esc(d.last_error)}</div>` : ''),
      `<button class="btn btn-ghost btn-sm" data-discard="${esc(d.idempotency_key)}">Buang</button>`])) +
      '<button class="btn btn-secondary btn-sm" id="d-sync">Sinkronkan sekarang</button>';
    box.querySelectorAll('[data-discard]').forEach((b) => b.addEventListener('click', async () => {
      await removeOfflineDeposit(b.dataset.discard); window.dispatchEvent(new CustomEvent('ecoverse:pending-changed')); paintPending();
    }));
    const s = $('#d-sync'); if (s) s.addEventListener('click', () => window.dispatchEvent(new CustomEvent('ecoverse:sync-request')));
  }
  window.addEventListener('ecoverse:synced', paintPending, { once: true });
  loadPickups(); paint(); await paintPending();
}
