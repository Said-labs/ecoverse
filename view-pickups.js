// Penjemputan sampah: warga mengajukan, kurir/operator mengambil & menimbang
import { supabase } from './supabase.js';
import { $, esc, toast, friendlyError, formatDateTime, badge, tableHtml } from './utils.js';

const LABEL = { requested: 'Diminta', assigned: 'Ditugaskan', en_route: 'Dalam perjalanan', weighed_and_credited: 'Selesai & dikreditkan', cancelled: 'Dibatalkan' };

export async function render(root, state) {
  const isCitizen = state.role === 'customer';
  let customer = null;
  if (isCitizen) {
    const { data, error } = await supabase.from('customers').select('id,full_name,address').eq('organization_id', state.orgId).eq('user_id', state.user.id).maybeSingle();
    if (error) { root.innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
    customer = data;
    if (!customer) { root.innerHTML = '<div class="notice notice-warning">Akun Anda belum terhubung ke data nasabah. Hubungi pengelola TPS.</div>'; return; }
  }

  async function load() {
    let q = supabase.from('pickup_requests').select('id,customer_id,materials,est_kg,address,notes,status,courier_id,created_at,customers(full_name)')
      .eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(100);
    if (isCitizen) q = q.eq('customer_id', customer.id);
    const { data, error } = await q;
    if (error) { $('#pk-list').innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
    if (!data.length) { $('#pk-list').innerHTML = '<p class="empty-state">Belum ada permintaan penjemputan.</p>'; return; }
    $('#pk-list').innerHTML = tableHtml(['Waktu', 'Warga', 'Material / alamat', 'Status', ''], data.map((p) => {
      const mine = p.courier_id === state.user.id;
      let act = '';
      if (!isCitizen && p.status === 'requested') act = `<button class="btn btn-primary btn-sm" data-act="claim" data-id="${esc(p.id)}">Ambil</button>`;
      else if (!isCitizen && p.status === 'assigned' && mine) act = `<button class="btn btn-secondary btn-sm" data-act="en_route" data-id="${esc(p.id)}">Berangkat</button>`;
      if (!isCitizen && ['assigned', 'en_route'].includes(p.status) && mine && state.role !== 'courier')
        act += ` <a class="btn btn-primary btn-sm" href="#/deposits?pickup=${esc(p.id)}&customer=${esc(p.customer_id)}">Timbang</a>`;
      if (['requested', 'assigned'].includes(p.status) && (isCitizen || !isCitizen)) act += ` <button class="btn btn-ghost btn-sm" data-act="cancel" data-id="${esc(p.id)}">Batalkan</button>`;
      return [formatDateTime(p.created_at), esc(p.customers?.full_name || ''), `${esc(p.materials)} (~${esc(p.est_kg ?? '?')} kg)<div class="field-hint">${esc(p.address)}${p.notes ? ' — ' + esc(p.notes) : ''}</div>`, badge(p.status === 'weighed_and_credited' ? 'approved' : p.status === 'cancelled' ? 'rejected' : 'pending', LABEL[p.status]), act];
    }));
    $('#pk-list').querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      const { error: e } = await supabase.rpc('claim_and_update_pickup', { p_pickup_id: b.dataset.id, p_action: b.dataset.act });
      if (e) { toast(friendlyError(e), 'error'); b.disabled = false; return; }
      load();
    }));
  }

  root.innerHTML = `${isCitizen ? `
    <form class="card form" id="pk-form" novalidate>
      <h2 class="card-title">Jadwalkan penjemputan</h2>
      <label class="field"><span>Jenis sampah *</span><input id="pk-mat" placeholder="mis. botol PET, kardus"></label>
      <div class="form-row">
        <label class="field"><span>Perkiraan berat (kg) *</span><input id="pk-kg" inputmode="decimal"></label>
        <label class="field"><span>Alamat / patokan *</span><input id="pk-addr" value="${esc(customer.address || '')}"></label>
      </div>
      <label class="field"><span>Catatan</span><input id="pk-notes"></label>
      <button class="btn btn-primary" type="submit" id="pk-submit">Kirim permintaan</button>
    </form>` : ''}
    <div class="card"><h2 class="card-title">Antrean penjemputan</h2><div id="pk-list"></div></div>`;

  if (isCitizen) $('#pk-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const kg = Number($('#pk-kg').value.replace(',', '.'));
    if ($('#pk-mat').value.trim().length < 3 || !(kg > 0) || $('#pk-addr').value.trim().length < 5) return toast('Lengkapi jenis sampah, berat (> 0), dan alamat.', 'error');
    const btn = $('#pk-submit'); btn.disabled = true;
    const { error } = await supabase.from('pickup_requests').insert({ organization_id: state.orgId, customer_id: customer.id, materials: $('#pk-mat').value.trim(), est_kg: kg, address: $('#pk-addr').value.trim(), notes: $('#pk-notes').value.trim() || null });
    btn.disabled = false;
    if (error) return toast(friendlyError(error), 'error');
    toast('Permintaan penjemputan terkirim.', 'success'); $('#pk-form').reset(); load();
  });
  async function loadReports() {
    const { data, error } = await supabase.from('community_clean_reports').select('id,location,description,bounty_points,status,created_at').eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(50);
    if (error) { $('#cr-list').innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
    $('#cr-list').innerHTML = data.length ? tableHtml(['Lokasi', 'Keterangan', 'Hadiah', 'Status', ''], data.map((r) => [esc(r.location), esc(r.description || ''), `${esc(r.bounty_points)} poin`,
      badge(r.status === 'cleared' ? 'approved' : 'pending', r.status === 'cleared' ? 'Sudah bersih' : 'Belum dibersihkan'),
      !isCitizen && state.role !== 'courier' && r.status === 'open' ? `<button class="btn btn-primary btn-sm" data-clr="${esc(r.id)}">Sudah bersih</button>` : ''])) : '<p class="empty-state">Belum ada laporan.</p>';
    $('#cr-list').querySelectorAll('[data-clr]').forEach((b) => b.addEventListener('click', async () => {
      const { error: e } = await supabase.rpc('clear_litter_report', { p_report_id: b.dataset.clr });
      if (e) return toast(friendlyError(e), 'error'); toast('Ditandai bersih. Poin hadiah diberikan ke pelapor.', 'success'); loadReports();
    }));
  }
  root.insertAdjacentHTML('beforeend', `<div class="card form"><h2 class="card-title">Lapor sampah liar</h2>
    ${isCitizen ? '<div class="form-row"><label class="field"><span>Lokasi *</span><input id="cr-loc"></label><label class="field"><span>Keterangan</span><input id="cr-desc"></label></div><button class="btn btn-primary" id="cr-send">Kirim laporan</button>' : ''}
    <div id="cr-list"></div></div>`);
  if (isCitizen) $('#cr-send').addEventListener('click', async () => {
    if ($('#cr-loc').value.trim().length < 4) return toast('Isi lokasi dengan jelas.', 'error');
    const { error } = await supabase.from('community_clean_reports').insert({ organization_id: state.orgId, reporter_customer_id: customer.id, location: $('#cr-loc').value.trim(), description: $('#cr-desc').value.trim() || null });
    if (error) return toast(friendlyError(error), 'error'); toast('Laporan terkirim.', 'success'); $('#cr-loc').value = ''; $('#cr-desc').value = ''; loadReports();
  });
  await Promise.all([load(), loadReports()]);
}
