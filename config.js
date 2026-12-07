// ECOVERSE central configuration.
// Fill in your Supabase project values. Use ONLY the anon/public key here — never the service_role key.
export const CONFIG = {
  SUPABASE_URL: 'https://znlrhdroaguxkxeqjzrf.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpubHJoZHJvYWd1eGt4ZXFqenJmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY2NjYxODcsImV4cCI6MjExMjI0MjE4N30.UuZ0FatlrN_v_yjSDQtWcDRdM4qdGNqrPTeUeCzl_xU',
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
