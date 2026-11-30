import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { openDatabase, type Collections } from './db';
import { createSeedProducts } from './domain/data/seedProducts';
import type { Product } from './domain/types';

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Collections;
let app: ReturnType<typeof createApp>;
const token = 'product-feature-test';
const headers = { Authorization: `Bearer ${token}` };
function body(): Omit<Product, 'id' | 'createdAt' | 'updatedAt'> {
  const { id: _id, createdAt: _created, updatedAt: _updated, ...product } = createSeedProducts()[0];
  return { ...product, mesh: null, model: { widthMm: 100, depthMm: 80, heightMm: 40, volumeCm3: 1 },
    template: { kind: 'organizer', version: 1, minCompartments: 1, maxCompartments: 5, wallMm: 2 } };
}
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  db = openDatabase(client.db('assets'));
  app = createApp({ db, adminToken: token });
}, 120_000);
afterAll(async () => { await client?.close(); await mongo?.stop(); });

describe('product revisions and safe physical assets', () => {
  it('rejects stale editors atomically, leaves the winner intact and recalculates template volume', async () => {
    const created = await request(app).post('/api/products').set(headers).send(body()).expect(201);
    expect(created.body.revision).toBe(1);
    expect(created.body.model.volumeCm3).toBeGreaterThan(1);
    const first = await request(app).put(`/api/products/${created.body.id}`).set(headers).send({ ...created.body, name: 'Winner' }).expect(200);
    expect(first.body.revision).toBe(2);
    await request(app).put(`/api/products/${created.body.id}`).set(headers).send({ ...created.body, name: 'Stale tab' }).expect(409);
    const product = await request(app).get(`/api/products/${created.body.id}`).expect(200);
    expect(product.body.name).toBe('Winner');
    await request(app).put(`/api/products/${created.body.id}`).set(headers).send({ ...body(), revision: undefined }).expect(409);
    const results = await Promise.all(['Tab A', 'Tab B'].map((name) =>
      request(app).put(`/api/products/${created.body.id}`).set(headers).send({ ...first.body, name })));
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    const unrelated = await request(app).post('/api/products').set(headers).send({ ...body(), name: 'Another organizer' }).expect(201);
    await request(app).put(`/api/products/${unrelated.body.id}`).set(headers).send({ ...unrelated.body, basePrice: 50 }).expect(200);
  });
  it('requires reviewed commercial rights before configured publication', async () => {
    await request(app).post('/api/products').set(headers).send({ ...body(), rights: {
      required: true, reviewed: false, designer: '', source: '', license: '', version: '', attribution: '', authorizationEvidence: '',
    } }).expect(400);
  });
  it('serves real-scale model exports only for published, proportionally configured products', async () => {
    const created = await request(app).post('/api/products').set(headers).send(body()).expect(201);
    const path = `/api/product-assets/${created.body.id}`;
    const query = '?widthMm=100&depthMm=80&heightMm=40&compartments=3';
    const glb = await request(app).get(`${path}/model.glb${query}`).expect(200);
    expect(glb.headers['content-type']).toContain('model/gltf-binary');
    await request(app).get(`${path}/model.stl${query}`).expect(200);
    await request(app).get(`${path}/model.stl?widthMm=100&depthMm=50&heightMm=40`).expect(400);
    await request(app).get(`${path}/model.stl?widthMm=100&depthMm=80&heightMm=40&compartments=6`).expect(400);
    await request(app).put(`/api/products/${created.body.id}`).set(headers).send({
      ...created.body, template: { ...created.body.template, wallMm: 3 },
    }).expect(400);
    await request(app).put(`/api/products/${created.body.id}`).set(headers).send({ ...created.body, published: false }).expect(200);
    await request(app).get(`${path}/model.glb${query}`).expect(404);
    await request(app).get(`${path}/model.stl${query}`).expect(404);
  });
});
