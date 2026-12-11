// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '../../types';
import { AdminOrderPage } from './AdminOrderPage';
import { api } from '../../api/client';

const { loadOrder } = vi.hoisted(() => ({ loadOrder: vi.fn() }));
vi.mock('./useAdminData', async () => {
  const { useState } = await import('react');
  return { useAdminData: () => {
    const [data, setData] = useState<Order>(() => loadOrder());
    return { state: { status: 'ready', data }, setData, reload: vi.fn() };
  } };
});

const order: Order = {
  id: 'order-1', number: 'PF-1', status: 'paid',
  customer: { name: 'Customer', email: 'customer@example.com', address: { line1: 'Street', city: 'City', postalCode: '12345', country: 'US' } },
  items: [], total: 12.34, currency: 'USD', adminNote: '',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('saves an administrator-provided shipment tracking URL', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  loadOrder.mockReturnValue(order);
  let finish!: (updated: Order) => void;
  const update = vi.spyOn(api, 'updateOrder').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/admin/orders/order-1']}>
      <Routes><Route path="/admin/orders/:orderId" element={<AdminOrderPage />} /></Routes>
    </MemoryRouter>,
  ));
  const input = container.querySelector<HTMLInputElement>('input[type="url"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Value setter unavailable');
  await act(async () => {
    setter.call(input, 'https://carrier.example/123');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save changes')?.click());
  expect(input.disabled).toBe(true);
  expect(container.querySelector<HTMLTextAreaElement>('textarea[name="adminNote"]')?.disabled).toBe(true);
  expect(container.querySelector('select')?.disabled).toBe(true);
  expect(update).toHaveBeenCalledWith(order.id, {
    status: 'paid', adminNote: '', trackingUrl: 'https://carrier.example/123', revision: 0, correction: false, note: '',
  });
  await act(async () => finish({ ...order, trackingUrl: 'https://carrier.example/123' }));
  expect(container.textContent).toContain('Order updated.');
  expect(input.disabled).toBe(false);
  await act(async () => root.unmount());
  container.remove();
});

describe('order payment placeholder', () => {
  it.each([
    [{ status: 'not_tracked', provider: null, amountMinor: 1234, currency: 'USD', createdAt: order.createdAt } as const,
      'Online payment is unavailable. Offline payment is not tracked here.'],
    [undefined, 'Payment information is unavailable for this older order.'],
  ])('shows the payment information without inferring it from fulfilment status', async (payment, message) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    loadOrder.mockReturnValue({ ...order, payment });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(
      <MemoryRouter initialEntries={['/admin/orders/order-1']}>
        <Routes><Route path="/admin/orders/:orderId" element={<AdminOrderPage />} /></Routes>
      </MemoryRouter>,
    ));
    expect(container.textContent).toContain(message);
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows only valid transitions until explicit correction is enabled', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    loadOrder.mockReturnValue(order);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(
      <MemoryRouter initialEntries={['/admin/orders/order-1']}>
        <Routes><Route path="/admin/orders/:orderId" element={<AdminOrderPage />} /></Routes>
      </MemoryRouter>,
    ));
    const select = container.querySelector('select')!;
    expect([...select.options].map((o) => o.value)).toEqual(['paid', 'printing', 'cancelled']);
    expect(container.textContent).toContain('Earlier transition history is unavailable');
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect([...select.options].map((o) => o.value)).toContain('pending');
    expect([...select.options].map((o) => o.value)).toContain('delivered');
    await act(async () => root.unmount());
    container.remove();
  });
});

it('adopts another administrator\'s note with the latest workflow and clears entries once recorded', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  loadOrder.mockReturnValue(order);
  vi.spyOn(api, 'getOrder').mockResolvedValue({ ...order, adminNote: 'Written elsewhere', trackingUrl: 'https://carrier.example/9' });
  const workflow = vi.spyOn(api, 'orderWorkflow').mockResolvedValue({ ...order, adminNote: 'Written elsewhere' });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/admin/orders/order-1']}>
      <Routes><Route path="/admin/orders/:orderId" element={<AdminOrderPage />} /></Routes>
    </MemoryRouter>,
  ));
  const button = (text: string) => [...container.querySelectorAll('button')].find((entry) => entry.textContent === text)!;
  await act(async () => button('Reload latest workflow').click());
  expect(container.querySelector<HTMLTextAreaElement>('textarea[name="adminNote"]')!.value).toBe('Written elsewhere');
  expect(container.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe('https://carrier.example/9');
  expect(button('Save changes').disabled).toBe(true);
  const evidence = [...container.querySelectorAll('label')].find((label) => label.textContent?.startsWith('Internal evidence'))!.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(evidence, 'Unit 1 only');
    evidence.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Record inspection').click());
  expect(workflow).toHaveBeenCalledWith(order.id, expect.objectContaining({ evidence: 'Unit 1 only' }));
  expect(evidence.value).toBe('');
  await act(async () => root.unmount());
  container.remove();
});
