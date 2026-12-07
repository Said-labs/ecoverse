// Module G: Wallet, ledger, withdrawals
import { supabase } from './supabase.js';
import { $, esc, toast, formModal, confirmDialog, formatIDR, formatDateTime, friendlyError, badge, tableHtml } from './utils.js';
import { validateWithdrawal } from './validation.js';

export async function render(root, state) {
  return state.role === 'customer' ? renderCustomer(root, state) : renderStaff(root, state);
}

async function renderCustomer(root, state) {
  const { data: me, error } = await supabase.from('customers').select('id,full_name,code').eq('organization_id', state.orgId).eq('user_id', state.user.id).maybeSingle();
  if (error) { root.innerHTML = `<p class="form-error">${esc(friendlyError(error))}</p>`; return; }
  if (!me) { root.innerHTML = '<div class="notice notice-warning">Akun Anda belum ditautkan ke data nasabah. Minta manajer menautkannya di Pengaturan.</div>'; return; }
  async function load() {
    const [w, tx, wd] = await Promise.all([
      supabase.from('wallets').select('balance').eq('customer_id', me.id).maybeSingle(),
      supabase.from('transactions').select('reference_no,created_at,total_value,status').eq('customer_id', me.id).order('created_at', { ascending: false }).limit(20),
      supabase.from('withdrawal_requests').select('id,amount,status,created_at,reject_reason').eq('customer_id', me.id).order('created_at', { ascending: false }).limit(20)]);
    const bal = Number(w.data?.balance || 0);
    root.innerHTML = `<div id="w-wrap"><div class="grid-kpi"><div class="kpi-card"><div class="kpi-label">Saldo dompet — ${esc(me.full_name)}</div><div class="kpi-value">${formatIDR(bal)}</div></div></div>
      <div class="page-head"><h2>Riwayat</h2><button class="btn btn-primary" id="w-req">Ajukan penarikan</button></div>
      <div class="grid-2"><div class="card"><h3 class="card-title">Kredit (setoran)</h3>${tableHtml(['Referensi', 'Tanggal', 'Nilai', 'Status'], (tx.data || []).map((t) => [`<span class="mono">${esc(t.reference_no)}</span>`, formatDateTime(t.created_at), formatIDR(t.total_value), badge(t.status)]), [2])}</div>
      <div class="card"><h3 class="card-title">Debit (penarikan)</h3>${tableHtml(['Tanggal', 'Jumlah', 'Status'], (wd.data || []).map((d) => [formatDateTime(d.created_at), formatIDR(d.amount), badge(d.status) + (d.reject_reason ? `<div class="field-hint">${esc(d.reject_reason)}</div>` : '')]), [1])}</div></div></div>`;
    $('#w-req').addEventListener('click', () => formModal({ title: 'Ajukan penarikan', fields: [{ name: 'amount', label: `Jumlah (saldo ${formatIDR(bal)})`, type: 'number', required: true }],
      onSubmit: async (v) => {
        const c = validateWithdrawal(v.amount, bal); if (!c.ok) throw new Error(c.error);
        const { error: e } = await supabase.from('withdrawal_requests').insert({ organization_id: state.orgId, customer_id: me.id, amount: c.amount });
        if (e) throw e; toast('Permintaan penarikan dikirim, menunggu persetujuan manajer.', 'success'); load();
      } }));
  }
  load();
}

async function renderStaff(root, state) {
  const mgr = ['platform_admin', 'org_manager'].includes(state.role);
  root.innerHTML = '<div id="w-wrap"><p class="loading">Memuat…</p></div>';
  async function load() {
    const [w, rec, wd, lt] = await Promise.all([
      supabase.from('wallets').select('customer_id,balance,customers(full_name,code)').eq('organization_id', state.orgId).order('balance', { ascending: false }).limit(500),
      supabase.from('v_wallet_reconciliation').select('customer_id,ledger_balance').eq('organization_id', state.orgId),
      supabase.from('withdrawal_requests').select('id,amount,status,created_at,reject_reason,customers(full_name)').eq('organization_id', state.orgId).order('created_at', { ascending: false }).limit(50),
      supabase.from('ledger_transactions').select('id,kind,memo,posted_at,ledger_entries(account_code,debit,credit)').eq('organization_id', state.orgId).order('posted_at', { ascending: false }).limit(30)]);
    const err = w.error || rec.error || wd.error || lt.error; if (err) { $('#w-wrap').innerHTML = `<p class="form-error">${esc(friendlyError(err))}</p>`; return; }
    const led = Object.fromEntries(rec.data.map((r) => [r.customer_id, Number(r.ledger_balance)]));
    $('#w-wrap').innerHTML = `
      <div class="card"><h2 class="card-title">Saldo dompet nasabah</h2>${tableHtml(['Nasabah', 'Saldo dompet', 'Saldo buku besar (2100)', 'Rekonsiliasi'], w.data.map((x) => [
        esc(x.customers ? `${x.customers.code} — ${x.customers.full_name}` : '—'), formatIDR(x.balance), formatIDR(led[x.customer_id] || 0),
        `<span class="ledger-badge ${Math.abs(Number(x.balance) - (led[x.customer_id] || 0)) < 0.005 ? 'ledger-balanced' : 'ledger-unbalanced'}">${Math.abs(Number(x.balance) - (led[x.customer_id] || 0)) < 0.005 ? 'cocok' : 'selisih'}</span>`]), [1, 2])}</div>
      <div class="card" style="margin-top:16px"><h2 class="card-title">Permintaan penarikan</h2>${tableHtml(['Tanggal', 'Nasabah', 'Jumlah', 'Status', ...(mgr ? [''] : [])], wd.data.map((d) => [
        formatDateTime(d.created_at), esc(d.customers?.full_name || '—'), formatIDR(d.amount), badge(d.status) + (d.reject_reason ? `<div class="field-hint">${esc(d.reject_reason)}</div>` : ''),
        ...(mgr ? [d.status === 'pending' ? `<button class="btn btn-primary btn-sm" data-ok="${esc(d.id)}">Setujui</button> <button class="btn btn-ghost btn-sm" data-no="${esc(d.id)}">Tolak</button>` : ''] : [])]), [2])}</div>
      <div class="card" style="margin-top:16px"><h2 class="card-title">Buku besar (double-entry)</h2>${tableHtml(['Waktu', 'Jenis', 'Akun', 'Debit', 'Kredit', 'Seimbang'], lt.data.flatMap((t) => {
        const d = t.ledger_entries.reduce((a, e) => a + Number(e.debit), 0), c = t.ledger_entries.reduce((a, e) => a + Number(e.credit), 0);
        return t.ledger_entries.map((e, i) => [i === 0 ? formatDateTime(t.posted_at) : '', i === 0 ? esc(t.kind) : '', `<span class="mono">${esc(e.account_code)}</span>`,
          Number(e.debit) ? `<span class="ledger-badge ledger-debit">DR</span> ${formatIDR(e.debit)}` : '', Number(e.credit) ? `<span class="ledger-badge ledger-credit">CR</span> ${formatIDR(e.credit)}` : '',
          i === 0 ? `<span class="ledger-badge ${d === c ? 'ledger-balanced' : 'ledger-unbalanced'}">${d === c ? 'D = K' : 'TIDAK SEIMBANG'}</span>` : '']);
      }), [3, 4])}</div>`;
  }
  $('#w-wrap').addEventListener('click', async (e) => {
    const ok = e.target.closest('[data-ok]'), no = e.target.closest('[data-no]');
    if (ok) {
      if (!(await confirmDialog({ title: 'Setujui penarikan', message: 'Saldo dompet nasabah akan dikurangi dan dicatat di buku besar.' }))) return;
      const { error } = await supabase.rpc('approve_withdrawal', { p_withdrawal_id: ok.dataset.ok });
      if (error) toast(friendlyError(error), 'error', 7000); else { toast('Penarikan disetujui.', 'success'); load(); }
    } else if (no) {
      formModal({ title: 'Tolak penarikan', fields: [{ name: 'reason', label: 'Alasan', type: 'textarea', required: true }], submitText: 'Tolak',
        onSubmit: async (v) => { const { error } = await supabase.rpc('reject_withdrawal', { p_withdrawal_id: no.dataset.no, p_reason: v.reason }); if (error) throw error; toast('Penarikan ditolak.', 'success'); load(); } });
    }
  });
  load();
}
