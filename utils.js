import { CONFIG } from './config.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const idr = new Intl.NumberFormat(CONFIG.LOCALE, { style: 'currency', currency: CONFIG.CURRENCY, maximumFractionDigits: 0, minimumFractionDigits: 0 });
const kg = new Intl.NumberFormat(CONFIG.LOCALE, { minimumFractionDigits: 0, maximumFractionDigits: 3 });
export const formatIDR = (n) => idr.format(Number(n) || 0).replace(/\u00a0/g, ' ');
export const formatKg = (n) => `${kg.format(Number(n) || 0)} kg`;
export const formatNumber = (n) => kg.format(Number(n) || 0);
export const formatDate = (d) => d ? new Intl.DateTimeFormat(CONFIG.LOCALE, { dateStyle: 'medium', timeZone: CONFIG.TIMEZONE }).format(new Date(d)) : '—';
export const formatDateTime = (d) => d ? new Intl.DateTimeFormat(CONFIG.LOCALE, { dateStyle: 'medium', timeStyle: 'short', timeZone: CONFIG.TIMEZONE }).format(new Date(d)) : '—';

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0'));
  return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10).join('')}`;
}

// XSS: every dynamic value interpolated into innerHTML must pass through esc()
export function esc(v) {
  return String(v ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
}

export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

export function toast(message, type = 'info', ms = 4500) {
  const box = $('#toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// Modal: body/footer are HTML strings built by the caller (caller must esc() dynamic values).
let lastFocus = null;
export function closeModal() {
  const c = $('#modal-container');
  c.hidden = true; c.innerHTML = '';
  document.removeEventListener('keydown', onModalKey);
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}
function onModalKey(e) { if (e.key === 'Escape') closeModal(); }
export function openModal({ title, body, footer = '', size = '' }) {
  const c = $('#modal-container');
  lastFocus = document.activeElement;
  c.innerHTML = `<div class="modal ${size === 'lg' ? 'modal-lg' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-head"><h2 class="modal-title" id="modal-title">${esc(title)}</h2>
    <button type="button" class="icon-btn" data-modal-close aria-label="Tutup">✕</button></div>
    <div class="modal-body">${body}</div>${footer ? `<div class="modal-foot">${footer}</div>` : ''}</div>`;
  c.hidden = false;
  c.onclick = (e) => { if (e.target === c || e.target.closest('[data-modal-close]')) closeModal(); };
  document.addEventListener('keydown', onModalKey);
  const first = c.querySelector('input, select, textarea, button.btn-primary');
  if (first) first.focus();
  return c.querySelector('.modal');
}

export function confirmDialog({ title, message, confirmText = 'Ya, lanjutkan', danger = false }) {
  return new Promise((resolve) => {
    const m = openModal({
      title, body: `<p>${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-act="no">Batal</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="yes">${esc(confirmText)}</button>`
    });
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeModal(); resolve(v); };
    m.querySelector('[data-act="yes"]').onclick = () => finish(true);
    m.querySelector('[data-act="no"]').onclick = () => finish(false);
    $('#modal-container').addEventListener('click', (e) => { if (e.target.id === 'modal-container') finish(false); }, { once: true });
  });
}

// CSV export: UTF-8 BOM for Excel, quotes escaped, formula-injection neutralised
export function exportCSV(filename, headers, rows) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Map server (Postgres RPC) errors to Indonesian messages; unknown errors are shown as-is.
const ERR_MAP = [
  [/Not authenticated/i, 'Sesi berakhir. Silakan masuk kembali.'],
  [/Not authorized/i, 'Anda tidak memiliki izin untuk tindakan ini.'],
  [/Customer not found or inactive/i, 'Nasabah tidak ditemukan atau tidak aktif.'],
  [/Branch not found or inactive/i, 'Cabang tidak ditemukan atau tidak aktif.'],
  [/Warehouse not found or inactive/i, 'Gudang tidak ditemukan atau tidak aktif.'],
  [/Material not found or inactive/i, 'Material tidak ditemukan atau tidak aktif.'],
  [/Buyer not found or inactive/i, 'Pembeli tidak ditemukan atau tidak aktif.'],
  [/Gross weight must be/i, 'Berat kotor harus lebih dari 0.'],
  [/Tare weight must be/i, 'Berat tara tidak boleh negatif.'],
  [/Net weight must be/i, 'Berat bersih harus lebih dari 0 (berat kotor harus melebihi tara).'],
  [/No active price/i, 'Belum ada harga aktif untuk material ini di cabang tersebut.'],
  [/Insufficient stock/i, 'Stok gudang tidak mencukupi.'],
  [/wallets_balance_check/i, 'Saldo dompet tidak mencukupi untuk operasi ini.'],
  [/inventory_batches_quantity_kg_check/i, 'Stok gudang sudah tidak mencukupi untuk operasi ini.'],
  [/Withdrawal already decided/i, 'Permintaan penarikan ini sudah diproses.'],
  [/Only approved transactions/i, 'Hanya transaksi berstatus approved yang bisa dibatalkan.'],
  [/Reversal reason required/i, 'Alasan pembatalan wajib diisi (min. 3 karakter).'],
  [/already belongs to an organization/i, 'Akun ini sudah tergabung di sebuah organisasi.'],
  [/row-level security|permission denied/i, 'Akses ditolak oleh kebijakan keamanan data.'],
  [/duplicate key/i, 'Data dengan kode/nilai yang sama sudah ada.']
];
export function friendlyError(err) {
  const msg = (err && (err.message || err.details)) || String(err || 'Terjadi kesalahan.');
  for (const [re, text] of ERR_MAP) if (re.test(msg)) return text;
  return msg;
}
export const isNetworkError = (err) => !navigator.onLine || /failed to fetch|networkerror|load failed|network request/i.test(String(err && (err.message || err)));

// ---------- shared UI helpers (all dynamic values are escaped here) ----------
export const badge = (status, label) => `<span class="badge badge-${esc(status)}">${esc(label ?? status)}</span>`;
export const kpiCard = (label, value, sub = '') =>
  `<div class="kpi-card"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div>${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ''}</div>`;
// rows: arrays of HTML strings (callers must esc() dynamic values)
export function tableHtml(headers, rows, numCols = []) {
  if (!rows.length) return '<p class="empty-state">Belum ada data.</p>';
  const th = headers.map((h, i) => `<th${numCols.includes(i) ? ' class="num"' : ''}>${esc(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c, i) => `<td${numCols.includes(i) ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`).join('');
  return `<div class="table-scroll"><table class="table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}
export const optionsHtml = (items, valueFn, labelFn, selected = '', placeholder = '') =>
  (placeholder ? `<option value="">${esc(placeholder)}</option>` : '') +
  items.map((it) => `<option value="${esc(valueFn(it))}"${String(valueFn(it)) === String(selected) ? ' selected' : ''}>${esc(labelFn(it))}</option>`).join('');
export function pagerHtml(page, total, size) {
  const from = total ? page * size + 1 : 0; const to = Math.min(total, (page + 1) * size);
  return `<div class="pagination"><span>${from}–${to} dari ${total}</span><span>
    <button class="btn btn-ghost btn-sm" data-page="prev"${page === 0 ? ' disabled' : ''}>‹ Sebelumnya</button>
    <button class="btn btn-ghost btn-sm" data-page="next"${to >= total ? ' disabled' : ''}>Berikutnya ›</button></span></div>`;
}
// fields: [{name,label,type:'text|number|date|select|textarea|checkbox',value,required,options:[{value,label}],hint,placeholder}]
// onSubmit(values) may throw; the message is shown inside the modal and the modal stays open.
export function formModal({ title, fields, submitText = 'Simpan', onSubmit, size = '' }) {
  const f2h = (f) => {
    const id = `f-${f.name}`; const v = f.value ?? '';
    let input;
    if (f.type === 'select') input = `<select id="${id}" name="${esc(f.name)}">${optionsHtml(f.options || [], (o) => o.value, (o) => o.label, v, f.placeholder || '')}</select>`;
    else if (f.type === 'textarea') input = `<textarea id="${id}" name="${esc(f.name)}" rows="3">${esc(v)}</textarea>`;
    else if (f.type === 'checkbox') input = `<input type="checkbox" id="${id}" name="${esc(f.name)}"${v ? ' checked' : ''}>`;
    else input = `<input id="${id}" name="${esc(f.name)}" type="${esc(f.type || 'text')}" value="${esc(v)}"${f.type === 'number' ? ' step="any"' : ''}${f.disabled ? ' disabled' : ''}>`;
    return `<label class="field"><span>${esc(f.label)}${f.required ? ' *' : ''}</span>${input}${f.hint ? `<small class="field-hint">${esc(f.hint)}</small>` : ''}</label>`;
  };
  const m = openModal({
    title, size,
    body: `<form id="fm" class="form" novalidate>${fields.map(f2h).join('')}<p class="form-error" id="fm-err" hidden></p></form>`,
    footer: `<button type="button" class="btn btn-ghost" data-modal-close>Batal</button><button type="submit" form="fm" class="btn btn-primary" id="fm-submit">${esc(submitText)}</button>`
  });
  m.querySelector('#fm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = m.querySelector('#fm-err'); err.hidden = true;
    const values = {};
    for (const f of fields) {
      const el = m.querySelector(`#f-${f.name}`);
      values[f.name] = f.type === 'checkbox' ? el.checked : (el.value || '').trim();
      if (f.required && values[f.name] === '') { err.textContent = `${f.label} wajib diisi.`; err.hidden = false; return; }
    }
    const btn = m.querySelector('#fm-submit'); btn.disabled = true;
    try { await onSubmit(values); closeModal(); }
    catch (ex) { err.textContent = friendlyError(ex); err.hidden = false; btn.disabled = false; }
  });
  return m;
}
