import { afterEach, expect, it, vi } from 'vitest';
import { api } from './client';
import { createSeedProducts } from '../data/seedProducts';

afterEach(() => vi.unstubAllGlobals());

it('loads every catalog page in order', async () => {
  const product = createSeedProducts()[0];
  const first = Array.from({ length: 100 }, (_, index) => ({ ...product, id: `product-${index}` }));
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json([{ ...product, id: 'last' }]));
  vi.stubGlobal('fetch', fetch);
  const result = await api.listProducts();
  expect(result).toHaveLength(101);
  expect(result[100].id).toBe('last');
  expect(fetch).toHaveBeenLastCalledWith('/api/products?cursor=product-99', { method: 'GET' });
});

it('loads ratings in batches of no more than 100 product ids', async () => {
  const fetch = vi.fn().mockImplementation(async () => Response.json([]));
  vi.stubGlobal('fetch', fetch);
  const ids = Array.from({ length: 101 }, (_, index) => `product-${index}`);
  await api.listRatings(ids);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[0][1].body).productIds).toHaveLength(100);
  expect(JSON.parse(fetch.mock.calls[1][1].body).productIds).toEqual(['product-100']);
});
