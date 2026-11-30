// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { api, toProductBody } from './client';
import { createSeedProducts } from '../data/seedProducts';

afterEach(() => { vi.unstubAllGlobals(); });

it('sends revision 1 for legacy product bodies and retains an explicit base revision', async () => {
  const product = createSeedProducts()[0];
  const fetcher = vi.fn(async () => new Response(JSON.stringify(product), { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  await api.updateProduct(product.id, toProductBody(product));
  await api.updateProduct(product.id, { ...toProductBody(product), revision: 7 });
  expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).revision).toBe(1);
  expect(JSON.parse((fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].body as string).revision).toBe(7);
});

it('fetches the server version of the specific conflicting product', async () => {
  const product = createSeedProducts()[0];
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ ...product, revision: 8 }), { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  const server = await api.getProduct('id/with space');
  expect(fetcher).toHaveBeenCalledWith('/api/products/id%2Fwith%20space', expect.objectContaining({ method: 'GET' }));
  expect(server.revision).toBe(8);
});
