// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AdminReportsPage } from './AdminReportsPage';

vi.mock('./useAdminData', () => ({
  useAdminData: () => ({
    state: { status: 'ready', data: {
      orderCount: 3, cancelledCount: 1, unpricedCount: 1, totals: [{ currency: 'USD', amount: 32 }],
      daily: [{ date: '2026-01-01', count: 2 }],
      products: [{ productId: 'vase', productName: 'Vase', quantity: 1 }],
    } },
    reload: vi.fn(),
  }),
}));

it('shows order value as unverified, alongside counts and product trends', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<AdminReportsPage />));
  expect(container.textContent).toContain('Order totals are not confirmed payments.');
  expect(container.textContent).toContain('Orders: 3 · Cancelled or rejected: 1 · Waiting for a price: 1');
  expect(container.textContent).toContain('Orders without a price are counted, but add nothing to the order value.');
  expect(container.textContent).toContain('$32.00');
  expect(container.textContent).toContain('2026-01-01: 2');
  expect(container.textContent).toContain('Vase: 1');
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
