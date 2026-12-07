// ECOVERSE central configuration.
// Fill in your Supabase project values. Use ONLY the anon/public key here — never the service_role key.
export const CONFIG = {
  SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-SUPABASE-ANON-KEY',
  CURRENCY: 'IDR',
  LOCALE: 'id-ID',
  TIMEZONE: 'Asia/Jakarta',
  PAGE_SIZE: 20,
  LOW_STOCK_KG: 50, // default low-stock threshold per material per warehouse (kg)
  EMISSION: {
    method: 'Estimasi operasional: dampak (kg CO2e dihindari) = berat bersih (kg) × faktor emisi material.',
    factorSource: 'Faktor emisi diisi manajer pada katalog material. Tidak ada nilai bawaan; nilai 0 berarti belum diatur.',
    disclaimer: 'Angka ini estimasi operasional, bukan hasil audit atau sertifikasi karbon.'
  }
};

export const ROLE_LABELS = {
  platform_admin: 'Administrator Platform',
  org_manager: 'Manajer Organisasi',
  operator: 'Operator',
  warehouse_operator: 'Operator Gudang',
  customer: 'Nasabah'
};
