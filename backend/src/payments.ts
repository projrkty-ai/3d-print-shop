import type { PaymentPlaceholder } from './domain/types';

/** Provider-specific data stays inside an adapter, not in checkout or fulfilment. */
export interface PaymentProvider {
  readonly id: string;
  createPayment(request: {
    orderId: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<{ providerPaymentId: string; redirectUrl?: string }>;
  verifyWebhook(request: {
    rawBody: Uint8Array;
    headers: Readonly<Record<string, string | string[] | undefined>>;
  }): Promise<{
    eventId: string;
    providerPaymentId: string;
    type: string;
  }>;
  refund(request: {
    providerPaymentId: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<{ providerRefundId: string }>;
}

/** Current checkout uses USD only. No provider is called or payment inferred. */
export function createPaymentPlaceholder(total: number, currency: string, createdAt: string): PaymentPlaceholder {
  if (currency !== 'USD') throw new Error(`Unsupported payment currency: ${currency}`);
  if (!Number.isFinite(total) || total < 0) throw new Error('Invalid payment amount');
  const amountMinor = Math.round(total * 100);
  if (!Number.isSafeInteger(amountMinor)) throw new Error('Invalid payment amount');
  return { status: 'not_tracked', provider: null, amountMinor, currency, createdAt };
}
