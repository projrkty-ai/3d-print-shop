import { Router, type Response } from 'express';
import { z } from 'zod';
import { ORDER_SOURCES, ORDER_STATUSES, type Order, type OrderSource, type OrderStatus, type TrackedOrder } from '../domain/types';
import { sendDownload } from '../download';
import type { AdminAuth } from '../auth';
import { HttpError, notFound } from '../http';
import { t } from '../i18n';
import type { Mailer } from '../mail/mailer';
import type { ModelSearch } from '../modelSearch';
import { createOrder, deleteOrder, leaveQueue, previewOrder, reviewItem, updateOrder } from '../orders';
import { downloadProjectFile } from '../orders/projectFiles';
import {
  applyGuestAction, applyWorkflowAction, guestAction, guestWorkflow, hydrateOrderWorkflow, manufacturingPackage, mutateOrder, withWorkflowImage, workflowAction,
} from '../orderWorkflow';
import { catalogOrderInput, itemReviewInput, orderInput, orderListQuery, orderUpdate, printJobQuery } from '../schemas';
import type { Storage } from '../storage';
import { trackedOrder } from '../tracking';
import { itemName } from '../../../shared/domain/utils/orderItems';
import { isTrackingUrl } from '../../../shared/domain/utils/trackingUrl';
import { logBookRouter } from './logBook';

const trackingInput = z.object({
  number: z.string().trim().min(1).max(100),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

/** What a guest with the tracking code sees; a quote only once the shop has sent it. */
async function trackingResponse(db: Storage, order: Order): Promise<TrackedOrder> {
  const { price } = order;
  return {
    number: order.number, source: order.source, status: order.status, createdAt: order.createdAt,
    priceMode: price.mode, handlingFee: price.handlingFee,
    total: price.mode === 'quote' && order.status === 'received' ? null : price.total, currency: order.currency,
    ...(order.trackingUrl && isTrackingUrl(order.trackingUrl) && { trackingUrl: order.trackingUrl }),
    items: order.items.map(({ model, quantity, lineTotal }) => ({ productName: itemName(model, order.project), quantity, lineTotal })),
    workflow: guestWorkflow(await hydrateOrderWorkflow(db, order, true)),
  };
}

/** RFC 6266 attachment header that keeps non-ASCII names (e.g. "wazon-ł.stl") intact. */
export function attachment(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Every order, whatever its models' source. Customers place orders; everything else — the list,
 * details, processing, measurements, files and log book — is admin-only and works alike for all.
 */
export function ordersRouter(db: Storage, mailer: Mailer, modelSearch: ModelSearch, auth: AdminAuth) {
  const { requireAdmin } = auth;
  const router = Router();

  const find = async (id: unknown): Promise<Order> => {
    const order = await db.orders.get(String(id));
    if (!order) throw notFound('Order');
    return order;
  };
  /** Orders hold personal data and private images: never cached. */
  const respond = async (res: Response, order: Order) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await hydrateOrderWorkflow(db, order));
  };

  /** Anyone can place an order; prices are always computed here. The response alone carries the guest's tracking code. */
  router.post('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const order = await createOrder(db, modelSearch, orderInput.parse(req.body));
    res.status(201).location(`/api/orders/${order.id}`).json(order);
  });

  /** What a catalog order would cost now, with the digest that places it only at that price. */
  router.post('/preview', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await previewOrder(db, catalogOrderInput.parse(req.body)));
  });

  /** The order's public status for a guest with its number and tracking code. */
  router.post('/track', async (req, res) => {
    const { number, token } = trackingInput.parse(req.body);
    const order = await trackedOrder(db, number, token);
    if (!order) throw notFound('Order');
    res.setHeader('Cache-Control', 'no-store');
    res.json(await trackingResponse(db, order));
  });

  /** A guest's decision on a proof, or a report of a defective unit. */
  router.post('/track/workflow', async (req, res) => {
    const { number, token } = trackingInput.parse(req.body);
    const action = guestAction.parse(req.body);
    const order = await trackedOrder(db, number, token);
    if (!order) throw notFound('Order');
    const updated = await withWorkflowImage(db, action.action === 'defect' ? action.evidence : undefined, (assetId) =>
      mutateOrder(db, order.id, action.revision, (current, w) => applyGuestAction(current, w, action, assetId)));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(guestWorkflow(await hydrateOrderWorkflow(db, updated, true)));
  });

  /** The order's catalog products as configured, to order them again; other models are ordered anew from their source. */
  router.post('/track/reorder', async (req, res) => {
    const { number, token } = trackingInput.parse(req.body);
    const order = await trackedOrder(db, number, token);
    if (!order) throw notFound('Order');
    res.setHeader('Cache-Control', 'no-store');
    res.json(order.items.flatMap(({ model, quantity }) => model.source === 'catalog'
      ? [{ productId: model.productId, customization: model.customization, quantity, ...(model.batchId && { batchId: model.batchId }) }] : []));
  });

  router.use('/:id', logBookRouter(db, mailer, auth));

  /**
   * Newest first. Optional `?status=received`, `?source=upload`, `?search=` (number, name, email),
   * `?limit=50`, `?cursor=` (the last order of the previous page) and `?view=summary` (without
   * configurations). `X-Total-Count` counts all matching orders.
   */
  router.get('/', requireAdmin, async (req, res) => {
    if (req.query.status !== undefined && !ORDER_STATUSES.includes(req.query.status as OrderStatus)) {
      throw new HttpError(400, t('unknownStatus', ORDER_STATUSES.join(', ')));
    }
    if (req.query.source !== undefined && !ORDER_SOURCES.includes(req.query.source as OrderSource)) {
      throw new HttpError(400, t('invalidRequest'), [`source: ${ORDER_SOURCES.join(', ')}`]);
    }
    const { status, source, limit, search, view, cursor } = orderListQuery.parse(req.query);
    const filter = { status, source, search: search?.trim() || undefined };
    const page = await (view === 'summary' ? db.orders.summaries(filter, { after: cursor, limit }) : db.orders.page(filter, { after: cursor, limit }));
    if (!page) throw new HttpError(400, t('invalidOrderCursor'));
    res.setHeader('X-Total-Count', String(page.total));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(page.items);
  });

  router.get('/:id', requireAdmin, async (req, res) => {
    await respond(res, await find(req.params.id));
  });

  /** Everything needed to make the ordered catalog products again: pinned files, configuration and the approved proof. */
  router.get('/:id/package', requireAdmin, async (req, res) => {
    const order = await find(req.params.id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="manufacturing-${order.id}.json"`);
    res.json(await manufacturingPackage(db, order));
  });

  router.get('/:id/remakes/:remakeId/package', requireAdmin, async (req, res) => {
    const order = await find(req.params.id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await manufacturingPackage(db, order, String(req.params.remakeId)));
  });

  /** Proofs, inspections and remakes; the action names the revision it was based on. */
  router.post('/:id/workflow', requireAdmin, async (req, res) => {
    const input = workflowAction.parse(req.body);
    await respond(res, await withWorkflowImage(db, input.action === 'proof' ? input.image : undefined, (assetId) =>
      mutateOrder(db, String(req.params.id), input.revision, (order, w) => applyWorkflowAction(order, w, input, assetId))));
  });

  /**
   * Status, internal note and — for orders that need a quote — the price. The items are fixed once
   * ordered. A status change is logged, and with `notify` the status email (with the optional
   * `note`) is sent; its required values are checked before anything is saved. Moves outside the
   * usual way need `correction: true` with a reason; a stale `revision` is refused.
   */
  router.patch('/:id', requireAdmin, async (req, res) => {
    await respond(res, await updateOrder(db, mailer, String(req.params.id), orderUpdate.parse(req.body)));
  });

  router.delete('/:id', requireAdmin, async (req, res) => {
    if (!(await deleteOrder(db, String(req.params.id)))) throw notFound('Order');
    res.status(204).end();
  });

  /**
   * Takes the order out of its printer's queue: it gets back the status it had before queueing
   * (logged like any status change; with `?notify=true` the customer gets that status's email).
   */
  router.delete('/:id/print-job', requireAdmin, async (req, res) => {
    await respond(res, await leaveQueue(db, mailer, String(req.params.id), printJobQuery.parse(req.query)));
  });

  /** The shop's measurements of one copy of an item (the index in `items`), priced with the current rates. */
  router.put('/:id/items/:index/review', requireAdmin, async (req, res) => {
    const input = itemReviewInput.parse(req.body);
    await respond(res, await reviewItem(db, String(req.params.id), Number(req.params.index), input));
  });

  /**
   * One of the order's external project files (`sourceFileId`: its id on the project's site),
   * downloaded from the site now and passed on, for the admin to slice or save. The shop keeps no
   * copy. `X-Model-Format` says whether it is an STL or 3MF (`other`: can't be sliced in the browser).
   */
  router.get('/:id/project-files/:sourceFileId', requireAdmin, async (req, res) => {
    const order = await find(req.params.id);
    const file = await downloadProjectFile(modelSearch, order, String(req.params.sourceFileId));
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(file.data.length),
      'Content-Disposition': attachment(file.fileName),
      'X-Model-Format': file.format ?? 'other',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.end(file.data);
  });

  /** Downloads a file the customer uploaded for the order; only the order's own files are served. */
  router.get('/:id/files/:fileId', requireAdmin, async (req, res) => {
    const order = await find(req.params.id);
    const model = order.items.map((item) => item.model).find((candidate) => candidate.source === 'upload' && candidate.fileId === req.params.fileId);
    const file = model?.source === 'upload' ? await db.customerFiles.find(model.fileId) : null;
    if (!model || model.source !== 'upload' || !file) throw notFound('Model file');
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(file.length),
      'Content-Disposition': attachment(model.fileName),
      'X-Content-Type-Options': 'nosniff',
      // Customer files are private: never keep them in shared caches.
      'Cache-Control': 'private, no-store',
    });
    sendDownload(db.customerFiles.openDownloadStream(file.id), res);
  });

  return router;
}
