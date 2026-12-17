import type { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export async function checkAdminAuth(request: NextRequest) {
  const denied = { isAdmin: false, error: 'Unauthorized' };
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token || !process.env.SUPABASE_SERVICE_ROLE_KEY) return denied;
  try {
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user || user.is_anonymous) return denied;
    const membership = await supabaseAdmin.from('catalog_admins')
      .select('user_id').eq('user_id', user.id).maybeSingle();
    if (membership.error || membership.data?.user_id !== user.id) return denied;
    return { isAdmin: true, error: undefined };
  } catch {
    return denied;
  }
}
