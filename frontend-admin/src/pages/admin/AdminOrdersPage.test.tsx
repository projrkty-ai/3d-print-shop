// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { AdminOrdersPage } from './AdminOrdersPage';

// A stable callback, as the real provider supplies: the loader re-fetches whenever it changes.
const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock('../../store/AdminAuthContext', () => ({ useAdminAuth: () => ({ signOut }) }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('distinguishes an empty shop from filters that match no orders', async () => {
  const listOrders = vi.spyOn(api, 'listOrders').mockResolvedValue([]);
  await act(async () => root.render(<MemoryRouter><AdminOrdersPage /></MemoryRouter>));
  expect(container.textContent).toContain('No orders yet.');

  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(search.getAttribute('aria-label')).toBe('Search by order number, name or email…');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(search, 'nobody@example.test');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(listOrders).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(listOrders).toHaveBeenCalledTimes(2);
  expect(listOrders).toHaveBeenLastCalledWith(undefined, 'nobody@example.test');
  expect(container.textContent).toContain('No orders match your search.');
  expect(container.textContent).not.toContain('No orders yet.');

  await act(async () => {
    setter.call(search, '');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
  });
  const status = container.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    status.value = 'shipped';
    status.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(listOrders).toHaveBeenLastCalledWith('shipped', '');
  expect(container.textContent).toContain('No orders match your search.');
});
