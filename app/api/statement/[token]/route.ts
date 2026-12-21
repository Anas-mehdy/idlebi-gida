import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { checkAdminAuth } from '@/lib/auth/adminAuth';
import { verifyCustomerSession } from '@/lib/auth/customerSession';


export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;

    if (!token) {
      return NextResponse.json({ error: 'الرابط غير صالح' }, { status: 400 });
    }

    const admin = (await checkAdminAuth(request)).isAdmin;
    const auth = admin ? null : await verifyCustomerSession(request);
    if (!admin && (!auth?.isAllowed || !auth.customerId)) {
      const error = auth?.status === 'pending' ? 'جهازك بانتظار الموافقة. أكمل الاعتماد ثم أعد المحاولة.'
        : auth?.status === 'blocked' || auth?.status === 'suspended' ? 'الوصول موقوف. تواصل مع الإدارة.'
        : 'افتح رابط دخول المتجر الخاص بك في هذا المتصفح أولاً، ثم ارجع إلى الكشف. إذا كنت داخل واتساب، افتح الرابط في متصفحك المعتمد.';
      return NextResponse.json({ error, pending: auth?.status === 'pending' }, { status: 403 });
    }
    const { data: customer, error } = await supabaseAdmin.from('customers')
      .select('id, name, statement_token').eq('statement_token', token).maybeSingle();
    if (error) throw error;
    if (!customer || (!admin && customer.id !== auth?.customerId)) {
      return NextResponse.json({ error: 'كشف الحساب غير متاح' }, { status: 404 });
    }

    // 2. Fetch all orders for this customer
    // Never expose automatically quoted prices through a newly placed order.
    const settledOnly = !admin && !auth?.showPrices;
    let ordersQuery = supabaseAdmin
      .from('orders')
      .select(`
        id,
        customer_id,
        customer_name,
        total_price,
        status,
        created_at,
        order_items (
          id,
          order_id,
          product_id,
          quantity,
          price_at_purchase,
          product_name,
          product_image,
          applied_offer,
          products (name, image_url)
        )
      `)
      .eq('customer_id', customer.id);
    if (settledOnly) ordersQuery = ordersQuery.eq('status', 'delivered');
    const { data: ordersData, error: ordersError } = await ordersQuery
      .order('created_at', { ascending: false });

    if (ordersError) throw ordersError;

    const ordersList = ordersData || [];
    const orderIds = ordersList.map((o: any) => o.id);

    // 3. Fetch all payments for this customer (by customer_id or linked order_ids)
    let paymentsList: any[] = [];
    let paymentsQuery = supabaseAdmin
      .from('order_payments')
      .select('*')
      .order('created_at', { ascending: false });

    if (orderIds.length > 0) {
      paymentsQuery = paymentsQuery.or(`customer_id.eq.${customer.id},and(customer_id.is.null,order_id.in.(${orderIds.join(',')}))`);
    } else {
      paymentsQuery = paymentsQuery.eq('customer_id', customer.id);
    }

    const { data: payData, error: payError } = await paymentsQuery;
    if (payError) throw payError;
    if (payData) {
      paymentsList = payData;
    }

    // 4. Calculate grand total invoices and grand total payments
    let totalInvoicesAmount = 0;
    const processedOrders: any[] = [];

    ordersList.forEach((order: any) => {
      const rawOrderTotal = (order.order_items || []).reduce(
        (sum: number, item: any) => sum + (Number(item.quantity) * Number(item.price_at_purchase || 0)),
        0
      );
      const effectiveOrderTotal = order.total_price !== undefined && order.total_price !== null 
        ? Number(order.total_price) 
        : rawOrderTotal;

      // Exclude old unpriced test orders (total 0) from statement view
      if (effectiveOrderTotal <= 0) {
        return;
      }

      totalInvoicesAmount += effectiveOrderTotal;

      processedOrders.push({
        id: order.id,
        created_at: order.created_at,
        status: order.status,
        total_price: effectiveOrderTotal,
        order_items: (order.order_items || []).map((item: any) => {
          const effectiveOffer = item.applied_offer || null;
          return {
            id: item.id,
            product_name: item.product_name || item.products?.name || 'منتج',
            product_image: item.product_image || item.products?.image_url || null,
            quantity: item.quantity,
            price_at_purchase: Number(item.price_at_purchase || 0),
            applied_offer: effectiveOffer
          };
        })
      });
    });

    const totalPaidAmount = paymentsList.reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    // Positive = customer owes us, zero = settled, negative = credit balance owed to customer.
    const totalRemainingDebt = totalInvoicesAmount - totalPaidAmount;

    return NextResponse.json({
      success: true,
      customer: {
        id: customer.id,
        name: customer.name,
        show_prices: !settledOnly
      },
      deliveredOnly: settledOnly,
      summary: {
        total_invoices_amount: totalInvoicesAmount,
        total_paid_amount: totalPaidAmount,
        total_remaining_debt: totalRemainingDebt,
        total_invoices_count: processedOrders.length,
        total_payments_count: paymentsList.length
      },
      orders: processedOrders,
      payments: paymentsList.map((p: any) => ({
        id: p.id,
        amount: Number(p.amount || 0),
        note: p.note || null,
        created_at: p.created_at
      }))
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: any) {
    console.error('Error loading customer statement API:', err);
    return NextResponse.json({ error: 'حدث خطأ أثناء جلب كشف الحساب' }, { status: 500 });
  }
}
