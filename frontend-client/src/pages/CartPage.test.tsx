// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { api, ApiError } from '../api/client';
import { createSeedProducts } from '../data/seedProducts';
import { placedOrder } from '../testing';
import type { PlacedOrder } from '../types';
import { defaultCustomization } from '../utils/customization';
import { summarizeConfiguration } from '../utils/orderLines';

let container: HTMLDivElement;
let root: Root;
const product = { ...createSeedProducts()[0], published: true };
const customization = defaultCustomization(product);
const item = { id: 'line', addedAt: '2026-01-01', productId: product.id, productName: product.name, customization,
  ...summarizeConfiguration(product, customization), quantity: 1, unitPrice: 10 };
const token = 'T'.repeat(43);
const button = (text: string) => [...container.querySelectorAll('button')].find((entry) => entry.textContent === text);
const submit = () => act(async () => {
  container.querySelector('form.checkout')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});
const leavingIsBlocked = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  localStorage.setItem('printforge.cart', JSON.stringify([item]));
  history.replaceState(null, '', '/cart');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the tracking code when the customer leaves checkout before the order response arrives', async () => {
  let finish!: (order: PlacedOrder) => void;
  vi.spyOn(api, 'previewOrder').mockResolvedValue({ digest: 'a'.repeat(64), items: [], handlingFee: 0, total: 10, currency: 'USD' });
  vi.spyOn(api, 'createOrder').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => root.render(<App />));
  await act(async () => button('Checkout')!.click());
  await submit();
  expect(leavingIsBlocked()).toBe(false);
  await submit();
  expect(leavingIsBlocked()).toBe(true);
  await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/favorites"]')!.click());
  await act(async () => finish(placedOrder({ trackingToken: token })));
  expect(leavingIsBlocked()).toBe(false);
  expect(location.pathname).toBe('/favorites');
  expect(container.textContent).toContain(token);
  expect(JSON.parse(localStorage.getItem('printforge.cart')!)).toEqual([]);

  // A reload keeps the code too, and the cart page shows the full confirmation.
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App />));
  expect(container.textContent).toContain(token);
  await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/cart"]')!.click());
  expect(container.textContent).toContain('Thank you for your order!');
  expect(container.textContent!.split(token)).toHaveLength(2);

  await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/favorites"]')!.click());
  await act(async () => button('I saved the code')!.click());
  expect(container.textContent).not.toContain(token);
  expect(sessionStorage.getItem('printforge.lastOrder')).toBeNull();
});

const placed = placedOrder({ trackingToken: token });

it.each([false, true])('retries a lost confirmation with the same key, even after a reload (changed details: %s)', async (changed) => {
  vi.spyOn(api, 'previewOrder').mockResolvedValue({ digest: 'a'.repeat(64), items: [], handlingFee: 0, total: 10, currency: 'USD' });
  const create = vi.spyOn(api, 'createOrder').mockRejectedValueOnce(new ApiError(0, 'Connection lost'))
    .mockRejectedValueOnce(new ApiError(400, 'Invalid'))
    .mockResolvedValue({ ...placed, ...(changed && { changesIgnored: true as const }) });
  await act(async () => root.render(<App />));
  await act(async () => button('Checkout')!.click());
  await submit();
  await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("it won't be ordered twice");
  await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).not.toContain("it won't be ordered twice");
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App />));
  await act(async () => button('Checkout')!.click());
  await submit();
  await submit();
  const keys = create.mock.calls.map(([input]) => input.checkoutKey);
  expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(new Set(keys).size).toBe(1);
  expect(container.textContent).toContain(token);
  expect(JSON.parse(localStorage.getItem('printforge.cart')!)).toHaveLength(changed ? 1 : 0);
  expect(container.textContent!.includes('placed by your earlier attempt')).toBe(changed);
  expect(sessionStorage.getItem('printforge.checkoutKey')).toBeNull();
});

it('shows the handling fee in the cart and in the order confirmation', async () => {
  const priced = { ...product, catalogPricing: {
    ratesPerCm3: { PLA: 0.2, PETG: 0.2, ABS: 0.2, ASA: 0.2, TPU: 0.2, resin: 0.3 }, handlingFee: 5, updatedAt: null,
  } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([priced])));
  vi.spyOn(api, 'previewOrder').mockResolvedValue({ digest: 'a'.repeat(64), items: [], handlingFee: 5, total: 15, currency: 'USD' });
  vi.spyOn(api, 'createOrder').mockResolvedValue({ ...placed, price: { ...placed.price, handlingFee: 5, total: 15 } });
  await act(async () => root.render(<App />));
  expect(container.querySelector('.cart__total')?.textContent).toContain('Handling fee per order: $5.00');
  await act(async () => button('Checkout')!.click());
  await submit();
  await submit();
  expect(container.querySelector('.order-confirmation')?.textContent).toContain('Handling fee per order: $5.00');
  expect(container.querySelector('.order-confirmation')?.textContent).toContain('Total: $15.00');
});
