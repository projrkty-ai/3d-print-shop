import { Router } from 'express';
import { z } from 'zod';
import { t } from '../i18n';
import { ORDER_STATUSES, type OrderStatus } from '../domain/types';
import type { AdminAuth } from '../auth';
import { orderSummary, withoutOrderSecrets, type Collections, type OrderDocument } from '../db';
import { HttpError, notFound } from '../http';
import { createOrder, previewOrder } from '../orders';
import { orderInput, orderListQuery } from '../schemas';
import { validTrackingToken } from '../tracking';
import { isTrackingUrl } from '../../../shared/domain/utils/trackingUrl';
import { applyGuestAction, applyWorkflowAction, guestAction, guestWorkflow, hydrateOrderWorkflow, manufacturingPackage, mutateOrder, orderPatch, patchOrder, workflowAction, workflowAssetIds, withWorkflowImage } from '../orderWorkflow';
import { withCatalogMutation } from '../catalogMutation';
import { ObjectId, type Filter } from 'mongodb';

const trackingInput = z.object({
  number: z.string().trim().min(1).max(100),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export function ordersRouter(db: Collections, { requireAdmin }: AdminAuth) {
  const router = Router();

  /** Checkout: anyone can place an order; everything else is admin-only (orders hold personal data). */
  router.post('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const input = orderInput.parse(req.body);
    if (!input.pricingDigest) {
      await previewOrder(db, input);
      throw new HttpError(409, t('priceReviewRequired'));
    }
    const order = await createOrder(db, input);
    res.status(201).location(`/api/orders/${order.id}`).json(order);
  });
  router.post('/preview', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await previewOrder(db, orderInput.parse(req.body)));
  });

  router.post('/track', async (req, res) => {
    const input = trackingInput.parse(req.body);
    const order = await db.orders.findOne({ number: input.number });
    if (!validTrackingToken(order, input.token) || !order) throw notFound('Order');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      number: order.number, status: order.status, createdAt: order.createdAt,
      total: order.total, currency: order.currency,
      ...(order.trackingUrl && isTrackingUrl(order.trackingUrl) && { trackingUrl: order.trackingUrl }),
      items: order.items.map(({ productName, quantity, lineTotal }) => ({ productName, quantity, lineTotal })),
      workflow: guestWorkflow(await hydrateOrderWorkflow(db, order, true)),
    });
  });

  router.post('/track/workflow', async (req, res) => {
    const credentials = trackingInput.parse(req.body);
    const action = guestAction.parse(req.body);
    const order = await db.orders.findOne({ number: credentials.number });
    if (!order || !validTrackingToken(order, credentials.token)) throw notFound('Order');
    const updated = await withWorkflowImage(db, action.action === 'defect' ? action.evidence : undefined, (assetId) =>
      mutateOrder(db, order.id, action.revision, (current, w) => applyGuestAction(current, w, action, assetId)));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(guestWorkflow(await hydrateOrderWorkflow(db, updated, true)));
  });

  router.post('/track/reorder', async (req, res) => {
    const input = trackingInput.parse(req.body);
    const order = await db.orders.findOne({ number: input.number });
    if (!validTrackingToken(order, input.token) || !order) throw notFound('Order');
    res.setHeader('Cache-Control', 'no-store');
    res.json(order.items.map(({ productId, customization, quantity, batchId }) => ({ productId, customization, quantity, ...(batchId && { batchId }) })));
  });

  /** Newest first. Optional `?status=paid`, `?limit=50` and `?view=summary` (without configurations). */
  router.get('/', requireAdmin, async (req, res) => {
    if (req.query.status !== undefined && !ORDER_STATUSES.includes(req.query.status as OrderStatus)) {
      throw new HttpError(400, t('unknownStatus', ORDER_STATUSES.join(', ')));
    }
    const { status, limit, search, view, cursor: cursorId } = orderListQuery.parse(req.query);
    const filter: Filter<OrderDocument> = status ? { status } : {};
    if (search?.trim()) {
      const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { number: { $regex: escaped, $options: 'i' } },
        { 'customer.name': { $regex: escaped, $options: 'i' } },
        { 'customer.email': { $regex: escaped, $options: 'i' } },
      ];
    }
    const total = await db.orders.countDocuments(filter);
    let pageFilter = filter;
    if (cursorId !== undefined) {
      const cursor = await db.orders.findOne({ $and: [filter, { id: cursorId }] }, orderSummary);
      if (!cursor) throw new HttpError(400, t('invalidOrderCursor'));
      pageFilter = { $and: [filter, { $or: [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { $gt: cursor.id } },
      ] }] };
    }
    const items = await db.orders.find(pageFilter, view === 'summary' ? orderSummary : withoutOrderSecrets).sort({ createdAt: -1, id: 1 }).limit(limit).toArray();
    res.setHeader('X-Total-Count', String(total));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(items);
  });

  router.get('/:id', requireAdmin, async (req, res) => {
    const order = await db.orders.findOne({ id: req.params.id }, withoutOrderSecrets);
    if (!order) throw notFound('Order');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await hydrateOrderWorkflow(db, order));
  });

  router.get('/:id/package', requireAdmin, async (req, res) => {
    const order = await db.orders.findOne({ id: req.params.id }, withoutOrderSecrets);
    if (!order) throw notFound('Order');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="manufacturing-${order.id}.json"`);
    res.json(await manufacturingPackage(db, order));
  });

  router.get('/:id/remakes/:remakeId/package', requireAdmin, async (req, res) => {
    const order = await db.orders.findOne({ id: req.params.id }, withoutOrderSecrets);
    if (!order) throw notFound('Order');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await manufacturingPackage(db, order, String(req.params.remakeId)));
  });

  router.post('/:id/workflow', requireAdmin, async (req, res) => {
    const input = workflowAction.parse(req.body);
    res.setHeader('Cache-Control', 'private, no-store');
    const updated = await withWorkflowImage(db, input.action === 'proof' ? input.image : undefined, (assetId) =>
      mutateOrder(db, String(req.params.id), input.revision, (order, w) => applyWorkflowAction(order, w, input, assetId)));
    res.json(await hydrateOrderWorkflow(db, updated));
  });

  /** Status and the internal note can change; items and prices are fixed once ordered. */
  router.patch('/:id', requireAdmin, async (req, res) => {
    const changes = orderPatch.parse(req.body);
    const order = await mutateOrder(db, String(req.params.id), changes.revision, (current, w) => patchOrder(current, w, changes));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await hydrateOrderWorkflow(db, order));
  });

  router.delete('/:id', requireAdmin, async (req, res) => {
    await withCatalogMutation(db, async () => {
      const order = await db.orders.findOneAndDelete({ id: req.params.id });
      if (!order) throw notFound('Order');
      // The order is already gone, so one missing file must not leave the remaining private files behind.
      for (const id of workflowAssetIds(order)) {
        await db.orderAssets.delete(new ObjectId(id)).catch((error: unknown) => {
          if (!(error instanceof Error && /not found/i.test(error.message))) throw error;
        });
      }
      res.status(204).end();
    });
  });

  return router;
}
