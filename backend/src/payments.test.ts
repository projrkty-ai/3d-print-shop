import { describe, expect, it } from 'vitest';
import { createPaymentPlaceholder } from './payments';

describe('payment placeholder', () => {
  it('records USD in integer minor units without claiming payment', () => {
    expect(createPaymentPlaceholder(12.34, 'USD', '2026-01-01T00:00:00.000Z')).toEqual({
      status: 'not_tracked', provider: null, amountMinor: 1234, currency: 'USD',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(createPaymentPlaceholder(0, 'USD', '').amountMinor).toBe(0);
  });

  it('rejects unsupported currencies and invalid amounts', () => {
    expect(() => createPaymentPlaceholder(1, 'JPY', '')).toThrow('Unsupported payment currency');
    for (const amount of [-1, -0.001, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
      expect(() => createPaymentPlaceholder(amount, 'USD', '')).toThrow('Invalid payment amount');
    }
  });
});
