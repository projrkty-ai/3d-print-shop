// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api/client';
import type { Product } from '../types';
import { ProductsProvider, useProducts } from './ProductsContext';
import { makeRecovery, readRecovery, writeRecovery } from '../utils/productRecovery';
import { createSeedProducts } from '../data/seedProducts';

const auth = vi.hoisted(() => ({ token: 'admin' as string | null, signOut: vi.fn() }));
vi.mock('./AdminAuthContext', () => ({ useAdminAuth: () => auth }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); auth.token = 'admin'; auth.signOut.mockClear(); });

it('does not restore private products from a request completed after sign-out', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let finish!: (products: Product[]) => void;
  const request = vi.spyOn(api, 'listProducts')
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce([]);
  function Probe() {
    const { products, load } = useProducts();
    return <span>{load.status}:{products.length}</span>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const tree = () => <ProductsProvider><Probe /></ProductsProvider>;
  try {
    await act(async () => root.render(tree()));
    const base = createSeedProducts()[0];
    writeRecovery(makeRecovery(base, { ...base, name: 'Private draft' }));
    auth.token = null;
    await act(async () => root.render(tree()));
    expect(readRecovery(base.id)).toBeNull();
    await act(async () => finish([{ id: 'private', published: false } as Product]));
    expect(container.textContent).toBe('ready:0');
    expect(request).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});

it('signs out when the product endpoint rejects the admin token', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'listProducts').mockRejectedValue(new ApiError(401, 'Unauthorized'));
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<ProductsProvider><span /></ProductsProvider>));
    expect(auth.signOut).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});
