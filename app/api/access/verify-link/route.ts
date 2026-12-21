import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { hashToken, generateRandomToken } from '@/lib/auth/crypto';

const DURATION_180_DAYS_SEC = 180 * 24 * 60 * 60;

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);

    if (!body || !body.token || typeof body.token !== 'string') {
      return NextResponse.json(
        { success: false, error: 'رمز رابط الدخول مفقود أو غير صحيح' },
        { status: 400 }
      );
    }

    const token = body.token.trim();
    if (!token) {
      return NextResponse.json(
        { success: false, error: 'رمز رابط الدخول فارغ' },
        { status: 400 }
      );
    }

    const tokenHash = hashToken(token);
    const approvedCookie = request.cookies.get('customer_device_session')?.value;
    const backupToken = body.backupToken || request.headers.get('x-customer-device-token');
    const previous = request.cookies.get('previous_customer_session')?.value;

    const pendingCookie = request.cookies.get('customer_pending_session')?.value;
    const backupPendingToken = body.backupPendingToken || request.headers.get('x-customer-pending-token');
    const pendingToCheck = pendingCookie || backupPendingToken;

    const userAgent = request.headers.get('user-agent') || body.userAgent || '';
    const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';
    const now = new Date().toISOString();
    const fingerprint = body.fingerprint ? hashToken(body.fingerprint) : null;

    // Fetch access link record by token_hash
    const { data: linkData, error: linkError } = await supabaseAdmin
      .from('customer_access_links')
      .select('id, customer_id, status, expires_at, revoked_at, customers(id, name, status, max_devices)')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (linkError) {
      console.error('Database error in verify-link lookup:', linkError);
      return NextResponse.json(
        { success: false, error: 'حدث خطأ تقني في قاعدة البيانات أثناء البحث عن الرابط' },
        { status: 500 }
      );
    }

    // Link not found
    if (!linkData) {
      return NextResponse.json(
        { success: false, error: 'رابط الدخول الخاص غير موجود، يرجى التأكد من الرمز الصحيح.' },
        { status: 404 }
      );
    }

    const customer = linkData.customers as any;

    // Customer suspended
    if (!customer || customer.status !== 'active') {
      return NextResponse.json(
        { success: false, error: 'حساب هذا الزبون موقوف حالياً، يرجى التواصل مع الإدارة.' },
        { status: 403 }
      );
    }

    // If link is revoked or expired -> 410
    if (linkData.status !== 'active' || linkData.revoked_at ||
        (linkData.expires_at != null && !(Date.parse(linkData.expires_at) > Date.now()))) {
      return NextResponse.json(
        { success: false, error: 'رابط الدخول هذا ملغى أو منتهي الصلاحية، يرجى التواصل مع الإدارة للحصول على رابط جديد.' },
        { status: 410 }
      );
    }

    // Keep one previous login across account switches, scoped to link verification.
    // Never authorize it without a live session lookup bound to this link's owner.
    function rememberPrevious(res: NextResponse, value: string) {
      res.cookies.set('previous_customer_session', value, {
        httpOnly: true, secure: process.env.NODE_ENV === 'production',
        path: '/api/access/verify-link', sameSite: 'strict', maxAge: DURATION_180_DAYS_SEC
      });
    }

    // Check if this browser ALREADY has an active approved customer_device_session
    for (const tokenToCheck of new Set([approvedCookie, previous, backupToken])) {
      if (!tokenToCheck || typeof tokenToCheck !== 'string') continue;
      const sessionHash = hashToken(tokenToCheck);
      const { data: sessionData, error: sessionError } = await supabaseAdmin
        .from('customer_sessions')
        .select(`
          id,
          expires_at, revoked_at,
          customer_id,
          device_id,
          customer_devices!inner(id, status, customer_id),
          customers!inner(id, name, status)
        `)
        .eq('session_token_hash', sessionHash)
        .eq('customer_id', linkData.customer_id)
        .maybeSingle();

      if (sessionError) throw sessionError;
      if (sessionData && !sessionData.revoked_at) {
        const customer = sessionData.customers as any;
        const device = sessionData.customer_devices as any;
        const expiresAt = new Date(sessionData.expires_at).getTime();

        if (customer?.status !== 'active') {
          return NextResponse.json(
            { success: false, error: 'حساب هذا الزبون موقوف حالياً، يرجى التواصل مع الإدارة.' },
            { status: 403 }
          );
        }

        if (device?.customer_id === linkData.customer_id && device?.status === 'approved' && expiresAt > Date.now()) {
          
          // Update device activity
          await supabaseAdmin
            .from('customer_devices')
            .update({ last_seen_at: now, last_ip: ip })
            .eq('id', device.id);

          const res = NextResponse.json({
            success: true,
            alreadyApproved: true,
            redirectTo: '/',
            customerId: customer.id,
            customerName: customer.name,
            status: 'approved'
          }, { status: 200 });

          // Always ensure persistent cookie is freshly refreshed (180 days)
          res.cookies.set('customer_device_session', tokenToCheck, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            maxAge: DURATION_180_DAYS_SEC
          });

          if (approvedCookie && approvedCookie !== tokenToCheck) {
            rememberPrevious(res, approvedCookie);
          }
          // Clear any leftover pending cookie
          res.cookies.set('customer_pending_session', '', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            maxAge: 0
          });

          return res;
        }
      }
    }

    // Helper function to issue an approved session to the client
    const issueApprovedSession = async (deviceId: string) => {
      const newSessionToken = generateRandomToken(32);
      const newSessionHash = hashToken(newSessionToken);
      const { data: claimed, error } = await supabaseAdmin.rpc('redeem_registration', {
        p_device: deviceId, p_link: linkData.id, p_pending: hashToken(pendingToCheck),
        p_session: newSessionHash
      });
      if (error) throw error;
      if (!claimed) return NextResponse.json({ success: false }, { status: 409 });

      const res = NextResponse.json({
        success: true,
        alreadyApproved: true,
        status: 'approved',

        customerName: customer.name,
        customerId: customer.id,
        redirectTo: '/'
      }, { status: 200 });

      res.cookies.set('customer_device_session', newSessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: DURATION_180_DAYS_SEC
      });

      res.cookies.set('customer_pending_session', '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 0
      });

      return res;
    };

    // A customer switch must not cause status polling to restore the previous account.
    const pendingResponse = (payload: Record<string, unknown>) => {
      const result = NextResponse.json(payload);
      if (approvedCookie) rememberPrevious(result, approvedCookie);
      result.cookies.delete('customer_device_session');
      return result;
    };

    // 3. Check if visitor has an existing pending or previously recognized device record
    if (typeof pendingToCheck === 'string' && pendingToCheck.startsWith(linkData.id + '.')) {
      const pendingHash = hashToken(pendingToCheck);
      const { data: existingDevice, error: pendingError } = await supabaseAdmin
        .from('customer_devices')
        .select('id, status, customer_id')
        .eq('device_token_hash', pendingHash)
        .maybeSingle();

      if (pendingError) throw pendingError;
      if (existingDevice && existingDevice.customer_id === customer.id) {
        if (existingDevice.status === 'approved') {
          return await issueApprovedSession(existingDevice.id);
        } else if (existingDevice.status === 'pending') {
          return pendingResponse({
            success: true,
            status: 'pending',
            customerName: customer.name,

            alreadyApproved: false,
            redirectTo: '/access/status?reason=pending'
          });
        } else if (existingDevice.status === 'blocked' || existingDevice.status === 'rejected' || existingDevice.status === 'revoked') {
          return NextResponse.json({
            success: false,
            status: existingDevice.status,
            redirectTo: `/access/status?reason=${existingDevice.status}`
          });
        }
      }
    }

    // A preview, reload or failed cookie check must not create a device.
    const registration = request.cookies.get('registration_intent')?.value;
    if (body.requestApproval !== true) {
      const prompt = NextResponse.json({ success: true, status: 'confirmation_required' });
      if (!registration) prompt.cookies.set('registration_intent', generateRandomToken(32), {
        path: '/api/access/verify-link', maxAge: 900, httpOnly: true,
        secure: process.env.NODE_ENV === 'production', sameSite: 'strict'
      });
      return prompt;
    }
    if (!registration) {
      return NextResponse.json({ success: false, error: 'فعّل ملفات الارتباط وافتح الرابط مجدداً في متصفحك الرئيسي.' }, { status: 400 });
    }

    // Update last_used_at on the access link
    await supabaseAdmin
      .from('customer_access_links')
      .update({ last_used_at: now })
      .eq('id', linkData.id);

    // 6. Check max_devices limit
    const { count: approvedCount, error: countError } = await supabaseAdmin
      .from('customer_devices')
      .select('id', { count: 'exact', head: true })
      .eq('customer_id', customer.id)
      .eq('status', 'approved');

    if (countError) throw countError;
    const maxDevices = customer.max_devices || 2;
    const isOverLimit = (approvedCount || 0) >= maxDevices;

    // 7. Register new device in customer_devices
    // Same browser + same link + same intent uses the unique device_token_hash constraint.
    const deviceToken = linkData.id + '.' + registration;
    const deviceTokenHash = hashToken(deviceToken);

    const { data: newDeviceData, error: deviceError } = await supabaseAdmin
      .from('customer_devices')
      .insert({
        customer_id: customer.id,
        device_token_hash: deviceTokenHash,
        fingerprint_hash: fingerprint,
        status: 'pending',
        device_name: body.deviceName || 'متصفح جديد',
        browser: body.browser || 'غير معروف',
        operating_system: body.os || 'غير معروف',
        user_agent: userAgent,
        first_ip: ip,
        last_ip: ip
      })
      .select('id, status')
      .single();

    if (deviceError?.code === '23505') {
      const { data: duplicate } = await supabaseAdmin.from('customer_devices')
        .select('id').eq('customer_id', customer.id).eq('device_token_hash', deviceTokenHash)
        .eq('status', 'pending').maybeSingle();
      if (!duplicate) return NextResponse.json({ success: false, error: 'حدّث الصفحة للتحقق من حالة الطلب.' }, { status: 409 });
    } else if (deviceError) {
      console.error('Error inserting new device in verify-link:', deviceError);
      return NextResponse.json({ success: false, error: 'تعذر تسجيل الجهاز الجديد' }, { status: 500 });
    }

    const response = pendingResponse({
      success: true,
      status: 'pending',

      customerName: customer.name,
      deviceId: newDeviceData?.id,
      isOverLimit,
      approvedCount: approvedCount || 0,
      maxDevices,
      redirectTo: isOverLimit 
        ? `/access/status?reason=limit_reached&approved=${approvedCount || 0}&max=${maxDevices}`
        : '/access/status?reason=pending'
    });

    response.cookies.set('registration_intent', '', { path: '/api/access/verify-link', maxAge: 0 });
    response.cookies.set('customer_pending_session', deviceToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: DURATION_180_DAYS_SEC
    });

    return response;

  } catch (err: any) {
    console.error('Unhandled exception in verify-link API handler:', err);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ تقني غير متوقع في السيرفر' },
      { status: 500 }
    );
  }
}
