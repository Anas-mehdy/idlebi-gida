export function deliveryDay(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(date);
}

type Stop = { id: string; customer_id?: string | null; customer_name: string };
export function customerKey(order: Pick<Stop, 'customer_id'|'customer_name'>) {
  return order.customer_id ? 'id:' + order.customer_id : 'name:' + (order.customer_name?.trim() || 'زبون غير معروف');
}

export function groupStops<T extends Stop>(orders: T[]) {
  const groups = new Map<string,T[]>();
  for (const order of orders) {
    const key = customerKey(order);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(order);
  }
  return Array.from(groups.values());
}

export function sequence<T extends Stop & {status: string; created_at?: string}>(orders: T[], ids: string[]) {
  const rank = new Map(ids.map((id, i) => [String(id), i]));
  const position = (order: T) => rank.get(String(order.id)) ?? ids.length;
  const sorted = orders.filter(o => o.status === 'pending').sort((a,b) =>
    position(a) - position(b) || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  return groupStops(sorted).flat();
}

export function moveStop(ids: string[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= ids.length || to >= ids.length || from === to) return ids;
  const copy = [...ids];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}

export function routeSummary<T extends {
  routeKey: string; customerBreakdown: { customerKey?: string; customerName: string; quantity: number }[]
}>(items: T[], stops: {
  customer_id?: string | null; customer_name: string; order_items: { product_id?: string | null; product_name?: string | null; products?: {name: string} | null }[]
}[]) {
  const customers = new Map<string, number>();
  const products = new Map<string, number>();
  for (const stop of stops) {
    const name = customerKey(stop);
    if (!customers.has(name)) customers.set(name, customers.size);
    for (const item of stop.order_items) {
      const key = String(item.product_id || item.product_name || item.products?.name || 'منتج غير معروف');
      if (!products.has(key)) products.set(key, products.size);
    }
  }
  return items.map(item => ({
    ...item,
    customerBreakdown: [...item.customerBreakdown].sort((a,b) =>
      (customers.get(a.customerKey ?? 'name:' + a.customerName) ?? customers.size) - (customers.get(b.customerKey ?? 'name:' + b.customerName) ?? customers.size))
  })).sort((a,b) => (products.get(a.routeKey) ?? products.size) - (products.get(b.routeKey) ?? products.size));
}
