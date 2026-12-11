import { Router } from 'express';
import { z } from 'zod';
import type { AdminAuth } from '../auth';
import { orderReport } from '../../../shared/domain/utils/orderReport';
import type { Storage } from '../storage';
import { HttpError } from '../http';
import { t } from '../i18n';

const querySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

export function reportsRouter(db: Storage, { requireAdmin }: AdminAuth) {
  const router = Router();
  router.get('/orders', requireAdmin, async (req, res) => {
    const { from, to } = querySchema.parse(req.query);
    if (from && to && from > to) throw new HttpError(400, t('invalidDateRange'));
    const orders = await db.orders.report({
      ...(from && { from: `${from}T00:00:00.000Z` }),
      ...(to && { before: new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000).toISOString() }),
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(orderReport(orders));
  });
  return router;
}
