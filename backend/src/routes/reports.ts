import { Router } from 'express';
import { z } from 'zod';
import type { AdminAuth } from '../auth';
import type { Collections } from '../db';
import type { OrderReport } from '../domain/types';
import { HttpError } from '../http';
import { t } from '../i18n';

const querySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

export function reportsRouter(db: Collections, { requireAdmin }: AdminAuth) {
  const router = Router();
  router.get('/orders', requireAdmin, async (req, res) => {
    const { from, to } = querySchema.parse(req.query);
    if (from && to && from > to) throw new HttpError(400, t('invalidDateRange'));
    const createdAt = {
      ...(from && { $gte: `${from}T00:00:00.000Z` }),
      ...(to && { $lt: new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000).toISOString() }),
    };
    const [report] = await db.orders.aggregate<OrderReport>([
      { $match: Object.keys(createdAt).length ? { createdAt } : {} },
      { $facet: {
        counts: [{ $group: {
          _id: null, orderCount: { $sum: 1 },
          cancelledCount: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
        } }],
        totals: [
          { $match: { status: { $ne: 'cancelled' } } },
          { $group: { _id: '$currency', amount: { $sum: { $toDecimal: '$total' } } } },
          { $project: { _id: 0, currency: '$_id', amount: { $toDouble: '$amount' } } },
          { $sort: { currency: 1 } },
        ],
        daily: [
          { $group: { _id: { $substrBytes: ['$createdAt', 0, 10] }, count: { $sum: 1 } } },
          { $project: { _id: 0, date: '$_id', count: 1 } },
          { $sort: { date: 1 } },
        ],
        products: [
          { $match: { status: { $ne: 'cancelled' } } },
          { $unwind: '$items' },
          { $group: { _id: { id: '$items.productId', name: '$items.productName' }, quantity: { $sum: '$items.quantity' } } },
          { $sort: { quantity: -1, '_id.id': 1, '_id.name': 1 } },
          { $limit: 20 },
          { $project: { _id: 0, productId: '$_id.id', productName: '$_id.name', quantity: 1 } },
        ],
      } },
      { $project: {
        orderCount: { $ifNull: [{ $arrayElemAt: ['$counts.orderCount', 0] }, 0] },
        cancelledCount: { $ifNull: [{ $arrayElemAt: ['$counts.cancelledCount', 0] }, 0] },
        totals: 1, daily: 1, products: 1,
      } },
    ]).toArray();
    if (!report) throw new Error('Order report aggregation returned no result');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(report);
  });
  return router;
}
