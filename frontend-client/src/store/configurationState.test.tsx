// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { CartItem } from '../types';
import { api } from '../api/client';
import { CartProvider, useCart } from './CartContext';
import { ProductsProvider } from './ProductsContext';
import { isProductDraft, useProductDraft } from './useProductDraft';
import { HISTORY_LIMIT, useConfigurationHistory } from './useConfigurationHistory';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from '../utils/customization';
import { summarizeConfiguration } from '../utils/orderLines';

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  vi.spyOn(api, 'listProducts').mockReturnValue(new Promise(() => {}));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove(); localStorage.clear(); vi.unstubAllGlobals();
});
it('replaces exactly one line preserving ID and timestamp and atomically adds bounded batches', () => {
  let cart: ReturnType<typeof useCart>;
  function Consumer() { cart = useCart(); return null; }
  act(() => root.render(<ProductsProvider><CartProvider><Consumer /></CartProvider></ProductsProvider>));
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

it('adopts cart changes from another tab without answering them, then keeps saving its own', () => {
  let cart: ReturnType<typeof useCart>;
  function Consumer() { cart = useCart(); return null; }
  act(() => root.render(<ProductsProvider><CartProvider><Consumer /></CartProvider></ProductsProvider>));
  const product = createSeedProducts()[0], customization = defaultCustomization(product);
  const item = { productId: product.id, productName: product.name, customization, ...summarizeConfiguration(product, customization), quantity: 4, unitPrice: 10 };
  const other = JSON.stringify([{ ...item, id: 'other-tab', addedAt: '2026-01-01' }]);
  const notify = (newValue: string | null) => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'printforge.cart', newValue, storageArea: localStorage }));
  });
  const write = vi.spyOn(Storage.prototype, 'setItem');
  notify(other);
  expect(cart!.items.map((entry) => entry.id)).toEqual(['other-tab']);
  notify('{"broken"');
  notify('[{"id":1}]');
  expect(cart!.items).toHaveLength(1);
  expect(write).not.toHaveBeenCalled();
  act(() => cart.addItem(item));
  expect(JSON.parse(localStorage.getItem('printforge.cart')!)).toHaveLength(2);
  write.mockRestore();
  notify(null);
  expect(cart!.items).toEqual([]);
});

it('restores drafts an older storefront saved without choices per plate', () => {
  const product = createSeedProducts()[0];
  const { plates: _plates, ...customization } = { ...defaultCustomization(product), colorId: product.colors[1].id };
  localStorage.setItem(`printforge.productDraft:${product.id}`, JSON.stringify({ version: 1, customization, quantity: 3 }));
  let draft!: ReturnType<typeof useProductDraft>;
  function Consumer() { draft = useProductDraft(product); return null; }
  act(() => root.render(<Consumer />));
  expect(draft.quantity).toBe(3);
  expect(draft.draft).toEqual({ ...customization, plates: {} });
  expect(draft.repairs).toEqual([]);
});

it('keeps a draft restorable while its compartment count is cleared', () => {
  const product = createSeedProducts()[0];
  product.template = { kind: 'organizer', version: 1, minCompartments: 1, maxCompartments: 6, wallMm: 2 };
  let draft: ReturnType<typeof useProductDraft>;
  function Consumer() { draft = useProductDraft(product); return null; }
  act(() => root.render(<Consumer />));
  act(() => draft.setDraft((value) => ({ ...value, engravingText: 'Keep me' })));
  act(() => draft.setDraft((value) => ({ ...value, template: { version: 1, compartments: NaN } })));
  const saved: unknown = JSON.parse(localStorage.getItem(`printforge.productDraft:${product.id}`)!);
  expect(isProductDraft(saved)).toBe(true);
  expect(saved).toMatchObject({ customization: { engravingText: 'Keep me', template: { compartments: null } } });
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
