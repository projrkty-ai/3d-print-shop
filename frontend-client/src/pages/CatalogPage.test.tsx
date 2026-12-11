// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { createSeedProducts } from '../data/seedProducts';
import { CatalogPage } from './CatalogPage';
import { defaultPrice } from '../utils/pricing';

const { getProducts } = vi.hoisted(() => ({ getProducts: vi.fn() }));
vi.mock('../store/ProductsContext', () => ({
  useProducts: () => ({ products: getProducts(), load: { status: 'ready' }, reload: vi.fn() }),
}));
vi.mock('../components/ProductThumbnail', () => ({ ProductThumbnail: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('filters by the minimum price shown on the cards', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = { ...createSeedProducts()[0], published: true };
  getProducts.mockReturnValue([product]);
  vi.spyOn(api, 'listRatings').mockResolvedValue([]);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><CatalogPage /></MemoryRouter>));
  const input = container.querySelector<HTMLInputElement>('[aria-label="Minimum price"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Value setter unavailable');
  const atLeast = (price: number) => act(async () => {
    setter.call(input, String(price));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await atLeast(defaultPrice(product));
  expect(container.querySelector('.product-card')).not.toBeNull();
  await atLeast(defaultPrice(product) + 1);
  expect(container.querySelector('.product-card')).toBeNull();
  await act(async () => root.unmount());
  container.remove();
});

it('does not request ratings when the catalog has no published products', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getProducts.mockReturnValue([{ ...createSeedProducts()[0], published: false }]);
  const listRatings = vi.spyOn(api, 'listRatings').mockResolvedValue([]);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><CatalogPage /></MemoryRouter>));
  expect(listRatings).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  container.remove();
});

it('shows approved aggregate ratings on catalog cards', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = { ...createSeedProducts()[0], published: true };
  getProducts.mockReturnValue([product]);
  const listRatings = vi.spyOn(api, 'listRatings').mockResolvedValue([{ productId: product.id, count: 2, average: 4.5 }]);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><CatalogPage /></MemoryRouter>));
  expect(listRatings).toHaveBeenCalledWith([product.id]);
  expect(container.textContent).toContain('Rating: 4.5 out of 5 (2 reviews)');
  await act(async () => root.unmount());
  container.remove();
});
