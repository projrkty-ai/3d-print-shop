// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { ComparePage } from './ComparePage';
import { createSeedProducts } from '../data/seedProducts';

const products = createSeedProducts();
products[1].published = false;
vi.mock('../store/ProductsContext', () => ({ useProducts: () => ({ products, load: { status: 'ready' }, reload: vi.fn() }) }));

it('never exposes unpublished products and explains exact dimension mismatches without inventing prices', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={[`/compare?ids=${products[0].id},${products[1].id}`]}><ComparePage /></MemoryRouter>));
    expect(container.textContent).toContain(products[0].name);
    expect(container.textContent).not.toContain(products[1].name);
    const toggle = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[products.filter((p) => p.published).length];
    await act(async () => toggle.click());
    expect(container.textContent).toContain('No valid comparable price');
    expect(container.textContent).toContain('Requested dimensions do not preserve');
  } finally {
    await act(async () => root.unmount()); vi.unstubAllGlobals();
  }
});

it('does not let removed products in a shared link use up the comparison limit', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={[`/compare?ids=gone,${products[1].id},missing,${products[0].id}`]}><ComparePage /></MemoryRouter>));
    expect(container.querySelector('h2')?.textContent).toBe(products[0].name);
    expect([...container.querySelectorAll<HTMLInputElement>('fieldset input')].some((input) => input.disabled)).toBe(false);
  } finally {
    await act(async () => root.unmount()); vi.unstubAllGlobals();
  }
});
