import { customerLink } from '@/lib/customerLinks';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { checkAdminAuth } from '@/lib/auth/adminAuth';
import { hashToken, hashPin, generateCustomerPermanentToken } from '@/lib/auth/crypto';

export async function GET(request: NextRequest) {
  const auth = await checkAdminAuth(request);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const customerId = searchParams.get('customerId');

  if (!customerId) {
    return NextResponse.json({ error: 'customerId is required' }, { status: 400 });
  }

  try {
    const { data: latest, error: lookupError } = await supabaseAdmin
      .from('customer_access_links')
      .select('id, token_hash, status, revoked_at, expires_at, last_used_at')
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (lookupError) throw lookupError;

    const { data: customerData } = await supabaseAdmin
      .from('customers')
      .select('pin_hash, max_devices, show_prices, status')
      .eq('id', customerId)
      .single();

    // Never reactivate a revoked token. Preserve deterministic legacy links.
    const active = latest && latest.status === 'active' && !latest.revoked_at &&
      (!latest.expires_at || Date.parse(latest.expires_at) > Date.now());
    const token = active ? [generateCustomerPermanentToken(customerId),
      generateCustomerPermanentToken(customerId + ':' + latest.id)]
      .find(value => hashToken(value) === latest.token_hash) : null;
    return NextResponse.json({
      hasLink: !!active,
      linkState: active ? (token ? 'active' : 'legacy') : (latest ? 'inactive' : 'new'),
      accessUrl: token ? customerLink('access', token) : null,
      lastUsedAt: latest?.last_used_at ?? null,
      hasPin: Boolean(customerData?.pin_hash),
      maxDevices: customerData?.max_devices ?? 2,
      showPrices: customerData?.show_prices ?? true,
      customerStatus: customerData?.status || 'active'
    });
  } catch (err: any) {
    console.error('Error fetching access link info:', err);
    return NextResponse.json({ error: 'حدث خطأ في قراءة بيانات رابط الدخول' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await checkAdminAuth(request);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const { customerId, action, pin, maxDevices } = await request.json();

    if (!customerId) {
      return NextResponse.json({ error: 'customerId is required' }, { status: 400 });
    }

    if (action === 'set_pin' && pin) {
      const pinHash = hashPin(pin);
      const { error: pinError } = await supabaseAdmin
        .from('customers')
        .update({ pin_hash: pinHash })
        .eq('id', customerId);

      if (pinError) throw pinError;
      return NextResponse.json({ success: true, message: 'تم تحديث رمز PIN للزبون بنجاح' });
    }

    if (action === 'update_max_devices' && typeof maxDevices === 'number') {
      const { error: devError } = await supabaseAdmin
        .from('customers')
        .update({ max_devices: Math.max(1, maxDevices) })
        .eq('id', customerId);

      if (devError) throw devError;
      return NextResponse.json({ success: true, message: 'تم تحديث الحد الأقصى للأجهزة' });
    }

    if (action !== 'create' && action !== 'rotate') {
      return NextResponse.json({ error: 'حدّث الصفحة وحدّد إجراء الرابط' }, { status: 400 });
    }
    if (action === 'create') {
      const { data, error } = await supabaseAdmin.from('customer_access_links')
        .select('expires_at').eq('customer_id',customerId).eq('status','active').is('revoked_at', null);
      if (error) throw error;
      if (data?.some(link => !link.expires_at || Date.parse(link.expires_at) > Date.now())) {
        return NextResponse.json({ error: 'يوجد رابط نشط. أعد فتح نافذة الرابط لنسخه.' }, { status: 409 });
      }
    }
    const linkId = crypto.randomUUID();
    const rawToken = generateCustomerPermanentToken(customerId + ':' + linkId);
    const { error: insertError } = await supabaseAdmin.rpc('rotate_customer_link', {
      p_customer: customerId, p_link: linkId, p_hash: hashToken(rawToken)
    });
    if (insertError) throw insertError;

    // Optional: if PIN provided during link creation, set it as well
    if (pin) {
      const pinHash = hashPin(pin);
      await supabaseAdmin
        .from('customers')
        .update({ pin_hash: pinHash })
        .eq('id', customerId);
    }

    // Construct full shareable URL using the customer-facing custom domain
    const accessUrl = customerLink('access', rawToken);

    return NextResponse.json({
      success: true,
      accessUrl,
      message: 'تم إنشاء رابط الدخول الخاص بنجاح'
    });
  } catch (err: any) {
    console.error('Error generating access link:', err);
    return NextResponse.json({ error: 'حدث خطأ أثناء إنشاء رابط الدخول' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await checkAdminAuth(request);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const customerId = searchParams.get('customerId');

    if (!customerId) {
      return NextResponse.json({ error: 'customerId is required' }, { status: 400 });
    }

    const { error: revokeError } = await supabaseAdmin
      .from('customer_access_links')
      .update({ status: 'revoked', revoked_at: new Date().toISOString() })
      .eq('customer_id', customerId)
      .eq('status', 'active');

    if (revokeError) throw revokeError;
    return NextResponse.json({ success: true, message: 'تم إبطال رابط الدخول الخاص للزبون' });
  } catch (err: any) {
    console.error('Error revoking access link:', err);
    return NextResponse.json({ error: 'حدث خطأ أثناء إبطال رابط الدخول' }, { status: 500 });
  }
}
