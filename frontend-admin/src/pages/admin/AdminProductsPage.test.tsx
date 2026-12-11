// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { createSeedProducts } from '../../data/seedProducts';
import { AdminProductsPage } from './AdminProductsPage';

const { update, reload } = vi.hoisted(() => ({ update: vi.fn(), reload: vi.fn() }));
vi.mock('../../store/ProductsContext', () => ({
  useProducts: () => ({
    products: createSeedProducts(), load: { status: 'ready' }, updateProduct: update,
    reload, createProduct: vi.fn(), deleteProduct: vi.fn(),
  }),
}));
vi.mock('../../components/ProductThumbnail', () => ({ ProductThumbnail: () => <span /> }));

it('locks every product mutation row until the current operation settles', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let finish!: () => void;
  update.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter><AdminProductsPage /></MemoryRouter>));
    const toggles = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => toggles[0].click());
    expect([...toggles].every((toggle) => toggle.disabled)).toBe(true);
    await act(async () => toggles[1].click());
    expect(update).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect([...toggles].every((toggle) => !toggle.disabled)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    update.mockReset();
    vi.unstubAllGlobals();
  }
});

it('reloads the list after a conflict so the action can be retried', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  update.mockRejectedValue(new ApiError(409, 'Product changed'));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter><AdminProductsPage /></MemoryRouter>));
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(reload).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Product changed');
  } finally {
    await act(async () => root.unmount());
    update.mockReset();
    vi.unstubAllGlobals();
  }
});
