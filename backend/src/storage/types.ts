import type { Readable } from 'node:stream';
import type {
  EmailTemplates, LogEntry, ModeratedReview, Order, OrderSource, OrderStatus, OrderSummary, PricingSettings, Printer, PrinterModel, PrintSettings,
  Product, ProductRating, ProductReview, ProjectProduct, SharedConfiguration,
} from '../domain/types';
import type { ReportedOrder } from '../../../shared/domain/utils/orderReport';

export type { ReportedOrder };

/**
 * Persistence used by the API. MongoDB is the production store; SQLite lets the whole shop run
 * locally without a database server. Both implement exactly this contract (see storage.test.ts).
 */
export interface Storage {
  readonly kind: 'mongodb' | 'sqlite';
  /** Human-readable location for startup logs, without credentials. */
  readonly description: string;
  products: ProductStore;
  /** Every order, whatever its models' source (catalog, uploads, external projects, Print on Demand). */
  orders: OrderStore;
  /** Reviewed projects offered at a fixed price. */
  projectProducts: ProjectProductStore;
  /** Shop-wide settings documents, e.g. pricing rates. */
  settings: SettingsStore;
  /** Uploaded STL/3MF files. */
  modelFiles: FileStore;
  /** Uploaded description images and shop textures. */
  mediaFiles: FileStore;
  /** Model files customers uploaded for their orders. Private: never served publicly. */
  customerFiles: CustomerFileStore;
  /** Slicing profiles and filaments offered for customers' own models: one document, edited by the admin. */
  printSettings: PrintSettingsStore;
  /** Status changes and emails of every order. */
  logBook: LogBookStore;
  /** Original .eml files imported into log books. Private: downloaded by admins only. */
  mailFiles: FileStore;
  /** The email sent for each status: one document, edited by the admin. */
  emailTemplates: { get(): Promise<EmailTemplates | null>; put(templates: EmailTemplates): Promise<void> };
  /** The printers in the workshop (the printers warehouse). Each refers to a printer model. */
  printers: NamedStore<Printer>;
  /** Printer models: the plate size, colors and slicer profiles shared by all printers of a model. */
  printerModels: NamedStore<PrinterModel>;
  /** Slicer profile archives uploaded for printer models. Private: downloaded by admins only. */
  printerFiles: FileStore;
  /** Customers' reviews of delivered catalog products. */
  reviews: ReviewStore;
  /** Expiring links to a configured product. */
  sharedConfigurations: SharedConfigurationStore;
  /**
   * Files pinned to orders: the models and textures ordered products are made from, proofs and defect
   * pictures. Private: only part of manufacturing packages and an order's own workflow.
   */
  orderAssets: FileStore;
  /** Creates tables/indexes and upgrades documents saved by older versions. Safe to repeat. */
  prepare(): Promise<void>;
  close(): Promise<void>;
}

/** Which catalog products a list contains. */
export interface ProductFilter {
  published?: boolean;
  /** Part of the name or category, ignoring case. */
  search?: string;
  category?: string;
  engraving?: boolean;
  texture?: boolean;
  /** Only these products. */
  ids?: string[];
}

/** One page of a list with the number of all matching documents. */
export interface Page<T> {
  items: T[];
  total: number;
}

/** A product without its texts and pictures: enough to calculate its price. */
export type PricedProduct = Omit<Product, 'description' | 'gallery' | 'imageUrl'>;

/** Thrown by `ProductStore.insert` when the id is taken, so the route can derive another. */
export class DuplicateProductIdError extends Error {
  constructor(readonly productId: string) {
    super(`Product ${productId} already exists.`);
  }
}

export interface ProductStore {
  /** Oldest first (the catalog order). */
  list(filter?: { publishedOnly?: boolean }): Promise<Product[]>;
  /**
   * A page of the matching products, oldest first or by name, starting after the product `after`.
   * Null when `after` is not among them.
   */
  page(filter: ProductFilter, options: { sort: 'createdAt' | 'name'; after?: string; limit: number }): Promise<Page<Product> | null>;
  /** Every matching product without texts and pictures, for prices that follow the shop's current rates. */
  priced(filter: ProductFilter): Promise<PricedProduct[]>;
  get(id: string): Promise<Product | null>;
  getMany(ids: string[]): Promise<Product[]>;
  ids(): Promise<string[]>;
  count(): Promise<number>;
  /** Throws `DuplicateProductIdError` when the id is taken. */
  insert(product: Product): Promise<void>;
  insertMany(products: Product[]): Promise<void>;
  /**
   * Returns false when no product has this id or, with `expectedRevision`, when the stored product has
   * another revision (null: none yet). Checked and replaced atomically.
   */
  replace(product: Product, expectedRevision?: number | null): Promise<boolean>;
  /** Returns the deleted product, or null when it didn't exist. */
  delete(id: string): Promise<Product | null>;
  deleteAll(): Promise<void>;
  /** Model file URLs (`mesh.url`) referenced by any product. */
  meshUrls(): Promise<string[]>;
  /** Ignores case, like the ids of stored files. */
  isMeshUrlUsed(url: string): Promise<boolean>;
  /** Everything products show from the media library: pictures, galleries, descriptions and shop textures. */
  mediaReferences(): Promise<Pick<Product, 'description' | 'gallery' | 'imageUrl' | 'texture'>[]>;
}

/** Thrown by `OrderStore.insert` when the order number is taken, so checkout can draw another. */
export class DuplicateOrderNumberError extends Error {
  constructor(readonly orderNumber: string) {
    super(`Order number ${orderNumber} already exists.`);
  }
}

/** Thrown by `OrderStore.insert` when the checkout key already placed an order. */
export class DuplicateCheckoutError extends Error {
  constructor() {
    super('This checkout has already placed an order.');
  }
}

/** Kept next to an order and never returned with it. Only hashes: neither secret can be read back. */
export interface OrderSecrets {
  trackingTokenHash?: string;
  /** Recognizes retries of the checkout that placed this order. */
  checkout?: { keyHash: string; requestHash: string };
}

export interface OrderFilter {
  status?: OrderStatus;
  source?: OrderSource;
  /** Part of the number or the customer's name or email, ignoring case. */
  search?: string;
}

/** Changes to an order; a field set to undefined is removed. */
export type StoredOrderChanges = Partial<Omit<Order, 'id' | 'number' | 'source' | 'createdAt'>>;

/** Whole order documents, listed newest first. Secrets are stored apart and only leave through `findByNumber` and `findByCheckout`. */
export interface OrderStore {
  /** Throws `DuplicateOrderNumberError` or `DuplicateCheckoutError` when the number or the checkout key is taken. */
  insert(order: Order, secrets?: OrderSecrets): Promise<void>;
  /** Newest first; orders of the same moment in reverse insertion order. */
  list(filter: OrderFilter & { limit: number }): Promise<Order[]>;
  /** A page starting after the order `after`; null when that order is not among the matching ones. */
  page(filter: OrderFilter, options: { after?: string; limit: number }): Promise<Page<Order> | null>;
  /** The same without configurations, pinned files and workflow records, which make orders several megabytes. */
  summaries(filter: OrderFilter, options: { after?: string; limit: number }): Promise<Page<OrderSummary> | null>;
  get(id: string): Promise<Order | null>;
  /** The order with the hash of its tracking token, to check a guest's code. */
  findByNumber(number: string): Promise<{ order: Order; trackingTokenHash?: string } | null>;
  findByCheckout(keyHash: string): Promise<{ order: Order; requestHash: string } | null>;
  /**
   * Returns the updated order, or null when it didn't exist or, with `expectedRevision`, when its
   * workflow has another revision (null: no workflow yet). Checked and updated atomically. Number,
   * source and creation time never change.
   */
  update(id: string, changes: StoredOrderChanges, expectedRevision?: number | null): Promise<Order | null>;
  /** Returns false when it didn't exist. */
  delete(id: string): Promise<boolean>;
  count(): Promise<number>;
  /** Where the files pinned to orders came from (URLs of uploaded models and shop textures). */
  assetSourceUrls(): Promise<string[]>;
  /** Ids of every catalog product ever ordered. */
  productIds(): Promise<string[]>;
  /** Orders created from `from` (inclusive) to `before` (exclusive), oldest first. */
  report(range: { from?: string; before?: string }): Promise<ReportedOrder[]>;
}

/** Thrown by `ReviewStore.insert`: one review per product and order. */
export class DuplicateReviewError extends Error {
  constructor() {
    super('This order already has a review of the product.');
  }
}

export interface ReviewStore {
  /** Throws `DuplicateReviewError` when the order already has a review of the product. */
  insert(review: ModeratedReview & { orderId: string }): Promise<void>;
  /** Approved reviews of a product, newest first. */
  approved(productId: string, limit: number): Promise<ProductReview[]>;
  /** Count and average of the approved reviews, for the products that have any. */
  ratings(productIds: string[]): Promise<ProductRating[]>;
  /** Every review for moderation, newest first. */
  list(limit: number): Promise<ModeratedReview[]>;
  /** Null when no review has this id. */
  setStatus(id: string, status: ModeratedReview['status']): Promise<ModeratedReview | null>;
  productIds(): Promise<string[]>;
}

export interface SharedConfigurationStore {
  insert(id: string, configuration: SharedConfiguration, expiresAt: Date): Promise<void>;
  /** Null for unknown and expired links; expired ones are deleted in time. */
  get(id: string, now?: Date): Promise<SharedConfiguration | null>;
  productIds(): Promise<string[]>;
}

/** Thrown by `NamedStore.insert` and `replace` when another document already has the name (ignoring case). */
export class DuplicateNameError extends Error {
  constructor(readonly name: string) {
    super(`The name ${name} is already taken.`);
  }
}

/** Documents with a unique name (ignoring case and surrounding whitespace), e.g. printers and printer models. */
export interface NamedStore<T extends { id: string; name: string }> {
  /** Sorted by name. */
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  /** Throws `DuplicateNameError` when the name is taken. */
  insert(document: T): Promise<void>;
  /** Returns false when no document has this id. Throws `DuplicateNameError` when the new name is taken. */
  replace(document: T): Promise<boolean>;
  /** Returns the deleted document, or null when it didn't exist. */
  delete(id: string): Promise<T | null>;
}

export interface PrintSettingsStore {
  /** Null until seeded or saved. */
  get(): Promise<PrintSettings | null>;
  /** Stores the whole document, replacing any previous one. */
  put(settings: PrintSettings): Promise<void>;
}

export interface LogBookStore {
  insert(entry: LogEntry): Promise<void>;
  /** Newest first; entries with the same time in reverse insertion order. */
  list(orderId: string): Promise<LogEntry[]>;
  get(orderId: string, id: string): Promise<LogEntry | null>;
  /** Whether the order's log already holds an email with this Message-ID (sent or imported). */
  hasMessageId(orderId: string, messageId: string): Promise<boolean>;
  /** Deletes the order's log and returns the deleted entries (to release their files). */
  deleteForOrder(orderId: string): Promise<LogEntry[]>;
}

export interface ProjectProductStore {
  /** Newest first. */
  list(filter?: { publishedOnly?: boolean }): Promise<ProjectProduct[]>;
  get(id: string): Promise<ProjectProduct | null>;
  insert(product: ProjectProduct): Promise<void>;
  /** Returns false when no product has this id. */
  replace(product: ProjectProduct): Promise<boolean>;
  /** Returns false when the product didn't exist. */
  delete(id: string): Promise<boolean>;
}

/** One JSON document per settings key. */
export interface SettingsStore {
  getPricing(): Promise<PricingSettings | null>;
  putPricing(settings: PricingSettings): Promise<void>;
}

/** Ids are 24 lowercase hex characters (MongoDB ObjectId format), so stored URLs work with either store. */
export const FILE_ID = /^[0-9a-f]{24}$/;

export interface StoredFile {
  id: string;
  fileName: string;
  length: number;
  metadata: Record<string, unknown>;
}

export interface FileStore {
  /** Stores the file and returns its new id. */
  upload(fileName: string, data: Buffer, metadata: Record<string, unknown>): Promise<string>;
  /** Null for unknown or malformed ids. */
  find(id: string): Promise<StoredFile | null>;
  /** Contents of a file that `find` returned. */
  openDownloadStream(id: string): Readable;
  /** Does nothing when the file is already gone. */
  delete(id: string): Promise<void>;
  ids(): Promise<string[]>;
  /** Every stored file with its metadata, oldest first. `metadata.uploadedAt` is filled in when only the database knows it. */
  list(): Promise<StoredFile[]>;
}

/**
 * Customer uploads are stored before the order is placed. Placing it claims them for the order
 * (recorded as `metadata.orderId`), so each file belongs to at most one order and files that were
 * never claimed can be cleaned up.
 */
export interface CustomerFileStore extends FileStore {
  /** Atomically records the owning request; false when the file is missing or already claimed. */
  claim(id: string, orderId: string): Promise<boolean>;
}
