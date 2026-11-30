// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AdminMediaPage } from './AdminMediaPage';

vi.mock('./useAdminData', () => ({
  useAdminData: () => ({ state: { status: 'ready', data: {
    unusedCount: 1,
    items: [
      { id: 'used', url: '/api/media-files/used', sizeBytes: 120, uploadedAt: '2026-01-01T00:00:00.000Z', inUse: true },
      { id: 'unreferenced', url: '/api/media-files/unreferenced', sizeBytes: 240, uploadedAt: '2026-01-01T00:00:00.000Z', inUse: false },
    ],
  } }, reload: vi.fn() }),
}));

it('shows advisory references and filters without offering deletion', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<AdminMediaPage />));
  expect(container.textContent).toContain('Do not delete files based only on this report.');
  expect(container.textContent).toContain('used');
  expect(container.textContent).toContain('unreferenced');
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(container.querySelector('a[href$="/used"]')).toBeNull();
  expect(container.querySelector('a[href$="/unreferenced"]')).not.toBeNull();
  expect(container.querySelector('button')?.textContent).toBe('Refresh');
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
