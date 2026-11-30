import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from './app';
import { ensureIndexes, openDatabase, seedProducts, type Collections } from './db';
import { defaultCustomization } from './domain/utils/customization';

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Collections;
let app: ReturnType<typeof createApp>;
const token = 'checkout-review-test';
const headers = { Authorization: `Bearer ${token}` };
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  db = openDatabase(client.db('review'));
  await ensureIndexes(db); await seedProducts(db);
  app = createApp({ db, adminToken: token });
}, 120_000);
afterAll(async () => { await client?.close(); await mongo?.stop(); });

it('previews without ordering, rejects unreviewed or changed prices, and binds final consent to the latest catalog', async () => {
  const product = (await db.products.findOne({ id: 'spiral-vase' }))!;
  const customization = defaultCustomization(product);
  customization.colorId = product.colors[0].id;
  const input = {
    customer: { name: 'Review Test', email: 'review@example.test',
      address: { line1: '1 Test Street', city: 'Test City', postalCode: '30-001', country: 'PL' } },
    items: [{ productId: product.id, customization, quantity: 2 }],
  };
  const unreviewed = await request(app).post('/api/orders').send(input);
  expect([400, 409]).toContain(unreviewed.status);
  expect(await db.orders.countDocuments()).toBe(0);
  const preview = await request(app).post('/api/orders/preview').send(input).expect(200);
  expect(preview.body.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(preview.body.items).toHaveLength(1);
  expect(await db.orders.countDocuments()).toBe(0);
  const changed = await request(app).put(`/api/products/${product.id}`).set(headers).send({
    ...product, revision: product.revision ?? 1,
    colors: product.colors.map((color) => ({ ...color, priceDelta: color.priceDelta + 5 })),
  }).expect(200);
  expect(changed.body.revision).toBeGreaterThan(product.revision ?? 1);
  await request(app).post('/api/orders').send({ ...input, pricingDigest: preview.body.digest }).expect(409);
  expect(await db.orders.countDocuments()).toBe(0);
  const revised = await request(app).post('/api/orders/preview').send(input).expect(200);
  expect(revised.body.total).toBe(preview.body.total + 10);
  expect(revised.body.digest).not.toBe(preview.body.digest);
  const order = await request(app).post('/api/orders').send({ ...input, pricingDigest: revised.body.digest }).expect(201);
  expect(order.body.total).toBe(revised.body.total);
  expect(await db.orders.countDocuments()).toBe(1);
});
