import { createHash } from 'node:crypto';
import { withCatalogMutation } from '../catalogMutation';
import { currentPricing } from '../currentPricing';
import { CURRENCY } from '../domain/config';
import { roundCents } from '../domain/orderPricing';
import type { CatalogItemInput, CatalogModel, CatalogOrderInput, CatalogPricing, OrderItem, PricingPreview, Product } from '../domain/types';
import { normalizeCustomization, normalizeCustomizationText } from '../domain/utils/customization';
import { summarizeConfiguration } from '../domain/utils/orderLines';
import { calculatePrice } from '../domain/utils/pricing';
import { productDimensionsError } from '../domain/utils/scaling';
import { customizationEngravingErrors, customizationExtrudedTextErrors, customizationTextureErrors } from '../domain/utils/validation';
import { HttpError } from '../http';
import { t, tText } from '../i18n';
import { pinManufacturing } from '../orderWorkflow';
import type { Storage } from '../storage';
import { validateTextureImages } from '../textures';
import type { ManufacturingAsset } from '../../../shared/domain/orderWorkflow';
import { canonicalJson, compareCodeUnits } from '../../../shared/domain/utils/canonicalJson';
import { configurationFeatureErrors } from '../../../shared/domain/utils/productFeatures';
import { customerItems, normalizeCustomer } from './customer';
import type { SourceDraft } from './types';

type CatalogItem = OrderItem<CatalogModel> & { unitPrice: number; lineTotal: number };

/**
 * Turns checkout lines into priced items. Prices come only from the current product data, never
 * from the client. All problems are collected so the customer sees them at once.
 */
export function priceCatalogItems(lines: CatalogItemInput[], productsById: Map<string, Product>): CatalogItem[] {
  const problems: string[] = [];
  const items = lines.flatMap((line, i): CatalogItem[] => {
    const product = productsById.get(line.productId);
    const label = `${t('item', i + 1)}${product ? ` (${product.name})` : ''}`;
    if (!product || !product.published) {
      problems.push(`${label}: ${t('unavailable')}`);
      return [];
    }
    // Checked as sent: normalizing would quietly drop a texture the product no longer offers.
    const textureErrors = customizationTextureErrors(product, line.customization);
    // Normalizing first supplies omitted plates and drops options the product doesn't offer; template
    // and component selections pass through unchanged, so unsupported ones are still rejected here.
    const customization = normalizeCustomizationText(normalizeCustomization(product, line.customization));
    const featureErrors = configurationFeatureErrors(product, customization, productsById, tText);
    if (featureErrors.length) {
      featureErrors.forEach((message) => problems.push(`${label}: ${message}`));
      return [];
    }
    const dimensionError = productDimensionsError(product, customization.dimensions);
    const surfaceErrors = [
      ...customizationEngravingErrors(product, customization),
      ...customizationExtrudedTextErrors(product, customization),
      ...textureErrors,
    ];
    if (dimensionError) problems.push(`${label}: ${dimensionError}`);
    surfaceErrors.forEach(({ message }) => problems.push(`${label}: ${message}`));
    if (dimensionError || surfaceErrors.length > 0) return [];

    const { lines: priceLines, unitPrice } = calculatePrice(product, customization);
    const lineTotal = roundCents(unitPrice * line.quantity);
    if (!Number.isSafeInteger(Math.round(unitPrice * 100)) || unitPrice < 0 || !Number.isSafeInteger(Math.round(lineTotal * 100))) {
      problems.push(`${label}: ${t('invalidPrice')}`);
      return [];
    }
    return [{
      model: {
        source: 'catalog',
        productId: product.id,
        productName: product.name,
        customization,
        ...summarizeConfiguration(product, customization),
        ...(line.batchId && { batchId: line.batchId }),
        priceLines,
      },
      quantity: line.quantity,
      unitPrice,
      lineTotal,
    }];
  });
  if (problems.length > 0) throw new HttpError(400, t('orderProblems'), problems);
  return items;
}

interface OrderCatalog {
  productsById: Map<string, Product>;
  pricing: CatalogPricing;
}

/** The ordered products (and those they must fit) at the shop's current rates. */
async function orderCatalog(db: Storage, lines: CatalogItemInput[]): Promise<OrderCatalog> {
  const productIds = [...new Set(lines.flatMap((item) => [
    item.productId, ...(item.customization.fitWith ? [item.customization.fitWith.productId] : []),
  ]))];
  const [products, pricing] = await Promise.all([db.products.getMany(productIds), currentPricing(db)]);
  return { productsById: new Map(products.map((product) => [product.id, { ...product, catalogPricing: pricing }])), pricing };
}

/** The items and total with a digest that changes with any price or product revision behind them. */
function pricedPreview(lines: CatalogItemInput[], { productsById, pricing: { handlingFee } }: OrderCatalog) {
  const items = priceCatalogItems(lines, productsById);
  const total = roundCents(handlingFee + items.reduce((sum, item) => sum + item.lineTotal, 0));
  if (!Number.isSafeInteger(Math.round(total * 100))) throw new HttpError(400, t('orderProblems'), [t('invalidPrice')]);
  const products = [...productsById.values()].map((product) => ({ id: product.id, revision: product.revision ?? 1 }))
    .sort((a, b) => compareCodeUnits(a.id, b.id));
  const digest = createHash('sha256').update(canonicalJson({ items, handlingFee, total, currency: CURRENCY, products })).digest('hex');
  return { digest, items, handlingFee, total, currency: CURRENCY };
}

/** What placing the order now would cost, with the digest that makes sure it still does when it is placed. */
export async function previewOrder(db: Storage, input: CatalogOrderInput): Promise<PricingPreview> {
  normalizeCustomer(input.customer);
  await validateTextureImages(input.items.map(({ customization }) => customization));
  const preview = await withCatalogMutation(db, async () => pricedPreview(input.items, await orderCatalog(db, input.items)));
  return { ...preview, items: customerItems(preview.items) };
}

/**
 * Catalog products at their current prices: a fixed price, handling charged once. With the digest of
 * a preview the order is refused once anything the customer reviewed has changed. Every item keeps
 * copies of the files it is made from, whatever happens to the product later. Run it and the insert
 * within `withCatalogMutation`, so no file disappears in between.
 */
export async function catalogDraft(db: Storage, { items: lines, pricingDigest }: CatalogOrderInput): Promise<SourceDraft> {
  await validateTextureImages(lines.map(({ customization }) => customization));
  const catalog = await orderCatalog(db, lines);
  const { digest, items: priced, handlingFee, total } = pricedPreview(lines, catalog);
  if (pricingDigest !== undefined && pricingDigest !== digest) throw new HttpError(409, t('priceReviewChanged'));

  const items: OrderItem<CatalogModel>[] = [];
  /** Lines of one order may share a pinned model, so each asset is deleted once. */
  const discard = async () => {
    const ids = new Set(items.flatMap((item) => item.model.manufacturing?.assets.map((asset) => asset.id) ?? []));
    for (const id of ids) await db.orderAssets.delete(id);
  };
  const pinnedFiles = new Map<string, ManufacturingAsset>();
  try {
    for (const item of priced) {
      items.push(await pinManufacturing(db, item, catalog.productsById.get(item.model.productId)!, catalog.productsById, pinnedFiles));
    }
  } catch (error) {
    await discard();
    throw error;
  }
  return { source: 'catalog', items, price: { mode: 'fixed', handlingFee, estimated: null, reviewed: null, total }, discard };
}
