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
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('distinguishes an empty shop from filters that match no orders', async () => {
  const listOrders = vi.spyOn(api, 'listOrders').mockResolvedValue([]);
  await act(async () => root.render(<MemoryRouter><AdminOrdersPage /></MemoryRouter>));
  expect(container.textContent).toContain('No orders yet.');

  // The page holds every order of the chosen status and source, so searching asks the server for nothing.
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(search.getAttribute('aria-label')).toBe('Search by order number, name, email or model…');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  const type = (text: string) => act(async () => {
    setter.call(search, text);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await type('nobody@example.test');
  expect(listOrders).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('No orders match your search.');
  expect(container.textContent).not.toContain('No orders yet.');

  await type('');
  expect(container.textContent).toContain('No orders yet.');
  const status = container.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    status.value = 'shipped';
    status.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(listOrders).toHaveBeenLastCalledWith({ status: 'shipped', source: undefined });
  expect(container.textContent).toContain('No orders match your search.');
});
