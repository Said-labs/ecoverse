import { CONFIG, ROLE_LABELS } from './config.js';
import { supabase, configError } from './supabase.js';
import { $, $$, esc, toast, friendlyError, isNetworkError } from './utils.js';
import { state, initRouter, renderRoute, filterMenu, defaultRoute, currentRoute, canAccess } from './router.js';
import { getOfflineDeposits, removeOfflineDeposit, markSyncError, draftToRpcArgs } from './db-offline.js';

let routerStarted = false;
let syncing = false;

const show = (which) => {
  $('#auth-view').hidden = which !== 'auth';
  $('#setup-view').hidden = which !== 'setup';
  $('#app-shell').hidden = which !== 'app';
};
const setErr = (id, msg) => { const el = $(id); el.textContent = msg || ''; el.hidden = !msg; };
const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = on ? 'Memproses…' : label; };

// ---------- Auth ----------
function bindAuthForms() {
  $$('[data-auth-tab]').forEach((t) => t.addEventListener('click', () => {
    const reg = t.dataset.authTab === 'register';
    $('#login-form').hidden = reg; $('#register-form').hidden = !reg;
    $('#tab-login').classList.toggle('is-active', !reg); $('#tab-register').classList.toggle('is-active', reg);
  }));

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault(); setErr('#login-error');
    const btn = $('#login-submit'); busy(btn, true, 'Masuk');
    const { error } = await supabase.auth.signInWithPassword({ email: $('#login-email').value.trim(), password: $('#login-password').value });
    busy(btn, false, 'Masuk');
    if (error) setErr('#login-error', /invalid login/i.test(error.message) ? 'Email atau kata sandi salah.' : friendlyError(error));
  });

  $('#register-form').addEventListener('submit', async (e) => {
    e.preventDefault(); setErr('#register-error');
    const name = $('#register-name').value.trim(); const pw = $('#register-password').value;
    if (name.length < 2) return setErr('#register-error', 'Nama lengkap wajib diisi.');
    if (pw.length < 8) return setErr('#register-error', 'Kata sandi minimal 8 karakter.');
    const btn = $('#register-submit'); busy(btn, true, 'Buat akun');
    const { data, error } = await supabase.auth.signUp({ email: $('#register-email').value.trim(), password: pw, options: { data: { full_name: name } } });
    busy(btn, false, 'Buat akun');
    if (error) return setErr('#register-error', friendlyError(error));
    if (!data.session) toast('Akun dibuat. Periksa email Anda untuk konfirmasi, lalu masuk.', 'success', 8000);
  });

  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault(); setErr('#setup-error');
    const btn = $('#setup-submit'); busy(btn, true, 'Buat workspace');
    const { error } = await supabase.rpc('bootstrap_ecoverse_workspace', {
      p_org_name: $('#setup-org').value, p_full_name: $('#setup-name').value, p_facility_name: $('#setup-facility').value
    });
    busy(btn, false, 'Buat workspace');
    if (error) return setErr('#setup-error', friendlyError(error));
    toast('Workspace berhasil dibuat.', 'success');
    await startForUser(state.user);
  });
  $('#join-form').addEventListener('submit', async (e) => {
    e.preventDefault(); setErr('#join-error');
    const btn = $('#join-submit'); busy(btn, true, 'Gabung');
    const { error } = await supabase.rpc('join_organization', { p_code: $('#join-code').value, p_role: $('#join-role').value, p_full_name: $('#join-name').value, p_rt: $('#join-rt').value, p_rw: $('#join-rw').value });
    busy(btn, false, 'Gabung');
    if (error) return setErr('#join-error', friendlyError(error));
    toast('Berhasil bergabung. Selamat datang!', 'success');
    await startForUser(state.user);
  });
  $('#setup-logout').addEventListener('click', logout);
}

async function logout() {
  await supabase.auth.signOut();
}

function resetState() {
  Object.assign(state, { user: null, profile: null, memberships: [], membership: null, orgId: null, orgName: '', role: null, branches: [], warehouses: [], branchId: '' });
}

async function ensureProfile(user) {
  const { data, error } = await supabase.from('profiles').select('id, full_name').eq('id', user.id).maybeSingle();
  if (error) throw error;
  if (data) return data;
  const row = { id: user.id, full_name: user.user_metadata?.full_name || user.email };
  const { error: insErr } = await supabase.from('profiles').insert(row);
  if (insErr && !/duplicate/i.test(insErr.message)) throw insErr;
  return row;
}

// ---------- Context (org / branch) ----------
async function loadMemberships() {
  const { data, error } = await supabase.from('organization_members')
    .select('id, organization_id, role_code, organizations(name)')
    .eq('user_id', state.user.id).eq('status', 'active');
  if (error) throw error;
  state.memberships = data || [];
}

async function selectOrganization(orgId) {
  const m = state.memberships.find((x) => x.organization_id === orgId) || state.memberships[0];
  state.membership = m; state.orgId = m.organization_id; state.role = m.role_code; state.orgName = m.organizations?.name || '';
  try { localStorage.setItem('ecoverse.org', state.orgId); } catch (_) { /* storage may be unavailable */ }
  const [fac, wh] = await Promise.all([
    supabase.from('facilities').select('id, name, status').eq('organization_id', state.orgId).eq('status', 'active').order('name'),
    supabase.from('warehouses').select('id, name, facility_id, status').eq('organization_id', state.orgId).eq('status', 'active').order('name')
  ]);
  if (fac.error) throw fac.error; if (wh.error) throw wh.error;
  state.branches = fac.data || []; state.warehouses = wh.data || [];
  if (!state.branches.some((b) => b.id === state.branchId)) state.branchId = state.branches.length === 1 ? state.branches[0].id : '';
  renderTopbar();
  filterMenu(state.role);
  buildBottomNav();
  refreshPendingBadge();
}

function renderTopbar() {
  const orgSel = $('#org-select');
  orgSel.innerHTML = state.memberships.map((m) => `<option value="${esc(m.organization_id)}"${m.organization_id === state.orgId ? ' selected' : ''}>${esc(m.organizations?.name || 'Organisasi')}</option>`).join('');
  orgSel.hidden = state.memberships.length < 2;
  const brSel = $('#branch-select');
  brSel.innerHTML = `<option value="">Semua cabang</option>` + state.branches.map((b) => `<option value="${esc(b.id)}"${b.id === state.branchId ? ' selected' : ''}>${esc(b.name)}</option>`).join('');
  const name = state.profile?.full_name || state.user.email;
  $('#user-name').textContent = name;
  $('#user-role').textContent = ROLE_LABELS[state.role] || state.role;
  $('#user-avatar').textContent = (name || '?').trim().charAt(0).toUpperCase();
}

function bindShell() {
  $('#org-select').addEventListener('change', async (e) => { await selectOrganization(e.target.value); renderRoute(); });
  $('#branch-select').addEventListener('change', (e) => { state.branchId = e.target.value; renderRoute(); });
  $('#logout-btn').addEventListener('click', logout);

  const dd = $('#user-dropdown'); const ub = $('#user-btn');
  ub.addEventListener('click', (e) => { e.stopPropagation(); dd.hidden = !dd.hidden; ub.setAttribute('aria-expanded', String(!dd.hidden)); });
  document.addEventListener('click', () => { dd.hidden = true; ub.setAttribute('aria-expanded', 'false'); });

  const sb = $('#sidebar'); const ov = $('#sidebar-overlay'); const mt = $('#menu-toggle');
  const setDrawer = (open) => { sb.classList.toggle('is-open', open); ov.hidden = !open; mt.setAttribute('aria-expanded', String(open)); };
  mt.addEventListener('click', () => setDrawer(!sb.classList.contains('is-open')));
  ov.addEventListener('click', () => setDrawer(false));
  $('#nav-menu').addEventListener('click', (e) => { if (e.target.closest('.nav-link')) setDrawer(false); });
}

// ---------- Session lifecycle ----------
async function startForUser(user) {
  try {
    state.user = user;
    state.profile = await ensureProfile(user);
    await loadMemberships();
    if (!state.memberships.length) return show('setup');
    let saved = null; try { saved = localStorage.getItem('ecoverse.org'); } catch (_) { /* ignore */ }
    await selectOrganization(saved || state.memberships[0].organization_id);
    show('app');
    if (!routerStarted) { routerStarted = true; initRouter(); }
    else if (!canAccess(currentRoute(), state.role)) location.hash = `#/${defaultRoute(state.role)}`;
    else renderRoute();
    syncOfflineDeposits();
  } catch (err) {
    console.error(err);
    toast(`Gagal memuat data akun: ${friendlyError(err)}`, 'error', 8000);
    show('auth');
  }
}

function handleSession(session) {
  if (!session) { resetState(); show('auth'); return; }
  if (state.user && state.user.id === session.user.id && !$('#app-shell').hidden) return; // token refresh etc.
  startForUser(session.user);
}

// ---------- Offline sync ----------
async function refreshPendingBadge() {
  const badge = $('#sync-badge');
  try {
    const mine = (await getOfflineDeposits()).filter((d) => d.user_id === state.user?.id);
    badge.hidden = mine.length === 0;
    badge.textContent = `${mine.length} menunggu sinkron`;
  } catch (_) { badge.hidden = true; }
}

async function syncOfflineDeposits() {
  if (syncing || !navigator.onLine || !state.user) return;
  syncing = true;
  let ok = 0, failed = 0;
  try {
    const drafts = (await getOfflineDeposits()).filter((d) => d.user_id === state.user.id);
    for (const d of drafts) {
      // The server re-checks membership, role, material status and the CURRENT price; the idempotency key prevents duplicates.
      const { error } = await supabase.rpc('approve_waste_deposit_v2', {
        p_customer_id: d.customer_id, p_facility_id: d.facility_id, p_warehouse_id: d.warehouse_id,
        p_material_id: d.material_id, p_gross: d.gross, p_tare: d.tare, p_tier_code: d.tier_code || 'standar', p_pickup_id: null, p_idempotency_key: d.idempotency_key
      });
      if (!error) { await removeOfflineDeposit(d.idempotency_key); ok++; continue; }
      if (isNetworkError(error)) break; // still offline: keep drafts, retry later
      await markSyncError(d.idempotency_key, friendlyError(error)); failed++;
    }
  } catch (err) { console.error(err); }
  finally { syncing = false; }
  await refreshPendingBadge();
  if (ok) toast(`${ok} setoran offline berhasil disinkronkan.`, 'success');
  if (failed) toast(`${failed} setoran offline ditolak server. Lihat halaman Setoran Sampah.`, 'error', 8000);
  if (ok || failed) window.dispatchEvent(new CustomEvent('ecoverse:synced'));
}

function bindNetwork() {
  const apply = () => {
    state.online = navigator.onLine;
    const b = $('#net-badge'); b.textContent = state.online ? 'Online' : 'Offline'; b.classList.toggle('is-offline', !state.online);
  };
  window.addEventListener('online', () => { apply(); toast('Koneksi kembali. Menyinkronkan data…', 'info'); syncOfflineDeposits(); });
  window.addEventListener('offline', () => { apply(); toast('Anda offline. Setoran akan disimpan sebagai draft pending_sync.', 'warning'); });
  window.addEventListener('ecoverse:pending-changed', refreshPendingBadge);
  window.addEventListener('ecoverse:sync-request', syncOfflineDeposits);
  apply();
}

// ---------- Boot ----------
async function boot() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW gagal didaftarkan:', e));
  }
  bindNetwork();
  const err = configError();
  if (err) { show('auth'); const w = $('#config-warning'); w.textContent = `Konfigurasi belum lengkap: ${err}`; w.hidden = false; $('#login-submit').disabled = true; $('#register-submit').disabled = true; return; }
  bindAuthForms(); bindShell();
  // Do not await Supabase calls inside this callback (can deadlock auth); defer to next tick.
  supabase.auth.onAuthStateChange((_event, session) => setTimeout(() => handleSession(session), 0));
  const { data } = await supabase.auth.getSession();
  if (!data.session) show('auth');
}
const NAV_ICON = { home: '🏠', dashboard: '📊', pickups: '🛵', coach: '🧠', league: '🏆', b2b: '🏭', deposits: '⚖️', wallet: '👛', transactions: '🧾', inventory: '📦', materials: '♻️', customers: '👥' };
function buildBottomNav() {
  const nav = $('#bottom-nav'); if (!nav) return;
  const links = $$('#nav-menu .nav-link').filter((a) => !a.hidden).slice(0, 5);
  nav.innerHTML = links.map((a) => `<a href="${esc(a.getAttribute('href'))}" data-route="${esc(a.dataset.route)}"><span aria-hidden="true">${NAV_ICON[a.dataset.route] || '•'}</span>${esc(a.textContent)}</a>`).join('');
  const mark = () => nav.querySelectorAll('a').forEach((a) => a.classList.toggle('is-active', a.dataset.route === currentRoute()));
  window.addEventListener('hashchange', mark); mark();
}
function showGlobalError(msg) { const b = $('#global-error'); if (!b) return; b.textContent = `Terjadi kesalahan: ${msg}. Muat ulang halaman jika berlanjut.`; b.hidden = false; }
window.addEventListener('error', (e) => showGlobalError(e.message || 'tidak diketahui'));
window.addEventListener('unhandledrejection', (e) => showGlobalError(friendlyError(e.reason)));
boot();
