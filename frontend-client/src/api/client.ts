import { t } from '../i18n';
import type { OrderInput, PlacedOrder, PricingPreview, Product, ProductRating, ProductReview, SharedConfiguration, TrackedOrder } from '../types';
import { API_BASE_URL, resolveAssetUrl } from './urls';
import type { GuestActionInput, GuestOrderWorkflow } from '../../../shared/domain/orderWorkflow';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly details: string[] = []) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, t("Can't reach the shop server. Check your connection and try again."));
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string; details?: string[] } | null;
    throw new ApiError(response.status, payload?.error ?? t("Request failed (HTTP {value0}).", { value0: response.status }), payload?.details);
  }
  return await response.json() as T;
}

export const api = {
  listProducts: async () => {
    const products: Product[] = [];
    let cursor: string | undefined;
    do {
      const page: Product[] = await request<Product[]>('GET', `/products${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      products.push(...page);
      cursor = page.length === 100 ? page[page.length - 1].id : undefined;
    } while (cursor);
    return products;
  },
  createOrder: (order: OrderInput) => request<PlacedOrder>('POST', '/orders', order),
  previewOrder: (order: OrderInput) => request<PricingPreview>('POST', '/orders/preview', order),
  trackOrder: (number: string, token: string) => request<TrackedOrder>('POST', '/orders/track', { number, token }),
  orderWorkflow: (number: string, token: string, action: GuestActionInput & { revision: number }) =>
    request<GuestOrderWorkflow>('POST', '/orders/track/workflow', { ...action, number, token }),
  reorderItems: (number: string, token: string) =>
    request<OrderInput['items']>('POST', '/orders/track/reorder', { number, token }),
  listReviews: (productId: string) => request<ProductReview[]>('GET', `/reviews?productId=${encodeURIComponent(productId)}`),
  listRatings: async (productIds: string[]) => {
    const ratings: ProductRating[] = [];
    for (let offset = 0; offset < productIds.length; offset += 100) {
      ratings.push(...await request<ProductRating[]>('POST', '/reviews/ratings', { productIds: productIds.slice(offset, offset + 100) }));
    }
    return ratings;
  },
  submitReview: (review: { productId: string; number: string; token: string; author: string; rating: number; text: string }) =>
    request<{ id: string; status: 'pending' }>('POST', '/reviews', review),
  createSharedConfiguration: (configuration: SharedConfiguration) =>
    request<{ id: string; expiresAt: string }>('POST', '/shared-configurations', configuration),
  getSharedConfiguration: (id: string) =>
    request<SharedConfiguration>('GET', `/shared-configurations/${encodeURIComponent(id)}`),
};

export async function loadModelBuffer(url: string): Promise<ArrayBuffer> {
  const response = await fetch(resolveAssetUrl(url));
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(t("Model file not found at {value0} (HTTP {value1}).", { value0: url, value1: response.status }));
  }
  return response.arrayBuffer();
}
