import { supabase } from '@/lib/supabase';

// Invoices and statements can also be opened by an approved customer.
export async function adminFetch(path: string, options: RequestInit = {}) {
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Invalid API path');
  }
  const { data: { session } } = await supabase.auth.getSession();
  const headers = new Headers(options.headers);
  if (session) headers.set('Authorization', 'Bearer ' + session.access_token);
  if (url.pathname.startsWith('/api/statement/') || url.pathname.startsWith('/api/store/invoice/')) {
    try {
      const legacy = localStorage.getItem('customer_device_backup_token');
      if (legacy) headers.set('x-customer-device-token', legacy);
    } catch { /* Cookie-based access remains available. */ }
  }
  return fetch(url, { ...options, cache: 'no-store', redirect: 'error', headers });
}
