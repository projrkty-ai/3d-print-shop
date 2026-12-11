import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSeedProducts } from '../domain/data/seedProducts';
import { defaultCustomization } from '../domain/utils/customization';
import type { CatalogModel, ModeratedReview, Order, OrderItem, Product, SharedConfiguration } from '../domain/types';
import { mutateOrder, workflowOf } from '../orderWorkflow';
import {
  DuplicateCheckoutError, DuplicateOrderNumberError, DuplicateProductIdError, DuplicateReviewError, pruneModelFiles, releaseModelFile, type Storage,
} from './index';
import { deleteAllOrders, openTestStorage } from './testStorage';

const kind = process.env.TEST_DATABASE ?? 'sqlite';
const vase = createSeedProducts().find(({ id }) => id === 'spiral-vase')!;
const customization = { ...defaultCustomization(vase), textureDataUrl: 'data:image/png;base64,AAAA' };
const customer = { name: 'Zoë Łukasiewicz', email: 'Zoe@Example.com', address: { line1: 'Długa 1', city: 'Kraków', postalCode: '30-001', country: 'PL' } };
const asset = { id: 'a'.repeat(24), name: 'vase.stl', sha256: 'f'.repeat(64), sizeBytes: 4, sourceUrl: `/api/model-files/${'b'.repeat(24)}` };
const manufacturing: CatalogModel['manufacturing'] = {
  productRevision: 3, specificationSha256: 'e'.repeat(64), material: 'PLA', model: { ...vase.model, shape: vase.shape }, mesh: null,
  assets: [asset], manualDecoration: true,
};
const catalogItem: OrderItem<CatalogModel> = {
  model: {
    source: 'catalog', productId: vase.id, productName: vase.name, customization, sizeLabel: '11 cm', colorName: 'White', colorHex: '#ffffff',
    priceLines: [{ label: 'Print', amount: 12 }], manufacturing,
  },
  quantity: 2, unitPrice: 12, lineTotal: 24,
};
const order = (id: string, patch: Partial<Order> = {}): Order => ({
  id, number: `PF-${id}`, status: 'received', source: 'catalog', items: [catalogItem], customer, customerNote: '', currency: 'USD', adminNote: '',
  price: { mode: 'fixed', handlingFee: 5, estimated: null, reviewed: null, total: 29 },
  createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z', ...patch,
});
const uploadOrder = (id: string, patch: Partial<Order> = {}): Order => order(id, {
  number: `CP-${id}`, source: 'upload', price: { mode: 'quote', handlingFee: 5, estimated: 20, reviewed: null, total: null },
  items: [{ model: { source: 'upload', fileId: 'c'.repeat(24), fileName: 'own.stl', format: 'stl', sizeBytes: 4 }, quantity: 1, unitPrice: null, lineTotal: null }],
  ...patch,
});
const product = (id: string, patch: Partial<Product> = {}): Product => ({ ...vase, id, ...patch });

describe(`${kind} storage of catalog pages, checkouts, reviews and links`, () => {
  let storage: Storage;
  let stop: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ storage, stop } = await openTestStorage('shop-contract'));
  }, 120_000);
  afterAll(async () => {
    await stop?.();
  });
  beforeEach(async () => {
    await deleteAllOrders(storage);
    await storage.products.deleteAll();
  });

  it('pages through the matching products in every sort, with one total', async () => {
    const same = { createdAt: '2026-01-01T00:00:00.000Z' };
    await storage.products.insertMany([
      product('b', { ...same, name: 'Żyrafa', category: 'Zwierzęta' }), product('a', { ...same, name: 'Vase', category: 'Home' }),
      product('c', { ...same, name: 'Vase', category: 'Home', published: false }), product('d', { createdAt: '2025-01-01T00:00:00.000Z', name: 'Box 100%', category: 'Home' }),
    ]);
    const pages = async (filter: Parameters<Storage['products']['page']>[0], sort: 'createdAt' | 'name') => {
      const ids: string[] = [];
      for (let after: string | undefined; ;) {
        const page = (await storage.products.page(filter, { sort, after, limit: 1 }))!;
        if (page.items.length === 0) return { ids, total: page.total };
        ids.push(page.items[0].id);
        after = page.items[0].id;
      }
    };
    // Oldest first, products of the same moment as they were added.
    expect(await pages({}, 'createdAt')).toEqual({ ids: ['d', 'b', 'a', 'c'], total: 4 });
    expect(await pages({ published: true }, 'createdAt')).toEqual({ ids: ['d', 'b', 'a'], total: 3 });
    const byName = await pages({}, 'name');
    expect(byName.ids[0]).toBe('d');
    expect([...byName.ids].sort()).toEqual(['a', 'b', 'c', 'd']);
    // The search ignores case (not only of English letters) and takes wildcards literally.
    expect((await pages({ search: 'żYRAFA' }, 'createdAt')).ids).toEqual(['b']);
    expect((await pages({ search: 'ZWIERZĘTA' }, 'createdAt')).ids).toEqual(['b']);
    expect((await pages({ search: '100%' }, 'createdAt')).ids).toEqual(['d']);
    expect((await pages({ search: '%' }, 'createdAt')).ids).toEqual(['d']);
    expect((await pages({ search: '.*' }, 'createdAt')).ids).toEqual([]);
    expect((await pages({ category: 'Home', published: true }, 'createdAt')).ids).toEqual(['d', 'a']);
    expect((await pages({ ids: ['a', 'nope'] }, 'createdAt')).ids).toEqual(['a']);
    expect(await storage.products.page({}, { sort: 'name', after: 'missing', limit: 5 })).toBeNull();
    expect(await storage.products.page({ published: true }, { sort: 'name', after: 'c', limit: 5 })).toBeNull();
    const priced = await storage.products.priced({ published: true });
    expect(priced.map(({ id }) => id).sort()).toEqual(['a', 'b', 'd']);
    expect(priced[0]).not.toHaveProperty('description');
    expect(priced[0].colors).toEqual(vase.colors);
  });

  it('replaces a product only at the expected revision and refuses a taken id', async () => {
    await storage.products.insert(product('a'));
    await expect(storage.products.insert(product('a'))).rejects.toBeInstanceOf(DuplicateProductIdError);
    expect(await storage.products.replace(product('a', { name: 'First', revision: 1 }), 4)).toBe(false);
    // Products saved before revisions existed have none.
    expect(await storage.products.replace(product('a', { name: 'First', revision: 1 }), null)).toBe(true);
    expect(await storage.products.replace(product('a', { name: 'Stale', revision: 1 }), null)).toBe(false);
    const results = await Promise.all(['A', 'B'].map((name) => storage.products.replace(product('a', { name, revision: 2 }), 1)));
    expect(results.sort()).toEqual([false, true]);
    expect((await storage.products.get('a'))?.revision).toBe(2);
  });

  it('reports the media products show', async () => {
    await storage.products.insert(product('a', { imageUrl: '/api/media-files/1', description: 'Text', gallery: [{ type: 'image', url: '/api/media-files/2', alt: '' }] }));
    expect(await storage.products.mediaReferences()).toEqual([
      expect.objectContaining({ imageUrl: '/api/media-files/1', description: 'Text', gallery: [{ type: 'image', url: '/api/media-files/2', alt: '' }] }),
    ]);
  });

  it('keeps the hashes of tracking codes and checkouts apart from the order', async () => {
    const secrets = { trackingTokenHash: '1'.repeat(64), checkout: { keyHash: '2'.repeat(64), requestHash: '3'.repeat(64) } };
    await storage.orders.insert(order('a'), secrets);
    await storage.orders.insert(order('b'));
    await storage.orders.insert(uploadOrder('c'));
    expect(await storage.orders.findByNumber('PF-a')).toEqual({ order: order('a'), trackingTokenHash: secrets.trackingTokenHash });
    expect((await storage.orders.findByNumber('PF-b'))?.trackingTokenHash).toBeUndefined();
    expect(await storage.orders.findByNumber('PF-missing')).toBeNull();
    expect(await storage.orders.findByCheckout(secrets.checkout.keyHash)).toEqual({ order: order('a'), requestHash: secrets.checkout.requestHash });
    expect(await storage.orders.findByCheckout('4'.repeat(64))).toBeNull();
    // Nothing but these two lookups returns them, also after changes.
    const updated = await storage.orders.update('a', { adminNote: 'x' });
    const everywhere = JSON.stringify([
      updated, await storage.orders.get('a'), await storage.orders.list({ limit: 10 }), await storage.orders.page({}, { limit: 10 }),
      await storage.orders.summaries({}, { limit: 10 }), await storage.orders.report({}),
    ]);
    for (const hash of ['1', '2', '3']) expect(everywhere).not.toContain(hash.repeat(64));
    expect((await storage.orders.findByNumber('PF-a'))?.trackingTokenHash).toBe(secrets.trackingTokenHash);

    await expect(storage.orders.insert(order('d'), { checkout: { keyHash: secrets.checkout.keyHash, requestHash: '5'.repeat(64) } }))
      .rejects.toBeInstanceOf(DuplicateCheckoutError);
    await expect(storage.orders.insert(order('d', { number: 'PF-a' }))).rejects.toBeInstanceOf(DuplicateOrderNumberError);
    expect(await storage.orders.get('d')).toBeNull();
    expect(await storage.orders.count()).toBe(3);
  });

  it('pages and searches orders of every source, newest first', async () => {
    for (const id of ['1', '2', '3']) await storage.orders.insert(order(id));
    await storage.orders.insert(uploadOrder('4', { customer: { ...customer, name: 'Other', email: 'other@example.com' }, createdAt: '2026-12-01T00:00:00.000Z' }));
    const first = (await storage.orders.page({}, { limit: 2 }))!;
    expect([first.total, first.items.map(({ id }) => id)]).toEqual([4, ['4', '3']]);
    const second = (await storage.orders.page({}, { after: '3', limit: 2 }))!;
    expect([second.total, second.items.map(({ id }) => id)]).toEqual([4, ['2', '1']]);
    expect(await storage.orders.page({}, { after: 'missing', limit: 2 })).toBeNull();
    for (const search of ['łukasiewicz', 'ŁUKASIEWICZ', 'zoe@', 'pf-']) {
      expect((await storage.orders.page({ search }, { limit: 9 }))!.items.map(({ id }) => id), search).toEqual(['3', '2', '1']);
    }
    expect((await storage.orders.page({ search: '.*' }, { limit: 9 }))!.total).toBe(0);
    expect((await storage.orders.page({ source: 'upload', status: 'received' }, { limit: 9 }))!.items.map(({ id }) => id)).toEqual(['4']);

    const summaries = (await storage.orders.summaries({}, { limit: 9 }))!;
    expect(summaries.items.map(({ id }) => id)).toEqual(['4', '3', '2', '1']);
    const { customization: _customization, manufacturing: _manufacturing, ...model } = catalogItem.model;
    expect(summaries.items[1].items).toEqual([{ ...catalogItem, model }]);
    expect(summaries.items[0].items).toEqual(uploadOrder('4').items);
  });

  it('updates an order only at the expected workflow revision and removes fields set to undefined', async () => {
    const workflow = { ...workflowOf(order('a')), revision: 1 };
    await storage.orders.insert(order('a', { trackingUrl: 'https://example.com/1' }));
    expect(await storage.orders.update('a', { workflow }, 0)).toBeNull();
    expect(await storage.orders.update('a', { workflow }, null)).toMatchObject({ workflow: { revision: 1 } });
    expect(await storage.orders.update('a', { workflow }, null)).toBeNull();
    const results = await Promise.all(['A', 'B'].map((adminNote) => storage.orders.update('a', { adminNote, workflow: { ...workflow, revision: 2 } }, 1)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const cleared = await storage.orders.update('a', { trackingUrl: undefined, status: 'paid' });
    expect(cleared).not.toHaveProperty('trackingUrl');
    expect(await storage.orders.get('a')).toEqual(cleared);
    expect((await storage.orders.page({ status: 'paid' }, { limit: 9 }))!.total).toBe(1);
  });

  it('reports orders of a period and keeps files that orders were made from', async () => {
    const bytes = Buffer.from('mesh');
    const url = `/api/model-files/${await storage.modelFiles.upload('used.stl', bytes, {})}`;
    const unused = await storage.modelFiles.upload('unused.stl', bytes, {});
    const pinned = { ...catalogItem, model: { ...catalogItem.model, manufacturing: { ...manufacturing!, assets: [{ ...asset, sourceUrl: url }] } } };
    await storage.orders.insert(order('a', { items: [pinned], createdAt: '2026-01-01T23:59:59.999Z' }));
    await storage.orders.insert(uploadOrder('b', { createdAt: '2026-01-02T00:00:00.000Z' }));
    expect(await storage.orders.report({ before: '2026-01-02T00:00:00.000Z' })).toEqual([{
      createdAt: '2026-01-01T23:59:59.999Z', status: 'received', currency: 'USD', total: 29,
      products: [{ productId: vase.id, productName: vase.name, quantity: 2 }],
    }]);
    expect(await storage.orders.report({ from: '2026-01-02T00:00:00.000Z' })).toEqual([
      { createdAt: '2026-01-02T00:00:00.000Z', status: 'received', currency: 'USD', total: null, products: [] },
    ]);
    expect(await storage.orders.productIds()).toEqual([vase.id]);
    expect(await storage.orders.assetSourceUrls()).toEqual([url]);
    await releaseModelFile(storage, url);
    await pruneModelFiles(storage);
    expect(await storage.modelFiles.ids()).toEqual([url.split('/').at(-1)]);
    expect(await storage.modelFiles.find(unused)).toBeNull();
    await storage.orders.delete('a');
    await pruneModelFiles(storage);
    expect(await storage.modelFiles.ids()).toEqual([]);
  });

  it('keeps one review per product and order, publishes approved ones and averages them', async () => {
    const review = (id: string, patch: Partial<ModeratedReview> & { orderId?: string } = {}) => ({
      id, productId: 'reviewed', orderId: `order-${id}`, author: 'Ewa', rating: 5, text: 'Świetne', status: 'pending' as const, createdAt: `2026-01-0${id}T00:00:00.000Z`, ...patch,
    });
    for (const id of ['1', '2', '3']) await storage.reviews.insert(review(id, { rating: Number(id) + 2 }));
    await storage.reviews.insert(review('4', { productId: 'other', orderId: 'order-1' }));
    await expect(storage.reviews.insert(review('5', { orderId: 'order-1' }))).rejects.toBeInstanceOf(DuplicateReviewError);
    expect(await storage.reviews.approved('reviewed', 10)).toEqual([]);
    expect(await storage.reviews.ratings(['reviewed'])).toEqual([]);
    expect((await storage.reviews.list(2)).map(({ id }) => id)).toEqual(['4', '3']);
    const { orderId: _orderId, ...moderated } = review('1', { rating: 3, status: 'approved' });
    expect(await storage.reviews.setStatus('1', 'approved')).toEqual(moderated);
    await storage.reviews.setStatus('2', 'approved');
    await storage.reviews.setStatus('3', 'rejected');
    expect(await storage.reviews.setStatus('missing', 'approved')).toBeNull();
    const approved = await storage.reviews.approved('reviewed', 10);
    expect(approved.map(({ id }) => id)).toEqual(['2', '1']);
    for (const field of ['orderId', 'status']) expect(approved[0]).not.toHaveProperty(field);
    expect(await storage.reviews.approved('reviewed', 1)).toHaveLength(1);
    expect(await storage.reviews.ratings(['reviewed', 'other', 'none'])).toEqual([{ productId: 'reviewed', count: 2, average: 3.5 }]);
    expect((await storage.reviews.productIds()).sort()).toEqual(['other', 'reviewed']);
  });

  it('returns shared configurations until they expire', async () => {
    const shared: SharedConfiguration = { productId: vase.id, customization, quantity: 2 };
    const expiresAt = new Date(Date.now() + 60_000);
    await storage.sharedConfigurations.insert('link', shared, expiresAt);
    expect(await storage.sharedConfigurations.get('link')).toEqual(shared);
    expect(await storage.sharedConfigurations.get('link', new Date(expiresAt.getTime() + 1))).toBeNull();
    expect(await storage.sharedConfigurations.get('missing')).toBeNull();
    expect(await storage.sharedConfigurations.productIds()).toEqual([vase.id]);
  });

  it('keeps pinned files in their own store and lists files with their upload date', async () => {
    const id = await storage.orderAssets.upload('proof.png', Buffer.from('png'), { mime: 'image/png' });
    expect(await storage.orderAssets.find(id)).toMatchObject({ id, fileName: 'proof.png', length: 3, metadata: { mime: 'image/png' } });
    expect(await text(storage.orderAssets.openDownloadStream(id))).toBe('png');
    expect(await storage.mediaFiles.find(id)).toBeNull();
    const media = await storage.mediaFiles.upload('a.png', Buffer.from('a'), { contentType: 'image/png', uploadedAt: '2026-11-01T10:00:00.000Z' });
    expect(await storage.mediaFiles.list()).toEqual([expect.objectContaining({ id: media, length: 1, metadata: expect.objectContaining({ uploadedAt: '2026-11-01T10:00:00.000Z' }) })]);
    await storage.mediaFiles.delete(media);
    expect(await storage.mediaFiles.list()).toEqual([]);
  });
});

/** Documents as main's last version (SQLite schema 6) and the version with order workflows stored them. */
const mainOrder = uploadOrder('main', {
  status: 'queued', printJob: {
    printerId: 'p1', queuedAt: '2026-11-02T10:00:00.000Z', start: '2026-11-03T10:00:00.000Z', end: '2026-11-03T12:00:00.000Z', previousStatus: 'paid',
  } as unknown as Order['printJob'],
  price: { mode: 'quote', handlingFee: 5, estimated: 20, reviewed: 21, total: 22 },
});
const { source: _source, ...flatModel } = catalogItem.model;
const flatItem = { ...flatModel, quantity: 2, unitPrice: 12, lineTotal: 24 };
const workflow = {
  revision: 7, historyAvailable: true, proofRequired: true, productionProofVersion: 1, inspectionRequired: true, checklist: ['Surface'],
  history: [
    { at: '2026-11-02T00:00:00.000Z', from: 'pending', to: 'paid', correction: false },
    { at: '2026-11-03T00:00:00.000Z', from: 'paid', to: 'pending', correction: true, note: 'Mistake' },
    { at: '2026-11-04T00:00:00.000Z', from: 'pending', to: 'delivered', correction: true, note: 'Import' },
  ],
  proofs: [{ version: 1, createdAt: '2026-11-01T11:00:00.000Z', description: 'Layout', imageAssetId: 'd'.repeat(24), decision: { version: 1, at: '2026-11-01T12:00:00.000Z', outcome: 'approved' } }],
  inspections: [{ id: 'i1', at: '2026-11-03T12:00:00.000Z', line: 0, unit: 1, checks: [{ label: 'Surface', passed: true }], outcome: 'pass' }],
  defectWindowDays: 30, deliveredAt: '2026-11-04T00:00:00.000Z',
  defects: [{ id: 'd1', at: '2026-11-05T00:00:00.000Z', line: 0, unit: 2, comment: 'Crack' }],
  remakes: [{
    id: 'r1', at: '2026-11-06T00:00:00.000Z', defectId: 'd1', reason: 'Crack', specification: 'original', status: 'pending', history: [],
    items: [{ ...flatItem, quantity: 1, lineTotal: 12 }],
  }],
};
const payment = { status: 'not_tracked', provider: null, amountMinor: 2900, currency: 'USD', createdAt: '2026-11-01T10:00:00.000Z' };
const secrets = { trackingTokenHash: '1'.repeat(64), checkout: { keyHash: '2'.repeat(64), requestHash: '3'.repeat(64) } };
const workflowOrder = {
  id: 'workflow', number: 'PF-261101-WXYZ', status: 'delivered', customer, items: [flatItem], handlingFee: 5, total: 29, currency: 'USD', payment,
  customerNote: 'Gift', adminNote: 'Private', trackingUrl: 'https://example.com/track', workflow, ...secrets,
  createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z',
};
/** Placed just before workflows existed. */
const { workflow: _workflow, payment: _payment, trackingTokenHash: _hash, checkout: _checkout, trackingUrl: _url, ...beforeWorkflows } = {
  ...workflowOrder, id: 'before', number: 'PF-261001-AAAA', status: 'pending', createdAt: '2026-10-01T10:00:00.000Z',
};
const oldMesh = {
  url: '/models/set.3mf', format: '3mf', fileName: 'set.3mf', sizeBytes: 1, triangleCount: 1, parts: [{ key: 'body', name: 'Body', fileColor: '#ffffff' }],
  plates: [{ id: 1, name: 'Base', objectCount: 1 }, { id: 2, name: 'Lid', objectCount: 1 }], plate: 2,
};
const oldProduct = { ...vase, id: 'old-mesh', mesh: oldMesh };

/** Opens a throwaway database with these documents, as the earlier versions left it. */
async function openEarlierDatabase(): Promise<{ storage: Storage; stop: () => Promise<void> }> {
  if (kind === 'sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    const { sqliteStorage } = await import('./sqlite');
    const directory = mkdtempSync(join(tmpdir(), 'printforge-upgrade-'));
    const path = join(directory, 'shop.sqlite');
    const raw = new DatabaseSync(path);
    raw.exec(`
      CREATE TABLE products (id TEXT PRIMARY KEY, published INTEGER NOT NULL, created_at TEXT NOT NULL, mesh_url TEXT, document TEXT NOT NULL);
      CREATE TABLE orders (
        id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, status TEXT NOT NULL, created_at TEXT NOT NULL, document TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'catalog'
      );
      PRAGMA user_version = 6;
    `);
    raw.prepare('INSERT INTO products VALUES (?, 1, ?, ?, ?)').run(oldProduct.id, oldProduct.createdAt, oldMesh.url, JSON.stringify(oldProduct));
    for (const document of [mainOrder, workflowOrder, beforeWorkflows]) {
      raw.prepare('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?)').run(
        document.id, document.number, document.status, document.createdAt, JSON.stringify(document), 'source' in document ? document.source : 'catalog',
      );
    }
    raw.close();
    const storage = sqliteStorage(path);
    return { storage, stop: async () => { await storage.close(); rmSync(directory, { recursive: true, force: true }); } };
  }
  const [{ MongoMemoryServer }, { MongoClient }, { mongoStorage }] = await Promise.all([
    import('mongodb-memory-server'), import('mongodb'), import('./mongo'),
  ]);
  const server = await MongoMemoryServer.create();
  const client = await MongoClient.connect(server.getUri());
  const db = client.db('earlier');
  await db.collection('products').insertOne(structuredClone(oldProduct));
  await db.collection('orders').insertMany(structuredClone([mainOrder, workflowOrder, beforeWorkflows]) as object[]);
  return { storage: mongoStorage(db, client), stop: async () => { await client.close(); await server.stop(); } };
}

describe(`${kind} databases of both earlier versions`, () => {
  it('keeps main\'s orders as they are and upgrades orders with workflows without losing a record', async () => {
    const { storage, stop } = await openEarlierDatabase();
    try {
      const check = async () => {
        expect(await storage.orders.get('main')).toEqual(mainOrder);
        expect(await storage.orders.get('workflow')).toEqual({
          id: 'workflow', number: 'PF-261101-WXYZ', status: 'delivered', source: 'catalog', customer, items: [catalogItem], currency: 'USD', payment,
          price: { mode: 'fixed', handlingFee: 5, estimated: null, reviewed: null, total: 29 },
          customerNote: 'Gift', adminNote: 'Private', trackingUrl: 'https://example.com/track',
          workflow: {
            ...workflow,
            history: [
              { ...workflow.history[0], from: 'received' }, { ...workflow.history[1], to: 'received' }, { ...workflow.history[2], from: 'received' },
            ],
            remakes: [{ ...workflow.remakes[0], items: [{ ...catalogItem, quantity: 1, lineTotal: 12 }] }],
          },
          createdAt: workflowOrder.createdAt, updatedAt: workflowOrder.updatedAt,
        });
        // Guests' codes and retried checkouts still find the order.
        expect((await storage.orders.findByNumber('PF-261101-WXYZ'))?.trackingTokenHash).toBe(secrets.trackingTokenHash);
        expect(await storage.orders.findByCheckout(secrets.checkout.keyHash)).toMatchObject({ order: { id: 'workflow' }, requestHash: secrets.checkout.requestHash });
        expect(await storage.orders.get('before')).toMatchObject({ status: 'received', source: 'catalog', price: { total: 29 } });
        expect((await storage.orders.page({ status: 'received' }, { limit: 9 }))!.items.map(({ id }) => id)).toEqual(['before']);
        expect((await storage.products.get('old-mesh'))?.mesh).toEqual({
          ...Object.fromEntries(Object.entries(oldMesh).filter(([key]) => key !== 'plate')), selectedPlates: [2],
          plates: oldMesh.plates.map((plate) => ({ ...plate, parts: oldMesh.parts })),
        });
      };
      await storage.prepare();
      await check();
      await storage.prepare();
      await check();
      // Orders without workflow records can be worked on: the first change starts them.
      const changed = await mutateOrder(storage, 'main', undefined, () => ({ adminNote: 'Checked' }));
      expect(changed).toMatchObject({ adminNote: 'Checked', status: 'queued', printJob: mainOrder.printJob, workflow: { revision: 1, historyAvailable: false } });
      await expect(mutateOrder(storage, 'main', 0, () => ({}))).rejects.toThrow('Order changed');
      await storage.orders.insert(order('new'), { trackingTokenHash: '9'.repeat(64), checkout: { keyHash: '8'.repeat(64), requestHash: '7'.repeat(64) } });
      expect(await storage.orders.count()).toBe(4);
    } finally {
      await stop();
    }
  }, 120_000);
});
