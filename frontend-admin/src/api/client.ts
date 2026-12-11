import { t } from '../i18n';
import type { MediaLibrary, ModeratedReview, Order, OrderReport, OrderStatus, OrderSummary, Product } from '../types';
import { API_BASE_URL, resolveAssetUrl } from './urls';
import type { ManufacturingPackage, WorkflowActionInput } from '../../../shared/domain/orderWorkflow';

/** What the admin sends when creating or updating a product; the server manages id and timestamps. */
export type ProductBody = Omit<Product, 'id' | 'createdAt' | 'updatedAt'>;

export function toProductBody({ id: _id, createdAt: _c, updatedAt: _u, ...body }: Product): ProductBody {
  return body;
}

/** An error response from the API: `message` is safe to show, `details` lists specific problems. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

const TOKEN_KEY = 'printforge.adminToken';
let memoryToken: string | null | undefined;

/** Kept for the browser tab's lifetime only, so a shared computer doesn't stay signed in. */
export function getAdminToken(): string | null {
  if (memoryToken !== undefined) return memoryToken;
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAdminToken(token: string | null) {
  memoryToken = token;
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
    memoryToken = undefined;
  } catch {
    // Storage unavailable: the token lasts until the page is reloaded.
  }
}

interface RequestOptions {
  json?: object;
  body?: BodyInit;
  headers?: Record<string, string>;
}

async function request<T>(method: string, path: string, { json, body, headers }: RequestOptions = {}): Promise<T> {
  const token = getAdminToken();
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      credentials: 'include',
      headers: {
        ...(json !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : body,
    });
  } catch {
    throw new ApiError(0, t("Can't reach the shop server. Check your connection and try again."));
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string; details?: string[] } | null;
    throw new ApiError(response.status, payload?.error ?? t("Request failed (HTTP {0}).", response.status), payload?.details);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const productPath = (id: string) => `/products/${encodeURIComponent(id)}`;
const orderPath = (id: string) => `/orders/${encodeURIComponent(id)}`;

export const api = {
  /** Checks a token before it is stored. */
  async isValidAdminToken(token: string): Promise<boolean> {
    // Without cookies: a session left over in this browser must not vouch for a wrong key.
    const session = await fetch(`${API_BASE_URL}/admin/session`, { credentials: 'omit', headers: { Authorization: `Bearer ${token}` } });
    if (session.status === 401) return false;
    if (!session.ok) throw new ApiError(session.status, t("The server could not check the key (HTTP {0}).", session.status));
    await fetch(`${API_BASE_URL}/admin/login`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    }).catch(() => undefined);
    return true;
  },

  listProducts: async (search?: string) => {
    const params = new URLSearchParams();
    if (search?.trim()) params.set('search', search.trim());
    const products: Product[] = [];
    let cursor: string | undefined;
    do {
      if (cursor) params.set('cursor', cursor);
      const page: Product[] = await request<Product[]>('GET', `/products${params.size ? `?${params}` : ''}`);
      products.push(...page);
      cursor = page.length === 100 ? page[page.length - 1].id : undefined;
    } while (cursor);
    return products;
  },
  createProduct: (product: ProductBody) => request<Product>('POST', '/products', { json: product }),
  getProduct: (id: string) => request<Product>('GET', productPath(id)),
  updateProduct: (id: string, product: ProductBody) =>
    request<Product>('PUT', productPath(id), { json: { ...product, revision: product.revision ?? 1 } }),
  deleteProduct: (id: string) => request<void>('DELETE', productPath(id)),

  uploadModelFile: (file: File) =>
    request<{ url: string }>('POST', '/model-files', {
      body: file,
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    }),
  uploadDescriptionImage: (file: File) =>
    request<{ url: string }>('POST', '/media-files', {
      body: file, headers: { 'Content-Type': 'application/octet-stream' },
    }),
  listMedia: () => request<MediaLibrary>('GET', '/media-files'),

  logoutAdmin: () => request<void>('POST', '/admin/logout'),
  listOrders: async (status?: OrderStatus, search?: string) => {
    const params = new URLSearchParams({ view: 'summary' });
    if (status) params.set('status', status);
    if (search?.trim()) params.set('search', search.trim());
    const orders: OrderSummary[] = [];
    let cursor: string | undefined;
    do {
      if (cursor) params.set('cursor', cursor);
      const page: OrderSummary[] = await request<OrderSummary[]>('GET', `/orders?${params}`);
      orders.push(...page);
      cursor = page.length === 500 ? page[page.length - 1].id : undefined;
    } while (cursor);
    return orders;
  },
  getOrder: (id: string) => request<Order>('GET', orderPath(id)),
  getOrderReport: (from: string, to: string) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return request<OrderReport>('GET', `/reports/orders${params.size ? `?${params}` : ''}`);
  },
  listReviews: () => request<ModeratedReview[]>('GET', '/reviews/moderation'),
  moderateReview: (id: string, status: 'approved' | 'rejected') =>
    request<ModeratedReview>('PATCH', `/reviews/${encodeURIComponent(id)}`, { json: { status } }),
  updateOrder: (id: string, changes: Partial<Pick<Order, 'status' | 'adminNote' | 'trackingUrl'>> & { revision: number; correction?: boolean; note?: string }) =>
    request<Order>('PATCH', orderPath(id), { json: changes }),
  orderWorkflow: (id: string, action: WorkflowActionInput & { revision: number }) =>
    request<Order>('POST', `${orderPath(id)}/workflow`, { json: action }),
  manufacturingPackage: (id: string, remakeId?: string) =>
    request<ManufacturingPackage>('GET', `${orderPath(id)}${remakeId ? `/remakes/${encodeURIComponent(remakeId)}` : ''}/package`),
  deleteOrder: (id: string) => request<void>('DELETE', orderPath(id)),
};

/** Downloads an STL/3MF file for the preview (bundled demo files and uploads alike). */
export async function loadModelBuffer(url: string): Promise<ArrayBuffer> {
  const response = await fetch(resolveAssetUrl(url));
  // Single-page-app hosting answers unknown paths with index.html (200), so treat HTML as "not found".
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(t("Model file not found at {0} (HTTP {1}).", url, response.status));
  }
  return response.arrayBuffer();
}
