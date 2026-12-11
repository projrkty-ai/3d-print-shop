// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { AdminReviewsPage } from './AdminReviewsPage';

const { reload } = vi.hoisted(() => ({ reload: vi.fn() }));
vi.mock('../../store/AdminAuthContext', () => ({ useAdminAuth: () => ({ signOut: vi.fn() }) }));
vi.mock('./useAdminData', () => ({
  useAdminData: () => ({ state: { status: 'ready', data: [
    { id: 'r1', productId: 'vase', author: 'Customer', rating: 5, text: '<script>text</script>', status: 'pending' },
  ] }, reload }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('moderates a review and renders the text without HTML', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const moderate = vi.spyOn(api, 'moderateReview').mockResolvedValue({
    id: 'r1', productId: 'vase', author: 'Customer', rating: 5, text: 'text', status: 'approved', createdAt: '',
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<AdminReviewsPage />));
  expect(container.textContent).toContain('<script>text</script>');
  expect(container.querySelector('script')).toBeNull();
  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Approve')?.click());
  expect(moderate).toHaveBeenCalledWith('r1', 'approved');
  expect(reload).toHaveBeenCalled();
  await act(async () => root.unmount());
  container.remove();
});
