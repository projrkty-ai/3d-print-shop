// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { ProductReviews } from './ProductReviews';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('renders review text safely and submits the delivered-order credentials for moderation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'listReviews').mockResolvedValue([{
    id: 'r1', productId: 'vase', author: 'Customer', rating: 5, text: '<img src=x>', createdAt: '2026-01-01',
  }]);
  let finish!: (result: { id: string; status: 'pending' }) => void;
  const submit = vi.spyOn(api, 'submitReview').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<ProductReviews productId="vase" />));
  expect(container.textContent).toContain('<img src=x>');
  expect(container.querySelector('img')).toBeNull();
  const inputs = container.querySelectorAll('input');
  const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  const setText = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (!setInput || !setText) throw new Error('Value setter unavailable');
  await act(async () => {
    ['PF-1', 'A'.repeat(43), 'Customer'].forEach((value, index) => {
      setInput.call(inputs[index], value);
      inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    });
    const text = container.querySelector('textarea')!;
    setText.call(text, 'Nice print');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect([...container.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')].every((field) => field.disabled)).toBe(true);
  expect(submit).toHaveBeenCalledWith({
    productId: 'vase', number: 'PF-1', token: 'A'.repeat(43), author: 'Customer', rating: 5, text: 'Nice print',
  });
  await act(async () => finish({ id: 'r2', status: 'pending' }));
  expect(container.textContent).toContain('awaiting moderation');
  expect(inputs[1].value).toBe('');
  await act(async () => root.unmount());
  container.remove();
});

it('clears the previous product load error before loading another product', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'listReviews').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProductReviews productId="first" />));
    expect(container.textContent).toContain('Could not load reviews.');
    await act(async () => root.render(<ProductReviews productId="second" />));
    expect(container.textContent).not.toContain('Could not load reviews.');
    expect(container.textContent).toContain('No reviews yet.');
  } finally { await act(async () => root.unmount()); }
});
