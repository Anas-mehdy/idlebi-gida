import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { hashToken, generateRandomToken } from '@/lib/auth/crypto';

export async function GET(request: NextRequest) {
  try {
    const cookieApproved = request.cookies.get('customer_device_session')?.value;
    const headerApproved = request.headers.get('x-customer-device-token')?.trim();
    const approvedToken = cookieApproved || headerApproved;

    const cookiePending = request.cookies.get('customer_pending_session')?.value;
    const headerPending = request.headers.get('x-customer-pending-token')?.trim();
    const pendingToken = cookiePending || headerPending;

    // 1. If already has approved device session
    if (approvedToken) {
      const sessionHash = hashToken(approvedToken);
      const { data: sessionData } = await supabaseAdmin
        .from('customer_sessions')
        .select('id, revoked_at, expires_at, customer_id, customers!inner(status), customer_devices!inner(id, status, customer_id)')
        .eq('session_token_hash', sessionHash)
        .maybeSingle();

      if (sessionData && !sessionData.revoked_at) {
        const device = sessionData.customer_devices as any;
        if (device?.status === 'approved' && device.customer_id === sessionData.customer_id &&
            (sessionData.customers as any)?.status === 'active' &&
            Date.parse(sessionData.expires_at) > Date.now()) {
          const res = NextResponse.json({
            approved: true,
            status: 'approved',

            deviceId: device.id,
            redirectTo: '/'
          });

          if (!cookieApproved && headerApproved) {
            const DURATION_180_DAYS_SEC = 180 * 24 * 60 * 60;
            res.cookies.set('customer_device_session', headerApproved, {
              httpOnly: true,
              secure: process.env.NODE_ENV === 'production',
              sameSite: 'lax',
              path: '/',
              maxAge: DURATION_180_DAYS_SEC
            });
          }

          return res;
        }
      }
    }

    // 2. If has pending device cookie/header, check DB for status upgrade
    if (pendingToken) {
      const deviceHash = hashToken(pendingToken);
      
      const { data: deviceData, error: deviceError } = await supabaseAdmin
        .from('customer_devices')
        .select('id, customer_id, status, customers(status)')
        .eq('device_token_hash', deviceHash)
        .maybeSingle();

      if (deviceError) {
        console.error('[DeviceStatus] Database lookup error:', deviceError);
        return NextResponse.json({ approved: false, status: 'error', error: 'Database lookup error' }, { status: 500 });
      }

      if (!deviceData) {
        return NextResponse.json({ approved: false, status: 'unauthorized', redirectUrl: '/access/status?reason=unauthorized' });
      }

      const customer = deviceData.customers as any;
      if (customer?.status !== 'active') {
        return NextResponse.json({ approved: false, status: 'suspended', redirectUrl: '/access/status?reason=suspended' });
      }

      const currentStatus = deviceData.status;

      if (currentStatus === 'pending') {
        return NextResponse.json({
          approved: false,
          status: 'pending', requestCode: deviceData.id.slice(0,8).toUpperCase()
        });
      }

      if (currentStatus === 'rejected' || currentStatus === 'blocked' || currentStatus === 'revoked') {
        return NextResponse.json({
          approved: false,
          status: currentStatus,
          redirectUrl: `/access/status?reason=${currentStatus}`
        });
      }

      // 3. Status is APPROVED! Upgrade session from pending to full customer_device_session
      if (currentStatus === 'approved') {
        const sessionToken = generateRandomToken(32);
        const sessionTokenHash = hashToken(sessionToken);
        const DURATION_180_DAYS_SEC = 180 * 24 * 60 * 60;
        const [linkId, nonce] = pendingToken.split('.');
        if (!nonce) return NextResponse.json({ approved: false, status: 'unauthorized', redirectUrl: '/access/status?reason=unauthorized' });
        const { data: claimed, error: sessionInsertErr } = await supabaseAdmin.rpc('redeem_registration', {
          p_device: deviceData.id, p_link: linkId, p_pending: deviceHash, p_session: sessionTokenHash
        });
        if (!claimed && !sessionInsertErr) return NextResponse.json({ approved: false, status: 'revoked', redirectUrl: '/access/status?reason=revoked' });

        if (sessionInsertErr) {
          console.error('[DeviceStatus] Failed to insert customer session:', sessionInsertErr);
          return NextResponse.json({ approved: false, status: 'error', error: 'Failed to create session' }, { status: 500 });
        }

        const response = NextResponse.json({
          approved: true,
          status: 'approved',

          deviceId: deviceData.id,
          redirectTo: '/'
        });

        // Set persistent approved customer_device_session cookie (180 days)
        response.cookies.set('customer_device_session', sessionToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          maxAge: DURATION_180_DAYS_SEC
        });

        // Clear pending cookie
        response.cookies.set('customer_pending_session', '', {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          maxAge: 0
        });

        return response;
      }
    }

    return NextResponse.json({
      approved: false,
      status: 'unauthorized',
      redirectUrl: '/access/status?reason=unauthorized'
    });
  } catch (err: any) {
    console.error('[DeviceStatus] Exception in GET /api/access/status:', err);
    return NextResponse.json({ approved: false, status: 'error', error: 'Internal server error' }, { status: 500 });
  }
}
