import type { OrderReport, OrderStatus } from '../types';
import { compareCodeUnits } from './canonicalJson';

/** What the report counts of an order; `products` holds its catalog items only. */
export interface ReportedOrder {
  createdAt: string;
  status: OrderStatus;
  currency: string;
  total: number | null;
  products: { productId: string; productName: string; quantity: number }[];
}

const TOP_PRODUCTS = 20;

/**
 * Orders of every source counted per day (UTC), with their totals per currency and the most ordered
 * catalog products. Cancelled and rejected orders add no amounts or quantities; orders without a
 * price yet add no amount.
 */
export function orderReport(orders: ReportedOrder[]): OrderReport {
  const totals = new Map<string, number>();
  const daily = new Map<string, number>();
  const products = new Map<string, OrderReport['products'][number]>();
  let cancelledCount = 0;
  let unpricedCount = 0;
  for (const order of orders) {
    const date = order.createdAt.slice(0, 10);
    daily.set(date, (daily.get(date) ?? 0) + 1);
    if (order.status === 'cancelled' || order.status === 'rejected') {
      cancelledCount++;
      continue;
    }
    if (order.total === null) unpricedCount++;
    // Summed in cents, so many prices don't add up to a rounding error.
    else totals.set(order.currency, (totals.get(order.currency) ?? 0) + Math.round(order.total * 100));
    for (const { productId, productName, quantity } of order.products) {
      const key = JSON.stringify([productId, productName]);
      const counted = products.get(key);
      if (counted) counted.quantity += quantity;
      else products.set(key, { productId, productName, quantity });
    }
  }
  return {
    orderCount: orders.length,
    cancelledCount,
    unpricedCount,
    totals: [...totals].map(([currency, cents]) => ({ currency, amount: cents / 100 })).sort((a, b) => compareCodeUnits(a.currency, b.currency)),
    daily: [...daily].map(([date, count]) => ({ date, count })).sort((a, b) => compareCodeUnits(a.date, b.date)),
    products: [...products.values()].sort((a, b) =>
      b.quantity - a.quantity || compareCodeUnits(a.productId, b.productId) || compareCodeUnits(a.productName, b.productName)).slice(0, TOP_PRODUCTS),
  };
}
