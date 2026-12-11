import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { MongoServerError, ObjectId } from 'mongodb';
import { CURRENCY } from './domain/config';
import type { Order, OrderInput, OrderItem, PlacedOrder, PricingPreview, Product } from './domain/types';
import { normalizeCustomization, normalizeCustomizationText } from './domain/utils/customization';
import { summarizeConfiguration } from './domain/utils/orderLines';
import { calculatePrice } from './domain/utils/pricing';
import { validateDimensions } from './domain/utils/sizing';
import { customizationEngravingErrors } from './domain/utils/validation';
import { withoutOrderSecrets, type Collections, type OrderDocument } from './db';
import { HttpError } from './http';
import { t, tText } from './i18n';
import { createPaymentPlaceholder } from './payments';
import { validateTextureImages } from './textures';
import { withCatalogMutation } from './catalogMutation';
import { pinManufacturing, workflowOf } from './orderWorkflow';
import type { ManufacturingAsset } from '../../shared/domain/orderWorkflow';
import { configurationFeatureErrors } from '../../shared/domain/utils/productFeatures';
import { canonicalJson, compareCodeUnits } from '../../shared/domain/utils/canonicalJson';

const roundCents = (value: number) => Math.round(value * 100) / 100;

/**
 * Turns checkout input into priced order items. Prices come only from the current product
 * data, never from the client. All problems are collected so the customer sees them at once.
 */
export function priceOrderItems(input: OrderInput, productsById: Map<string, Product>): OrderItem[] {
  const problems: string[] = [];
  const items = input.items.flatMap((line, i): OrderItem[] => {
    const product = productsById.get(line.productId);
    const label = `${t('item', i + 1)}${product ? ` (${product.name})` : ''}`;
    if (!product || !product.published) {
      problems.push(`${label}: ${t('unavailable')}`);
      return [];
    }
    // Normalizing first supplies omitted plates and drops options the product doesn't offer; template
    // and component selections pass through unchanged, so unsupported ones are still rejected here.
    const customization = normalizeCustomizationText(normalizeCustomization(product, line.customization));
    const featureErrors = configurationFeatureErrors(product, customization, productsById, tText);
    if (featureErrors.length) {
      featureErrors.forEach((message) => problems.push(`${label}: ${message}`));
      return [];
    }
    const dimensionError = validateDimensions(customization.dimensions);
    const engravingErrors = customizationEngravingErrors(product, customization);
    if (dimensionError) problems.push(`${label}: ${dimensionError}`);
    engravingErrors.forEach(({ message }) => problems.push(`${label}: ${message}`));
    if (dimensionError || engravingErrors.length > 0) return [];

    const { lines, unitPrice } = calculatePrice(product, customization);
    const lineTotal = roundCents(unitPrice * line.quantity);
    if (!Number.isSafeInteger(Math.round(unitPrice * 100)) || unitPrice < 0
      || !Number.isSafeInteger(Math.round(lineTotal * 100))) {
      problems.push(`${label}: ${t('invalidPrice')}`);
      return [];
    }
    return [
      {
        productId: product.id,
        productName: product.name,
        customization,
        ...summarizeConfiguration(product, customization),
        unitPrice,
        quantity: line.quantity,
        ...(line.batchId && { batchId: line.batchId }),
        priceLines: lines,
        lineTotal,
      },
    ];
  });
  if (problems.length > 0) throw new HttpError(400, t('orderProblems'), problems);
  return items;
}

/** Short, unambiguous characters (no 0/O, 1/I) for order numbers read out over the phone. */
const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function orderNumber(date: Date): string {
  const day = date.toISOString().slice(2, 10).replaceAll('-', '');
  const suffix = Array.from({ length: 4 }, () => NUMBER_ALPHABET[randomInt(NUMBER_ALPHABET.length)]).join('');
  return `PF-${day}-${suffix}`;
}

async function orderProducts(db: Collections, input: OrderInput): Promise<Map<string, Product>> {
  const productIds = [...new Set(input.items.flatMap((item) => [
    item.productId, ...(item.customization.fitWith ? [item.customization.fitWith.productId] : []),
  ]))];
  const products = await db.products.find({ id: { $in: productIds } }, { projection: { _id: 0 } }).toArray();
  return new Map(products.map((product) => [product.id, product]));
}

function pricedPreview(input: OrderInput, productsById: Map<string, Product>): PricingPreview {
  const items = priceOrderItems(input, productsById);
  const total = roundCents(items.reduce((sum, item) => sum + item.lineTotal, 0));
  if (!Number.isSafeInteger(Math.round(total * 100))) {
    throw new HttpError(400, t('orderProblems'), [t('invalidPrice')]);
  }
  const products = [...productsById.values()].map((product) => ({ id: product.id, revision: product.revision ?? 1 }))
    .sort((a, b) => compareCodeUnits(a.id, b.id));
  const digest = createHash('sha256').update(canonicalJson({ items, total, currency: CURRENCY, products })).digest('hex');
  return { digest, items, total, currency: CURRENCY };
}

export async function previewOrder(db: Collections, input: OrderInput): Promise<PricingPreview> {
  input = normalizeCheckoutInput(input);
  await validateTextureImages(input.items.map(({ customization }) => customization));
  return withCatalogMutation(db, async () => pricedPreview(input, await orderProducts(db, input)));
}

export async function previewOrderItems(db: Collections, input: OrderInput): Promise<OrderItem[]> {
  return (await previewOrder(db, input)).items;
}

export async function createOrder(db: Collections, input: OrderInput, review?: (items: OrderItem[]) => void): Promise<PlacedOrder> {
  return withCatalogMutation(db, () => createPinnedOrder(db, input, review));
}

const sha256 = (value: string) => createHash('sha256').update(value);

/**
 * The customer's checkout key identifies retries and derives the tracking token: a repeated request can
 * be answered with the same token although only its hash is stored.
 */
function checkoutIdentity({ checkoutKey, pricingDigest: _digest, ...request }: OrderInput) {
  if (!checkoutKey) return { trackingToken: randomBytes(32).toString('base64url') };
  return {
    trackingToken: sha256(`tracking:${checkoutKey}`).digest('base64url'),
    checkout: { keyHash: sha256(`checkout:${checkoutKey}`).digest('hex'), requestHash: sha256(canonicalJson(request)).digest('hex') },
  };
}
type CheckoutIdentity = ReturnType<typeof checkoutIdentity>;

/** The order an earlier attempt of this checkout placed, as that attempt would have reported it. */
async function placedOrder(db: Collections, { checkout, trackingToken }: CheckoutIdentity): Promise<PlacedOrder | null> {
  if (!checkout) return null;
  const filter = { 'checkout.keyHash': checkout.keyHash };
  const order: Order | null = await db.orders.findOne(filter, withoutOrderSecrets);
  if (!order) return null;
  const unchanged = await db.orders.countDocuments({ ...filter, 'checkout.requestHash': checkout.requestHash }, { limit: 1 });
  // The shop may have worked on the order since; its notes and inspections stay private.
  return { ...order, adminNote: '', workflow: newWorkflow(order), trackingToken, ...(!unchanged && { changesIgnored: true }) };
}

const newWorkflow = (order: Order) => ({ ...workflowOf({ ...order, workflow: undefined }), revision: 1, historyAvailable: true });

async function createPinnedOrder(db: Collections, input: OrderInput, review?: (items: OrderItem[]) => void): Promise<PlacedOrder> {
  // Before any validation: prices or products may have changed since the first attempt succeeded.
  const identity = checkoutIdentity(input);
  const placed = await placedOrder(db, identity);
  if (placed) return placed;
  await validateTextureImages(input.items.map(({ customization }) => customization));
  input = normalizeCheckoutInput(input);
  const productsById = await orderProducts(db, input);
  const preview = pricedPreview(input, productsById);
  const { items: pricedItems, total } = preview;
  if (input.pricingDigest !== undefined && input.pricingDigest !== preview.digest) {
    throw new HttpError(409, t('priceReviewChanged'));
  }
  review?.(pricedItems);
  return persistPinnedOrder(db, input, pricedItems, total, productsById, identity);
}

function normalizeCheckoutInput(input: OrderInput): OrderInput {
  const rawCountry = input.customer.address.country.trim();
  const country = /^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase() : rawCountry;
  const postalCode = input.customer.address.postalCode.trim().toUpperCase().replace(/\s+/g, ' ');
  const postalPatterns: Record<string, RegExp> = {
    PL: /^\d{2}-\d{3}$/, US: /^\d{5}(?:-\d{4})?$/, GB: /^[A-Z0-9]{2,4} ?[A-Z0-9]{3}$/,
    DE: /^\d{5}$/, FR: /^\d{5}$/, CZ: /^\d{3} ?\d{2}$/, SK: /^\d{3} ?\d{2}$/, AT: /^\d{4}$/,
  };
  const pattern = Object.hasOwn(postalPatterns, country) ? postalPatterns[country] : undefined;
  if (pattern && !pattern.test(postalCode)) throw new HttpError(400, t('orderProblems'), [t('postalCountry')]);
  return {
    ...input,
    customer: {
      ...input.customer,
      ...(input.customer.phone !== undefined && {
        phone: input.customer.phone.replace(/[().\s-]/g, '').replace(/^00/, '+'),
      }),
      address: { ...input.customer.address, country, postalCode },
    },
  };
}

/** Lines of one order may share a pinned model, so each asset is deleted once. */
async function deleteOrderAssets(db: Collections, items: OrderItem[]) {
  const ids = new Set(items.flatMap((item) => item.manufacturing?.assets.map((asset) => asset.id) ?? []));
  for (const id of ids) await db.orderAssets.delete(new ObjectId(id));
}

async function persistPinnedOrder(db: Collections, input: OrderInput, pricedItems: OrderItem[], total: number,
  productsById: Map<string, Product>, identity: CheckoutIdentity): Promise<PlacedOrder> {
  const items: OrderItem[] = [];
  const pinnedModels = new Map<string, ManufacturingAsset>();
  try {
    for (const item of pricedItems) {
      items.push(await pinManufacturing(db, item, productsById.get(item.productId)!, productsById, pinnedModels));
    }
  } catch (error) {
    await deleteOrderAssets(db, items);
    throw error;
  }

  const now = new Date();
  const { trackingToken, checkout } = identity;
  const trackingTokenHash = createHash('sha256').update(trackingToken).digest('hex');
  const order: Order = {
    id: randomUUID(),
    number: '',
    status: 'pending',
    customer: input.customer,
    items,
    total,
    currency: CURRENCY,
    payment: createPaymentPlaceholder(total, CURRENCY, now.toISOString()),
    ...(input.customerNote && { customerNote: input.customerNote }),
    adminNote: '',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  order.workflow = newWorkflow(order);

  // Order numbers are random; on the rare collision, draw another.
  for (let attempt = 0; ; attempt++) {
    order.number = orderNumber(now);
    try {
      const document: OrderDocument = { ...order, trackingTokenHash, ...(checkout && { checkout }) };
      await db.orders.insertOne(document);
      return { ...order, trackingToken };
    } catch (err) {
      const duplicateNumber = err instanceof MongoServerError && err.code === 11000 && !!err.keyPattern?.number;
      if (!duplicateNumber || attempt >= 5) {
        await deleteOrderAssets(db, items);
        // Another backend process handled the same checkout at the same moment.
        const placed = err instanceof MongoServerError && err.code === 11000 ? await placedOrder(db, identity) : null;
        if (placed) return placed;
        throw err;
      }
    }
  }
}
