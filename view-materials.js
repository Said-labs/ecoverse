// Modules C & D: Material catalog + pricing
import { supabase } from './supabase.js';
import { $, esc, toast, formModal, formatIDR, formatDate, friendlyError, badge, tableHtml } from './utils.js';
import { validatePrice, parseDecimal } from './validation.js';

export async function render(root, state) {
  const canEdit = ['platform_admin', 'org_manager'].includes(state.role);
  let tab = 'catalog';
  root.innerHTML = `<div id="m-wrap"><div class="page-head"><div class="tabs" style="max-width:360px">
    <button class="tab is-active" data-tab="catalog">Katalog material</button><button class="tab" data-tab="prices">Harga</button></div>
    <div id="m-actions"></div></div><div class="card" id="m-body"></div></div>`;
  let mats = [], cats = [], prices = [];

  async function fetchAll() {
    const [m, c, p] = await Promise.all([
      supabase.from('materials').select('id,code,name,unit,emission_factor,description,is_active,category_id,material_categories(name)').eq('organization_id', state.orgId).order('name'),
      supabase.from('material_categories').select('id,name').eq('organization_id', state.orgId).order('name'),
      supabase.from('material_prices').select('id,material_id,facility_id,unit_price,effective_from,is_active,created_at').eq('organization_id', state.orgId).order('effective_from', { ascending: false }).order('created_at', { ascending: false })]);
    const err = m.error || c.error || p.error; if (err) throw err;
    mats = m.data; cats = c.data; prices = p.data;
  }
  const branchName = (id) => (id ? state.branches.find((b) => b.id === id)?.name || 'Cabang' : 'Default organisasi');

  function paint() {
    $('#m-actions').innerHTML = canEdit ? `<button class="btn btn-primary" id="m-add">${tab === 'catalog' ? '+ Material' : '+ Harga'}</button>` : '';
    document.querySelectorAll('[data-tab]').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
    const body = $('#m-body');
    if (tab === 'catalog') {
      body.innerHTML = tableHtml(['Kode', 'Nama', 'Kategori', 'Satuan', 'Faktor emisi', 'Status', ...(canEdit ? [''] : [])], mats.map((m) => [
        `<span class="mono">${esc(m.code)}</span>`, esc(m.name), esc(m.material_categories?.name || '—'), esc(m.unit), esc(m.emission_factor), badge(m.is_active ? 'active' : 'inactive', m.is_active ? 'Aktif' : 'Nonaktif'),
        ...(canEdit ? [`<button class="btn btn-ghost btn-sm" data-edit="${esc(m.id)}">Ubah</button>`] : [])]), [4]);
    } else {
      const shown = canEdit ? prices : prices.filter((p) => p.is_active);
      body.innerHTML = tableHtml(['Material', 'Cabang', 'Harga / kg', 'Berlaku sejak', 'Status', ...(canEdit ? [''] : [])], shown.map((p) => [
        esc(mats.find((m) => m.id === p.material_id)?.name || '—'), esc(branchName(p.facility_id)), formatIDR(p.unit_price), formatDate(p.effective_from),
        badge(p.is_active ? 'active' : 'inactive', p.is_active ? 'Aktif' : 'Nonaktif'),
        ...(canEdit ? [`<button class="btn btn-ghost btn-sm" data-toggle="${esc(p.id)}">${p.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button>`] : [])]), [2]) +
        '<p class="field-hint">Riwayat harga lengkap ditampilkan; transaksi lama memakai snapshot harga sehingga tidak berubah.</p>';
    }
    const add = $('#m-add'); if (add) add.addEventListener('click', () => (tab === 'catalog' ? materialForm() : priceForm()));
  }

  function materialForm(m = null) {
    formModal({ title: m ? 'Ubah material' : 'Tambah material', fields: [
      { name: 'code', label: 'Kode', value: m?.code, required: true, hint: 'mis. PET, HDPE, PP, CARDBOARD' },
      { name: 'name', label: 'Nama', value: m?.name, required: true },
      { name: 'category', label: 'Kategori', value: m?.material_categories?.name || 'Daur Ulang', required: true },
      { name: 'unit', label: 'Satuan', value: m?.unit || 'kg', required: true },
      { name: 'emission_factor', label: 'Faktor emisi (kg CO2e dihindari per kg)', type: 'number', value: m?.emission_factor ?? 0, hint: 'Isi dari sumber yang Anda dokumentasikan. 0 = belum diatur.' },
      { name: 'description', label: 'Deskripsi', type: 'textarea', value: m?.description },
      { name: 'is_active', label: 'Aktif', type: 'checkbox', value: m ? m.is_active : true }],
    onSubmit: async (v) => {
      const ef = parseDecimal(v.emission_factor); if (Number.isNaN(ef) || ef < 0) throw new Error('Faktor emisi harus angka ≥ 0.');
      let cat = cats.find((c) => c.name.toLowerCase() === v.category.toLowerCase());
      if (!cat) { const r = await supabase.from('material_categories').insert({ organization_id: state.orgId, name: v.category }).select('id,name').single(); if (r.error) throw r.error; cat = r.data; }
      const row = { code: v.code.toUpperCase(), name: v.name, category_id: cat.id, unit: v.unit, emission_factor: ef, description: v.description, is_active: v.is_active };
      const r = m ? await supabase.from('materials').update(row).eq('id', m.id) : await supabase.from('materials').insert({ ...row, organization_id: state.orgId });
      if (r.error) throw r.error; toast('Material disimpan.', 'success'); await reload();
    } });
  }
  function priceForm() {
    formModal({ title: 'Tambah harga', fields: [
      { name: 'material_id', label: 'Material', type: 'select', required: true, placeholder: '— pilih —', options: mats.filter((m) => m.is_active).map((m) => ({ value: m.id, label: `${m.code} — ${m.name}` })) },
      { name: 'facility_id', label: 'Cabang', type: 'select', options: [{ value: '', label: 'Default organisasi' }, ...state.branches.map((b) => ({ value: b.id, label: b.name }))] },
      { name: 'unit_price', label: 'Harga per kg (Rp)', type: 'number', required: true },
      { name: 'effective_from', label: 'Berlaku sejak', type: 'date', value: new Date().toISOString().slice(0, 10), required: true }],
    onSubmit: async (v) => {
      const p = validatePrice(v.unit_price); if (!p.ok) throw new Error(p.error);
      const r = await supabase.from('material_prices').insert({ organization_id: state.orgId, material_id: v.material_id, facility_id: v.facility_id || null, unit_price: p.price, effective_from: v.effective_from, created_by: state.user.id });
      if (r.error) throw r.error; toast('Harga ditambahkan.', 'success'); await reload();
    } });
  }
  async function reload() { await fetchAll(); paint(); }

  $('#m-wrap').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; return paint(); }
    const ed = e.target.closest('[data-edit]'); if (ed) return materialForm(mats.find((m) => m.id === ed.dataset.edit));
    const tg = e.target.closest('[data-toggle]'); if (tg) {
      const p = prices.find((x) => x.id === tg.dataset.toggle);
      const { error } = await supabase.from('material_prices').update({ is_active: !p.is_active }).eq('id', p.id);
      if (error) toast(friendlyError(error), 'error'); else reload();
    }
  });
  try { await reload(); } catch (err) { $('#m-body').innerHTML = `<p class="form-error">${esc(friendlyError(err))}</p>`; }
}
