// Antrean IndexedDB untuk draf setoran saat offline. Draf BUKAN setoran sah: tidak menyentuh saldo
// sampai server menerimanya lewat approve_multi_item_deposit (kunci idempotensi mencegah duplikat).
const DB_NAME = 'ecoverse-offline';
const STORE = 'deposits';

function open() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB tidak didukung browser ini.'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'idempotency_key' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(out && 'result' in out ? out.result : undefined); };
    t.onerror = () => { db.close(); reject(t.error); };
    t.onabort = () => { db.close(); reject(t.error); };
  });
}

// Draf: idempotency_key, user_id, organization_id, customer_id, facility_id, warehouse_id, tier_code,
// pickup_id (opsional), items: [{material_id, gross, tare, material_name}]
export async function enqueueOfflineDeposit(draft) {
  if (!draft || !draft.idempotency_key) throw new Error('Draft membutuhkan idempotency_key.');
  if (!Array.isArray(draft.items) && !draft.material_id) throw new Error('Draft membutuhkan minimal satu item.');
  const rec = { ...draft, status: 'pending_sync', created_at: new Date().toISOString(), last_error: null };
  await tx('readwrite', (s) => s.put(rec));
  return rec;
}
export const getOfflineDeposits = () => tx('readonly', (s) => s.getAll());
export const removeOfflineDeposit = (key) => tx('readwrite', (s) => s.delete(key));
export async function markSyncError(key, message) {
  const all = await getOfflineDeposits();
  const rec = all.find((r) => r.idempotency_key === key);
  if (!rec) return;
  rec.status = 'sync_error'; rec.last_error = String(message).slice(0, 300);
  await tx('readwrite', (s) => s.put(rec));
}

// Draf lama (satu material) tetap bisa disinkronkan: dibungkus menjadi keranjang berisi 1 item.
export function draftToRpcArgs(d) {
  const items = Array.isArray(d.items) && d.items.length
    ? d.items : [{ material_id: d.material_id, gross: d.gross, tare: d.tare }];
  return {
    p_customer_id: d.customer_id, p_facility_id: d.facility_id, p_warehouse_id: d.warehouse_id,
    p_items: items.map((i) => ({ material_id: i.material_id, gross: i.gross, tare: i.tare || 0 })),
    p_tier_code: d.tier_code || 'standar', p_pickup_id: d.pickup_id || null, p_idempotency_key: d.idempotency_key
  };
}
