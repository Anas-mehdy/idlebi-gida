import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { isOfferActive } from '@/lib/offerHelpers';
import { verifyCustomerSession } from '@/lib/auth/customerSession';

const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;


export async function POST(request: NextRequest) {
  try {
    const auth = await verifyCustomerSession(request);

    if (!auth.isAllowed) {
      return NextResponse.json({ error: 'غير مصرح بإجراء الطلب' }, { status: 401 });
    }

    const { cart, customerName } = await request.json();

    if (!cart || !Array.isArray(cart) || cart.length === 0) {
      return NextResponse.json({ error: 'السلة فارغة' }, { status: 400 });
    }

    const nameToSave = customerName || auth.customerName || 'زبون معتمد';

    // 1. Get WhatsApp number from settings
    let whatsappNumber = '905000000000';
    try {
      const { data: settingData } = await supabaseAdmin
        .from('settings')
        .select('value')
        .eq('key', 'whatsapp_number')
        .single();
      if (settingData?.value) {
        whatsappNumber = settingData.value;
      }
    } catch (err) {
      console.warn('Could not fetch whatsapp number setting:', err);
    }

    // 2. Extract valid UUID product IDs from cart and bulk fetch from DB
    const validProductIds = cart
      .map((item: any) => item.id)
      .filter((id: any) => typeof id === 'string' && UUID_REGEX.test(id));

    const productMap = new Map<string, any>();
    if (validProductIds.length > 0) {
      const { data: prodList, error: prodErr } = await supabaseAdmin
        .from('products')
        .select('id,name,image_url,price,is_hidden,has_offer,offer_type,offer_title,offer_end_date,offer_max_quantity,offer_used_quantity')
        .not('is_hidden', 'is', true)
        .in('id', validProductIds);

      if (prodErr) {
        console.error('Error fetching products during checkout:', prodErr);
        throw prodErr;
      }

      if (prodList) {
        prodList.forEach((prod) => productMap.set(prod.id, prod));
      }
    }

    // 3. Process cart items and map product_id accurately
    let calculatedTotalPrice = 0;
    const itemRecords: any[] = [];

    if (cart.some(item => !productMap.has(item.id) || !Number.isSafeInteger(item.quantity) || item.quantity <= 0)
        || productMap.size !== cart.length) {
      return NextResponse.json({ error: 'راجع المنتجات والكميات في السلة' }, { status: 400 });
    }
    for (const item of cart) {
      const product = productMap.get(item.id);
      const actualProductId = product.id;
      const actualPrice = Number(product.price ?? 0);
      item.price = actualPrice;
      item.name = product.name;
      item.image_url = product.image_url;
      item.applied_offer = isOfferActive(product) ? product.offer_title : null;
      if (product.offer_type === 'stock_limited' && item.applied_offer) {
        const { error } = await supabaseAdmin.from('products')
          .update({ offer_used_quantity: (product.offer_used_quantity || 0) + item.quantity })
          .eq('id', item.id);
        if (error) throw error;
      }

      calculatedTotalPrice += actualPrice * item.quantity;

      itemRecords.push({
        product_id: actualProductId,
        quantity: item.quantity,
        price_at_purchase: actualPrice,
        product_name: item.name,
        product_image: item.image_url || null,
        applied_offer: item.applied_offer || null
      });
    }

    // 4. Save order to database
    const { data: orderData, error: orderError } = await supabaseAdmin
      .from('orders')
      .insert({
        // The authenticated sender does not decide the ledger account.
        customer_id: null,
        customer_name: nameToSave,
        total_price: calculatedTotalPrice,
        status: 'pending'
      })
      .select('id')
      .single();

    if (orderError) {
      console.error('Error creating order record:', orderError);
      throw orderError;
    }
    const orderId = orderData.id;

    // 5. Save order items with strict error handling & cleanup
    const orderItemsToInsert = itemRecords.map((item) => ({
      ...item,
      order_id: orderId
    }));

    const { error: itemsError } = await supabaseAdmin
      .from('order_items')
      .insert(orderItemsToInsert);

    if (itemsError) {
      console.error('Error inserting order_items, cleaning up orphan order:', itemsError);
      await supabaseAdmin.from('orders').delete().eq('id', orderId);
      throw itemsError;
    }

    // 6. Construct WhatsApp message
    let messageLines = ['طلب جديد: idelbi gida'];
    cart.forEach((item: any, index: number) => {
      let line = `${index + 1}. ${item.name} (x${item.quantity})`;
      if (item.applied_offer) {
        line += ` [🎁 عرض: ${item.applied_offer}]`;
      }
      messageLines.push(line);

      // Only include price per item if showPrices is true!
      if (auth.showPrices && item.price !== null && item.price !== undefined && Number(item.price) > 0) {
        messageLines.push(`${(item.price * item.quantity).toFixed(2)} TL`);
      }
    });

    messageLines.push('-----------------------');
    if (auth.showPrices) {
      messageLines.push(`الحساب: ${calculatedTotalPrice.toFixed(2)} TL`);
    } else {
      messageLines.push('ملاحظة: سيتم تأكيد الأسعار معكم عبر واتساب.');
    }
    messageLines.push(`الزبون: ${nameToSave}`);

    const encodedText = encodeURIComponent(messageLines.join('\n'));
    const whatsappUrl = `https://wa.me/${whatsappNumber}?text=${encodedText}`;

    const response = NextResponse.json({
      success: true,
      orderId,
      whatsappUrl
    });

    if (auth.rehydrateToken) {
      const DURATION_180_DAYS_SEC = 180 * 24 * 60 * 60;
      response.cookies.set('customer_device_session', auth.rehydrateToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: DURATION_180_DAYS_SEC
      });
    }

    return response;
  } catch (err: any) {
    console.error('Error in store checkout API:', err);
    return NextResponse.json({ error: 'حدث خطأ أثناء معالجة الطلب' }, { status: 500 });
  }
}

