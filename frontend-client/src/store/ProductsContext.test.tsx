// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from '../api/client';
import type { Product } from '../types';
import { ProductsProvider, useProducts } from './ProductsContext';

it('ignores older product responses after a newer reload completes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let finishFirst!: (products: Product[]) => void;
  const request = vi.spyOn(api, 'listProducts')
    .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce([]);
  let reload!: () => Promise<void>;
  function Probe() {
    const state = useProducts();
    reload = state.reload;
    return <span>{state.load.status}:{state.products.length}</span>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProductsProvider><Probe /></ProductsProvider>));
    await act(async () => reload());
    await act(async () => finishFirst([{ id: 'old' } as Product]));
    expect(container.textContent).toBe('ready:0');
  } finally {
    await act(async () => root.unmount());
    request.mockRestore();
    vi.unstubAllGlobals();
  }
});
