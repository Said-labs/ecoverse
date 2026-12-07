// Module E: Waste deposit & weighing workflow
import { supabase } from './supabase.js';
import { $, esc, uuid, toast, openModal, closeModal, formatIDR, formatKg, formatDateTime, friendlyError, isNetworkError, optionsHtml, badge, tableHtml } from './utils.js';
import { validateDeposit } from './validation.js';
import { openScanner } from './scanner.js';
import { enqueueOfflineDeposit, getOfflineDeposits, removeOfflineDeposit } from './db-offline.js';

export async function render(root, state) {
  if (!state.branchId) {
    root.innerHTML = '<div class="notice notice-warning">Pilih cabang pada pemilih di bagian atas untuk mencatat setoran.</div>';
    return;
  }
  const [cust, mat, pr, tr] = await Promise.all([
    // tr = tier kualitas sortir (04_full_ecosystem_schema.sql)
    supabase.from('customers').select('id,code,full_name,status').eq('organization_id', state.orgId).eq('status', 'active').order('full_name').limit(1000),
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
  let key = uuid(); // one idempotency key per deposit attempt; regenerated only after success
  let submitting = false;

  root.innerHTML = `
    <div class="grid-2">
      <form class="card form" id="dep-form" novalidate>
        <h2 class="card-title">Setoran baru — ${esc(branchName)}</h2>
        <label class="field"><span>Nasabah *</span><select id="d-customer">${optionsHtml(customers, (c) => c.id, (c) => `${c.code} — ${c.full_name}`, '', '— pilih nasabah —')}</select></label>
        <div class="form-row">
          <label class="field"><span>Material *</span><select id="d-material">${optionsHtml(materials, (m) => m.id, (m) => `${m.code} — ${m.name}`, '', '— pilih material —')}</select></label>
          <label class="field"><span>Gudang tujuan *</span><select id="d-warehouse">${optionsHtml(warehouses, (w) => w.id, (w) => w.name, warehouses.length === 1 ? warehouses[0].id : '', '— pilih gudang —')}</select></label>
        </div>
        <label class="field"><span>Cari kode nasabah (NSB-…)</span><input id="d-code" autocomplete="off" placeholder="ketik atau pindai kode"></label>
        <label class="field"><span>Penjemputan terkait</span><select id="d-pickup"><option value="">— tidak ada —</option></select></label>
        <label class="field"><span>Kualitas sortir *</span><select id="d-tier">${tiers.map((t) => `<option value="${esc(t.code)}"${t.code === 'standar' ? ' selected' : ''}>${esc(t.label)} (${Math.round(t.multiplier * 100)}%)</option>`).join('')}</select></label>
        <div class="form-row">
          <label class="field"><span>Berat kotor (kg) *</span><input id="d-gross" inputmode="decimal" autocomplete="off"></label>
          <label class="field"><span>Berat tara (kg)</span><input id="d-tare" inputmode="decimal" value="0" autocomplete="off"></label>
        </div>
        <div id="d-calc" class="calc-panel"></div>
        <button type="submit" class="btn btn-primary" id="d-submit">Tinjau &amp; konfirmasi</button>
      </form>
      <div class="card"><h2 class="card-title">Draft offline (pending_sync)</h2><div id="d-pending"></div></div>
    </div>`;

  const pickPrice = (materialId) => {
    const today = new Date().toISOString().slice(0, 10);
    const list = prices.filter((p) => p.material_id === materialId && p.effective_from <= today && (!p.facility_id || p.facility_id === state.branchId));
    list.sort((a, b) => (!!a.facility_id === !!b.facility_id ? (b.effective_from + b.created_at).localeCompare(a.effective_from + a.created_at) : a.facility_id ? -1 : 1));
    return list[0] ? Number(list[0].unit_price) : null;
  };
  const current = () => {
    const customer = customers.find((c) => c.id === $('#d-customer').value);
    const material = materials.find((m) => m.id === $('#d-material').value);
    const warehouseId = $('#d-warehouse').value;
    const price = material ? pickPrice(material.id) : null;
    const v = validateDeposit({ customer, facilityId: state.branchId, warehouseId, material, price, gross: $('#d-gross').value, tare: $('#d-tare').value });
    const tierCode = $('#d-tier').value;
    const mult = Number((tiers.find((t) => t.code === tierCode) || { multiplier: 1 }).multiplier);
    const adjValue = v.ok ? Math.round(v.value * mult * 100) / 100 : NaN;
    return { customer, material, warehouseId, price, v, tierCode, mult, adjValue };
  };
  const paintCalc = () => {
    const { material, price, v, mult, adjValue } = current();
    const g = $('#d-gross').value.trim();
    const panel = $('#d-calc');
    panel.classList.toggle('is-invalid', !!g && !v.ok);
    const errs = Object.entries(v.errors).filter(([k]) => g || k === 'price').map(([, m]) => `<div class="field-error">${esc(m)}</div>`).join('');
    panel.innerHTML = `
      <div class="calc-row"><span>Harga satuan</span><strong>${price ? formatIDR(price) + ' / kg' : '—'}</strong></div>
      <div class="calc-row"><span>Berat bersih (kotor − tara)</span><strong>${Number.isFinite(v.net) ? formatKg(v.net) : '—'}</strong></div>
      <div class="calc-row"><span>Pengali sortir</span><strong>${Math.round(mult * 100)}%</strong></div>
      <div class="calc-row is-total"><span>Nilai transaksi</span><span>${v.ok ? formatIDR(adjValue) : '—'}</span></div>${errs}
      ${material && !state.online ? '<div class="field-hint">Offline: harga final ditentukan server saat sinkronisasi.</div>' : ''}`;
  };
  ['#d-customer', '#d-material', '#d-warehouse', '#d-tier', '#d-gross', '#d-tare'].forEach((s) => $(s).addEventListener('input', paintCalc));
  const loadPickups = async () => {
    const cid = $('#d-customer').value; const sel = $('#d-pickup');
    sel.innerHTML = '<option value="">— tidak ada —</option>'; if (!cid) return;
    const { data } = await supabase.from('pickup_requests').select('id,materials,est_kg').eq('organization_id', state.orgId).eq('customer_id', cid).in('status', ['assigned', 'en_route']);
    (data || []).forEach((p) => { sel.insertAdjacentHTML('beforeend', `<option value="${esc(p.id)}">${esc(p.materials)} (~${esc(p.est_kg ?? '?')} kg)</option>`); });
    if (pickupId && (data || []).some((p) => p.id === pickupId)) sel.value = pickupId;
  };
  $('#d-pickup').addEventListener('change', (e) => { pickupId = e.target.value || null; });
  $('#d-customer').addEventListener('change', () => { pickupId = null; loadPickups(); });
  $('#d-code').addEventListener('input', (e) => {
    const c = customers.find((x) => x.code.toLowerCase() === e.target.value.trim().toLowerCase());
    if (c) { $('#d-customer').value = c.id; pickupId = null; loadPickups(); paintCalc(); }
  });
  if (qs.get('customer')) $('#d-customer').value = qs.get('customer');
  loadPickups();
  paintCalc();

  async function saveOffline(c) {
    await enqueueOfflineDeposit({
      idempotency_key: key, user_id: state.user.id, organization_id: state.orgId, customer_id: c.customer.id,
      facility_id: state.branchId, warehouse_id: c.warehouseId, material_id: c.material.id, gross: c.v.gross, tare: c.v.tare,
      customer_name: c.customer.full_name, material_name: c.material.name, estimated_value: c.adjValue, tier_code: c.tierCode
    });
    window.dispatchEvent(new CustomEvent('ecoverse:pending-changed'));
    toast('Disimpan sebagai draft pending_sync. Belum masuk saldo nasabah sampai tersinkron.', 'warning', 7000);
    key = uuid(); $('#dep-form').reset(); paintCalc(); await paintPending();
  }

  async function confirmDeposit(c) {
    if (submitting) return; submitting = true;
    const btn = $('#d-confirm'); if (btn) btn.disabled = true;
    try {
      if (!navigator.onLine) { closeModal(); await saveOffline(c); return; }
      const { data, error } = await supabase.rpc('approve_waste_deposit_v2', {
        p_customer_id: c.customer.id, p_facility_id: state.branchId, p_warehouse_id: c.warehouseId, p_material_id: c.material.id,
        p_gross: c.v.gross, p_tare: c.v.tare, p_tier_code: c.tierCode, p_pickup_id: pickupId || null, p_idempotency_key: key
      });
      if (error) {
        if (isNetworkError(error)) { closeModal(); await saveOffline(c); return; } // same key => safe replay later
        toast(friendlyError(error), 'error', 7000); if (btn) btn.disabled = false; return;
      }
      const { data: tx } = await supabase.from('transactions').select('reference_no,total_value').eq('id', data).maybeSingle();
      closeModal();
      toast(`Setoran tercatat${tx ? ` (${tx.reference_no}): ${formatIDR(tx.total_value)}` : ''}.`, 'success', 6000);
      openModal({ title: 'Struk Setoran', body: `<div class="cert"><h2>ECOVERSE — STRUK SETORAN</h2>
        <p>No: <strong>${esc(tx ? tx.reference_no : '-')}</strong><br>${formatDateTime(new Date())}<br>Nasabah: ${esc(c.customer.full_name)} (${esc(c.customer.code)})<br>Material: ${esc(c.material.name)}<br>Berat bersih: ${formatKg(c.v.net)}<br>Sortir: ${esc(c.tierCode)} (${Math.round(c.mult * 100)}%)</p>
        <h2>${formatIDR(tx ? tx.total_value : c.adjValue)}</h2></div>`,
        footer: '<button class="btn btn-ghost" data-modal-close>Tutup</button><button class="btn btn-primary" id="rc-print">Cetak struk</button>' })
        .querySelector('#rc-print').addEventListener('click', () => window.print());
      key = uuid(); pickupId = null; $('#dep-form').reset(); paintCalc(); loadPickups();
    } finally { submitting = false; }
  }

  $('#dep-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = current();
    if (!c.v.ok) { $('#d-calc').classList.add('is-invalid'); toast(Object.values(c.v.errors)[0], 'error'); return; }
    const m = openModal({
      title: 'Konfirmasi setoran',
      body: `<div class="calc-panel">
        <div class="calc-row"><span>Nasabah</span><strong>${esc(c.customer.full_name)}</strong></div>
        <div class="calc-row"><span>Material</span><strong>${esc(c.material.name)}</strong></div>
        <div class="calc-row"><span>Berat kotor</span><strong>${formatKg(c.v.gross)}</strong></div>
        <div class="calc-row"><span>Berat tara</span><strong>${formatKg(c.v.tare)}</strong></div>
        <div class="calc-row"><span>Berat bersih</span><strong>${formatKg(c.v.net)}</strong></div>
        <div class="calc-row"><span>Harga satuan</span><strong>${formatIDR(c.price)} / kg</strong></div>
        <div class="calc-row"><span>Pengali sortir</span><strong>${Math.round(c.mult * 100)}%</strong></div>
        <div class="calc-row is-total"><span>Total</span><span>${formatIDR(c.adjValue)}</span></div></div>
        <p class="field-hint">Setelah dikonfirmasi, saldo nasabah dan stok gudang bertambah. Koreksi hanya lewat pembatalan transaksi.</p>`,
      footer: '<button class="btn btn-ghost" data-modal-close>Periksa lagi</button><button class="btn btn-primary" id="d-confirm">Konfirmasi setoran</button>'
    });
    m.querySelector('#d-confirm').addEventListener('click', () => confirmDeposit(c));
  });

  async function paintPending() {
    const box = $('#d-pending'); if (!box) return;
    let list = [];
    try { list = (await getOfflineDeposits()).filter((d) => d.user_id === state.user.id && d.organization_id === state.orgId); } catch (e) { box.innerHTML = `<p class="field-error">${esc(e.message)}</p>`; return; }
    if (!list.length) { box.innerHTML = '<p class="empty-state">Tidak ada draft menunggu sinkron.</p>'; return; }
    box.innerHTML = tableHtml(['Nasabah', 'Material', 'Kotor/Tara', 'Status', ''], list.map((d) => [
      esc(d.customer_name), esc(d.material_name), `${esc(d.gross)} / ${esc(d.tare)} kg`,
      badge(d.status === 'pending_sync' ? 'pending_sync' : 'rejected', d.status) + (d.last_error ? `<div class="field-error">${esc(d.last_error)}</div>` : ''),
      `<button class="btn btn-ghost btn-sm" data-discard="${esc(d.idempotency_key)}">Buang</button>`])) +
      '<button class="btn btn-secondary btn-sm" id="d-sync">Sinkronkan sekarang</button>';
    box.querySelectorAll('[data-discard]').forEach((b) => b.addEventListener('click', async () => {
      await removeOfflineDeposit(b.dataset.discard); window.dispatchEvent(new CustomEvent('ecoverse:pending-changed')); paintPending();
    }));
    const s = $('#d-sync'); if (s) s.addEventListener('click', () => window.dispatchEvent(new CustomEvent('ecoverse:sync-request')));
  }
  window.addEventListener('ecoverse:synced', paintPending, { once: true });
  await paintPending();
}
