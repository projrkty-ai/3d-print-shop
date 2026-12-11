// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { CheckoutForm } from './CheckoutForm';
import { ApiError } from '../api/client';
import type { CartItem, CatalogModel, OrderItem, PricingPreview } from '../types';

it('locks customer fields while placing an order and unlocks them on failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let reject!: (error: Error) => void;
  const request = vi.spyOn(api, 'previewOrder').mockImplementation(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<CheckoutForm items={[]} onPlaced={vi.fn()} onCancel={vi.fn()} />));
    await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect([...container.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')].every((field) => field.disabled)).toBe(true);
    await act(async () => reject(new Error('offline')));
    expect([...container.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')].every((field) => !field.disabled)).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not place the order.');
  } finally {
    await act(async () => root.unmount());
    request.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('reviews changed server prices before creating any order and requires a fresh review after a conflict', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const customization = { dimensions: { widthMm: 100, depthMm: 100, heightMm: 100 }, colorId: 'white', partColors: {},
    engravingText: '', engravingFont: 'Arial', engravingColorId: null, textureDataUrl: null, plates: {} };
  const item: CartItem = { id: 'line', productId: 'p', productName: 'Product', customization, sizeLabel: '100 mm',
    colorName: 'White', colorHex: '#ffffff', unitPrice: 10, quantity: 2, addedAt: '2026-11-28' };
  const { id: _id, addedAt: _addedAt, unitPrice: _unitPrice, quantity, ...configured } = item;
  const line: OrderItem<CatalogModel> = { model: { source: 'catalog', ...configured, priceLines: [] }, quantity, unitPrice: 12, lineTotal: 24 };
  const first: PricingPreview = { digest: 'a'.repeat(64), items: [line], handlingFee: 5, total: 29, currency: 'USD' };
  const next: PricingPreview = { ...first, digest: 'b'.repeat(64), items: [{ ...line, unitPrice: 15, lineTotal: 30 }], handlingFee: 6, total: 36 };
  const preview = vi.spyOn(api, 'previewOrder').mockResolvedValueOnce(first).mockResolvedValueOnce(next);
  const create = vi.spyOn(api, 'createOrder').mockRejectedValueOnce(new ApiError(409, 'Price changed again.'));
  const container = document.createElement('div');
  const mounted = createRoot(container);
  const placed = vi.fn();
  const submit = () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  try {
    await act(async () => mounted.render(<CheckoutForm items={[item]} onPlaced={placed} onCancel={vi.fn()} />));
    await act(async () => { submit(); });
    expect(create).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Price changed:');
    expect(container.textContent).toContain('Handling fee per order: $5.00');
    expect(container.textContent).toContain('Total: $29.00');
    await act(async () => { submit(); });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ pricingDigest: first.digest }));
    expect(placed).not.toHaveBeenCalled();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Handling fee per order: $6.00');
    expect(container.textContent).toContain('Total: $36.00');
    expect(container.textContent).toContain('Confirm and place order');
  } finally {
    await act(async () => mounted.unmount());
    preview.mockRestore(); create.mockRestore(); vi.unstubAllGlobals();
  }
});
