import { afterEach, expect, it, vi } from 'vitest';
import { api } from './client';
import { createSeedProducts } from '../data/seedProducts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('loads subsequent product pages with the original search filter', async () => {
  const product = createSeedProducts()[0];
  const first = Array.from({ length: 100 }, (_, index) => ({ ...product, id: `p-${index}` }));
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json([{ ...product, id: 'last' }]));
  vi.stubGlobal('fetch', fetch);
  expect(await api.listProducts('vase')).toHaveLength(101);
  expect(fetch.mock.calls[1][0]).toBe('/api/products?search=vase&cursor=p-99');
});

it('loads subsequent order pages with the original filters', async () => {
  const first = Array.from({ length: 500 }, (_, index) => ({ id: `order-${index}` }));
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json([{ id: 'last' }]));
  vi.stubGlobal('fetch', fetch);
  expect(await api.listOrders({ status: 'received', source: 'upload' })).toHaveLength(501);
  expect(fetch.mock.calls[1][0]).toBe('/api/orders?view=summary&status=received&source=upload&cursor=order-499');
});
