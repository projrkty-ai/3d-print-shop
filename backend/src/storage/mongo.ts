import { GridFSBucket, MongoClient, MongoServerError, ObjectId, type Collection, type Db, type Document, type Filter, type GridFSFile } from 'mongodb';
import { printerNameKey } from '../domain/printers';
import type {
  EmailTemplates, LogEntry, ModeratedReview, Order, OrderSummary, PricingSettings, Printer, PrinterModel, PrintSettings, Product, ProductRating, ProductReview,
  ProjectProduct, SharedConfiguration,
} from '../domain/types';
import {
  DuplicateCheckoutError, DuplicateNameError, DuplicateOrderNumberError, DuplicateProductIdError, DuplicateReviewError, FILE_ID,
  type CustomerFileStore, type FileStore, type NamedStore, type OrderFilter, type OrderStore, type PricedProduct, type ProductFilter, type ProductStore,
  type ReportedOrder, type ReviewStore, type SharedConfigurationStore, type Storage, type StoredFile,
} from './types';
import {
  isUnifiedOrder, orderSecrets, upgradeCatalogOrder, upgradeCustomOrder, upgradeLegacyProjectOrder, upgradeLogEntry, upgradeProductMesh, upgradeProjectProduct,
} from './upgrades';

/** Documents carry their own string `id`; Mongo's `_id` never leaves the server. */
const withoutMongoId = { projection: { _id: 0 } } as const;
/** Documents with optional fields: "undefined" means absent, not null. */
const documents = { ignoreUndefined: true } as const;

/** Whether the error reports a taken value of the unique index on `field`. */
const isDuplicate = (err: unknown, field: string) => err instanceof MongoServerError && err.code === 11000 && err.keyPattern?.[field] !== undefined;

const containing = (text: string) => ({ $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' });

/**
 * The documents matching the filter sorted by `field` (then in insertion order), after the document
 * `after`; null when that one doesn't match.
 */
async function pageOf<T>(
  collection: Collection<Document>, filter: Filter<Document>,
  { field, direction, after, limit, projection }: { field: string; direction: 1 | -1; after?: string; limit: number; projection: Document },
): Promise<{ items: T[]; total: number } | null> {
  const total = await collection.countDocuments(filter);
  let pageFilter = filter;
  if (after !== undefined) {
    const cursor = await collection.findOne({ $and: [filter, { id: after }] }, { projection: { [field]: 1 } });
    if (!cursor) return null;
    const beyond = direction === 1 ? '$gt' : '$lt';
    pageFilter = { $and: [filter, { $or: [
      { [field]: { [beyond]: cursor[field] } },
      { [field]: cursor[field], _id: { [beyond]: cursor._id } },
    ] }] };
  }
  const items = await collection.find(pageFilter, { projection }).sort({ [field]: direction, _id: direction }).limit(limit).toArray();
  return { items: items as unknown as T[], total };
}

function gridFsStore(bucket: GridFSBucket): FileStore {
  const objectId = (id: string) => (FILE_ID.test(id) ? new ObjectId(id) : null);
  const stored = (file: GridFSFile): StoredFile => ({
    id: file._id.toHexString(), fileName: file.filename, length: file.length, metadata: file.metadata ?? {},
  });
  return {
    async upload(fileName, data, metadata) {
      const upload = bucket.openUploadStream(fileName, { metadata });
      await new Promise<void>((resolve, reject) => {
        upload.once('finish', () => resolve());
        upload.once('error', reject);
        upload.end(data);
      });
      return upload.id.toHexString();
    },
    async find(id) {
      const _id = objectId(id);
      const [file] = _id ? await bucket.find({ _id }).toArray() : [];
      return file ? stored(file) : null;
    },
    openDownloadStream: (id) => bucket.openDownloadStream(new ObjectId(id)),
    async delete(id) {
      const _id = objectId(id);
      if (!_id) return;
      await bucket.delete(_id).catch((err: unknown) => {
        // Already gone (e.g. deleted concurrently) is fine.
        if (!(err instanceof Error && /not found/i.test(err.message))) throw err;
      });
    },
    async ids() {
      return (await bucket.find({}, { projection: { _id: 1 } }).toArray()).map((file) => file._id.toHexString());
    },
    async list() {
      return (await bucket.find({}).sort({ uploadDate: 1, _id: 1 }).toArray()).map((file) => ({
        ...stored(file), metadata: { uploadedAt: file.uploadDate.toISOString(), ...file.metadata },
      }));
    },
  };
}

/** GridFS keeps file metadata in `<bucket>.files`; claiming updates it in place. */
function customerFileStore(db: Db, bucketName: string): CustomerFileStore {
  const bucket = new GridFSBucket(db, { bucketName });
  const files = db.collection(`${bucketName}.files`);
  return {
    ...gridFsStore(bucket),
    async claim(id, orderId) {
      if (!FILE_ID.test(id)) return false;
      const result = await files.updateOne(
        { _id: new ObjectId(id), 'metadata.orderId': { $exists: false } },
        { $set: { 'metadata.orderId': orderId } },
      );
      return result.modifiedCount > 0;
    },
  };
}

const ORDER_PROJECTION = { _id: 0, trackingTokenHash: 0, checkout: 0 } as const;
const SUMMARY_PROJECTION = { ...ORDER_PROJECTION, workflow: 0, 'items.model.customization': 0, 'items.model.manufacturing': 0 } as const;

function orderQuery({ status, source, search }: OrderFilter): Filter<Document> {
  return {
    ...(status && { status }), ...(source && { source }),
    ...(search && { $or: [{ number: containing(search) }, { 'customer.name': containing(search) }, { 'customer.email': containing(search) }] }),
  };
}

/** Orders: whole documents with a unique number and an indexed status and source. Their secrets are fields no query returns. */
function orderStore(collection: Collection<Document>): OrderStore {
  const page: OrderStore['page'] = (filter, options) =>
    pageOf<Order>(collection, orderQuery(filter), { ...options, field: 'createdAt', direction: -1, projection: ORDER_PROJECTION });
  return {
    async insert(order, { trackingTokenHash, checkout } = {}) {
      try {
        // Copies, because the driver adds `_id` to the inserted object.
        await collection.insertOne({ ...order, ...(trackingTokenHash && { trackingTokenHash }), ...(checkout && { checkout }) });
      } catch (err) {
        if (isDuplicate(err, 'number')) throw new DuplicateOrderNumberError(order.number);
        if (isDuplicate(err, 'checkout.keyHash')) throw new DuplicateCheckoutError();
        throw err;
      }
    },
    list: async ({ limit, ...filter }) => (await page(filter, { limit }))!.items,
    page,
    summaries: (filter, options) =>
      pageOf<OrderSummary>(collection, orderQuery(filter), { ...options, field: 'createdAt', direction: -1, projection: SUMMARY_PROJECTION }),
    get: async (id) => (await collection.findOne({ id }, { projection: ORDER_PROJECTION })) as unknown as Order | null,
    async findByNumber(number) {
      const document = await collection.findOne({ number }, withoutMongoId);
      if (!document) return null;
      const { trackingTokenHash, checkout: _checkout, ...order } = document;
      return { order: order as unknown as Order, ...(typeof trackingTokenHash === 'string' && { trackingTokenHash }) };
    },
    async findByCheckout(keyHash) {
      const document = await collection.findOne({ 'checkout.keyHash': keyHash }, withoutMongoId);
      if (!document) return null;
      const { trackingTokenHash: _trackingTokenHash, checkout, ...order } = document;
      return { order: order as unknown as Order, requestHash: checkout.requestHash as string };
    },
    async update(id, changes, expectedRevision) {
      const entries = Object.entries(changes);
      const set = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
      const unset = Object.fromEntries(entries.filter(([, value]) => value === undefined).map(([key]) => [key, '']));
      const revision = expectedRevision === undefined ? {}
        : expectedRevision === null ? { workflow: { $exists: false } } : { 'workflow.revision': expectedRevision };
      return (await collection.findOneAndUpdate(
        { id, ...revision },
        { ...(Object.keys(set).length > 0 && { $set: set }), ...(Object.keys(unset).length > 0 && { $unset: unset }) },
        { projection: ORDER_PROJECTION, returnDocument: 'after' },
      )) as unknown as Order | null;
    },
    delete: async (id) => (await collection.deleteOne({ id })).deletedCount > 0,
    count: () => collection.countDocuments(),
    assetSourceUrls: async () => (await collection.distinct('items.model.manufacturing.assets.sourceUrl')).filter((url): url is string => typeof url === 'string'),
    productIds: async () => (await collection.aggregate<{ _id: string }>([
      { $unwind: '$items' }, { $match: { 'items.model.source': 'catalog' } }, { $group: { _id: '$items.model.productId' } },
    ]).toArray()).map(({ _id }) => _id),
    async report({ from, before }) {
      const createdAt = { ...(from && { $gte: from }), ...(before && { $lt: before }) };
      const orders = await collection.find(Object.keys(createdAt).length ? { createdAt } : {}, { projection: {
        _id: 0, createdAt: 1, status: 1, currency: 1, 'price.total': 1,
        'items.quantity': 1, 'items.model.source': 1, 'items.model.productId': 1, 'items.model.productName': 1,
      } }).sort({ createdAt: 1, _id: 1 }).toArray() as unknown as Order[];
      return orders.map((order): ReportedOrder => ({
        createdAt: order.createdAt, status: order.status, currency: order.currency, total: order.price.total,
        products: order.items.flatMap(({ model, quantity }) =>
          model.source === 'catalog' ? [{ productId: model.productId, productName: model.productName, quantity }] : []),
      }));
    },
  };
}

function productQuery({ published, search, category, engraving, texture, ids }: ProductFilter): Filter<Document> {
  return {
    ...(published !== undefined && { published }),
    ...(search && { $or: [{ name: containing(search) }, { category: containing(search) }] }),
    ...(category && { category }),
    ...(engraving !== undefined && { 'engraving.enabled': engraving }),
    ...(texture !== undefined && { 'texture.enabled': texture }),
    ...(ids && { id: { $in: ids } }),
  };
}

function productStore(db: Db): ProductStore {
  const products = db.collection<Product>('products', documents);
  const untyped = db.collection('products');
  return {
    list: ({ publishedOnly = false } = {}) =>
      products.find(publishedOnly ? { published: true } : {}, withoutMongoId).sort({ createdAt: 1, _id: 1 }).toArray(),
    page: (filter, { sort, after, limit }) =>
      pageOf<Product>(untyped, productQuery(filter), { field: sort, direction: 1, after, limit, projection: { _id: 0 } }),
    priced: async (filter) =>
      (await untyped.find(productQuery(filter), { projection: { _id: 0, description: 0, gallery: 0, imageUrl: 0 } }).toArray()) as unknown as PricedProduct[],
    get: (id) => products.findOne({ id }, withoutMongoId),
    getMany: (ids) => products.find({ id: { $in: ids } }, withoutMongoId).toArray(),
    ids: () => products.distinct('id'),
    count: () => products.countDocuments(),
    async insert(product) {
      try {
        // Copies, because the driver adds `_id` to the inserted object.
        await products.insertOne({ ...product });
      } catch (err) {
        if (isDuplicate(err, 'id')) throw new DuplicateProductIdError(product.id);
        throw err;
      }
    },
    async insertMany(list) {
      if (list.length > 0) await products.insertMany(list.map((product) => ({ ...product })));
    },
    async replace(product, expectedRevision) {
      const revision = expectedRevision === undefined ? {}
        : expectedRevision === null ? { revision: { $exists: false } } : { revision: expectedRevision };
      return (await products.replaceOne({ id: product.id, ...revision }, { ...product })).matchedCount > 0;
    },
    delete: (id) => products.findOneAndDelete({ id }, withoutMongoId),
    async deleteAll() {
      await products.deleteMany({});
    },
    meshUrls: async () => (await products.distinct('mesh.url')).filter((url): url is string => typeof url === 'string'),
    isMeshUrlUsed: async (url) => {
      const { $regex, $options } = containing(url);
      return (await untyped.countDocuments({ 'mesh.url': { $regex: `^${$regex}$`, $options } }, { limit: 1 })) > 0;
    },
    mediaReferences: () => products.find({}, { projection: { _id: 0, description: 1, gallery: 1, imageUrl: 1, texture: 1 } }).toArray(),
  };
}

function reviewStore(db: Db): ReviewStore {
  const reviews = db.collection<ModeratedReview & { orderId: string }>('reviews');
  const moderated = { _id: 0, orderId: 0 } as const;
  return {
    async insert(review) {
      try {
        await reviews.insertOne({ ...review });
      } catch (err) {
        if (isDuplicate(err, 'orderId')) throw new DuplicateReviewError();
        throw err;
      }
    },
    approved: (productId, limit) => reviews.find<ProductReview>({ productId, status: 'approved' }, { projection: { ...moderated, status: 0 } })
      .sort({ createdAt: -1, id: 1 }).limit(limit).toArray(),
    ratings: (productIds) => reviews.aggregate<ProductRating>([
      { $match: { productId: { $in: productIds }, status: 'approved' } },
      { $group: { _id: '$productId', count: { $sum: 1 }, average: { $avg: '$rating' } } },
      { $project: { _id: 0, productId: '$_id', count: 1, average: 1 } },
    ]).toArray(),
    list: (limit) => reviews.find<ModeratedReview>({}, { projection: moderated }).sort({ createdAt: -1, id: 1 }).limit(limit).toArray(),
    setStatus: (id, status) => reviews.findOneAndUpdate({ id }, { $set: { status } }, { projection: moderated, returnDocument: 'after' }),
    productIds: () => reviews.distinct('productId'),
  };
}

/** A TTL index deletes expired configurations. */
function sharedConfigurationStore(db: Db): SharedConfigurationStore {
  const configurations = db.collection<SharedConfiguration & { id: string; expiresAt: Date }>('sharedConfigurations', documents);
  return {
    async insert(id, configuration, expiresAt) {
      await configurations.insertOne({ ...configuration, id, expiresAt });
    },
    get: (id, now = new Date()) =>
      configurations.findOne<SharedConfiguration>({ id, expiresAt: { $gt: now } }, { projection: { _id: 0, id: 0, expiresAt: 0 } }),
    productIds: () => configurations.distinct('productId'),
  };
}

/** Printers and printer models carry a `nameKey` (the name lowercased) for the unique index; it never leaves the server. */
function namedStore<T extends { id: string; name: string }>(collection: Collection<Document>): NamedStore<T> {
  const projection = { projection: { _id: 0, nameKey: 0 } } as const;
  const document = (value: T) => ({ ...value, nameKey: printerNameKey(value.name) });
  const uniquely = async <R>(value: T, run: () => Promise<R>): Promise<R> => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000 && /nameKey/.test(err.message)) throw new DuplicateNameError(value.name);
      throw err;
    }
  };
  return {
    list: async () => ((await collection.find({}, projection).toArray()) as unknown as T[]).sort((a, b) => a.name.localeCompare(b.name)),
    get: async (id) => (await collection.findOne({ id }, projection)) as unknown as T | null,
    async insert(value) {
      await uniquely(value, () => collection.insertOne(document(value)));
    },
    replace: (value) => uniquely(value, async () => (await collection.replaceOne({ id: value.id }, document(value))).matchedCount > 0),
    delete: async (id) => (await collection.findOneAndDelete({ id }, projection)) as unknown as T | null,
  };
}

/** Storage on an open database; the caller owns the connection unless `client` is given. */
export function mongoStorage(db: Db, client?: MongoClient, description = `MongoDB database "${db.databaseName}"`): Storage {
  const products = db.collection<Product>('products', documents);
  const orders = db.collection('orders', documents);
  /** Named documents such as `{ key: 'printSettings', value: {...} }`. */
  const settings = db.collection<{ key: string; value: PrintSettings | EmailTemplates | PricingSettings }>('settings');
  const logEntries = db.collection<LogEntry>('logEntries', documents);
  const setting = <T extends PrintSettings | EmailTemplates | PricingSettings>(key: string) => {
    const collection = db.collection<{ key: string; value: T }>('settings');
    return {
      get: async () => (await collection.findOne({ key }))?.value ?? null,
      async put(value: T) {
        await collection.replaceOne({ key }, { key, value }, { upsert: true });
      },
    };
  };
  const projectProducts = db.collection<ProjectProduct>('projectProducts', documents);
  const reviews = db.collection('reviews');
  const sharedConfigurations = db.collection('sharedConfigurations');
  const printers = db.collection('printers');
  const printerModels = db.collection('printerModels');
  /**
   * Orders of every source share the `orders` collection: catalog orders get the unified shape, and
   * print requests (`customOrders`) and project orders (`projectOrders`) move in — ids and numbers
   * are kept, so log books, uploads and links stay valid. Log entries lose their order kind. Safe to
   * repeat, also after an interruption.
   */
  async function migrateOrders() {
    for (const document of await orders.find({ price: { $exists: false } }, withoutMongoId).toArray()) {
      if (!isUnifiedOrder(document)) await orders.replaceOne({ id: document.id }, { ...upgradeCatalogOrder(document), ...orderSecrets(document) });
    }
    for (const [name, upgrade] of [['customOrders', upgradeCustomOrder], ['projectOrders', upgradeLegacyProjectOrder]] as const) {
      const legacy = db.collection(name);
      for (const document of await legacy.find({}, withoutMongoId).toArray()) {
        const order = upgrade(document);
        await orders.updateOne({ id: order.id }, { $setOnInsert: { ...order } }, { upsert: true });
        await legacy.deleteOne({ id: order.id });
      }
      if ((await db.listCollections({ name }).toArray()).length > 0) await legacy.drop();
    }
    for (const document of await logEntries.find({ orderKind: { $exists: true } }, withoutMongoId).toArray()) {
      const entry = upgradeLogEntry(document as unknown as Record<string, unknown>);
      if (entry) await logEntries.replaceOne({ id: entry.id }, { ...entry });
    }
    const indexes = await logEntries.listIndexes().toArray().catch(() => []);
    for (const index of indexes) {
      if (index.key && 'orderKind' in index.key) await logEntries.dropIndex(index.name as string);
    }
  }

  return {
    kind: 'mongodb',
    description,
    products: productStore(db),
    orders: orderStore(orders),
    reviews: reviewStore(db),
    sharedConfigurations: sharedConfigurationStore(db),
    orderAssets: gridFsStore(new GridFSBucket(db, { bucketName: 'orderAssets' })),
    projectProducts: {
      list: ({ publishedOnly = false } = {}) =>
        projectProducts.find(publishedOnly ? { published: true } : {}, withoutMongoId).sort({ createdAt: -1, _id: -1 }).toArray(),
      get: (id) => projectProducts.findOne({ id }, withoutMongoId),
      async insert(product) {
        await projectProducts.insertOne({ ...product });
      },
      replace: async (product) => (await projectProducts.replaceOne({ id: product.id }, { ...product })).matchedCount > 0,
      delete: async (id) => (await projectProducts.deleteOne({ id })).deletedCount > 0,
    },
    settings: {
      getPricing: setting<PricingSettings>('pricing').get,
      putPricing: setting<PricingSettings>('pricing').put,
    },
    modelFiles: gridFsStore(new GridFSBucket(db, { bucketName: 'modelFiles' })),
    mediaFiles: gridFsStore(new GridFSBucket(db, { bucketName: 'mediaFiles' })),
    customerFiles: customerFileStore(db, 'customerFiles'),
    printSettings: setting<PrintSettings>('printSettings'),
    emailTemplates: setting<EmailTemplates>('emailTemplates'),
    logBook: {
      async insert(entry) {
        await logEntries.insertOne({ ...entry });
      },
      // `_id` grows with insertion, so it orders entries created in the same millisecond.
      list: (orderId) =>
        logEntries.find({ orderId }, withoutMongoId).sort({ createdAt: -1, _id: -1 }).toArray(),
      get: (orderId, id) => logEntries.findOne({ orderId, id }, withoutMongoId),
      hasMessageId: async (orderId, messageId) =>
        (await logEntries.countDocuments({ orderId, messageId }, { limit: 1 })) > 0,
      async deleteForOrder(orderId) {
        const entries = await logEntries.find({ orderId }, withoutMongoId).toArray();
        await logEntries.deleteMany({ orderId });
        return entries;
      },
    },
    mailFiles: gridFsStore(new GridFSBucket(db, { bucketName: 'mailFiles' })),
    printers: namedStore<Printer>(printers),
    printerModels: namedStore<PrinterModel>(printerModels),
    printerFiles: gridFsStore(new GridFSBucket(db, { bucketName: 'printerFiles' })),
    async prepare() {
      const legacySettings = db.collection<PricingSettings & { id: string }>('settings');
      if (await legacySettings.countDocuments()) {
        const indexes = await legacySettings.listIndexes().toArray();
        const legacyIdIndex = indexes.find((index) => index.name === 'id_1');
        if (legacyIdIndex) await legacySettings.dropIndex('id_1');
        const legacyPricing = await legacySettings.findOne({ id: 'pricing' });
        if (legacyPricing) {
          const { _id, id: _idKey, ...value } = legacyPricing;
          await settings.replaceOne({ _id }, { key: 'pricing', value });
        }
      }
      await Promise.all([
        products.createIndex({ id: 1 }, { unique: true }),
        products.createIndex({ published: 1, createdAt: 1 }),
        reviews.createIndex({ id: 1 }, { unique: true }),
        reviews.createIndex({ orderId: 1, productId: 1 }, { unique: true }),
        reviews.createIndex({ productId: 1, status: 1, createdAt: -1 }),
        sharedConfigurations.createIndex({ id: 1 }, { unique: true }),
        sharedConfigurations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        orders.createIndex({ id: 1 }, { unique: true }),
        orders.createIndex({ number: 1 }, { unique: true }),
        orders.createIndex({ 'checkout.keyHash': 1 }, { unique: true, partialFilterExpression: { 'checkout.keyHash': { $exists: true } } }),
        orders.createIndex({ createdAt: -1 }),
        orders.createIndex({ status: 1, createdAt: -1 }),
        orders.createIndex({ source: 1, createdAt: -1 }),
        settings.createIndex({ key: 1 }, { unique: true }),
        logEntries.createIndex({ id: 1 }, { unique: true }),
        logEntries.createIndex({ orderId: 1, createdAt: -1 }),
        logEntries.createIndex({ orderId: 1, messageId: 1 }),
        projectProducts.createIndex({ id: 1 }, { unique: true }),
        projectProducts.createIndex({ published: 1, createdAt: -1 }),
        printers.createIndex({ id: 1 }, { unique: true }),
        printers.createIndex({ nameKey: 1 }, { unique: true }),
        printerModels.createIndex({ id: 1 }, { unique: true }),
        printerModels.createIndex({ nameKey: 1 }, { unique: true }),
      ]);
      // Model files of products saved by earlier versions.
      const incompleteMesh = { mesh: { $type: 'object' }, $or: [
        { 'mesh.plates': { $exists: false } }, { 'mesh.selectedPlates': { $exists: false } }, { 'mesh.plate': { $exists: true } },
        { 'mesh.plates': { $elemMatch: { parts: { $exists: false } } } },
      ] };
      for (const collection of [products, projectProducts] as unknown as Collection<Product>[]) {
        for (const product of await collection.find(incompleteMesh as unknown as Filter<Product>, withoutMongoId).toArray()) {
          const upgraded = upgradeProductMesh(product);
          if (upgraded) await collection.updateOne({ id: product.id }, { $set: { mesh: upgraded.mesh } });
        }
      }
      await migrateOrders();
      // Ready-to-print products saved by earlier versions.
      for (const document of await projectProducts.find({ measurements: { $exists: false } }, withoutMongoId).toArray()) {
        const upgraded = upgradeProjectProduct(document as unknown as Record<string, unknown>);
        if (upgraded) await projectProducts.replaceOne({ id: upgraded.id }, { ...upgraded });
      }
    },
    async close() {
      await client?.close();
    },
  };
}

export async function connectMongo(uri: string): Promise<Storage> {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();
  // Never log credentials that may be part of the URI (multi-host URIs aren't valid WHATWG URLs).
  const hosts = uri.replace(/^mongodb(\+srv)?:\/\/([^@/]*@)?/, '').split(/[/?]/)[0];
  return mongoStorage(db, client, `MongoDB ${hosts}/${db.databaseName}`);
}
