import { $, $$, esc } from './utils.js';

// Shared app state, passed to every view as render(container, state)
export const state = {
  user: null, profile: null, memberships: [], membership: null,
  orgId: null, orgName: '', role: null,
  branches: [], warehouses: [], branchId: '', online: navigator.onLine
};

const STAFF = ['platform_admin', 'org_manager', 'operator', 'warehouse_operator'];
const MGR = ['platform_admin', 'org_manager'];
const ROUTES = {
  dashboard:    { title: 'Dasbor',               roles: STAFF,                                         load: () => import('./view-dashboard.js') },
  customers:    { title: 'Nasabah',              roles: [...MGR, 'operator'],                          load: () => import('./view-customers.js') },
  materials:    { title: 'Material & Harga',     roles: [...STAFF, 'customer'],                        load: () => import('./view-materials.js') },
  deposits:     { title: 'Setoran Sampah',       roles: [...MGR, 'operator'],                          load: () => import('./view-deposits.js') },
  transactions: { title: 'Riwayat Transaksi',    roles: [...MGR, 'operator', 'customer'],              load: () => import('./view-transactions.js') },
  wallet:       { title: 'Dompet & Buku Besar',  roles: [...MGR, 'customer'],                          load: () => import('./view-wallet.js') },
  inventory:    { title: 'Inventaris',           roles: [...MGR, 'warehouse_operator'],                load: () => import('./view-inventory.js') },
  sales:        { title: 'Penjualan Material',   roles: [...MGR, 'warehouse_operator'],                load: () => import('./view-sales.js') },
  reports:      { title: 'Laporan',              roles: MGR,                                           load: () => import('./view-reports.js') },
  home:         { title: 'Beranda',              roles: ['customer'],                                   load: () => import('./view-citizen-portal.js') },
  league:       { title: 'Liga RT/RW',           roles: [...STAFF, 'customer'],                        load: () => import('./view-leaderboard.js') },
  coach:        { title: 'Pelatih Pilah',        roles: ['customer'],                                   load: () => import('./view-sorting-coach.js') },
  b2b:          { title: 'Marketplace B2B',      roles: [...MGR, 'warehouse_operator', 'buyer'],       load: () => import('./view-b2b-marketplace.js') },
  invite:       { title: 'Undangan & Mitra',     roles: MGR,                                           load: () => import('./view-invite.js') },
  pickups:      { title: 'Penjemputan',          roles: [...MGR, 'operator', 'courier', 'customer'], load: () => import('./view-pickups.js') },
  settings:     { title: 'Pengaturan',           roles: MGR,                                           load: () => import('./view-settings.js') }
};

export const canAccess = (route, role) => !!(ROUTES[route] && role && ROUTES[route].roles.includes(role));
export const defaultRoute = (role) => (role === 'customer' ? 'home' : role === 'courier' ? 'pickups' : role === 'buyer' ? 'b2b' : 'dashboard');
export const currentRoute = () => location.hash.replace(/^#\/?/, '').split(/[?/]/)[0];
export const navigate = (route) => { location.hash = `#/${route}`; };

// RBAC menu filtering: hide links the role may not open
export function filterMenu(role) {
  $$('#nav-menu .nav-link').forEach((a) => { a.hidden = !canAccess(a.dataset.route, role); });
}

let token = 0;
export async function renderRoute() {
  if (!state.role) return;
  let route = currentRoute();
  if (!canAccess(route, state.role)) {
    const fallback = defaultRoute(state.role);
    if (route && ROUTES[route]) { // exists but forbidden
      const { toast } = await import('./utils.js');
      toast('Anda tidak memiliki akses ke halaman tersebut.', 'warning');
    }
    location.replace(`#/${fallback}`);
    return; // hashchange will re-enter
  }
  const my = ++token;
  const def = ROUTES[route];
  $('#page-title').textContent = def.title;
  document.title = `${def.title} — ECOVERSE`;
  $$('#nav-menu .nav-link').forEach((a) => a.classList.toggle('is-active', a.dataset.route === route));
  const main = $('#main-content');
  main.innerHTML = '<p class="loading">Memuat…</p>';
  try {
    const mod = await def.load();
    if (my !== token) return; // a newer navigation superseded this one
    main.innerHTML = '';
    await mod.render(main, state);
  } catch (err) {
    if (my !== token) return;
    console.error(err);
    main.innerHTML = `<div class="card"><p class="form-error">Gagal memuat halaman: ${esc(err.message || err)}</p></div>`;
  }
}

export function initRouter() {
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
}
