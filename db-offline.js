// IndexedDB queue for deposit drafts captured while offline. Drafts are NOT confirmed deposits:
// they never touch wallet balances until the server accepts them via approve_waste_deposit.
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

// draft must contain: idempotency_key (client UUID), user_id, organization_id, customer_id, facility_id,
// warehouse_id, material_id, gross, tare (+ optional display names)
export async function enqueueOfflineDeposit(draft) {
  if (!draft || !draft.idempotency_key) throw new Error('Draft membutuhkan idempotency_key.');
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
