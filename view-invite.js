// Undangan & Mitra: kode gabung organisasi, daftar mitra refill
import { supabase } from './supabase.js';
import { $, esc, toast, friendlyError, tableHtml } from './utils.js';

export async function render(root, state) {
  const [org, pm] = await Promise.all([
    supabase.from('organizations').select('join_code').eq('id', state.orgId).maybeSingle(),
    supabase.from('partner_merchants').select('id,code,name,is_active').eq('organization_id', state.orgId).order('name')
  ]);
  if (org.error || pm.error) { root.innerHTML = `<p class="form-error">${esc(friendlyError(org.error || pm.error))}</p>`; return; }
  root.innerHTML = `<div class="card"><h2 class="card-title">Kode undangan</h2>
    <p>Bagikan kode ini ke warga dan pembeli untuk bergabung. Kurir dan staf ditambahkan lewat Pengaturan.</p>
    <div class="eco"><div class="eco-voucher">${esc(org.data?.join_code || '—')}</div></div></div>
    <form class="card form" id="pm-form" novalidate><h2 class="card-title">Mitra isi ulang / tumbler</h2>
      <div class="form-row"><label class="field"><span>Kode mitra *</span><input id="pm-code"></label><label class="field"><span>Nama *</span><input id="pm-name"></label></div>
      <button class="btn btn-primary" type="submit">Tambah mitra</button>
      ${pm.data.length ? tableHtml(['Kode', 'Nama'], pm.data.map((m) => [esc(m.code), esc(m.name)])) : '<p class="empty-state">Belum ada mitra. Selama kosong, kode mitra cukup minimal 4 huruf.</p>'}</form>`;
  $('#pm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#pm-code').value.trim().toUpperCase(), name = $('#pm-name').value.trim();
    if (code.length < 4 || name.length < 2) return toast('Kode minimal 4 karakter dan nama wajib diisi.', 'error');
    const { error } = await supabase.from('partner_merchants').insert({ organization_id: state.orgId, code, name });
    if (error) return toast(friendlyError(error), 'error');
    toast('Mitra ditambahkan.', 'success'); render(root, state);
  });
}
