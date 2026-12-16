export function deliveryDay(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(date);
}

export function sequence<T extends { id: string; status: string }>(orders: T[], ids: string[]) {
  const rank = new Map(ids.map((id, i) => [String(id), i]));
  const position = (order: T) => rank.get(String(order.id)) ?? ids.length;
  return orders.filter(o => o.status === 'pending').sort((a,b) => position(a) - position(b));
}

export function moveStop(ids: string[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= ids.length || to >= ids.length || from === to) return ids;
  const copy = [...ids];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}

export function routeSummary<T extends {
  routeKey: string; customerBreakdown: { customerName: string; quantity: number }[]
}>(items: T[], stops: {
  customer_name: string; order_items: { product_id?: string | null; product_name?: string | null; products?: {name: string} | null }[]
}[]) {
  const customers = new Map<string, number>();
  const products = new Map<string, number>();
  for (const stop of stops) {
    const name = stop.customer_name?.trim() || 'زبون غير معروف';
    if (!customers.has(name)) customers.set(name, customers.size);
    for (const item of stop.order_items) {
      const key = String(item.product_id || item.product_name || item.products?.name || 'منتج غير معروف');
      if (!products.has(key)) products.set(key, products.size);
    }
  }
  return items.map(item => ({
    ...item,
    customerBreakdown: [...item.customerBreakdown].sort((a,b) =>
      (customers.get(a.customerName) ?? customers.size) - (customers.get(b.customerName) ?? customers.size))
  })).sort((a,b) => (products.get(a.routeKey) ?? products.size) - (products.get(b.routeKey) ?? products.size));
}
