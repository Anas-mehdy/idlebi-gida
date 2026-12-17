import { NextRequest, NextResponse } from 'next/server';
import { checkAdminAuth } from '@/lib/auth/adminAuth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { deliveryDay } from '@/lib/deliveryRoute';

export async function GET(request: NextRequest) {
  if (!(await checkAdminAuth(request)).isAdmin) return new NextResponse(null, { status: 401 });
  const day = deliveryDay();
  const { data, error } = await supabaseAdmin.from('delivery_routes')
    .select('order_ids,updated_at').eq('delivery_day', day).maybeSingle();
  if (error) return new NextResponse(null, { status: 503 });
  return NextResponse.json({ day, version: data?.updated_at ?? null, ids: data?.order_ids ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: NextRequest) {
  if (!(await checkAdminAuth(request)).isAdmin) return new NextResponse(null, { status: 401 });
  const body = await request.json().catch(() => null);
  const ids = body?.ids;
  if (body?.day !== deliveryDay() || !Array.isArray(ids) || ids.length > 5000 ||
      ids.some(id => typeof id !== 'string' || !id || id.length > 100) ||
      new Set(ids).size !== ids.length) return new NextResponse(null, { status: 400 });
  if (body.version !== null && (typeof body.version !== 'string' || !Number.isFinite(Date.parse(body.version)))) {
    return new NextResponse(null, { status: 400 });
  }
  const table = supabaseAdmin.from('delivery_routes');
  const values = { order_ids: ids, updated_at: new Date().toISOString() };
  const mutation = body.version === null
    ? table.insert({ delivery_day: body.day, ...values })
    : table.update(values).eq('delivery_day', body.day).eq('updated_at', body.version);
  const { data, error } = await mutation.select('updated_at').maybeSingle();
  if (error && error.code !== '23505') return new NextResponse(null, { status: 503 });
  if (!data) return new NextResponse(null, { status: 409 });
  return NextResponse.json({ version: data.updated_at });
}
