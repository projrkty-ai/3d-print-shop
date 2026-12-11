// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from '../utils/customization';
import { ShareConfiguration } from './ShareConfiguration';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('creates a link and explicitly restores a matching shared configuration', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = createSeedProducts()[0];
  const customization = defaultCustomization(product);
  const token = 'A'.repeat(43);
  vi.spyOn(api, 'createSharedConfiguration').mockResolvedValue({ id: token, expiresAt: '2026-01-01' });
  const get = vi.spyOn(api, 'getSharedConfiguration').mockResolvedValue({ productId: product.id, customization, quantity: 2 });
  const restore = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(
    <MemoryRouter initialEntries={[`/product/${product.id}?configuration=${token}`]}>
      <ShareConfiguration productId={product.id} customization={customization} quantity={2} canShare onRestore={restore} />
    </MemoryRouter>,
  ));
  expect(get).not.toHaveBeenCalled();
  const button = (text: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === text);
  await act(async () => button('Create share link')?.click());
  expect(container.querySelector<HTMLInputElement>('input')?.value).toContain(`configuration=${token}`);
  await act(async () => button('Restore shared configuration')?.click());
  expect(get).toHaveBeenCalledWith(token);
  expect(restore).toHaveBeenCalledWith(customization, 2);
  expect(container.textContent).toContain('Shared configuration restored.');
  await act(async () => root.unmount());
  container.remove();
});

it('withdraws a link once the choices it contains have changed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = createSeedProducts()[0];
  const customization = defaultCustomization(product);
  vi.spyOn(api, 'createSharedConfiguration').mockResolvedValue({ id: 'A'.repeat(43), expiresAt: '2026-01-01' });
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (text: string, quantity: number) => act(async () => root.render(<MemoryRouter>
    <ShareConfiguration productId={product.id} customization={{ ...customization, engravingText: text }} quantity={quantity} canShare onRestore={vi.fn()} />
  </MemoryRouter>));
  try {
    await render('First', 1);
    await act(async () => container.querySelector('button')!.click());
    expect(container.querySelector('input')).not.toBeNull();
    for (const [text, quantity] of [['Second', 1], ['First', 2]] as const) {
      await render(text, quantity);
      expect(container.querySelector('input')).toBeNull();
      expect(container.textContent).toContain('Create a new link');
    }
    await render('First', 1);
    expect(container.querySelector('input')).not.toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it('does not restore or rewrite a new route after navigating away during a request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = createSeedProducts()[0];
  const customization = defaultCustomization(product);
  let finish!: (result: { productId: string; customization: typeof customization; quantity: number }) => void;
  vi.spyOn(api, 'getSharedConfiguration').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const restore = vi.fn();
  let leave!: () => void;
  function Probe() {
    const location = useLocation();
    const navigate = useNavigate();
    leave = () => navigate('/other?configuration=new-token');
    return <>
      <span data-path>{location.pathname}{location.search}</span>
      {location.pathname !== '/other' && <ShareConfiguration productId={product.id} customization={customization} quantity={1} canShare onRestore={restore} />}
    </>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/product/test?configuration=old-token']}><Probe /></MemoryRouter>));
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Restore shared configuration')!.click());
    await act(async () => leave());
    await act(async () => finish({ productId: product.id, customization, quantity: 2 }));
    expect(restore).not.toHaveBeenCalled();
    expect(container.querySelector('[data-path]')?.textContent).toBe('/other?configuration=new-token');
  } finally { await act(async () => root.unmount()); }
});
