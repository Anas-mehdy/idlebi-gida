import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { checkAdminAuth } from '@/lib/auth/adminAuth';

export async function GET(request: NextRequest) {
  const auth = await checkAdminAuth(request);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const customerId = searchParams.get('customerId');
  const statusFilter = searchParams.get('status');

  try {
    let query = supabaseAdmin
      .from('customer_devices')
      .select(`
        id, customer_id, status, device_name, browser, operating_system, first_ip, first_seen_at, last_seen_at, approved_at,
        customers!inner (
          id,
          name,
          max_devices,
          status,
          show_prices
        )
      `)
      .order('first_seen_at', { ascending: false });

    if (customerId) {
      query = query.eq('customer_id', customerId);
    }
    if (statusFilter) {
      query = query.eq('status', statusFilter);
    }

    const { data: devices, error } = await query;
    if (error) throw error;

    // Calculate approved counts per customer
    const customerIds = Array.from(new Set((devices || []).map((d: any) => d.customer_id)));
    const approvedCountsMap: Record<string, number> = {};

    if (customerIds.length > 0) {
      const { data: approvedDevices } = await supabaseAdmin
        .from('customer_devices')
        .select('customer_id')
        .in('customer_id', customerIds)
        .eq('status', 'approved');

      (approvedDevices || []).forEach((d: any) => {
        approvedCountsMap[d.customer_id] = (approvedCountsMap[d.customer_id] || 0) + 1;
      });
    }

    const enrichedDevices = (devices || []).map((d: any) => ({
      ...d,
      customer_approved_count: approvedCountsMap[d.customer_id] || 0
    }));

    return NextResponse.json({ devices: enrichedDevices });
  } catch (err: any) {
    console.error('Error fetching admin devices:', err);
    return NextResponse.json({ error: 'حدث خطأ في قراءة قائمة الأجهزة' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await checkAdminAuth(request);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { deviceId, customerId, action, status } = body;

    if (!action) {
      return NextResponse.json({ error: 'Action is required' }, { status: 400 });
    }

    const now = new Date().toISOString();

    if (action === 'approve' && deviceId) {
      // 1. Fetch device & customer info
      const { data: device } = await supabaseAdmin
        .from('customer_devices')
        .select('id, customer_id, status, device_token_hash, customers!inner(max_devices)')
        .eq('id', deviceId)
        .single();

      if (!device) {
        return NextResponse.json({ error: 'الجهاز غير موجود' }, { status: 404 });
      }

      // 2. Check approved devices count vs max_devices limit
      if (device.status !== 'approved') {
        const { count: approvedCount, error: countError } = await supabaseAdmin
          .from('customer_devices')
          .select('id', { count: 'exact', head: true })
          .eq('customer_id', device.customer_id)
          .eq('status', 'approved');

        if (countError || approvedCount == null) throw new Error("Could not verify device limit");
        const maxDevices = (device.customers as any)?.max_devices || 2;
        if ((approvedCount || 0) >= maxDevices) {
          return NextResponse.json({
            error: `تعذر اعتماد الجهاز: وصل الزبون للحد الأقصى للأجهزة المعتمدة (${approvedCount || 0} من ${maxDevices}). يرجى إلغاء اعتماد جهاز سابق أو زيادة الحد الأقصى أولاً.`
          }, { status: 409 });
        }
      }

      // The waiting browser alone receives a session upon redemption.
      const { error: approvalError } = await supabaseAdmin.from('customer_devices')
        .update({ status: 'approved', approved_at: now, revoked_at: null, blocked_at: null, rejected_at: null })
        .eq('id', deviceId).select('id').single();
      if (approvalError) throw approvalError;

      // Log security event
      await supabaseAdmin.from('security_events').insert({
        customer_id: device.customer_id,
        device_id: deviceId,
        event_type: 'device_approved'
      });

      return NextResponse.json({
        success: true,
        message: 'تم اعتماد الجهاز بنجاح'
      });
    }

    if (action === 'reject' && deviceId) {
      await supabaseAdmin
        .from('customer_devices')
        .update({ status: 'rejected', rejected_at: now })
        .eq('id', deviceId);

      return NextResponse.json({ success: true, message: 'تم رفض الجهاز' });
    }

    if (action === 'block' && deviceId) {
      await supabaseAdmin
        .from('customer_devices')
        .update({ status: 'blocked', blocked_at: now })
        .eq('id', deviceId);

      // Revoke any active sessions for this device
      await supabaseAdmin
        .from('customer_sessions')
        .update({ revoked_at: now })
        .eq('device_id', deviceId);

      return NextResponse.json({ success: true, message: 'تم حظر الجهاز بنجاح' });
    }

    if (action === 'revoke' && deviceId) {
      await supabaseAdmin
        .from('customer_devices')
        .update({ status: 'revoked', revoked_at: now })
        .eq('id', deviceId);

      await supabaseAdmin
        .from('customer_sessions')
        .update({ revoked_at: now })
        .eq('device_id', deviceId);

      return NextResponse.json({ success: true, message: 'تم إلغاء اعتماد الجهاز' });
    }

    if (action === 'delete' && deviceId) {
      await supabaseAdmin.from('customer_devices').delete().eq('id', deviceId);
      return NextResponse.json({ success: true, message: 'تم حذف الجهاز بنجاح' });
    }

    if (action === 'logout_all' && customerId) {
      // Revoke all sessions for this customer
      await supabaseAdmin
        .from('customer_sessions')
        .update({ revoked_at: now })
        .eq('customer_id', customerId);

      return NextResponse.json({ success: true, message: 'تم تسجيل خروج جميع أجهزة الزبون' });
    }

    if (action === 'update_customer_status' && customerId) {
      const newStatus = status === 'suspended' ? 'suspended' : 'active';
      await supabaseAdmin
        .from('customers')
        .update({ status: newStatus })
        .eq('id', customerId);

      return NextResponse.json({
        success: true,
        message: `تم ${newStatus === 'suspended' ? 'إيقاف' : 'تفعيل'} حساب الزبون بنجاح`
      });
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 });
  } catch (err: any) {
    console.error('Error in admin devices API:', err);
    return NextResponse.json({ error: 'حدث خطأ في تنفيذ إجراء الجهاز' }, { status: 500 });
  }
}
