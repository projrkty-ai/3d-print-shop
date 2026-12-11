import { MAX_QUANTITY } from '../config';
import type { CartItem, CatalogItemInput, Product } from '../types';
import { normalizeCustomization } from './customization';
import { summarizeConfiguration } from './orderLines';
import { calculatePrice } from './pricing';
import { productDimensionsError } from './scaling';
import { customizationEngravingErrors, customizationExtrudedTextErrors } from './validation';
import { configurationFeatureErrors } from '../../../shared/domain/utils/productFeatures';

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null
    || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a);
  const right = Object.entries(b);
  return left.length === right.length && left.every(([key, value]) =>
    Object.hasOwn(b, key) && sameValue(value, Object.getOwnPropertyDescriptor(b, key)?.value));
}

export function prepareReorder(items: CatalogItemInput[], products: Product[]): Omit<CartItem, 'id' | 'addedAt'>[] | null {
  const result: Omit<CartItem, 'id' | 'addedAt'>[] = [];
  for (const item of items) {
    const product = products.find((candidate) => candidate.id === item.productId && candidate.published);
    if (!product || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY) return null;
    const customization = normalizeCustomization(product, item.customization);
    if (!sameValue(customization, item.customization) || productDimensionsError(product, customization.dimensions)
      || customizationEngravingErrors(product, customization).length > 0
      || customizationExtrudedTextErrors(product, customization).length > 0) return null;
    if (configurationFeatureErrors(product, customization, new Map(products.map((entry) => [entry.id, entry]))).length > 0) return null;
    result.push({
      productId: product.id, productName: product.name, customization,
      ...summarizeConfiguration(product, customization),
      unitPrice: calculatePrice(product, customization).unitPrice, quantity: item.quantity,
      ...(item.batchId && { batchId: item.batchId }),
    });
  }
  return result.length ? result : null;
}
