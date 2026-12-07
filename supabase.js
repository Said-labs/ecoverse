import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { CONFIG } from './config.js';

export function configError() {
  const url = CONFIG.SUPABASE_URL || '';
  const key = CONFIG.SUPABASE_ANON_KEY || '';
  if (!url || url.includes('YOUR-PROJECT-REF') || !/^https:\/\/.+\.supabase\.co\/?$/.test(url)) {
    return 'SUPABASE_URL belum diisi di config.js.';
  }
  if (!key || key.includes('YOUR-SUPABASE-ANON-KEY')) return 'SUPABASE_ANON_KEY belum diisi di config.js.';
  // service_role JWTs carry "service_role" in their payload; refuse to run with one in the browser
  try {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.role === 'service_role') return 'Kunci service_role terdeteksi. Gunakan anon key saja di frontend.';
  } catch (_) { /* non-JWT keys (new publishable format) are fine */ }
  return null;
}

export const supabase = configError()
  ? null
  : createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
