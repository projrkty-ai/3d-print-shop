// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api/client';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from '../utils/customization';
import { TrackOrderPage } from './TrackOrderPage';

const { addItems, cartItems, getProducts } = vi.hoisted(() => ({ addItems: vi.fn(), cartItems: [] as unknown[], getProducts: vi.fn() }));
vi.mock('../store/CartContext', () => ({ useCart: () => ({ items: cartItems, addItems }) }));
vi.mock('../store/ProductsContext', () => ({ useProducts: () => ({ products: getProducts(), load: { status: 'ready' } }) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('submits the tracking code, renders the limited summary and handles a failed lookup', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getProducts.mockReturnValue([]);
  const track = vi.spyOn(api, 'trackOrder').mockResolvedValueOnce({
    number: 'PF-123', source: 'catalog', priceMode: 'fixed', status: 'printing', createdAt: '2026-01-01', currency: 'USD', total: 15, handlingFee: 5,
    trackingUrl: 'https://carrier.example/123',
    items: [{ productName: 'Vase', quantity: 1, lineTotal: 10 }],
  }).mockRejectedValueOnce(new ApiError(404, 'Not found'));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><TrackOrderPage /></MemoryRouter>));
  const inputs = container.querySelectorAll('input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Input value setter unavailable');
  await act(async () => {
    setter.call(inputs[0], 'PF-123');
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    setter.call(inputs[1], 'A'.repeat(43));
    inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
  });
  const form = container.querySelector('form')!;
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(track).toHaveBeenCalledWith('PF-123', 'A'.repeat(43));
  expect(container.textContent).toContain('Printing');
  expect(container.textContent).toContain('Vase');
  expect(container.textContent).toContain('Handling fee per order: $5.00');
  expect(container.textContent).toContain('Total: $15.00');
  expect(container.querySelector<HTMLAnchorElement>('a[href="https://carrier.example/123"]')?.rel).toContain('noreferrer');
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(container.textContent).toContain('Order not found.');
  expect(container.textContent).not.toContain('Vase');
  await act(async () => root.unmount());
  container.remove();
});

it('reorders the verified snapshot at current prices', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = { ...createSeedProducts()[0], published: true };
  getProducts.mockReturnValue([product]);
  vi.spyOn(api, 'trackOrder').mockResolvedValue({
    number: 'PF-123', source: 'catalog', priceMode: 'fixed', handlingFee: 0, status: 'delivered', createdAt: '2026-01-01', currency: 'USD', total: 10,
    items: [{ productName: product.name, quantity: 2, lineTotal: 10 }],
  });
  const reorder = vi.spyOn(api, 'reorderItems').mockResolvedValue([
    { productId: product.id, quantity: 2, customization: defaultCustomization(product) },
  ]);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><TrackOrderPage /></MemoryRouter>));
  const inputs = container.querySelectorAll('input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Input value setter unavailable');
  await act(async () => {
    ['PF-123', 'A'.repeat(43)].forEach((value, index) => {
      setter.call(inputs[index], value);
      inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
  await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const button = [...container.querySelectorAll('button')].find((item) => item.textContent === 'Add order to cart');
  await act(async () => button?.click());
  expect(reorder).toHaveBeenCalledWith('PF-123', 'A'.repeat(43));
  expect(addItems).toHaveBeenCalledWith([expect.objectContaining({ productId: product.id, quantity: 2 })]);
  expect(container.textContent).toContain('Items added to cart.');
  addItems.mockClear();
  cartItems.push(...Array.from({ length: 50 }, () => ({})));
  await act(async () => button?.click());
  cartItems.length = 0;
  expect(addItems).not.toHaveBeenCalled();
  expect(container.textContent).toContain('The cart cannot exceed 50 order lines.');
  expect(container.textContent).not.toContain('Items added to cart.');
  await act(async () => root.unmount());
  container.remove();
});

it('approves only the displayed proof version using verified POST credentials and revision', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getProducts.mockReturnValue([]);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const workflow = { revision: 4, proofRequired: true, defectWindowDays: 30, defects: [],
    proof: { version: 2, createdAt: '2026-01-01', description: 'Exact lettering arrangement' } };
  vi.spyOn(api, 'trackOrder').mockResolvedValue({
    number: 'PF-123', source: 'catalog', priceMode: 'fixed', handlingFee: 0, status: 'paid', createdAt: '2026-01-01', currency: 'USD', total: 10,
    items: [{ productName: 'Vase', quantity: 1, lineTotal: 10 }], workflow,
  });
  const approve = vi.spyOn(api, 'orderWorkflow').mockResolvedValue({
    ...workflow, revision: 5, proof: { ...workflow.proof, decision: { version: 2, at: '2026-01-02', outcome: 'approved' } },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><TrackOrderPage /></MemoryRouter>));
  const inputs = container.querySelectorAll('input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    ['PF-123', 'A'.repeat(43)].forEach((value, index) => {
      setter.call(inputs[index], value); inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
  await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(container.textContent).toContain('version 2');
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Approve this proof version')?.click());
  expect(approve).toHaveBeenCalledWith('PF-123', 'A'.repeat(43), { action: 'proof', version: 2, outcome: 'approved', comment: '', revision: 4 });
  expect(container.textContent).toContain('Your decision for this exact version: approved');
  await act(async () => root.unmount());
  container.remove();
});

it.each([
  ['upload', 'received', 'CP-1', 'bracket.stl', 'Waiting for a quote'],
  ['project', 'received', 'PJ-1', 'Wall hook', 'Waiting for a quote'],
  ['printOnDemand', 'rejected', 'PJ-2', 'Planter', 'No price was set'],
] as const)('tracks an order of source %s without a price, offering no reorder', async (source, status, number, productName, total) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getProducts.mockReturnValue([]);
  vi.spyOn(api, 'trackOrder').mockResolvedValue({
    number, source, status, priceMode: 'quote', createdAt: '2026-01-01', currency: 'USD', handlingFee: 5, total: null,
    items: [{ productName, quantity: 2, lineTotal: null }],
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><TrackOrderPage /></MemoryRouter>));
  await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(container.querySelector('li')?.textContent).toBe(`2 × ${productName}`);
  expect(container.textContent).toContain(`Total: ${total}`);
  expect(container.textContent).not.toContain('$0.00');
  expect(container.textContent).not.toContain('Add order to cart');
  await act(async () => root.unmount());
  container.remove();
});
