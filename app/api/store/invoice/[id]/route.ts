import { checkAdminAuth } from '@/lib/auth/adminAuth';
import { verifyCustomerSession } from '@/lib/auth/customerSession';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const admin = (await checkAdminAuth(request)).isAdmin;
  let query = supabaseAdmin.from('orders').select(`
    id,customer_name,total_price,status,created_at,
    order_items(id,order_id,product_id,quantity,price_at_purchase,product_name,product_image,applied_offer,
      products(name,image_url,has_offer,offer_title,offer_type,offer_end_date,offer_max_quantity,offer_used_quantity))
  `).eq('id', id);
  if (!admin) {
    const auth = await verifyCustomerSession(request);
    if (!auth.isAllowed || !auth.showPrices || !auth.customerId) return new NextResponse(null, { status: 403 });
    query = query.eq('customer_id', auth.customerId);
  }
  const { data, error } = await query.maybeSingle();
  if (error || !data) return new NextResponse(null, { status: 404 });
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
}
