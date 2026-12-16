import { NextRequest, NextResponse } from 'next/server';
import { checkAdminAuth } from '@/lib/auth/adminAuth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { deliveryDay } from '@/lib/deliveryRoute';

export async function GET(request: NextRequest) {
  if (!checkAdminAuth(request).isAdmin) return new NextResponse(null, { status: 401 });
  const day = deliveryDay();
  const { data, error } = await supabaseAdmin.from('delivery_routes')
    .select('order_ids').eq('delivery_day', day).maybeSingle();
  if (error) return new NextResponse(null, { status: 503 });
  return NextResponse.json({ day, ids: data?.order_ids ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: NextRequest) {
  if (!checkAdminAuth(request).isAdmin) return new NextResponse(null, { status: 401 });
  const body = await request.json().catch(() => null);
  const ids = body?.ids;
  if (body?.day !== deliveryDay() || !Array.isArray(ids) || ids.length > 5000 ||
      ids.some(id => typeof id !== 'string' || !id || id.length > 100) ||
      new Set(ids).size !== ids.length) return new NextResponse(null, { status: 400 });
  const { error } = await supabaseAdmin.from('delivery_routes').upsert({
    delivery_day: body.day, order_ids: ids, updated_at: new Date().toISOString()
  });
  return new NextResponse(null, { status: error ? 503 : 204 });
}
