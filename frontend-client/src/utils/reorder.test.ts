import { expect, it } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from './customization';
import { calculatePrice } from './pricing';
import { prepareReorder } from './reorder';

it('recalculates the current price and rejects unavailable or changed configurations atomically', () => {
  const product = { ...createSeedProducts()[0], published: true };
  const customization = defaultCustomization(product);
  const item = { productId: product.id, customization, quantity: 2 };
  const [reordered] = prepareReorder([item], [product])!;
  expect(reordered.unitPrice).toBe(calculatePrice(product, customization).unitPrice);
  expect(reordered.quantity).toBe(2);
  expect(prepareReorder([item, { ...item, productId: 'missing' }], [product])).toBeNull();
  expect(prepareReorder([{ ...item, customization: { ...customization, colorId: 'obsolete' } }], [product])).toBeNull();
  expect(prepareReorder([{ ...item, quantity: 99 }], [product])).toBeNull();
});
