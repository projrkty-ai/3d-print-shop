import { randomInt, randomUUID } from 'node:crypto';
import { withCatalogMutation } from '../catalogMutation';
import { CURRENCY } from '../domain/config';
import { filamentSlots, priceMeasurements, roundCents, withItemTotals } from '../domain/orderPricing';
import type { ItemReview, MeasurementsInput, Order, OrderInput, OrderSource, OrderStatus, PlacedOrder } from '../domain/types';
import { DEFAULT_PRICING } from '../domain/utils/projectPricing';
import { HttpError, notFound } from '../http';
import { t } from '../i18n';
import { deleteLogBook, logStatus, missingValueMessages, sendToCustomer, statusEmail, type StatusEmail } from '../logBook';
import type { Mailer } from '../mail/mailer';
import type { ModelSearch } from '../modelSearch';
import { changeStatus, mutateOrder, workflowAssetIds } from '../orderWorkflow';
import { createPaymentPlaceholder } from '../payments';
import { DuplicateOrderNumberError, type Storage } from '../storage';
import { catalogDraft } from './catalog';
import { checkoutIdentity, customerItems, newWorkflow, normalizeCustomer, placedOrder, type CheckoutIdentity } from './customer';
import { planPrintJob, type QueueInput } from './printQueue';
import { printOnDemandDraft, projectDraft } from './project';
import type { SourceDraft } from './types';
import { uploadDraft, uploadedFileIds } from './upload';

export { previewOrder } from './catalog';

/** Short, unambiguous characters (no 0/O, 1/I) for order numbers read out over the phone. */
const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** The number's prefix tells the workshop where the models come from at a glance. */
const NUMBER_PREFIX: Record<OrderSource, string> = { catalog: 'PF', upload: 'CP', project: 'PJ', printOnDemand: 'PJ' };

export function orderNumber(date: Date, source: OrderSource = 'catalog'): string {
  const day = date.toISOString().slice(2, 10).replaceAll('-', '');
  const suffix = Array.from({ length: 4 }, () => NUMBER_ALPHABET[randomInt(NUMBER_ALPHABET.length)]).join('');
  return `${NUMBER_PREFIX[source]}-${day}-${suffix}`;
}

const pricingSettings = async (db: Storage) => (await db.settings.getPricing()) ?? DEFAULT_PRICING;

/** The source-specific part of a new order: its items, price and (for projects) the project. */
async function sourceDraft(db: Storage, modelSearch: ModelSearch, input: OrderInput, now: Date): Promise<SourceDraft> {
  switch (input.source) {
    case undefined:
    case 'catalog':
      return catalogDraft(db, input);
    case 'upload':
      return uploadDraft(db, input.items, now);
    case 'project':
      return projectDraft(modelSearch, input, (await pricingSettings(db)).handlingFee);
    case 'printOnDemand': {
      const product = await db.projectProducts.get(input.productId);
      if (!product || !product.published) throw notFound('Project product');
      return printOnDemandDraft(product, input, await pricingSettings(db), now);
    }
  }
}

/** Stores the order the source's draft describes; whatever the draft stored is removed again when that fails. */
async function placeOrder(db: Storage, modelSearch: ModelSearch, input: OrderInput, { secrets }: CheckoutIdentity, now: Date): Promise<Order> {
  const customer = normalizeCustomer(input.customer);
  const { afterInsert, discard, ...draft } = await sourceDraft(db, modelSearch, input, now);
  const order: Order = {
    id: randomUUID(),
    number: '',
    status: 'received',
    ...draft,
    customer,
    customerNote: input.customerNote ?? '',
    currency: CURRENCY,
    ...(draft.price.total !== null && { payment: createPaymentPlaceholder(draft.price.total, CURRENCY, now.toISOString()) }),
    adminNote: '',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  order.workflow = newWorkflow(order);
  try {
    // Order numbers are random; on the rare collision, draw another.
    for (let attempt = 0; ; attempt++) {
      order.number = orderNumber(now, order.source);
      try {
        await db.orders.insert(order, secrets);
        break;
      } catch (err) {
        if (!(err instanceof DuplicateOrderNumberError) || attempt >= 5) throw err;
      }
    }
    try {
      await afterInsert?.(order);
    } catch (err) {
      await db.orders.delete(order.id);
      throw err;
    }
  } catch (err) {
    await discard?.();
    throw err;
  }
  await logStatus(db, order.id, null, order.status);
  return order;
}

/**
 * Places an order, the same way for every source: the source supplies the items and the price;
 * the order starts as `received`, gets a random number, and its log book starts with that status.
 * The response alone carries the secret for guest tracking. A repeated `checkoutKey` returns the
 * order it placed, before and after anything is checked: prices, products or uploads may have
 * changed since the first attempt succeeded, or because it did.
 */
export async function createOrder(db: Storage, modelSearch: ModelSearch, input: OrderInput, now = new Date()): Promise<PlacedOrder> {
  const identity = checkoutIdentity(input);
  const placed = await placedOrder(db, identity);
  if (placed) return placed;
  const place = () => placeOrder(db, modelSearch, input, identity, now);
  try {
    const order = await (input.source === undefined || input.source === 'catalog' ? withCatalogMutation(db, place) : place());
    return { ...order, items: customerItems(order.items), trackingToken: identity.trackingToken };
  } catch (err) {
    const concurrent = await placedOrder(db, identity);
    if (concurrent) return concurrent;
    throw err;
  }
}

export interface OrderChanges {
  status?: OrderStatus;
  adminNote?: string;
  /** The quote (orders that need one); null withdraws it. */
  price?: number | null;
  /** With status `queued`: the printer whose queue the order joins (see `planPrintJob`). */
  queue?: QueueInput;
  /** With a status change: email the customer the status template, with `note` as its {{note}}. */
  notify?: boolean;
  note?: string;
  /** Carrier link shown to the customer; an empty value clears it. */
  trackingUrl?: string;
  /** For moves outside the usual way (see `needsCorrection`), with the reason in `reason` or `note`. */
  correction?: boolean;
  /** Why the status changed, kept in the order's history and never emailed. */
  reason?: string;
  /** The workflow revision the admin saw; an order changed since is refused. */
  revision?: number;
}

/**
 * The admin's processing, alike for every order: status, internal note and — for orders that need a
 * quote — the price. An order can only be `quoted` with a price. `queued` puts the order in a printer's
 * queue (`queue`; see `planPrintJob`), and leaving `queued`/`printing` takes it out. A status change
 * passes the workflow's checks (`changeStatus`) and is logged; with `notify` the status email is sent (also when a queued order moves to another printer),
 * its required values checked before anything is saved.
 */
export async function updateOrder(db: Storage, mailer: Mailer, id: string, {
  notify, note, price, queue, correction, reason, revision, ...changes
}: OrderChanges): Promise<Order> {
  let previousStatus: OrderStatus | null = null;
  let email: StatusEmail | null = null;
  const order = await mutateOrder(db, id, revision, async (existing, workflow) => {
    if (price !== undefined && existing.price.mode === 'fixed' && price !== existing.price.total) throw new HttpError(409, t('priceFixed'));
    const next: Order = {
      ...existing,
      ...changes,
      ...(price !== undefined && existing.price.mode === 'quote' && { price: { ...existing.price, total: price === null ? null : roundCents(price) } }),
    };
    if (next.status === 'quoted' && next.price.total === null) throw new HttpError(400, t('quoteNeedsPrice'));
    // Queued and printing orders are in a printer's queue; any other status (e.g. cancelled) takes them out.
    next.printJob = await planPrintJob(db, existing, next.status, queue, new Date());
    const statusChanged = next.status !== existing.status;
    if (statusChanged) changeStatus(existing, workflow, next.status, { correction, reason: reason ?? note });
    const requeued = next.status === 'queued' && next.printJob?.queuedAt !== existing.printJob?.queuedAt;
    previousStatus = statusChanged ? existing.status : null;
    email = (statusChanged || requeued) && notify ? await statusEmail(db, next, next.status, { note }) : null;
    if (email && email.missing.length > 0) throw new HttpError(400, t('emailMissingValues'), missingValueMessages(email.missing));
    const { total } = next.price;
    return {
      ...changes, status: next.status, price: next.price, printJob: next.printJob,
      ...(total !== existing.price.total && {
        payment: total === null ? undefined : createPaymentPlaceholder(total, existing.currency, new Date().toISOString()),
      }),
    };
  });
  if (previousStatus) await logStatus(db, order.id, previousStatus, order.status);
  if (email) await sendToCustomer(db, mailer, order, email);
  return order;
}

/**
 * Stores the shop's measurements of one copy of an item (sliced, possibly edited, or entered by
 * hand), priced with the current rates: by the model's filaments (see `filamentSlots`). The order's
 * reviewed price follows once every item is measured; orders that need a quote take the current
 * handling fee too. A fixed price never changes.
 */
export async function reviewItem(
  db: Storage, id: string, index: number, { revision, ...input }: MeasurementsInput & { sliced?: ItemReview['sliced']; revision?: number },
): Promise<Order> {
  return mutateOrder(db, id, revision, async (order) => {
    const item = order.items[index];
    if (!item) throw new HttpError(404, t('itemNotFound'));
    const settings = await pricingSettings(db);
    const priced = priceMeasurements(input, filamentSlots(item.model, settings), settings.hourlyRate);
    if (typeof priced === 'string') throw new HttpError(400, t('invalidRequest'), [priced]);
    const review: ItemReview = { ...priced, ...(input.sliced && { sliced: input.sliced }), reviewedAt: new Date().toISOString() };
    const items = order.items.map((entry, i) => (i === index ? { ...entry, review } : entry));
    const handlingFee = order.price.mode === 'quote' ? settings.handlingFee : order.price.handlingFee;
    return { items, price: withItemTotals({ items, price: { ...order.price, handlingFee } }) };
  });
}

/** Takes the order out of its printer's queue: it gets back the status it had before queueing. */
export async function leaveQueue(db: Storage, mailer: Mailer, id: string, { notify, revision }: Pick<OrderChanges, 'notify' | 'revision'>): Promise<Order> {
  const order = await db.orders.get(id);
  if (!order) throw notFound('Order');
  if (!order.printJob) throw new HttpError(409, t('notInQueue'));
  return updateOrder(db, mailer, order.id, { status: order.printJob.previousStatus, notify, revision });
}

/** Deletes the order with its log book, the files pinned for it and, for uploaded models, the customer's files. */
export async function deleteOrder(db: Storage, id: string): Promise<boolean> {
  return withCatalogMutation(db, async () => {
    const deleted = await db.orders.get(id);
    if (!deleted || !(await db.orders.delete(id))) return false;
    for (const assetId of workflowAssetIds(deleted)) await db.orderAssets.delete(assetId);
    for (const fileId of uploadedFileIds(deleted.items)) await db.customerFiles.delete(fileId);
    await deleteLogBook(db, id);
    return true;
  });
}
