// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { CartItem } from '../types';
import { CartProvider, useCart } from './CartContext';
import { HISTORY_LIMIT, useConfigurationHistory } from './useConfigurationHistory';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from '../utils/customization';
import { summarizeConfiguration } from '../utils/orderLines';

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove(); localStorage.clear(); vi.unstubAllGlobals();
});
it('replaces exactly one line preserving ID and timestamp and atomically adds bounded batches', () => {
  let cart: ReturnType<typeof useCart>;
  function Consumer() { cart = useCart(); return null; }
  act(() => root.render(<CartProvider><Consumer /></CartProvider>));
  const product = createSeedProducts()[0], customization = defaultCustomization(product);
  const item: Omit<CartItem, 'id' | 'addedAt'> = {
    productId: product.id, productName: product.name, customization, ...summarizeConfiguration(product, customization), quantity: 4, unitPrice: 10,
  };
  act(() => cart.addItems([item, item]));
  const first = cart!.items[0], second = cart!.items[1];
  act(() => cart.replaceItem(first.id, { ...item, unitPrice: 12 }));
  expect(cart!.items[0]).toMatchObject({ id: first.id, addedAt: first.addedAt, quantity: 4, unitPrice: 12 });
  expect(cart!.items[1]).toEqual(second);
  act(() => cart.replaceItem('missing', item));
  expect(cart!.items).toHaveLength(2);
  act(() => cart.addItems(Array.from({ length: 49 }, () => item)));
  expect(cart!.items).toHaveLength(2);
  act(() => cart.addItems(Array.from({ length: 48 }, () => item)));
  expect(cart!.items).toHaveLength(50);
  act(() => cart.addItem(item));
  expect(cart!.items).toHaveLength(50);
});

it('bounds undo steps and prevents unbounded texture history', () => {
  let history: ReturnType<typeof useConfigurationHistory>;
  function Consumer() {
    const [value, commit] = useState(() => defaultCustomization(createSeedProducts()[0]));
    history = useConfigurationHistory(value, commit); return null;
  }
  act(() => root.render(<Consumer />));
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) act(() => history.change((value) => ({ ...value, engravingText: String(i) })));
  let count = 0;
  while (history!.canUndo) { act(() => history.undo()); count++; }
  expect(count).toBe(HISTORY_LIMIT);
  act(() => history.change((value) => ({ ...value, textureDataUrl: 'x'.repeat(3_000_000) })));
  for (let i = 0; i < 10; i++) act(() => history.change((value) => ({ ...value, engravingText: `image-${i}` })));
  count = 0;
  while (history!.canUndo) { act(() => history.undo()); count++; }
  expect(count).toBeLessThanOrEqual(4);
});
