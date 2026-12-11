import { t } from '../i18n';
import type {
  CatalogPricing, EmailImportedLogEntry, EmailSentLogEntry, EmailTemplate, EmailTemplatesResponse, ItemReview, LogEntry, MailDelivery,
  MeasurementsInput, MediaLibrary, MeshFormat, ModeratedReview, Order, OrderReport, OrderSource, OrderStatus, OrderSummary, PricingSettings,
  PrinterInput, PrinterModelInput, PrinterModelTemplate, PrinterModelWithPrinters, PrinterQueue, PrinterWithModel, PrintSettings, Product,
  AdminProjectProduct, StatusEmailPreview,
} from '../types';
import { API_BASE_URL, resolveAssetUrl } from './urls';
import type { ManufacturingPackage, WorkflowActionInput } from '../../../shared/domain/orderWorkflow';

/** What the admin sends when creating or updating a product; the server manages id and timestamps. */
export type ProductBody = Omit<Product, 'id' | 'createdAt' | 'updatedAt' | 'catalogPricing'>;

export function toProductBody({ id: _id, createdAt: _c, updatedAt: _u, catalogPricing: _pricing, ...body }: Product): ProductBody {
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

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const response = await send(method, path, options);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/** Sends an authenticated request and turns error responses into `ApiError`s. */
async function send(method: string, path: string, { json, body, headers }: RequestOptions = {}): Promise<Response> {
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
  return response;
}

const productPath = (id: string) => `/products/${encodeURIComponent(id)}`;
const orderPath = (id: string) => `/orders/${encodeURIComponent(id)}`;

/** The printer whose queue an order joins (status `queued`), and how long it prints (omitted: measured). */
export interface QueueInput {
  printerId: string;
  printMinutes?: number;
}

/** Status-change email options of an order update: send the status template, with an optional message ({{note}}). */
export interface Notification {
  notify?: boolean;
  note?: string;
}

/** Fields of an order update; only those sent change. */
export interface OrderChanges extends Notification {
  status?: OrderStatus;
  adminNote?: string;
  /** An empty value removes the link. */
  trackingUrl?: string;
  /** The quoted price; null withdraws it. */
  price?: number | null;
  queue?: QueueInput;
  /** A status change outside the usual way, which needs a reason. */
  correction?: boolean;
  /** Why the status changes: kept in the order's history, never shown to the customer. */
  reason?: string;
  /** The revision the changes are based on; the server refuses them when the order changed since. */
  revision?: number;
}

const projectProductPath = (id: string) => `/project-products/${encodeURIComponent(id)}`;
const printerPath = (id: string) => `/printers/${encodeURIComponent(id)}`;
const printerModelPath = (id: string) => `/printer-models/${encodeURIComponent(id)}`;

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
  getCatalogPricing: () => request<CatalogPricing>('GET', '/settings/catalog-pricing'),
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
  /** Shop texture images are public media files too; the original is kept at full resolution for printing. */
  uploadTextureImage: (file: File) =>
    request<{ url: string }>('POST', '/media-files', {
      body: file, headers: { 'Content-Type': 'application/octet-stream' },
    }),
  listMedia: () => request<MediaLibrary>('GET', '/media-files'),

  logoutAdmin: () => request<void>('POST', '/admin/logout'),
  /** Every order, newest first, optionally of one status and one model source. */
  listOrders: async ({ status, source }: { status?: OrderStatus; source?: OrderSource } = {}) => {
    const params = new URLSearchParams({ view: 'summary', ...(status && { status }), ...(source && { source }) });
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
  /** The same processing for every order: status, notes, tracking link and, for orders that need a quote, the price. */
  updateOrder: (id: string, changes: OrderChanges) => request<Order>('PATCH', orderPath(id), { json: changes }),
  orderWorkflow: (id: string, action: WorkflowActionInput & { revision: number }) =>
    request<Order>('POST', `${orderPath(id)}/workflow`, { json: action }),
  manufacturingPackage: (id: string, remakeId?: string) =>
    request<ManufacturingPackage>('GET', `${orderPath(id)}${remakeId ? `/remakes/${encodeURIComponent(remakeId)}` : ''}/package`),
  /** Takes the order out of its printer's queue, back to its status before queueing. */
  removeFromQueue: (id: string, { notify = false }: { notify?: boolean } = {}) =>
    request<Order>('DELETE', `${orderPath(id)}/print-job${notify ? '?notify=true' : ''}`),
  deleteOrder: (id: string) => request<void>('DELETE', orderPath(id)),
  /** Stores the shop's measurements of one copy of an item (sliced or entered), priced by the server. */
  reviewOrderItem: (id: string, index: number, review: MeasurementsInput & { sliced?: ItemReview['sliced'] }, revision?: number) =>
    request<Order>('PUT', `${orderPath(id)}/items/${index}/review`, { json: { ...review, revision } }),
  /**
   * One of the order's external project files (by its id on the project's site), which the server
   * downloads from the site right now; the shop keeps no copy. `format` is null for files other than
   * STL and 3MF.
   */
  async downloadProjectFile(orderId: string, sourceFileId: string): Promise<ProjectFileDownload> {
    const response = await send('GET', `${orderPath(orderId)}/project-files/${encodeURIComponent(sourceFileId)}`);
    const format = response.headers.get('x-model-format');
    return {
      blob: new Blob([await response.arrayBuffer()], { type: 'application/octet-stream' }),
      fileName: dispositionFileName(response.headers.get('content-disposition')),
      format: format === 'stl' || format === '3mf' ? format : null,
    };
  },
  /** Customer files are private, so they are fetched with the admin key rather than linked directly. */
  async downloadOrderFile(orderId: string, fileId: string): Promise<Blob> {
    const response = await send('GET', `${orderPath(orderId)}/files/${encodeURIComponent(fileId)}`);
    return new Blob([await response.arrayBuffer()], { type: 'application/octet-stream' });
  },
  getPrintSettings: () => request<PrintSettings>('GET', '/print-settings'),

  /** An order's log book, newest first. */
  getLog: (id: string) => request<LogEntry[]>('GET', `${orderPath(id)}/log`),
  /** The status email a (possibly unsaved) status change would send. */
  previewStatusEmail: (id: string, input: { status: OrderStatus; note?: string; price?: number | null; queue?: QueueInput }) =>
    request<StatusEmailPreview>('POST', `${orderPath(id)}/email-preview`, { json: input }),
  /** Sends the admin's own email; resolves with the log entry, which records a failed delivery too. */
  sendMessage: (id: string, message: EmailTemplate) =>
    request<EmailSentLogEntry>('POST', `${orderPath(id)}/messages`, { json: message }),
  importEml: (id: string, file: File) =>
    request<EmailImportedLogEntry>('POST', `${orderPath(id)}/log/eml`, {
      body: file, headers: { 'Content-Type': 'application/octet-stream' },
    }),
  async downloadEml(id: string, entryId: string): Promise<Blob> {
    const response = await send('GET', `${orderPath(id)}/log/${encodeURIComponent(entryId)}/eml`);
    return new Blob([await response.arrayBuffer()], { type: 'message/rfc822' });
  },
  getEmailTemplates: () => request<EmailTemplatesResponse>('GET', '/email-templates'),
  updateEmailTemplates: (templates: Record<OrderStatus, EmailTemplate>) =>
    request<EmailTemplatesResponse>('PUT', '/email-templates', { json: { templates } }),
  getMailDelivery: () => request<MailDelivery>('GET', '/email-templates/delivery'),
  updatePrintSettings: (settings: Omit<PrintSettings, 'updatedAt'>) =>
    request<PrintSettings>('PUT', '/print-settings', { json: settings }),

  getPricing: () => request<PricingSettings>('GET', '/settings/pricing'),
  savePricing: (settings: Omit<PricingSettings, 'updatedAt'>) => request<PricingSettings>('PUT', '/settings/pricing', { json: settings }),

  listProjectProducts: () => request<AdminProjectProduct[]>('GET', '/project-products'),
  getProjectProduct: (id: string) => request<AdminProjectProduct>('GET', projectProductPath(id)),
  createProjectProduct: (body: { orderId: string; title: string; description: string; published: boolean }) =>
    request<AdminProjectProduct>('POST', '/project-products', { json: body }),
  updateProjectProduct: (
    id: string,
    changes: Partial<Pick<AdminProjectProduct, 'title' | 'description' | 'published' | 'measurements' | 'mesh' | 'model' | 'slicing' | 'scaling'>>,
  ) =>
    request<AdminProjectProduct>('PATCH', projectProductPath(id), { json: changes }),
  deleteProjectProduct: (id: string) => request<void>('DELETE', projectProductPath(id)),

  /** The printers warehouse: the shop's printers, sorted by name, each with its model. */
  listPrinters: () => request<PrinterWithModel[]>('GET', '/printers'),
  /** The printer's queue with estimated times. */
  getPrinterQueue: (id: string) => request<PrinterQueue>('GET', `${printerPath(id)}/queue`),
  createPrinter: (printer: PrinterInput) => request<PrinterWithModel>('POST', '/printers', { json: printer }),
  updatePrinter: (id: string, printer: PrinterInput) => request<PrinterWithModel>('PUT', printerPath(id), { json: printer }),
  deletePrinter: (id: string) => request<void>('DELETE', printerPath(id)),

  /** Printer models, sorted by name, each with its printers. */
  listPrinterModels: () => request<PrinterModelWithPrinters[]>('GET', '/printer-models'),
  /** Known printers a new model can start from. */
  listPrinterModelTemplates: () => request<PrinterModelTemplate[]>('GET', '/printer-models/templates'),
  createPrinterModel: (model: PrinterModelInput) => request<PrinterModelWithPrinters>('POST', '/printer-models', { json: model }),
  /** Changes the model for every printer of it. */
  updatePrinterModel: (id: string, model: PrinterModelInput) => request<PrinterModelWithPrinters>('PUT', printerModelPath(id), { json: model }),
  /** Refused (409) while printers use the model. */
  deletePrinterModel: (id: string) => request<void>('DELETE', printerModelPath(id)),
  /** Stores the model's slicer profiles (a ZIP), replacing any previous archive; resolves with the updated model. */
  uploadPrinterModelProfiles: (id: string, file: File) =>
    request<PrinterModelWithPrinters>('POST', `${printerModelPath(id)}/profiles`, {
      body: file,
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    }),
  /** Profile archives are private, so they are fetched with the admin key rather than linked directly. */
  async downloadPrinterModelProfiles(id: string): Promise<Blob> {
    const response = await send('GET', `${printerModelPath(id)}/profiles`);
    return new Blob([await response.arrayBuffer()], { type: 'application/zip' });
  },
  removePrinterModelProfiles: (id: string) => request<PrinterModelWithPrinters>('DELETE', `${printerModelPath(id)}/profiles`),
};

/** A model file of an external project, downloaded from its site through the server. */
export interface ProjectFileDownload {
  blob: Blob;
  /** The name the server sent, or null. */
  fileName: string | null;
  format: MeshFormat | null;
}

/** File name of a Content-Disposition header (`filename*=UTF-8''…` preferred). */
export function dispositionFileName(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim()) || null;
    } catch {
      // fall back to the plain name
    }
  }
  return /filename\s*=\s*"?([^";]+)"?/i.exec(header)?.[1]?.trim() || null;
}

/** Downloads an STL/3MF file for the preview (bundled demo files and uploads alike). */
export async function loadModelBuffer(url: string): Promise<ArrayBuffer> {
  const response = await fetch(resolveAssetUrl(url));
  // Single-page-app hosting answers unknown paths with index.html (200), so treat HTML as "not found".
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(t("Model file not found at {0} (HTTP {1}).", url, response.status));
  }
  return response.arrayBuffer();
}
