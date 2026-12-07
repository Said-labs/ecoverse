// Centralized validation. Client-side checks are for UX only; the RPCs re-validate everything on the server.
export function parseDecimal(input) {
  if (input === null || input === undefined) return NaN;
  let s = String(input).trim();
  if (s === '') return NaN;
  if (s.includes(',') && !s.includes('.')) s = s.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}
const round3 = (n) => Math.round(n * 1000) / 1000;
const round2 = (n) => Math.round(n * 100) / 100;

export function calcDeposit(gross, tare, unitPrice) {
  const net = round3(gross - tare);
  return { net, value: round2(net * unitPrice) };
}

export function validateWeights(grossIn, tareIn) {
  const errors = {};
  const gross = parseDecimal(grossIn);
  const tare = parseDecimal(tareIn === '' || tareIn === undefined ? '0' : tareIn);
  if (Number.isNaN(gross) || gross <= 0) errors.gross = 'Berat kotor harus berupa angka lebih dari 0.';
  if (Number.isNaN(tare) || tare < 0) errors.tare = 'Berat tara harus berupa angka, tidak boleh negatif.';
  if (!errors.gross && !errors.tare && gross - tare <= 0) errors.net = 'Berat bersih harus lebih dari 0 (berat kotor harus melebihi tara).';
  return { ok: !Object.keys(errors).length, errors, gross, tare, net: errors.gross || errors.tare ? NaN : round3(gross - tare) };
}

// ctx: { customer, material, price } as loaded from the database
export function validateDeposit({ customer, facilityId, warehouseId, material, price, gross, tare }) {
  const w = validateWeights(gross, tare);
  const errors = { ...w.errors };
  if (!customer) errors.customer = 'Pilih nasabah.';
  else if (customer.status !== 'active') errors.customer = 'Nasabah tidak aktif.';
  if (!facilityId) errors.facility = 'Pilih cabang pada pemilih di bagian atas.';
  if (!warehouseId) errors.warehouse = 'Pilih gudang tujuan.';
  if (!material) errors.material = 'Pilih material.';
  else if (!material.is_active) errors.material = 'Material tidak aktif.';
  if (material && material.is_active && !(price > 0)) errors.price = 'Belum ada harga aktif untuk material ini.';
  const ok = !Object.keys(errors).length;
  const calc = ok ? calcDeposit(w.gross, w.tare, price) : null;
  return { ok, errors, gross: w.gross, tare: w.tare, net: calc ? calc.net : w.net, value: calc ? calc.value : 0 };
}

export function validateStock(available, quantityIn) {
  const q = parseDecimal(quantityIn);
  if (Number.isNaN(q) || q <= 0) return { ok: false, error: 'Jumlah harus berupa angka lebih dari 0.', quantity: q };
  if (q > Number(available)) return { ok: false, error: `Stok tidak mencukupi (tersedia ${available} kg).`, quantity: q };
  return { ok: true, quantity: q };
}

export function validateWithdrawal(amountIn, balance) {
  const a = parseDecimal(amountIn);
  if (Number.isNaN(a) || a <= 0) return { ok: false, error: 'Jumlah penarikan harus lebih dari 0.', amount: a };
  if (a > Number(balance)) return { ok: false, error: 'Jumlah melebihi saldo dompet.', amount: a };
  return { ok: true, amount: a };
}

export function validatePrice(input) {
  const p = parseDecimal(input);
  return Number.isNaN(p) || p <= 0 ? { ok: false, error: 'Harga harus lebih dari 0.' } : { ok: true, price: p };
}

export function validateRequired(fields) { // { label: value }
  const errors = {};
  for (const [label, v] of Object.entries(fields)) if (v === null || v === undefined || String(v).trim() === '') errors[label] = `${label} wajib diisi.`;
  return { ok: !Object.keys(errors).length, errors };
}
