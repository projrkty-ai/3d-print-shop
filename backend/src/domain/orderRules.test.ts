import { describe, expect, it } from 'vitest';
import { needsCorrection, ORDER_TRANSITIONS } from '../../../shared/domain/orderWorkflow';
import { orderReport, type ReportedOrder } from '../../../shared/domain/utils/orderReport';
import { ORDER_STATUSES, type Order, type OrderStatus } from './types';

describe('order status rules', () => {
  const order = (status: OrderStatus, previousStatus?: OrderStatus): Pick<Order, 'status' | 'printJob'> =>
    ({ status, ...(previousStatus && { printJob: { previousStatus } as Order['printJob'] }) });

  it('lets orders go ahead, skipping only the quote, acceptance, queue and finished print', () => {
    expect(ORDER_TRANSITIONS).toEqual({
      received: ['quoted', 'accepted', 'paid', 'rejected', 'cancelled'],
      quoted: ['accepted', 'paid', 'rejected', 'cancelled'],
      accepted: ['paid', 'rejected', 'cancelled'],
      paid: ['queued', 'printing', 'rejected', 'cancelled'],
      queued: ['printing', 'rejected', 'cancelled'],
      printing: ['done', 'shipped', 'rejected', 'cancelled'],
      done: ['shipped', 'rejected', 'cancelled'],
      shipped: ['delivered'],
      delivered: [],
      rejected: [],
      cancelled: [],
    });
  });

  it('asks for a correction for every other move, except out of a printer\'s queue', () => {
    for (const from of ORDER_STATUSES) for (const to of ORDER_STATUSES) {
      expect(needsCorrection(order(from), to), `${from} to ${to}`).toBe(from !== to && !ORDER_TRANSITIONS[from].includes(to));
    }
    expect(needsCorrection(order('queued', 'paid'), 'paid')).toBe(false);
    expect(needsCorrection(order('printing', 'received'), 'received')).toBe(false);
    expect(needsCorrection(order('printing', 'paid'), 'queued')).toBe(false);
    expect(needsCorrection(order('queued', 'paid'), 'received')).toBe(true);
  });
});

describe('order report', () => {
  const entry = (patch: Partial<ReportedOrder>): ReportedOrder => ({ createdAt: '2026-01-01T10:00:00.000Z', status: 'received', currency: 'USD', total: 0.1, products: [], ...patch });
  const vase = { productId: 'vase', productName: 'Vase', quantity: 1 };

  it('counts orders of every source, sums prices exactly and leaves out refused orders', () => {
    expect(orderReport([
      entry({ products: [vase] }), entry({ total: 0.2, products: [{ ...vase, quantity: 3 }] }),
      entry({ total: null, createdAt: '2026-01-02T00:00:00.000Z' }), entry({ total: null, status: 'rejected' }),
      entry({ status: 'cancelled', products: [vase] }), entry({ currency: 'EUR', total: 7, products: [{ productId: 'box', productName: 'Box', quantity: 1 }] }),
    ])).toEqual({
      orderCount: 6, cancelledCount: 2, unpricedCount: 1,
      totals: [{ currency: 'EUR', amount: 7 }, { currency: 'USD', amount: 0.3 }],
      daily: [{ date: '2026-01-01', count: 5 }, { date: '2026-01-02', count: 1 }],
      products: [{ ...vase, quantity: 4 }, { productId: 'box', productName: 'Box', quantity: 1 }],
    });
  });

  it('lists the twenty most ordered products', () => {
    const products = Array.from({ length: 25 }, (_, index) => ({ productId: `p${index}`, productName: 'P', quantity: index + 1 }));
    expect(orderReport([entry({ products })]).products.map(({ quantity }) => quantity)).toEqual(Array.from({ length: 20 }, (_, index) => 25 - index));
  });
});
