import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { Readable } from 'node:stream';
import { printerNameKey } from '../domain/printers';
import type {
  EmailTemplates, LogEntry, ModeratedReview, Order, OrderSummary, PricingSettings, PrintSettings, Product, ProductReview, ProjectProduct, SharedConfiguration,
} from '../domain/types';
import {
  DuplicateCheckoutError, DuplicateNameError, DuplicateOrderNumberError, DuplicateProductIdError, DuplicateReviewError, FILE_ID,
  type CustomerFileStore, type FileStore, type NamedStore, type OrderFilter, type OrderStore, type PricedProduct, type ProductFilter, type ProductStore,
  type ReportedOrder, type ReviewStore, type SharedConfigurationStore, type Storage, type StoredFile,
} from './types';
import {
  isUnifiedOrder, orderSecrets, upgradeCatalogOrder, upgradeCustomOrder, upgradeLegacyProjectOrder, upgradeLogEntry, upgradeProductMesh, upgradeProjectProduct,
} from './upgrades';

/**
 * Documents are stored as JSON, exactly as the API returns them, next to indexed columns
 * for the fields the API filters and sorts on. Uploaded files are BLOBs in the same file.
 * Bump SCHEMA_VERSION and extend `migrate` when the table layout changes.
 */
const SCHEMA_VERSION = 7;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    published INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    mesh_url TEXT,
    document TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS products_created_at ON products (created_at);
  CREATE INDEX IF NOT EXISTS products_mesh_url ON products (mesh_url);

  -- Every order, whatever its models' source; schema 6 added \`source\` (print requests and project orders moved in).
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    document TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'catalog',
    -- Added in schema 7, apart from the document so they never reach a response.
    tracking_hash TEXT,
    checkout_key_hash TEXT,
    checkout_request_hash TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout ON orders (checkout_key_hash);
  CREATE INDEX IF NOT EXISTS orders_created_at ON orders (created_at DESC);
  CREATE INDEX IF NOT EXISTS orders_status_created_at ON orders (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS orders_source_created_at ON orders (source, created_at DESC);

  -- Added in schema 7: customers' reviews and shared configurations.
  CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    document TEXT NOT NULL,
    UNIQUE (order_id, product_id)
  );
  CREATE INDEX IF NOT EXISTS reviews_product ON reviews (product_id, status, created_at DESC);

  CREATE TABLE IF NOT EXISTS shared_configurations (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    document TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS shared_configurations_expires_at ON shared_configurations (expires_at);

  -- Added in schema 2. \`order_kind\` is always 'order' since schema 6.
  CREATE TABLE IF NOT EXISTS log_entries (
    id TEXT PRIMARY KEY,
    order_kind TEXT NOT NULL,
    order_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    message_id TEXT,
    document TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS log_entries_order ON log_entries (order_kind, order_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    document TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project_products (
    id TEXT PRIMARY KEY,
    published INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    document TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_products_created_at ON project_products (created_at DESC);

  -- Added in schema 5: the printers warehouse, printers and their models (name_key: the name lowercased, unique).
  CREATE TABLE IF NOT EXISTS printers (
    id TEXT PRIMARY KEY,
    name_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    document TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS printer_models (
    id TEXT PRIMARY KEY,
    name_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    document TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS files (
    bucket TEXT NOT NULL,
    id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    length INTEGER NOT NULL,
    metadata TEXT NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (bucket, id)
  );
`;

type Row = Record<string, SQLInputValue>;
const parse = <T>(row: Row | undefined): T | null => (row ? (JSON.parse(row.document as string) as T) : null);

function productColumns(product: Product) {
  return {
    id: product.id,
    published: product.published ? 1 : 0,
    created_at: product.createdAt,
    mesh_url: product.mesh?.url ?? null,
    document: JSON.stringify(product),
  };
}

/** Runs `run` in one transaction that other processes can't write in between. */
function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Conditions on a table's columns and JSON documents, with their named parameters. */
interface Where {
  sql: string;
  params: Record<string, SQLInputValue>;
}

function where(conditions: [sql: string, params?: Record<string, SQLInputValue>][]): Where {
  return {
    sql: conditions.map(([sql]) => `(${sql})`).join(' AND ') || 'TRUE',
    params: Object.assign({}, ...conditions.map(([, params]) => params ?? {})),
  };
}

/**
 * The rows matching the filter in `order`, whose tie-breaking last column makes every place unique,
 * after the row `after`; null when that row doesn't match.
 */
function pageOf<T>(
  db: DatabaseSync, table: 'orders' | 'products', filter: Where, { order, after, limit, read }:
  { order: { column: string; descending: boolean }; after?: string; limit: number; read: (row: Row) => T },
): { items: T[]; total: number } | null {
  const { column, descending } = order;
  let { sql, params } = filter;
  const total = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${sql}`).get(params)!.count as number;
  if (after !== undefined) {
    const cursor = db.prepare(`SELECT ${column} AS value, rowid FROM ${table} WHERE ${sql} AND id = :after`).get({ ...params, after });
    if (!cursor) return null;
    sql += ` AND (${column}, rowid) ${descending ? '<' : '>'} (:afterValue, :afterRow)`;
    params = { ...params, afterValue: cursor.value, afterRow: cursor.rowid };
  }
  const direction = descending ? 'DESC' : 'ASC';
  const rows = db.prepare(`SELECT document FROM ${table} WHERE ${sql} ORDER BY ${column} ${direction}, rowid ${direction} LIMIT :limit`)
    .all({ ...params, limit });
  return { items: rows.map(read), total };
}

function orderWhere({ status, source, search }: OrderFilter): Where {
  const text = ['number', "json_extract(document, '$.customer.name')", "json_extract(document, '$.customer.email')"];
  return where([
    ...(status ? [['status = :status', { status }]] as [string, Row][] : []),
    ...(source ? [['source = :source', { source }]] as [string, Row][] : []),
    ...(search ? [[text.map((value) => `instr(fold(${value}), fold(:search)) > 0`).join(' OR '), { search }]] as [string, Row][] : []),
  ]);
}

function orderSummary({ workflow: _workflow, items, ...order }: Order): OrderSummary {
  return {
    ...order,
    items: items.map((item) => {
      if (item.model.source !== 'catalog') return { ...item, model: item.model };
      const { customization: _customization, manufacturing: _manufacturing, ...model } = item.model;
      return { ...item, model };
    }),
  };
}

/** Orders: a JSON document per row with the number unique, the status and source indexed and the secrets apart. */
function orderStore(db: DatabaseSync): OrderStore {
  const statement = {
    insert: db.prepare(
      `INSERT INTO orders (id, number, status, source, created_at, document, tracking_hash, checkout_key_hash, checkout_request_hash)
       VALUES (:id, :number, :status, :source, :created_at, :document, :tracking_hash, :checkout_key_hash, :checkout_request_hash)`,
    ),
    get: db.prepare('SELECT document FROM orders WHERE id = ?'),
    byNumber: db.prepare('SELECT document, tracking_hash FROM orders WHERE number = ?'),
    byCheckout: db.prepare('SELECT document, checkout_request_hash FROM orders WHERE checkout_key_hash = ?'),
    update: db.prepare('UPDATE orders SET status = :status, document = :document WHERE id = :id'),
    delete: db.prepare('DELETE FROM orders WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS count FROM orders'),
    assetSourceUrls: db.prepare(`SELECT DISTINCT json_extract(asset.value, '$.sourceUrl') AS url
      FROM orders, json_each(orders.document, '$.items') AS item, json_each(item.value, '$.model.manufacturing.assets') AS asset
      WHERE json_extract(asset.value, '$.sourceUrl') IS NOT NULL`),
    productIds: db.prepare(`SELECT DISTINCT json_extract(item.value, '$.model.productId') AS id
      FROM orders, json_each(orders.document, '$.items') AS item WHERE json_extract(item.value, '$.model.source') = 'catalog'`),
    report: db.prepare(`SELECT created_at, status, json_extract(document, '$.currency') AS currency, json_extract(document, '$.price.total') AS total,
        (SELECT json_group_array(json_object('productId', json_extract(value, '$.model.productId'),
          'productName', json_extract(value, '$.model.productName'), 'quantity', json_extract(value, '$.quantity')))
          FROM json_each(document, '$.items') WHERE json_extract(value, '$.model.source') = 'catalog') AS products
      FROM orders WHERE (:from IS NULL OR created_at >= :from) AND (:before IS NULL OR created_at < :before) ORDER BY created_at, rowid`),
  };
  const newestFirst = { column: 'created_at', descending: true };
  const page: OrderStore['page'] = async (filter, options) =>
    pageOf(db, 'orders', orderWhere(filter), { ...options, order: newestFirst, read: (row) => parse<Order>(row)! });
  return {
    async insert(value, { trackingTokenHash, checkout } = {}) {
      try {
        statement.insert.run({
          id: value.id, number: value.number, status: value.status, source: value.source, created_at: value.createdAt, document: JSON.stringify(value),
          tracking_hash: trackingTokenHash ?? null, checkout_key_hash: checkout?.keyHash ?? null, checkout_request_hash: checkout?.requestHash ?? null,
        });
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed: orders\.number/.test(err.message)) throw new DuplicateOrderNumberError(value.number);
        if (err instanceof Error && /UNIQUE constraint failed: orders\.checkout_key_hash/.test(err.message)) throw new DuplicateCheckoutError();
        throw err;
      }
    },
    list: async ({ limit, ...filter }) => (await page(filter, { limit }))!.items,
    page,
    summaries: async (filter, options) =>
      pageOf(db, 'orders', orderWhere(filter), { ...options, order: newestFirst, read: (row) => orderSummary(parse<Order>(row)!) }),
    get: async (id) => parse<Order>(statement.get.get(id)),
    async findByNumber(number) {
      const row = statement.byNumber.get(number);
      return row ? { order: parse<Order>(row)!, ...(row.tracking_hash !== null && { trackingTokenHash: row.tracking_hash as string }) } : null;
    },
    async findByCheckout(keyHash) {
      const row = statement.byCheckout.get(keyHash);
      return row ? { order: parse<Order>(row)!, requestHash: row.checkout_request_hash as string } : null;
    },
    update: async (id, changes, expectedRevision) => transaction(db, () => {
      const existing = parse<Order>(statement.get.get(id));
      if (!existing || (expectedRevision !== undefined && (existing.workflow?.revision ?? null) !== expectedRevision)) return null;
      // Stringifying drops the fields set to undefined.
      const document = JSON.stringify({ ...existing, ...changes });
      const updated = JSON.parse(document) as Order;
      statement.update.run({ id, status: updated.status, document });
      return updated;
    }),
    delete: async (id) => statement.delete.run(id).changes > 0,
    count: async () => statement.count.get()!.count as number,
    assetSourceUrls: async () => statement.assetSourceUrls.all().map((row) => row.url as string),
    productIds: async () => statement.productIds.all().map((row) => row.id as string),
    report: async ({ from, before }) => statement.report.all({ from: from ?? null, before: before ?? null }).map((row): ReportedOrder => ({
      createdAt: row.created_at as string, status: row.status as Order['status'], currency: row.currency as string, total: row.total as number | null,
      products: JSON.parse(row.products as string) as ReportedOrder['products'],
    })),
  };
}

function productWhere({ published, search, category, engraving, texture, ids }: ProductFilter): Where {
  const text = ["json_extract(document, '$.name')", "json_extract(document, '$.category')"];
  return where([
    ...(published === undefined ? [] : [['published = :published', { published: published ? 1 : 0 }]] as [string, Row][]),
    ...(search ? [[text.map((value) => `instr(fold(${value}), fold(:search)) > 0`).join(' OR '), { search }]] as [string, Row][] : []),
    ...(category ? [["json_extract(document, '$.category') = :category", { category }]] as [string, Row][] : []),
    ...(engraving === undefined ? [] : [["json_extract(document, '$.engraving.enabled') = :engraving", { engraving: engraving ? 1 : 0 }]] as [string, Row][]),
    ...(texture === undefined ? [] : [["json_extract(document, '$.texture.enabled') = :texture", { texture: texture ? 1 : 0 }]] as [string, Row][]),
    ...(ids ? [['id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify(ids) }]] as [string, Row][] : []),
  ]);
}

function productStore(db: DatabaseSync): ProductStore {
  const statement = {
    list: db.prepare('SELECT document FROM products ORDER BY created_at, rowid'),
    listPublished: db.prepare('SELECT document FROM products WHERE published = 1 ORDER BY created_at, rowid'),
    get: db.prepare('SELECT document FROM products WHERE id = ?'),
    ids: db.prepare('SELECT id FROM products'),
    count: db.prepare('SELECT COUNT(*) AS count FROM products'),
    insert: db.prepare(
      'INSERT INTO products (id, published, created_at, mesh_url, document) VALUES (:id, :published, :created_at, :mesh_url, :document)',
    ),
    // An UPDATE keeps the rowid, and with it the product's place among equal creation times.
    replace: db.prepare(
      'UPDATE products SET published = :published, created_at = :created_at, mesh_url = :mesh_url, document = :document WHERE id = :id',
    ),
    delete: db.prepare('DELETE FROM products WHERE id = ?'),
    deleteAll: db.prepare('DELETE FROM products'),
    meshUrls: db.prepare('SELECT DISTINCT mesh_url FROM products WHERE mesh_url IS NOT NULL'),
    meshUrlUsed: db.prepare('SELECT 1 FROM products WHERE mesh_url = ? COLLATE NOCASE LIMIT 1'),
    media: db.prepare(`SELECT json_object('imageUrl', json_extract(document, '$.imageUrl'), 'description', json_extract(document, '$.description'),
      'gallery', json_extract(document, '$.gallery'), 'texture', json_extract(document, '$.texture')) AS document FROM products`),
  };
  return {
    list: async ({ publishedOnly = false } = {}) =>
      (publishedOnly ? statement.listPublished : statement.list).all().map((row) => parse<Product>(row)!),
    page: async (filter, { sort, after, limit }) => pageOf(db, 'products', productWhere(filter), {
      after, limit, order: { column: sort === 'name' ? "json_extract(document, '$.name')" : 'created_at', descending: false },
      read: (row) => parse<Product>(row)!,
    }),
    async priced(filter) {
      const { sql, params } = productWhere(filter);
      return db.prepare(`SELECT json_remove(document, '$.description', '$.gallery', '$.imageUrl') AS document FROM products WHERE ${sql}`)
        .all(params).map((row) => parse<PricedProduct>(row)!);
    },
    get: async (id) => parse<Product>(statement.get.get(id)),
    async getMany(ids) {
      return ids.flatMap((id) => {
        const found = parse<Product>(statement.get.get(id));
        return found ? [found] : [];
      });
    },
    ids: async () => statement.ids.all().map((row) => row.id as string),
    count: async () => statement.count.get()!.count as number,
    async insert(value) {
      try {
        statement.insert.run(productColumns(value));
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed: products\.id/.test(err.message)) throw new DuplicateProductIdError(value.id);
        throw err;
      }
    },
    async insertMany(values) {
      transaction(db, () => values.forEach((value) => statement.insert.run(productColumns(value))));
    },
    replace: async (value, expectedRevision) => transaction(db, () => {
      if (expectedRevision !== undefined) {
        const existing = parse<Product>(statement.get.get(value.id));
        if (!existing || (existing.revision ?? null) !== expectedRevision) return false;
      }
      return statement.replace.run(productColumns(value)).changes > 0;
    }),
    async delete(id) {
      const existing = parse<Product>(statement.get.get(id));
      if (existing) statement.delete.run(id);
      return existing;
    },
    async deleteAll() {
      statement.deleteAll.run();
    },
    meshUrls: async () => statement.meshUrls.all().map((row) => row.mesh_url as string),
    isMeshUrlUsed: async (url) => statement.meshUrlUsed.get(url) !== undefined,
    mediaReferences: async () => statement.media.all().map((row) => {
      const { gallery, ...product } = JSON.parse(row.document as string) as Pick<Product, 'description' | 'imageUrl' | 'texture'> & { gallery: Product['gallery'] | null };
      return { ...product, ...(gallery && { gallery }) };
    }),
  };
}

function reviewStore(db: DatabaseSync): ReviewStore {
  const statement = {
    insert: db.prepare('INSERT INTO reviews (id, order_id, product_id, status, created_at, document) VALUES (?, ?, ?, ?, ?, ?)'),
    approved: db.prepare("SELECT document FROM reviews WHERE product_id = ? AND status = 'approved' ORDER BY created_at DESC, id LIMIT ?"),
    ratings: db.prepare(`SELECT product_id, COUNT(*) AS count, AVG(json_extract(document, '$.rating')) AS average FROM reviews
      WHERE status = 'approved' AND product_id IN (SELECT value FROM json_each(?)) GROUP BY product_id`),
    list: db.prepare('SELECT document, status FROM reviews ORDER BY created_at DESC, id LIMIT ?'),
    setStatus: db.prepare('UPDATE reviews SET status = ? WHERE id = ? RETURNING document'),
    productIds: db.prepare('SELECT DISTINCT product_id FROM reviews'),
  };
  return {
    async insert({ orderId, status, ...review }) {
      try {
        statement.insert.run(review.id, orderId, review.productId, status, review.createdAt, JSON.stringify(review));
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed: reviews\.order_id/.test(err.message)) throw new DuplicateReviewError();
        throw err;
      }
    },
    approved: async (productId, limit) => statement.approved.all(productId, limit).map((row) => parse<ProductReview>(row)!),
    ratings: async (productIds) => statement.ratings.all(JSON.stringify(productIds)).map((row) => ({
      productId: row.product_id as string, count: row.count as number, average: row.average as number,
    })),
    list: async (limit) => statement.list.all(limit).map((row) => ({
      ...parse<ProductReview>(row)!, status: row.status as ModeratedReview['status'],
    })),
    async setStatus(id, status) {
      const review = parse<ProductReview>(statement.setStatus.get(status, id));
      return review && { ...review, status };
    },
    productIds: async () => statement.productIds.all().map((row) => row.product_id as string),
  };
}

function sharedConfigurationStore(db: DatabaseSync): SharedConfigurationStore {
  const statement = {
    removeExpired: db.prepare('DELETE FROM shared_configurations WHERE expires_at <= ?'),
    insert: db.prepare('INSERT INTO shared_configurations (id, product_id, expires_at, document) VALUES (?, ?, ?, ?)'),
    get: db.prepare('SELECT document FROM shared_configurations WHERE id = ? AND expires_at > ?'),
    productIds: db.prepare('SELECT DISTINCT product_id FROM shared_configurations'),
  };
  return {
    async insert(id, configuration, expiresAt) {
      statement.removeExpired.run(Date.now());
      statement.insert.run(id, configuration.productId, expiresAt.getTime(), JSON.stringify(configuration));
    },
    get: async (id, now = new Date()) => parse<SharedConfiguration>(statement.get.get(id, now.getTime())),
    productIds: async () => statement.productIds.all().map((row) => row.product_id as string),
  };
}

const tableExists = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

function projectProductStore(db: DatabaseSync): Storage['projectProducts'] {
  const statement = {
    list: db.prepare('SELECT document FROM project_products ORDER BY created_at DESC, rowid DESC'),
    listPublished: db.prepare('SELECT document FROM project_products WHERE published = 1 ORDER BY created_at DESC, rowid DESC'),
    get: db.prepare('SELECT document FROM project_products WHERE id = ?'),
    insert: db.prepare('INSERT INTO project_products (id, published, created_at, document) VALUES (:id, :published, :created_at, :document)'),
    replace: db.prepare('UPDATE project_products SET published = :published, document = :document WHERE id = :id'),
    delete: db.prepare('DELETE FROM project_products WHERE id = ?'),
  };
  const columns = (value: ProjectProduct) => ({
    id: value.id, published: value.published ? 1 : 0, created_at: value.createdAt, document: JSON.stringify(value),
  });
  return {
    list: async ({ publishedOnly = false } = {}) =>
      (publishedOnly ? statement.listPublished : statement.list).all().map((row) => parse<ProjectProduct>(row)!),
    get: async (id) => parse<ProjectProduct>(statement.get.get(id)),
    async insert(value) {
      statement.insert.run(columns(value));
    },
    replace: async (value) => {
      const { created_at: _createdAt, ...changed } = columns(value);
      return statement.replace.run(changed).changes > 0;
    },
    delete: async (id) => statement.delete.run(id).changes > 0,
  };
}

function settingsStore(db: DatabaseSync): Storage['settings'] {
  const get = db.prepare('SELECT document FROM settings WHERE key = ?');
  const put = db.prepare('INSERT INTO settings (key, document) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET document = excluded.document');
  return {
    getPricing: async () => parse<PricingSettings>(get.get('pricing')),
    async putPricing(value) {
      put.run('pricing', JSON.stringify(value));
    },
  };
}

/** Printers and printer models: a JSON document per row with the lowercased name unique. */
function namedStore<T extends { id: string; name: string; createdAt: string }>(db: DatabaseSync, table: 'printers' | 'printer_models'): NamedStore<T> {
  const statement = {
    list: db.prepare(`SELECT document FROM ${table}`),
    get: db.prepare(`SELECT document FROM ${table} WHERE id = ?`),
    insert: db.prepare(`INSERT INTO ${table} (id, name_key, created_at, document) VALUES (:id, :name_key, :created_at, :document)`),
    replace: db.prepare(`UPDATE ${table} SET name_key = :name_key, document = :document WHERE id = :id`),
    delete: db.prepare(`DELETE FROM ${table} WHERE id = ?`),
  };
  const columns = (value: T) => ({
    id: value.id, name_key: printerNameKey(value.name), created_at: value.createdAt, document: JSON.stringify(value),
  });
  const taken = new RegExp(`UNIQUE constraint failed: ${table}\\.name_key`);
  /** Translates the unique-name constraint into the store's error. */
  const uniquely = <R>(value: T, run: () => R): R => {
    try {
      return run();
    } catch (err) {
      if (err instanceof Error && taken.test(err.message)) throw new DuplicateNameError(value.name);
      throw err;
    }
  };
  return {
    list: async () => statement.list.all().map((row) => parse<T>(row)!).sort((a, b) => a.name.localeCompare(b.name)),
    get: async (id) => parse<T>(statement.get.get(id)),
    async insert(value) {
      uniquely(value, () => statement.insert.run(columns(value)));
    },
    replace: async (value) => {
      const { created_at: _createdAt, ...changed } = columns(value);
      return uniquely(value, () => statement.replace.run(changed).changes > 0);
    },
    async delete(id) {
      const existing = parse<T>(statement.get.get(id));
      if (existing) statement.delete.run(id);
      return existing;
    },
  };
}

type Bucket = 'modelFiles' | 'mediaFiles' | 'customerFiles' | 'mailFiles' | 'printerFiles' | 'orderAssets';

function fileStore(db: DatabaseSync, bucket: Bucket): FileStore {
  const insert = db.prepare('INSERT INTO files (bucket, id, file_name, length, metadata, data) VALUES (?, ?, ?, ?, ?, ?)');
  const select = db.prepare('SELECT id, file_name, length, metadata FROM files WHERE bucket = ? AND id = ?');
  const content = db.prepare('SELECT data FROM files WHERE bucket = ? AND id = ?');
  const remove = db.prepare('DELETE FROM files WHERE bucket = ? AND id = ?');
  const ids = db.prepare('SELECT id FROM files WHERE bucket = ? ORDER BY rowid');
  const list = db.prepare('SELECT id, file_name, length, metadata FROM files WHERE bucket = ? ORDER BY rowid');
  const stored = (row: Row): StoredFile => ({
    id: row.id as string, fileName: row.file_name as string, length: row.length as number,
    metadata: JSON.parse(row.metadata as string) as Record<string, unknown>,
  });
  return {
    async upload(fileName, data, metadata) {
      // Same 12-byte hex format as MongoDB ObjectIds, so file URLs look the same in either store.
      const id = randomBytes(12).toString('hex');
      insert.run(bucket, id, fileName, data.length, JSON.stringify(metadata), data);
      return id;
    },
    async find(id) {
      if (!FILE_ID.test(id)) return null;
      const row = select.get(bucket, id);
      return row ? stored(row) : null;
    },
    openDownloadStream(id) {
      const row = content.get(bucket, id);
      if (!row) return Readable.from([]).destroy(new Error(`File ${id} not found.`));
      const data = row.data as Uint8Array;
      return Readable.from([Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
    },
    async delete(id) {
      remove.run(bucket, id);
    },
    async ids() {
      return ids.all(bucket).map((row) => row.id as string);
    },
    list: async () => list.all(bucket).map(stored),
  };
}

function customerFileStore(db: DatabaseSync): CustomerFileStore {
  const bucket: Bucket = 'customerFiles';
  // Conditional update: of two concurrent claims, only one changes the row.
  const claim = db.prepare(
    `UPDATE files SET metadata = json_set(metadata, '$.orderId', ?)
     WHERE bucket = ? AND id = ? AND json_extract(metadata, '$.orderId') IS NULL`,
  );
  return {
    ...fileStore(db, bucket),
    async claim(id, orderId) {
      return FILE_ID.test(id) && claim.run(orderId, bucket, id).changes > 0;
    },
  };
}

/**
 * SQLite storage in one file (or `:memory:`), using Node's built-in `node:sqlite`
 * (Node.js 22.13+). Meant for local development and single-process installations.
 */
export function sqliteStorage(path: string): Storage {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error(`${path} was created by a newer version of this application (schema ${version}).`);
  }
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  const settingsColumns = db.prepare("PRAGMA table_info('settings')").all();
  if (settingsColumns.some((column) => column.name === 'id') && !settingsColumns.some((column) => column.name === 'key')) {
    db.exec('ALTER TABLE settings RENAME COLUMN id TO key');
  }
  // Schema 6: orders of every source share the orders table.
  if (tableExists(db, 'orders') && !db.prepare("PRAGMA table_info('orders')").all().some((column) => column.name === 'source')) {
    db.exec("ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT 'catalog'");
  }
  // Schema 7: hashes for guest tracking and repeated checkouts.
  if (tableExists(db, 'orders')) {
    const columns = db.prepare("PRAGMA table_info('orders')").all().map((column) => column.name);
    for (const column of ['tracking_hash', 'checkout_key_hash', 'checkout_request_hash']) {
      if (!columns.includes(column)) db.exec(`ALTER TABLE orders ADD COLUMN ${column} TEXT`);
    }
  }
  db.exec(SCHEMA);
  // SQLite's own lower() only knows ASCII letters.
  db.function('fold', { deterministic: true }, (value) => String(value ?? '').toLowerCase());

  const setting = {
    get: db.prepare('SELECT document FROM settings WHERE key = ?'),
    put: db.prepare('INSERT INTO settings (key, document) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET document = excluded.document'),
  };
  const log = {
    insert: db.prepare(
      'INSERT INTO log_entries (id, order_kind, order_id, created_at, message_id, document) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    list: db.prepare("SELECT document FROM log_entries WHERE order_kind = 'order' AND order_id = ? ORDER BY created_at DESC, rowid DESC"),
    get: db.prepare("SELECT document FROM log_entries WHERE order_kind = 'order' AND order_id = ? AND id = ?"),
    messageId: db.prepare("SELECT 1 FROM log_entries WHERE order_kind = 'order' AND order_id = ? AND message_id = ? LIMIT 1"),
    delete: db.prepare("DELETE FROM log_entries WHERE order_kind = 'order' AND order_id = ?"),
  };
  /**
   * Schema 6: catalog orders get the unified shape, and print requests (`custom_orders`) and project
   * orders (`project_orders`) move into `orders` — ids and numbers are kept, so log books, uploads
   * and links stay valid. Log entries lose their order kind. Safe to repeat.
   */
  function migrateOrders() {
    const saveOrder = db.prepare(`UPDATE orders SET status = :status, source = :source, document = :document,
      tracking_hash = coalesce(:tracking_hash, tracking_hash), checkout_key_hash = coalesce(:checkout_key_hash, checkout_key_hash),
      checkout_request_hash = coalesce(:checkout_request_hash, checkout_request_hash) WHERE id = :id`);
    const insertOrder = db.prepare(
      'INSERT OR IGNORE INTO orders (id, number, status, source, created_at, document) VALUES (:id, :number, :status, :source, :created_at, :document)',
    );
    const columns = (order: Order) => ({ id: order.id, status: order.status, source: order.source, document: JSON.stringify(order) });
    transaction(db, () => {
      for (const row of db.prepare('SELECT document FROM orders').all()) {
        const document = JSON.parse(row.document as string) as Record<string, unknown>;
        if (isUnifiedOrder(document)) continue;
        const { trackingTokenHash, checkout } = orderSecrets(document);
        saveOrder.run({
          ...columns(upgradeCatalogOrder(document)), tracking_hash: trackingTokenHash ?? null,
          checkout_key_hash: checkout?.keyHash ?? null, checkout_request_hash: checkout?.requestHash ?? null,
        });
      }
      for (const [table, upgrade] of [['custom_orders', upgradeCustomOrder], ['project_orders', upgradeLegacyProjectOrder]] as const) {
        if (!tableExists(db, table)) continue;
        for (const row of db.prepare(`SELECT document FROM ${table}`).all()) {
          const order = upgrade(JSON.parse(row.document as string) as Record<string, unknown>);
          insertOrder.run({ ...columns(order), number: order.number, created_at: order.createdAt });
        }
        db.exec(`DROP TABLE ${table}`);
      }
      const saveEntry = db.prepare("UPDATE log_entries SET order_kind = 'order', document = ? WHERE id = ?");
      for (const row of db.prepare("SELECT id, document FROM log_entries WHERE order_kind != 'order' OR document LIKE '%\"orderKind\"%'").all()) {
        const entry = JSON.parse(row.document as string) as Record<string, unknown>;
        saveEntry.run(JSON.stringify(upgradeLogEntry(entry) ?? entry), row.id as string);
      }
    });
  }

  return {
    kind: 'sqlite',
    description: path === ':memory:' ? 'SQLite (in memory)' : `SQLite database ${path}`,
    products: productStore(db),
    orders: orderStore(db),
    reviews: reviewStore(db),
    sharedConfigurations: sharedConfigurationStore(db),
    orderAssets: fileStore(db, 'orderAssets'),
    projectProducts: projectProductStore(db),
    settings: settingsStore(db),
    modelFiles: fileStore(db, 'modelFiles'),
    mediaFiles: fileStore(db, 'mediaFiles'),
    customerFiles: customerFileStore(db),
    printSettings: {
      get: async () => parse<PrintSettings>(setting.get.get('printSettings')),
      async put(value) {
        setting.put.run('printSettings', JSON.stringify(value));
      },
    },
    emailTemplates: {
      get: async () => parse<EmailTemplates>(setting.get.get('emailTemplates')),
      async put(value) {
        setting.put.run('emailTemplates', JSON.stringify(value));
      },
    },
    logBook: {
      async insert(entry) {
        const messageId = 'messageId' in entry ? entry.messageId ?? null : null;
        log.insert.run(entry.id, 'order', entry.orderId, entry.createdAt, messageId, JSON.stringify(entry));
      },
      list: async (orderId) => log.list.all(orderId).map((row) => parse<LogEntry>(row)!),
      get: async (orderId, id) => parse<LogEntry>(log.get.get(orderId, id)),
      hasMessageId: async (orderId, messageId) => log.messageId.get(orderId, messageId) !== undefined,
      async deleteForOrder(orderId) {
        const entries = log.list.all(orderId).map((row) => parse<LogEntry>(row)!);
        log.delete.run(orderId);
        return entries;
      },
    },
    mailFiles: fileStore(db, 'mailFiles'),
    printers: namedStore(db, 'printers'),
    printerModels: namedStore(db, 'printer_models'),
    printerFiles: fileStore(db, 'printerFiles'),
    async prepare() {
      const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
      if (version > SCHEMA_VERSION) {
        throw new Error(`${path} was created by a newer version of this application (schema ${version}).`);
      }
      // Model files of products saved by earlier versions, and Print on Demand products with a price snapshot.
      const saveCatalogProduct = db.prepare('UPDATE products SET document = ? WHERE id = ?');
      const saveProduct = db.prepare('UPDATE project_products SET document = ? WHERE id = ?');
      transaction(db, () => {
        for (const row of db.prepare('SELECT id, document FROM products').all()) {
          const upgraded = upgradeProductMesh(parse<Product>(row)!);
          if (upgraded) saveCatalogProduct.run(JSON.stringify(upgraded), row.id);
        }
        for (const row of db.prepare('SELECT id, document FROM project_products').all()) {
          const measured = upgradeProjectProduct(JSON.parse(row.document as string) as Record<string, unknown>);
          const upgraded = upgradeProductMesh(measured ?? parse<ProjectProduct>(row)!) ?? measured;
          if (upgraded) saveProduct.run(JSON.stringify(upgraded), row.id);
        }
      });
      migrateOrders();
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    },
    async close() {
      if (db.isOpen) db.close();
    },
  };
}
