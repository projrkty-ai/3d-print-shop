import { GridFSBucket, MongoClient, ObjectId, type Db } from 'mongodb';
import { createSeedProducts } from './domain/data/seedProducts';
import type { ModeratedReview, Order, Product, SharedConfiguration } from './domain/types';
import { withCatalogMutation } from './catalogMutation';

const productsOf = (db: Db) => db.collection<Product>('products');
export type OrderDocument = Order & {
  trackingTokenHash?: string;
  /** Recognizes retries of the checkout that placed this order. */
  checkout?: { keyHash: string; requestHash: string };
};
const ordersOf = (db: Db) => db.collection<OrderDocument>('orders', { ignoreUndefined: true });
export type ReviewDocument = ModeratedReview & { orderId: string };

/** Documents carry their own string `id`; Mongo's `_id` never leaves the server. */
export const withoutMongoId = { projection: { _id: 0 } } as const;
export const withoutOrderSecrets = { projection: { _id: 0, trackingTokenHash: 0, checkout: 0 } } as const;
/** Lists don't show configurations, and uploaded textures make each order several megabytes. */
export const orderSummary = { projection: {
  ...withoutOrderSecrets.projection, workflow: 0, 'items.customization': 0, 'items.manufacturing': 0,
} } as const;

export function openDatabase(db: Db) {
  return {
    products: productsOf(db),
    orders: ordersOf(db),
    reviews: db.collection<ReviewDocument>('reviews'),
    sharedConfigurations: db.collection<SharedConfiguration & { id: string; expiresAt: Date }>('sharedConfigurations'),
    modelFiles: new GridFSBucket(db, { bucketName: 'modelFiles' }),
    mediaFiles: new GridFSBucket(db, { bucketName: 'mediaFiles' }),
    orderAssets: new GridFSBucket(db, { bucketName: 'orderAssets' }),
  };
}

export type Collections = ReturnType<typeof openDatabase>;

export async function ensureIndexes({ products, orders, reviews, sharedConfigurations }: Collections) {
  await Promise.all([
    products.createIndex({ id: 1 }, { unique: true }),
    orders.createIndex({ id: 1 }, { unique: true }),
    orders.createIndex({ number: 1 }, { unique: true }),
    orders.createIndex({ 'checkout.keyHash': 1 }, { unique: true, partialFilterExpression: { 'checkout.keyHash': { $exists: true } } }),
    orders.createIndex({ createdAt: -1 }),
    orders.createIndex({ createdAt: -1, id: 1 }),
    orders.createIndex({ status: 1, createdAt: -1 }),
    orders.createIndex({ 'customer.name': 1 }),
    orders.createIndex({ 'customer.email': 1 }),
    products.createIndex({ published: 1, createdAt: 1 }),
    products.createIndex({ published: 1, createdAt: 1, id: 1 }),
    products.createIndex({ category: 1, basePrice: 1 }),
    products.createIndex({ name: 'text', category: 'text' }),
    reviews.createIndex({ id: 1 }, { unique: true }),
    reviews.createIndex({ orderId: 1, productId: 1 }, { unique: true }),
    reviews.createIndex({ productId: 1, status: 1, createdAt: -1 }),
    reviews.createIndex({ status: 1, createdAt: -1 }),
    sharedConfigurations.createIndex({ id: 1 }, { unique: true }),
    sharedConfigurations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);
}

/** Loads the demo catalog into an empty database (or replaces all products when `reset`). */
export async function seedProducts(collections: Collections, { reset = false } = {}): Promise<number> {
  return withCatalogMutation(collections, async () => {
    const { products } = collections;
    if (!reset && (await products.estimatedDocumentCount()) > 0) return 0;
    if (reset) await products.deleteMany({});
    const seed = createSeedProducts();
    await products.insertMany(seed);
    if (reset) await pruneModelFiles(collections);
    return seed.length;
  });
}

/** Deletes uploaded model files that no product refers to. */
export async function pruneModelFiles({ products, orders, modelFiles }: Collections) {
  const referenced = new Set(
    (await products.distinct('mesh.url')).map((url) => modelFileId(url)?.toHexString()).filter(Boolean),
  );
  for (const order of await orders.find({}, { projection: { 'items.manufacturing.assets.sourceUrl': 1 } }).toArray()) {
    for (const item of order.items ?? []) for (const asset of item.manufacturing?.assets ?? []) {
      const id = modelFileId(asset.sourceUrl);
      if (id) referenced.add(id.toHexString());
    }
  }
  for (const file of await modelFiles.find({}, { projection: { _id: 1 } }).toArray()) {
    if (!referenced.has(file._id.toHexString())) await modelFiles.delete(file._id);
  }
}

/** Uploaded model files are served from here; product meshes point at these URLs. */
export const MODEL_FILE_URL_PREFIX = '/api/model-files/';

export function modelFileId(url: string | undefined): ObjectId | null {
  const match = url?.match(/^\/api\/model-files\/([a-f0-9]{24})$/i);
  return match ? new ObjectId(match[1]) : null;
}

/** Deletes an uploaded model file once no product uses it (duplicated products share one file). */
export async function releaseModelFile({ products, orders, modelFiles }: Collections, url: string | undefined) {
  const fileId = modelFileId(url);
  if (!fileId || (await products.countDocuments({
    'mesh.url': { $regex: `^${MODEL_FILE_URL_PREFIX}${fileId.toHexString()}$`, $options: 'i' },
  }, { limit: 1 })) > 0 || (await orders.countDocuments({
    'items.manufacturing.assets.sourceUrl': { $regex: `^${MODEL_FILE_URL_PREFIX}${fileId.toHexString()}$`, $options: 'i' },
  }, { limit: 1 })) > 0) return;
  await modelFiles.delete(fileId).catch((err: unknown) => {
    // Already gone (e.g. deleted concurrently) is fine.
    if (!(err instanceof Error && /not found/i.test(err.message))) throw err;
  });
}

export async function connect(uri: string) {
  const client = new MongoClient(uri);
  try {
    await client.connect();
  } catch (error) {
    await client.close();
    throw error;
  }
  return { client, db: client.db() };
}
