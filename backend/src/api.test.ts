import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSeedProducts } from './domain/data/seedProducts';
import type { Customization, Order, OrderInput, OrderItem, Product } from './domain/types';
import { createApp } from './app';
import { ensureIndexes, openDatabase, seedProducts, type Collections } from './db';

const TOKEN = 'test-admin-token';
const TEXTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6AAAAAElFTkSuQmCC';
const admin = { Authorization: `Bearer ${TOKEN}` };

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Collections;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  db = openDatabase(client.db('test'));
  await ensureIndexes(db);
  app = createApp({ db, adminToken: TOKEN });
}, 120_000);

afterAll(async () => {
  await client?.close();
  await mongo?.stop();
});
afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  app = createApp({ db, adminToken: TOKEN });
  await db.orders.deleteMany({});
  await db.reviews.deleteMany({});
  await db.sharedConfigurations.deleteMany({});
  await seedProducts(db, { reset: true });
});

/** Editable fields of a seed product, as the admin UI sends them. */
function productBody(id = 'spiral-vase'): Omit<Product, 'id' | 'createdAt' | 'updatedAt'> {
  const { id: _id, createdAt: _c, updatedAt: _u, ...body } = createSeedProducts().find((p) => p.id === id)!;
  return body;
}

const spiralVase = (overrides: Partial<Customization> = {}): Customization => ({
  dimensions: { widthMm: 110, depthMm: 110, heightMm: 200 },
  colorId: 'white',
  partColors: {},
  engravingText: '',
  engravingFont: 'Georgia',
  engravingColorId: null,
  textureDataUrl: null,
  plates: {},
  ...overrides,
});

const checkout = async (items: OrderInput['items']): Promise<OrderInput> => {
  const input: OrderInput = {
    customer: {
      name: 'Anna Nowak',
      email: 'anna@example.com',
      address: { line1: 'Długa 1', city: 'Kraków', postalCode: '30-001', country: 'Poland' },
    },
    items,
  };
  const preview = await request(app).post('/api/orders/preview').send(input);
  expect([200, 400]).toContain(preview.status);
  return { ...input, ...(preview.status === 200 && { pricingDigest: preview.body.digest }) };
};

describe('admin session', () => {
  it('ignores malformed session cookies and bounds login bodies before the general JSON parser', async () => {
    await request(app).get('/api/products').set('Cookie', 'pf_admin_session=%ZZ').expect(200);
    await request(app).get('/api/admin/session').set('Cookie', 'pf_admin_session=%ZZ').expect(401);
    await request(app).post('/api/admin/login').send({ token: 'x'.repeat(1024) }).expect(413);
    const loggedIn = await request(app).post('/api/admin/login').send({ token: TOKEN }).expect(204);
    const cookie = loggedIn.headers['set-cookie'][0].split(';')[0];
    await request(app).get('/api/admin/session').set('Cookie', cookie).expect(204);
    await request(app).post('/api/admin/logout').set('Cookie', cookie).expect(204);
    await request(app).get('/api/admin/session').set('Cookie', cookie).expect(401);
    const expiring = await request(app).post('/api/admin/login').send({ token: TOKEN }).expect(204);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 9 * 60 * 60 * 1000);
    await request(app).get('/api/admin/session').set('Cookie', expiring.headers['set-cookie'][0].split(';')[0]).expect(401);
    expect(() => createApp({ db, adminToken: ' ' })).toThrow('ADMIN_TOKEN must not be empty.');
  });

  it('never lets a live session cookie vouch for a wrong key', async () => {
    const loggedIn = await request(app).post('/api/admin/login').send({ token: TOKEN }).expect(204);
    const cookie = loggedIn.headers['set-cookie'][0].split(';')[0];
    await request(app).get('/api/admin/session').set('Cookie', cookie).set('Authorization', 'Bearer wrong').expect(401);
    await request(app).get('/api/admin/session').set('Cookie', cookie).set(admin).expect(204);
  });

  it('reports malformed requests as client errors instead of server failures', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const malformed = await request(app).get('/api/products/%E0').expect(400);
    expect(malformed.body.error).toEqual(expect.any(String));
    await request(app).post('/api/orders/preview').set('Content-Encoding', 'unknown')
      .set('Content-Type', 'application/json').send('{}').expect(415);
    expect(logged).not.toHaveBeenCalled();
  });

  it('limits wrong keys on every route without locking out signed-in administrators', async () => {
    const loggedIn = await request(app).post('/api/admin/login').send({ token: TOKEN }).expect(204);
    const cookie = loggedIn.headers['set-cookie'][0].split(';')[0];
    const wrong = { Authorization: 'Bearer wrong' };
    for (let i = 0; i < 10; i++) {
      const path = ['/api/admin/session', '/api/orders'][i % 3];
      if (path) await request(app).get(path).set(wrong).expect(401);
      else await request(app).get('/api/products').set(wrong).expect(200);
    }
    const blocked = await request(app).get('/api/products').set(wrong).expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    await request(app).get('/api/admin/session').set(admin).expect(429);
    await request(app).post('/api/admin/login').send({ token: TOKEN }).expect(429);
    await request(app).get('/api/products').expect(200);
    await request(app).get('/api/admin/session').set(admin).set('Cookie', cookie).expect(204);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    await request(app).get('/api/admin/session').set(admin).expect(204);
  });

  it('applies one login quota across case and slash variants without blocking CORS preflights', async () => {
    const isolated = createApp({ db, adminToken: TOKEN, allowedOrigins: ['https://admin.example'] });
    for (let i = 0; i < 10; i++) {
      await request(isolated).post(i % 2 ? '/API/ADMIN/LOGIN/' : '/api/admin/login')
        .send({ token: 'wrong' }).expect(401);
    }
    const limited = await request(isolated).post('/api/ADMIN/LOGIN').set('Origin', 'https://admin.example')
      .send({ token: 'wrong' }).expect(429);
    expect(limited.headers['access-control-allow-origin']).toBe('https://admin.example');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    await request(isolated).options('/api/admin/login').set('Origin', 'https://admin.example')
      .set('Access-Control-Request-Method', 'POST').expect(204);
  });

  it('bounds API traffic across arbitrary paths rather than allocating a quota for every URL', async () => {
    const isolated = createApp({ db, adminToken: TOKEN });
    for (let i = 0; i < 300; i++) await request(isolated).get(`/api/missing-${i}`).expect(404);
    await request(isolated).get('/api/health').expect(429);
  });

  it('allows both configured frontends, including authenticated upload preflights, and rejects other origins', async () => {
    const isolated = createApp({ db, adminToken: TOKEN, allowedOrigins: ['https://shop.example', 'https://admin.example'] });
    for (const origin of ['https://shop.example', 'https://admin.example']) {
      await request(isolated).get('/api/health').set('Origin', origin)
        .expect('Access-Control-Allow-Origin', origin)
        .expect('Access-Control-Expose-Headers', /X-Total-Count/).expect(200);
    }
    const preflight = await request(isolated).options('/api/model-files')
      .set('Origin', 'https://admin.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,x-file-name').expect(204);
    expect(preflight.headers['access-control-allow-headers'].toLowerCase()).toContain('x-file-name');
    await request(isolated).get('/api/health').set('Origin', 'https://unconfigured.example').expect(403);
  });

  it('serves its own demo models but never serves a frontend application', async () => {
    const model = await request(app).get('/models/twisted-star-vase.stl').expect(200);
    expect(model.headers['content-type']).not.toContain('text/html');
    for (const path of ['/', '/admin', '/product/spiral-vase']) {
      await request(app).get(path).expect('Content-Type', /json/).expect(404);
    }
  });

  it('accepts the admin token and rejects anything else', async () => {
    await request(app).get('/api/admin/session').set(admin).expect(204);
    await request(app).get('/api/admin/session').set({ Authorization: 'Bearer wrong' }).expect(401);
    await request(app).get('/api/admin/session').expect(401);
  });
});

describe('products', () => {
  it('validates measured selected plates without rejecting thin plates, unselected measurements or legacy absence', async () => {
    const body = productBody('twisted-star-vase');
    const invalid = {
      id: 1, name: 'Oversized plate', objectCount: 1, parts: [],
      model: { widthMm: 1000, depthMm: 1, heightMm: 1, volumeCm3: 99999 },
    };
    const thin = {
      id: 2, name: 'Thin plate', objectCount: 1, parts: [],
      model: { widthMm: 20, depthMm: 20, heightMm: 2, volumeCm3: 0.8 },
    };
    const mesh = { ...body.mesh!, plates: [invalid, thin], selectedPlates: [1] };
    for (const response of [
      await request(app).post('/api/products').set(admin).send({ ...body, mesh }).expect(400),
      await request(app).put('/api/products/twisted-star-vase').set(admin).send({ ...body, mesh }).expect(400),
    ]) {
      expect(response.body.details).toContain('Oversized plate: Selected plate measurements must have positive dimensions, fit the printer, and have a valid solid volume.');
    }
    const selectedThin = await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...body, mesh: { ...mesh, selectedPlates: [2] },
    }).expect(200);
    expect(selectedThin.body.mesh.plates[1].model.heightMm).toBe(2);
    const { model: _model, ...legacyPlate } = invalid;
    const legacy = await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...body, revision: selectedThin.body.revision, mesh: { ...mesh, plates: [legacyPlate], selectedPlates: [1] },
    }).expect(200);
    expect(legacy.body.mesh.plates[0]).not.toHaveProperty('model');
  });

  it('preserves discounts but rejects products whose stacked filament discounts permit negative prices', async () => {
    const body = productBody();
    const part = { name: 'Part', fileColor: '#ffffff' };
    const mesh = {
      ...productBody('tricolor-star-vase').mesh!,
      parts: ['base', 'body', 'rim'].map((key) => ({ ...part, key })),
      plates: [], selectedPlates: [],
    };
    const colors = body.colors.slice(0, 3).map((color) => ({ ...color, priceDelta: -2 }));
    const negative = { ...body, fixedFee: 5, colors, mesh };
    for (const response of [
      await request(app).post('/api/products').set(admin).send(negative).expect(400),
      await request(app).put('/api/products/spiral-vase').set(admin).send(negative).expect(400),
    ]) {
      expect(response.body.details).toContain('Color discounts must not make a configuration price negative.');
    }
    const valid = await request(app).put('/api/products/spiral-vase').set(admin).send({
      ...negative, colors: colors.map((color) => ({ ...color, priceDelta: -1 })),
    }).expect(200);
    expect(valid.body.colors.every((color: { priceDelta: number }) => color.priceDelta === -1)).toBe(true);
  });

  it('rejects duplicate color IDs, plate IDs and per-surface part keys while allowing keys shared across plates', async () => {
    const body = productBody('twisted-star-vase');
    const part = { key: 'body', name: 'Body', fileColor: '#ffffff' };
    const plates = [
      { id: 1, name: 'Base', objectCount: 1, parts: [part] },
      { id: 2, name: 'Lid', objectCount: 1, parts: [part] },
    ];
    const mesh = { ...body.mesh!, parts: [part], plates, selectedPlates: [1, 2] };
    const valid = { ...body, mesh };
    const cases = [
      { input: { ...valid, colors: [body.colors[0], body.colors[0]] }, message: 'Color IDs must be unique.' },
      { input: { ...valid, mesh: { ...mesh, plates: [plates[0], { ...plates[1], id: 1 }] } }, message: 'Plate IDs must be unique.' },
      { input: { ...valid, mesh: { ...mesh, parts: [part, part] } }, message: 'Color part keys must be unique within each surface.' },
      { input: { ...valid, mesh: { ...mesh, plates: [{ ...plates[0], parts: [part, part] }, plates[1]] } }, message: 'Color part keys must be unique within each surface.' },
    ];
    for (const { input, message } of cases) {
      for (const response of [
        await request(app).post('/api/products').set(admin).send(input).expect(400),
        await request(app).put('/api/products/twisted-star-vase').set(admin).send(input).expect(400),
      ]) {
        expect(response.body.details.join(' ')).toContain(message);
      }
    }
    const saved = await request(app).put('/api/products/twisted-star-vase').set(admin).send(valid).expect(200);
    expect(saved.body.mesh.plates.map((plate: { parts: { key: string }[] }) => plate.parts[0].key))
      .toEqual(['body', 'body']);
    expect(await db.products.countDocuments()).toBe(createSeedProducts().length);
  });

  it('rejects nonscalar and invalid list query values instead of passing them to MongoDB', async () => {
    for (const query of ['limit=1.5', 'limit=Infinity', 'limit=0', 'limit=abc', 'limit=1&limit=2',
      'minPrice=abc', 'minPrice=-1', 'minPrice=20&maxPrice=10', 'minPrice=1&minPrice=2',
      'search=one&search=two', 'sort=unknown', 'cursor=']) {
      await request(app).get(`/api/products?${query}`).expect(400);
    }
    await request(app).get('/api/products?limit=1000').expect(200);
  });

  it('retries concurrent product slug collisions and reports a raced-away replacement as missing', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () =>
      request(app).post('/api/products').set(admin).send({ ...productBody(), name: 'Concurrent Vase' }).expect(201)));
    expect(new Set(results.map(({ body }) => body.id)).size).toBe(4);
    expect(await db.products.countDocuments({ name: 'Concurrent Vase' })).toBe(4);
    vi.spyOn(db.products, 'replaceOne').mockImplementationOnce(async () => {
      await db.products.deleteOne({ id: 'spiral-vase' });
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null };
    });
    await request(app).put('/api/products/spiral-vase').set(admin).send(productBody()).expect(404);
  });

  it('creates expiring, token-protected configuration links for published products', async () => {
    const input = { productId: 'spiral-vase', customization: spiralVase(), quantity: 2 };
    const created = await request(app).post('/api/shared-configurations').send(input).expect(201);
    expect(created.body.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Date(created.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    expect(created.headers['cache-control']).toBe('no-store');
    const shared = await request(app).get(`/api/shared-configurations/${created.body.id}`).expect(200);
    expect(shared.body).toEqual(input);
    expect(shared.headers['cache-control']).toBe('no-store');
    await request(app).get('/api/shared-configurations/unknown').expect(404);
    await request(app).post('/api/shared-configurations').send({ ...input, productId: 'moon-lamp' }).expect(404);
    await request(app).post('/api/shared-configurations').send({ ...input, quantity: 0 }).expect(400);
    await db.sharedConfigurations.updateOne({ id: created.body.id }, { $set: { expiresAt: new Date(0) } });
    await request(app).get(`/api/shared-configurations/${created.body.id}`).expect(404);
  });

  it('limits share creation independently from link reads', async () => {
    const isolated = createApp({ db, adminToken: TOKEN });
    const input = { productId: 'spiral-vase', customization: spiralVase(), quantity: 1 };
    for (let i = 0; i < 10; i++) {
      await request(isolated).post('/api/shared-configurations').send(input).expect(201);
    }
    await request(isolated).post('/api/shared-configurations').send(input).expect(429);
    const saved = await db.sharedConfigurations.findOne({});
    expect(saved).not.toBeNull();
    await request(isolated).get(`/api/shared-configurations/${saved!.id}`).expect(200);
  });

  it('paginates every sort deterministically, including ties, without changing the total', async () => {
    const seed = createSeedProducts()[0];
    await db.products.deleteMany({});
    await db.products.insertMany(Array.from({ length: 7 }, (_, index) => ({
      ...seed, id: `page-${index}`, name: index < 4 ? 'Same' : 'Other',
      basePrice: index < 4 ? 10 : 20, createdAt: '2026-01-01T00:00:00.000Z', published: true,
    })));
    for (const sort of ['name', 'price-asc', 'price-desc', 'featured']) {
      const seen: string[] = [];
      let cursor = '';
      for (;;) {
        const query = new URLSearchParams({ sort, limit: '2', ...(cursor && { cursor }) });
        const response = await request(app).get(`/api/products?${query}`).expect(200);
        expect(response.headers['x-total-count']).toBe('7');
        const page = response.body as Product[];
        seen.push(...page.map((product) => product.id));
        if (page.length < 2) break;
        cursor = page[page.length - 1].id;
      }
      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
    }
    await request(app).get('/api/products?cursor=missing').expect(400);
    await request(app).get('/api/products').set(admin).expect('Cache-Control', 'private, no-store');
  });

  it('saves rich descriptions and carousel-only media without changing legacy plain descriptions', async () => {
    const body = productBody();
    const gallery = [
      { type: 'image', url: '/api/media-files/example', alt: 'Carousel only' },
      { type: 'video', url: 'https://youtu.be/dQw4w9WgXcQ', alt: 'Video' },
    ];
    const description = '<h2>Details</h2><p><strong>Solid</strong> print</p><img src="https://images.example/photo.png" alt="Photo"><video src="https://youtu.be/dQw4w9WgXcQ" title="Demo"></video>';
    await request(app).put('/api/products/spiral-vase').set(admin).send({
      ...body, description, descriptionFormat: 'html', gallery,
    }).expect(200);
    const saved = (await request(app).get('/api/products/spiral-vase').expect(200)).body as Product;
    expect(saved.descriptionFormat).toBe('html');
    expect(saved.description).toContain('<strong>Solid</strong>');
    expect(saved.description).toContain('controls');
    expect(saved.gallery).toEqual(gallery);
    const plain = 'Literally <strong>not HTML</strong>';
    const legacy = await request(app).put('/api/products/spiral-vase').set(admin).send({ ...body, revision: saved.revision, description: plain }).expect(200);
    expect(legacy.body.description).toBe(plain);
    expect(legacy.body.descriptionFormat).toBeUndefined();
  });

  it('sanitizes rich HTML and rejects unsafe gallery URLs and oversized descriptions', async () => {
    const body = productBody();
    const result = await request(app).put('/api/products/spiral-vase').set(admin).send({
      ...body, descriptionFormat: 'html',
      description: '<p onclick="alert(1)">Safe<script>alert(1)</script></p><img src="javascript:alert(1)" onerror="alert(1)"><iframe src="https://evil.example"></iframe><video src="https://example.com/demo.mp4" autoplay onplay="alert(1)"></video>',
    }).expect(200);
    expect(result.body.description).toContain('<p>Safe</p>');
    expect(result.body.description).not.toMatch(/script|onclick|onerror|iframe|autoplay|onplay/);
    for (const url of ['javascript:alert(1)', 'data:image/png;base64,AA==', '//evil.example/a.png', 'https://%']) {
      await request(app).put('/api/products/spiral-vase').set(admin).send({
        ...body, gallery: [{ type: 'image', url, alt: '' }],
      }).expect(400);
    }
    await request(app).put('/api/products/spiral-vase').set(admin).send({ ...body, description: 'x'.repeat(100_001) }).expect(400);
  });

  it('lists only published products to customers, everything to admins', async () => {
    const publicIds = (await request(app).get('/api/products').expect(200)).body.map((p: Product) => p.id);
    const adminIds = (await request(app).get('/api/products').set(admin).expect(200)).body.map((p: Product) => p.id);
    expect(publicIds).not.toContain('moon-lamp');
    expect(adminIds).toContain('moon-lamp');
    expect(adminIds).toHaveLength(createSeedProducts().length);
  });

  it('hides unpublished products from customers', async () => {
    await request(app).get('/api/products/moon-lamp').expect(404);
    const { body } = await request(app).get('/api/products/moon-lamp').set(admin).expect(200);
    expect(body).toMatchObject({ id: 'moon-lamp', published: false });
    expect(body).not.toHaveProperty('_id');
  });

  it('requires the admin token to create, update or delete', async () => {
    await request(app).post('/api/products').send(productBody()).expect(401);
    await request(app).put('/api/products/spiral-vase').send(productBody()).expect(401);
    await request(app).delete('/api/products/spiral-vase').expect(401);
  });

  it('creates products with a unique id derived from the name', async () => {
    const body = { ...productBody(), name: 'Spiral Vase', id: 'ignored' };
    const first = await request(app).post('/api/products').set(admin).send(body).expect(201);
    expect(first.body.id).toBe('spiral-vase-2'); // the seed already has "spiral-vase"
    expect(first.headers.location).toBe('/api/products/spiral-vase-2');
    const second = await request(app).post('/api/products').set(admin).send(body).expect(201);
    expect(second.body.id).toBe('spiral-vase-3');
  });

  it('reports business-rule problems from the shared validation', async () => {
    const { body } = await request(app)
      .post('/api/products')
      .set(admin)
      .send({ ...productBody(), basePrice: 10, fixedFee: 20 })
      .expect(400);
    expect(body).toEqual({
      error: 'The product has problems.',
      details: ["Fixed fee can't be more than the price at original size."],
    });
  });

  it('rejects malformed bodies and unsafe model URLs', async () => {
    const { name: _name, ...missingName } = productBody();
    const malformed = await request(app).post('/api/products').set(admin).send(missingName).expect(400);
    expect(malformed.body.error).toBe('Invalid request.');
    expect(malformed.body.details[0]).toMatch(/^name:/);

    const mesh = { ...productBody('twisted-star-vase').mesh!, url: 'javascript:alert(1)' };
    await request(app).post('/api/products').set(admin).send({ ...productBody(), mesh }).expect(400);
    for (const url of ['//evil.example/model.stl', '/\\evil.example/model.stl', 'https://%', 'https://example.com/ model.stl']) {
      await request(app).post('/api/products').set(admin).send({ ...productBody(), mesh: { ...mesh, url } }).expect(400);
    }
  });

  it('updates a product, keeping its id and creation time', async () => {
    const before = (await request(app).get('/api/products/spiral-vase').expect(200)).body as Product;
    const { body } = await request(app)
      .put('/api/products/spiral-vase')
      .set(admin)
      .send({ ...productBody(), basePrice: 40 })
      .expect(200);
    expect(body).toMatchObject({ id: 'spiral-vase', basePrice: 40, createdAt: before.createdAt });
    expect(body.updatedAt).not.toBe(before.updatedAt);
    await request(app).put('/api/products/nope').set(admin).send(productBody()).expect(404);
  });

  it('stores the selected plates of a multi-plate project', async () => {
    const plates = [
      { id: 1, name: 'Vase', objectCount: 1, parts: [] },
      { id: 2, name: 'Minis', objectCount: 2, parts: [] },
    ];
    const body = productBody('twisted-star-vase');
    const ok = await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...body, mesh: { ...body.mesh!, plates, selectedPlates: [2] },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.mesh.selectedPlates).toEqual([2]);
    const bad = await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...body, revision: ok.body.revision, mesh: { ...body.mesh!, plates, selectedPlates: [9] },
    });
    expect(bad.body.details).toEqual(['Choose at least one valid, distinct plate for this product.']);
  });

  it('persists a multi-plate set and prices and snapshots the entire set on checkout', async () => {
    const body = productBody('twisted-star-vase');
    const plates = [
      { id: 1, name: 'First cube', objectCount: 1, parts: [], model: { widthMm: 10, depthMm: 10, heightMm: 10, volumeCm3: 1 } },
      { id: 2, name: 'Second cube', objectCount: 1, parts: [], model: { widthMm: 10, depthMm: 10, heightMm: 10, volumeCm3: 1 } },
    ];
    await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...body,
      basePrice: 20, fixedFee: 4,
      model: { widthMm: 10, depthMm: 10, heightMm: 10, volumeCm3: 2 },
      mesh: { ...body.mesh!, plates, selectedPlates: [1, 2] },
    }).expect(200);
    const saved = (await request(app).get('/api/products/twisted-star-vase').expect(200)).body as Product;
    expect(saved.mesh?.selectedPlates).toEqual([1, 2]);
    expect(saved.mesh?.plates).toEqual(plates);
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: saved.id,
      customization: spiralVase({ dimensions: { widthMm: 5, depthMm: 5, heightMm: 5 }, engravingFont: 'Arial' }),
      quantity: 2,
    }])).expect(201);
    expect(order.total).toBe(12); // Two complete sets: 2 × (4 + 16 × 0.5³).
    expect(order.items[0].plates).toEqual(
      plates.map(({ model: _model, parts: _parts, ...plate }) => expect.objectContaining(plate)),
    );
    expect(order.items[0].priceLines[0]).toMatchObject({
      amount: 6,
      label: expect.stringContaining('2 plates'),
      note: expect.stringContaining('0.25 cm³'),
    });
    for (const selectedPlates of [[], [1, 1], [1, 99]]) {
      await request(app).put('/api/products/twisted-star-vase').set(admin).send({
        ...body, revision: saved.revision, mesh: { ...body.mesh!, plates, selectedPlates },
      }).expect(400);
    }
  });

  it('deletes a product', async () => {
    await request(app).delete('/api/products/pen-holder').set(admin).expect(204);
    await request(app).get('/api/products/pen-holder').expect(404);
    await request(app).delete('/api/products/pen-holder').set(admin).expect(404);
  });
});

describe('repeated checkout', () => {
  const key = 'K'.repeat(43);
  const line = { productId: 'spiral-vase', quantity: 1, customization: spiralVase({ textureDataUrl: null }) };

  it('returns the placed order and its tracking token instead of ordering twice', async () => {
    const input = { ...await checkout([line]), checkoutKey: key };
    const [first, concurrent] = await Promise.all([1, 2].map(() => request(app).post('/api/orders').send(input).expect(201)));
    expect(concurrent.body).toEqual(first.body);
    expect(first.body).not.toHaveProperty('changesIgnored');
    expect(first.body).not.toHaveProperty('checkout');
    await request(app).post('/api/orders/track').send({ number: first.body.number, token: first.body.trackingToken }).expect(200);

    // Neither later catalog changes nor the shop's private records affect a retry.
    await request(app).patch(`/api/orders/${first.body.id}`).set(admin).send({ revision: 1, adminNote: 'Private note' }).expect(200);
    await db.products.updateOne({ id: 'spiral-vase' }, { $set: { published: false } });
    const retry = await request(app).post('/api/orders').send(input).expect(201);
    expect(retry.body).toMatchObject({ id: first.body.id, trackingToken: first.body.trackingToken, adminNote: '' });
    const changed = await request(app).post('/api/orders').send({ ...input, customerNote: 'New note' }).expect(201);
    expect(changed.body).toMatchObject({ id: first.body.id, changesIgnored: true });
    expect(await db.orders.countDocuments()).toBe(1);

    for (const path of ['/api/orders', '/api/orders?view=summary']) {
      expect((await request(app).get(path).set(admin).expect(200)).body[0]).not.toHaveProperty('checkout');
    }
    expect((await request(app).get(`/api/orders/${first.body.id}`).set(admin).expect(200)).body).not.toHaveProperty('checkout');
    expect(JSON.stringify(await db.orders.findOne({ id: first.body.id }))).not.toContain(key);
  });

  it('recovers across backend processes and still places separate orders for other or missing keys', async () => {
    const input = { ...await checkout([line]), checkoutKey: key };
    const other = createApp({ db: openDatabase(client.db('test')), adminToken: TOKEN });
    const results = await Promise.all([app, other].map((server) => request(server).post('/api/orders').send(input).expect(201)));
    expect(results[0].body.id).toBe(results[1].body.id);
    expect(await db.orders.countDocuments()).toBe(1);
    await request(app).post('/api/orders').send({ ...input, checkoutKey: 'L'.repeat(43) }).expect(201);
    const { checkoutKey: _key, ...without } = input;
    for (let i = 0; i < 2; i++) await request(app).post('/api/orders').send(without).expect(201);
    expect(await db.orders.countDocuments()).toBe(4);
    await request(app).post('/api/orders').send({ ...input, checkoutKey: 'guessable' }).expect(400);
  });
});

describe('product ids', () => {
  it('never gives a new product the id of a deleted one that was ordered, reviewed or shared', async () => {
    const recreate = async () => {
      const { body } = await request(app).post('/api/products').set(admin).send({ ...productBody(), name: 'Spiral Vase' }).expect(201);
      await request(app).delete(`/api/products/${body.id}`).set(admin).expect(204);
      return body.id as string;
    };
    await request(app).post('/api/orders').send(await checkout([
      { productId: 'spiral-vase', quantity: 1, customization: spiralVase() }])).expect(201);
    await request(app).delete('/api/products/spiral-vase').set(admin).expect(204);
    expect(await recreate()).toBe('spiral-vase-2');
    await db.orders.deleteMany({});
    expect(await recreate()).toBe('spiral-vase');
    await db.reviews.insertOne({ id: 'r', productId: 'spiral-vase', orderId: 'o', author: 'A', rating: 5, text: 'Nice',
      status: 'approved', createdAt: '2026-01-01' });
    expect(await recreate()).toBe('spiral-vase-2');
  });
});

describe('orders', () => {
  it('validates order pagination and keeps all authenticated order responses uncacheable', async () => {
    for (const query of ['limit=1.5', 'limit=Infinity', 'limit=-1', 'limit=1&limit=2', 'search=one&search=two']) {
      await request(app).get(`/api/orders?${query}`).set(admin).expect(400);
    }
    const { body } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    await request(app).get(`/api/orders/${body.id}`).set(admin).expect('Cache-Control', 'private, no-store').expect(200);
    await request(app).patch(`/api/orders/${body.id}`).set(admin).send({ adminNote: 'private', revision: body.workflow.revision })
      .expect('Cache-Control', 'private, no-store').expect(200);
    await request(app).get('/api/products/moon-lamp').set(admin)
      .expect('Cache-Control', 'private, no-store').expect('Vary', /Authorization/).expect(200);
  });

  it('handles country names matching object prototype keys and rejects phone numbers without digits', async () => {
    const input = await checkout([{ productId: 'spiral-vase', customization: spiralVase(), quantity: 1 }]);
    input.customer.address.country = 'constructor';
    const result = await request(app).post('/api/orders').send(input).expect(201);
    expect(result.body.customer.address.country).toBe('constructor');
    for (const phone of ['(----)', '12---']) {
      await request(app).post('/api/orders').send({ ...input, customer: { ...input.customer, phone } }).expect(400);
    }
    const normalized = await request(app).post('/api/orders').send({
      ...input, customer: { ...input.customer, phone: '0048 123-456-789' },
    }).expect(201);
    expect(normalized.body.customer.phone).toBe('+48123456789');
  });

  it('rejects unrepresentable and negative legacy prices before persisting an order', async () => {
    const input = await checkout([{ productId: 'spiral-vase', customization: spiralVase(), quantity: 1 }]);
    await db.products.updateOne({ id: 'spiral-vase' }, { $set: { basePrice: Number.MAX_VALUE } });
    await request(app).post('/api/orders').send(input).expect(400);
    const body = productBody();
    await db.products.updateOne({ id: 'spiral-vase' }, {
      $set: { basePrice: body.basePrice, colors: body.colors.map((color) => ({ ...color, priceDelta: -1000 })) },
    });
    await request(app).post('/api/orders').send(input).expect(400);
    expect(await db.orders.countDocuments()).toBe(0);
  });

  it('rejects malformed, nonimage, truncated and MIME-mismatched texture data on checkout and sharing', async () => {
    for (const textureDataUrl of ['data:image/png;base64,====', 'data:image/png;base64,AA==',
      TEXTURE.replace('image/png', 'image/jpeg'), 'data:image/png;base64,iVBORw0KGgo=']) {
      const customization = spiralVase({ textureDataUrl });
      await request(app).post('/api/orders').send(await checkout([{
        productId: 'spiral-vase', customization, quantity: 1,
      }])).expect(400);
      await request(app).post('/api/shared-configurations').send({
        productId: 'spiral-vase', customization, quantity: 1,
      }).expect(400);
    }
    expect(await db.orders.countDocuments()).toBe(0);
    await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase({ textureDataUrl: TEXTURE }), quantity: 1,
    }])).expect(201);
  });

  it('accepts one review per delivered purchase and publishes it only after admin approval', async () => {
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    const input = {
      productId: 'spiral-vase', number: order.number, token: order.trackingToken,
      author: 'Customer', rating: 5, text: '<script>Not HTML</script>',
    };
    await request(app).post('/api/reviews').send(input).expect(404);
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ status: 'delivered', revision: order.workflow.revision, correction: true, note: 'Imported completed delivery' }).expect(200);
    await request(app).post('/api/reviews').send({ ...input, token: 'A'.repeat(43) }).expect(404);
    await request(app).post('/api/reviews').send({ ...input, productId: 'pen-holder' }).expect(404);
    const created = await request(app).post('/api/reviews').send(input).expect(201);
    expect(created.body).toMatchObject({ status: 'pending' });
    await request(app).post('/api/reviews').send(input).expect(409);
    expect((await request(app).get('/api/reviews?productId=spiral-vase').expect(200)).body).toEqual([]);
    await request(app).get('/api/reviews/moderation').expect(401);
    await request(app).patch(`/api/reviews/${created.body.id}`).send({ status: 'approved' }).expect(401);
    const pending = await request(app).get('/api/reviews/moderation').set(admin).expect(200);
    expect(pending.body[0]).not.toHaveProperty('orderId');
    await request(app).patch(`/api/reviews/${created.body.id}`).set(admin).send({ status: 'approved' }).expect(200);
    const ratings = await request(app).post('/api/reviews/ratings')
      .send({ productIds: ['spiral-vase', 'moon-lamp'] }).expect(200);
    expect(ratings.body).toEqual([{ productId: 'spiral-vase', count: 1, average: 5 }]);
    await request(app).post('/api/reviews/ratings').send({ productIds: Array(101).fill('spiral-vase') }).expect(400);
    const publicReviews = await request(app).get('/api/reviews?productId=spiral-vase').expect(200);
    expect(publicReviews.body).toHaveLength(1);
    expect(publicReviews.body[0]).toMatchObject({ author: 'Customer', rating: 5, text: input.text });
    expect(publicReviews.body[0]).not.toHaveProperty('orderId');
    expect(publicReviews.body[0]).not.toHaveProperty('status');
    await request(app).patch(`/api/reviews/${created.body.id}`).set(admin).send({ status: 'rejected' }).expect(200);
    expect((await request(app).get('/api/reviews?productId=spiral-vase').expect(200)).body).toEqual([]);
  });

  it('reports full matching order counts, UTC trends and non-cancelled order values only to admins', async () => {
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    await db.orders.deleteMany({});
    const { trackingToken: _token, ...stored } = order;
    await db.orders.insertMany([
      { ...stored, id: 'report-1', number: 'report-1', createdAt: '2026-01-01T10:00:00.000Z', status: 'pending' },
      { ...stored, id: 'report-2', number: 'report-2', createdAt: '2026-01-01T23:59:59.999Z', status: 'cancelled' },
      { ...stored, id: 'report-3', number: 'report-3', createdAt: '2026-01-02T00:00:00.000Z', status: 'printing' },
    ]);
    await request(app).get('/api/reports/orders').expect(401);
    const result = await request(app).get('/api/reports/orders?from=2026-01-01&to=2026-01-01').set(admin).expect(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body).toEqual({
      orderCount: 2, cancelledCount: 1, totals: [{ currency: 'USD', amount: order.total }],
      daily: [{ date: '2026-01-01', count: 2 }],
      products: [{ productId: 'spiral-vase', productName: 'Spiral Vase', quantity: 1 }],
    });
    await request(app).get('/api/reports/orders?from=2026-01-02&to=2026-01-01').set(admin).expect(400);
    await request(app).get('/api/reports/orders?from=2026-02-31').set(admin).expect(400);
    const empty = await request(app).get('/api/reports/orders?from=2025-01-01&to=2025-01-02').set(admin).expect(200);
    expect(empty.body).toEqual({ orderCount: 0, cancelledCount: 0, totals: [], daily: [], products: [] });
  });

  it('allows guest tracking only with the one-time token and never exposes the stored hash', async () => {
    const response = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    const order = response.body;
    expect(response.headers['cache-control']).toBe('no-store');
    expect(order.trackingToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(order).not.toHaveProperty('trackingTokenHash');
    const stored = await db.orders.findOne({ id: order.id });
    expect(stored?.trackingTokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(order.trackingToken);
    const tracked = await request(app).post('/api/orders/track')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(tracked.headers['cache-control']).toBe('no-store');
    expect(tracked.body).toEqual({
      number: order.number, status: 'pending', createdAt: order.createdAt, total: order.total,
      currency: order.currency,
      workflow: { revision: 1, proofRequired: false, defectWindowDays: 30, defects: [] },
      items: order.items.map((item: Order['items'][number]) => ({
        productName: item.productName, quantity: item.quantity, lineTotal: item.lineTotal,
      })),
    });
    await request(app).post('/api/orders/track').send({ number: order.number, token: 'A'.repeat(43) }).expect(404);
    await request(app).post('/api/orders/track').send({ number: 'missing', token: order.trackingToken }).expect(404);
    await request(app).post('/api/orders/track/reorder').send({ number: order.number, token: 'A'.repeat(43) }).expect(404);
    const reorder = await request(app).post('/api/orders/track/reorder')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(reorder.headers['cache-control']).toBe('no-store');
    expect(reorder.body).toEqual(order.items.map(({ productId, customization, quantity }: Order['items'][number]) =>
      ({ productId, customization, quantity })));
    const listed = await request(app).get('/api/orders').set(admin).expect(200);
    const detail = await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200);
    const updated = await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ adminNote: 'private', revision: order.workflow.revision }).expect(200);
    for (const result of [listed.body[0], detail.body, updated.body]) {
      expect(result).not.toHaveProperty('trackingTokenHash');
      expect(result).not.toHaveProperty('trackingToken');
    }
    const afterUpdate = await request(app).post('/api/orders/track')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(afterUpdate.body).not.toHaveProperty('adminNote');
    for (const trackingUrl of ['javascript:alert(1)', 'http://example.com', 'https://user:pass@example.com', 'https://example.com/\npath']) {
      await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ trackingUrl, revision: updated.body.workflow.revision }).expect(400);
    }
    await request(app).patch(`/api/orders/${order.id}`).send({ trackingUrl: 'https://example.com/tracking' }).expect(401);
    const linked = await request(app).patch(`/api/orders/${order.id}`).set(admin)
      .send({ trackingUrl: 'https://example.com/tracking', revision: updated.body.workflow.revision }).expect(200);
    const withTracking = await request(app).post('/api/orders/track')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(withTracking.body.trackingUrl).toBe('https://example.com/tracking');
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ trackingUrl: '', revision: linked.body.workflow.revision }).expect(200);
    const cleared = await request(app).post('/api/orders/track')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(cleared.body).not.toHaveProperty('trackingUrl');
    await db.orders.updateOne({ id: order.id }, { $unset: { trackingTokenHash: '' } });
    await request(app).post('/api/orders/track').send({ number: order.number, token: order.trackingToken }).expect(404);
  });

  it('paginates orders with identical timestamps and counts the whole filtered result', async () => {
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    await db.orders.deleteMany({});
    await db.orders.insertMany(Array.from({ length: 5 }, (_, i) => ({
      ...order, id: `order-${i}`, number: `PF-TEST-${i}`, createdAt: '2026-01-01T00:00:00.000Z',
    })));
    const first = await request(app).get('/api/orders?limit=2').set(admin).expect(200);
    const second = await request(app).get(`/api/orders?limit=2&cursor=${first.body[1].id}`).set(admin).expect(200);
    const third = await request(app).get(`/api/orders?limit=2&cursor=${second.body[1].id}`).set(admin).expect(200);
    expect([first, second, third].map((page) => page.headers['x-total-count'])).toEqual(['5', '5', '5']);
    expect([...first.body, ...second.body, ...third.body].map((item) => item.id))
      .toEqual(['order-0', 'order-1', 'order-2', 'order-3', 'order-4']);
    const summary = await request(app).get('/api/orders?view=summary&limit=2').set(admin).expect(200);
    expect(summary.body.map((order: Order) => order.id)).toEqual(first.body.map((order: Order) => order.id));
    expect(summary.body[0]).not.toHaveProperty('workflow');
    expect(summary.body[0]).not.toHaveProperty('trackingTokenHash');
    expect(first.body[0].items[0]).toHaveProperty('customization');
    expect(summary.body[0].items[0]).not.toHaveProperty('customization');
    expect(summary.body[0].items[0]).toMatchObject({ quantity: first.body[0].items[0].quantity });
    await request(app).get('/api/orders?cursor=missing').set(admin).expect(400);
    expect(first.headers['cache-control']).toBe('private, no-store');
  });
  it('persists per-plate placement and snapshots trusted settings, not customer-supplied placement', async () => {
    const body = productBody('twisted-star-vase');
    const first = { text: { centerX: 20, centerY: 70, horizontalAlign: 'left', verticalAlign: 'top' } };
    const second = { texture: { centerX: 75, centerY: 40, width: 30, height: 25 } };
    const plates = [
      { id: 1, name: 'Base', objectCount: 1, parts: [], decorationLayout: first },
      { id: 2, name: 'Lid', objectCount: 1, parts: [], decorationLayout: second },
    ];
    const updated = { ...body, mesh: { ...body.mesh!, plates, selectedPlates: [1, 2] } };
    await request(app).put('/api/products/twisted-star-vase').set(admin).send(updated).expect(200);
    const saved = (await request(app).get('/api/products/twisted-star-vase').expect(200)).body as Product;
    expect(saved.mesh?.plates.map((plate) => plate.decorationLayout)).toEqual([first, second]);
    const customization = spiralVase({ dimensions: saved.model, engravingFont: 'Arial' });
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: saved.id, quantity: 1,
      customization: {
        ...customization,
        ...{ decorationLayout: { text: { ...first.text, centerX: 99 } } },
        plates: {
          '1': { ...customization, ...{ decorationLayout: second } },
          '2': { ...customization, ...{ decorationLayout: first } },
        },
      },
    }])).expect(201);
    expect(order.items[0].plates.map((plate: NonNullable<OrderItem['plates']>[number]) => plate.appearance?.decorationLayout)).toEqual([first, second]);
    expect(order.items[0].customization).not.toHaveProperty('decorationLayout');
    expect(order.items[0].customization.plates['1']).not.toHaveProperty('decorationLayout');
    await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...updated, revision: saved.revision, mesh: { ...updated.mesh, plates: plates.map((plate) => ({ ...plate, decorationLayout: {} })) },
    }).expect(200);
    const retained = (await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200)).body as Order;
    expect(retained.items[0].plates?.map((plate) => plate.appearance?.decorationLayout)).toEqual([first, second]);
  });

  it('saves product-level placement and rejects invalid text, texture and plate layout settings', async () => {
    const body = productBody();
    const text = { centerX: 0, centerY: 100, horizontalAlign: 'right', verticalAlign: 'bottom' };
    const texture = { centerX: 100, centerY: 0, width: 1, height: 100 };
    await request(app).put('/api/products/spiral-vase').set(admin).send({ ...body, decorationLayout: { text, texture } }).expect(200);
    const saved = (await request(app).get('/api/products/spiral-vase').expect(200)).body as Product;
    expect(saved.decorationLayout).toEqual({ text, texture });
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: saved.id, customization: spiralVase(), quantity: 1,
    }])).expect(201);
    expect(order.items[0].decorationLayout).toEqual({ text, texture });
    const invalid = [
      { text: { ...text, centerX: -1 } }, { text: { ...text, centerY: 101 } },
      { text: { ...text, horizontalAlign: 'justify' } }, { text: { ...text, verticalAlign: 'center' } },
      { texture: { ...texture, width: 0 } }, { texture: { ...texture, height: 101 } },
      { texture: { ...texture, centerX: '20' } }, { texture: { ...texture, centerY: null } },
    ];
    for (const decorationLayout of invalid) {
      await request(app).put('/api/products/spiral-vase').set(admin).send({ ...body, decorationLayout }).expect(400);
    }
    const withMesh = productBody('twisted-star-vase');
    await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...withMesh,
      mesh: {
        ...withMesh.mesh!,
        selectedPlates: [1],
        plates: [{ id: 1, name: 'Invalid', objectCount: 1, parts: [], decorationLayout: invalid[0] }],
      },
    }).expect(400);
  });

  it('keeps independent plate appearances and charges text, texture and premium filament once per set', async () => {
    const body = productBody('twisted-star-vase');
    const parts = [{ key: 'body', name: 'Body', fileColor: '#123456' }];
    const plates = [
      { id: 1, name: 'Base plate', objectCount: 1, parts },
      { id: 2, name: 'Lid plate', objectCount: 1, parts },
    ];
    await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...body,
      mesh: { ...body.mesh!, parts, plates, selectedPlates: [1, 2] },
      texture: { enabled: true, price: 7 },
    }).expect(200);
    const root = spiralVase({
      dimensions: { widthMm: 95.9, depthMm: 95.9, heightMm: 180 },
      engravingText: '', textureDataUrl: null,
    });
    const first = {
      colorId: 'white', partColors: { body: 'gold' }, engravingText: 'First  \n\n',
      engravingFont: 'Arial', engravingColorId: 'gold', textureDataUrl: TEXTURE,
    };
    const second = {
      colorId: 'white', partColors: { body: 'red' }, engravingText: 'Second',
      engravingFont: 'Impact', engravingColorId: null, textureDataUrl: TEXTURE,
    };
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'twisted-star-vase',
      customization: { ...root, plates: { '1': first, '2': second } },
      quantity: 1,
    }])).expect(201);
    expect(order.total).toBe(29 + 3 + 5 + 3 + 7);
    expect(order.items[0].customization.plates).toEqual({
      '1': { ...first, engravingText: 'First' }, '2': second,
    });
    expect(order.items[0].plates).toMatchObject([
      { id: 1, appearance: { parts: [{ name: 'Body', colorName: 'Silk Gold' }], engravingColor: { name: 'Silk Gold' } } },
      { id: 2, appearance: { parts: [{ name: 'Body', colorName: 'Signal Red' }] } },
    ]);
    expect(order.items[0].priceLines.map((line: { label: string }) => line.label)).toEqual([
      expect.stringContaining('2 plates'), 'Color: Silk Gold', 'Engraving', 'Colored engraving', 'Picture texture',
    ]);
    const invalid = await request(app).post('/api/orders').send(await checkout([{
      productId: 'twisted-star-vase',
      customization: { ...root, plates: { '1': first, '2': { ...second, engravingText: '<bad>' } } },
      quantity: 1,
    }])).expect(400);
    expect(invalid.body.details).toEqual([expect.stringMatching(/Lid plate: Use letters/)]);
    await request(app).post('/api/orders').send(await checkout([{
      productId: 'twisted-star-vase',
      customization: { ...root, plates: { '1': { ...first, textureDataUrl: 'https://example.com/unsafe.png' } } },
      quantity: 1,
    }])).expect(400);
  });

  it('prices orders on the server, ignoring any prices sent by the client', async () => {
    const order = await checkout([
      {
        productId: 'spiral-vase',
        customization: spiralVase({ colorId: 'gold', engravingText: 'Anna  \n\n' }),
        quantity: 2,
        // Tampering attempt: unknown fields are stripped, prices are recomputed.
        ...({ unitPrice: 0.01 } as object),
      },
    ]);
    const { body } = await request(app).post('/api/orders').send({
      ...order, payment: { status: 'paid', provider: 'forged', amountMinor: 1 },
    }).expect(201);
    // $32 at original size + $3 Silk Gold + $5 engraving = $40, × 2
    expect(body).toMatchObject({ status: 'pending', total: 80, currency: 'USD', adminNote: '' });
    expect(body.payment).toEqual({
      status: 'not_tracked', provider: null, amountMinor: 8000, currency: 'USD', createdAt: body.createdAt,
    });
    expect(body.number).toMatch(/^PF-\d{6}-[A-HJ-NP-Z2-9]{4}$/);
    expect(body.items[0]).toMatchObject({
      productName: 'Spiral Vase',
      sizeLabel: '110 × 110 × 200 mm',
      colorName: 'Silk Gold',
      unitPrice: 40,
      lineTotal: 80,
    });
    expect(body.items[0].customization.engravingText).toBe('Anna');
    expect(body.items[0].priceLines.map((l: { label: string }) => l.label)).toEqual([
      'Print 110 × 110 × 200 mm',
      'Color: Silk Gold',
      'Engraving',
    ]);
    const updated = await request(app).patch(`/api/orders/${body.id}`).set(admin).send({
      status: 'paid', revision: body.workflow.revision, payment: { status: 'paid', provider: 'forged', amountMinor: 1 },
    }).expect(200);
    expect(updated.body.payment).toEqual(body.payment);
  });

  it('snapshots per-part colors of multi-color models', async () => {
    const customization = spiralVase({ dimensions: { widthMm: 95.9, depthMm: 95.9, heightMm: 180 }, partColors: { 'material:Body:#1f8a8a': 'gold' } });
    const { body } = await request(app)
      .post('/api/orders')
      .send(await checkout([{ productId: 'tricolor-star-vase', customization, quantity: 1 }]))
      .expect(201);
    expect(body.items[0].parts).toEqual([
      { name: 'Base', colorName: 'Original', colorHex: '#2b2b2e' },
      { name: 'Body', colorName: 'Silk Gold', colorHex: '#c9a227' },
      { name: 'Rim', colorName: 'Original', colorHex: '#c9a227' },
    ]);
  });

  it('lists every problem with the items at once', async () => {
    const { body } = await request(app)
      .post('/api/orders')
      .send(
        await checkout([
          { productId: 'spiral-vase', customization: spiralVase({ dimensions: { widthMm: 150, depthMm: 150, heightMm: 300 } }), quantity: 1 },
          { productId: 'moon-lamp', customization: spiralVase(), quantity: 1 },
          { productId: 'spiral-vase', customization: spiralVase({ engravingText: '<b>hi</b>' }), quantity: 1 },
        ]),
      )
      .expect(400);
    expect(body.error).toBe('Some items in your order need attention.');
    expect(body.details).toEqual([
      expect.stringMatching(/^Item 1 \(Spiral Vase\): Height can be at most 270 mm/),
      'Item 2 (Moon Lamp Shade): this product is no longer available.',
      expect.stringMatching(/^Item 3 \(Spiral Vase\): Use letters/),
    ]);
    expect(await db.orders.countDocuments()).toBe(0);
  });

  it('validates the customer details', async () => {
    const order = await checkout([{ productId: 'spiral-vase', customization: spiralVase(), quantity: 1 }]);
    order.customer.email = 'not-an-email';
    order.customer.address.city = ' ';
    const { body } = await request(app).post('/api/orders').send(order).expect(400);
    expect(body.details).toEqual(['customer.email: Enter a valid email address.', 'customer.address.city: City is required.']);
  });

  it('keeps orders private to admins', async () => {
    const { body: order } = await request(app)
      .post('/api/orders')
      .send(await checkout([{ productId: 'spiral-vase', customization: spiralVase(), quantity: 1 }]))
      .expect(201);
    await request(app).get('/api/orders').expect(401);
    await request(app).get(`/api/orders/${order.id}`).expect(401);
    await request(app).patch(`/api/orders/${order.id}`).send({ status: 'paid' }).expect(401);
    await request(app).delete(`/api/orders/${order.id}`).expect(401);
  });

  it('lists newest first, filters by status, and updates status and notes', async () => {
    const place = async () =>
      (
        await request(app)
          .post('/api/orders')
          .send(await checkout([{ productId: 'spiral-vase', customization: spiralVase(), quantity: 1 }]))
          .expect(201)
      ).body as Order;
    const first = await place();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await place();

    const list = (await request(app).get('/api/orders').set(admin).expect(200)).body as Order[];
    expect(list.map((o) => o.id)).toEqual([second.id, first.id]);

    const updated = await request(app)
      .patch(`/api/orders/${first.id}`)
      .set(admin)
      .send({ status: 'shipped', adminNote: 'Tracking 123', revision: first.workflow?.revision ?? 0, correction: true, note: 'Imported shipped order' })
      .expect(200);
    expect(updated.body).toMatchObject({ status: 'shipped', adminNote: 'Tracking 123', total: first.total });

    const shipped = (await request(app).get('/api/orders?status=shipped').set(admin).expect(200)).body as Order[];
    expect(shipped.map((o) => o.id)).toEqual([first.id]);
    await request(app).get('/api/orders?status=lost').set(admin).expect(400);
    await request(app).patch(`/api/orders/${first.id}`).set(admin).send({ status: 'lost' }).expect(400);
    await request(app).patch(`/api/orders/${first.id}`).set(admin).send({ total: 0 }).expect(400);

    await request(app).delete(`/api/orders/${second.id}`).set(admin).expect(204);
    await request(app).get(`/api/orders/${second.id}`).set(admin).expect(404);
  });
});

describe('description images', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6AAAAAElFTkSuQmCC', 'base64');
  it('coordinates media deletion with simultaneous catalog saves and rejects stale upload references', async () => {
    const { body } = await request(app).post('/api/media-files').set(admin)
      .set('Content-Type', 'application/octet-stream').send(png).expect(201);
    let started!: () => void;
    const deleting = new Promise<void>((resolve) => { started = resolve; });
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const originalDelete = db.mediaFiles.delete.bind(db.mediaFiles);
    vi.spyOn(db.mediaFiles, 'delete').mockImplementationOnce(async (id) => {
      started();
      await gate;
      await originalDelete(id);
    });
    const removed = request(app).delete(body.url).set(admin).then((response) => response);
    await deleting;
    const saved = request(app).put('/api/products/spiral-vase').set(admin)
      .send({ ...productBody(), imageUrl: body.url }).then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 20));
    resume();
    expect((await removed).status).toBe(204);
    expect((await saved).status).toBe(400);
    expect((await db.products.findOne({ id: 'spiral-vase' }))?.imageUrl).not.toBe(body.url);
    await request(app).get(body.url).expect(404);
    for (const input of [
      { ...productBody(), gallery: [{ type: 'image', url: body.url, alt: '' }] },
      { ...productBody(), descriptionFormat: 'html', description: `<img src="${body.url}">` },
    ]) {
      await request(app).put('/api/products/spiral-vase').set(admin).send(input).expect(400);
    }
    const current = await db.products.findOne({ id: 'spiral-vase' });
    await request(app).put('/api/products/spiral-vase').set(admin).send({ ...productBody(), revision: current?.revision }).expect(200);
  });

  it('returns 404 for missing media deletions and consistently protects reported references', async () => {
    await request(app).delete('/api/media-files/000000000000000000000000').set(admin).expect(404);
    const { body } = await request(app).post('/api/media-files').set(admin)
      .set('Content-Type', 'application/octet-stream').send(png).expect(201);
    await request(app).put('/api/products/spiral-vase').set(admin).send({
      ...productBody(), imageUrl: body.url.toUpperCase().replace('/API/MEDIA-FILES/', '/API/MEDIA-FILES%2F'),
    }).expect(200);
    const library = await request(app).get('/api/media-files').set(admin).expect(200);
    expect(library.body.items.find((item: { url: string }) => item.url === body.url).inUse).toBe(true);
    await request(app).delete(body.url).set(admin).expect(409);
    const current = await db.products.findOne({ id: 'spiral-vase' });
    await request(app).put('/api/products/spiral-vase').set(admin).send({ ...productBody(), revision: current?.revision }).expect(200);
    await request(app).delete(body.url).expect(401);
    await request(app).delete(body.url).set(admin).expect(204);
    await request(app).delete(body.url).set(admin).expect(404);
  });
  it('reports possible references to administrators without deleting files', async () => {
    const first = await request(app).post('/api/media-files').set(admin)
      .set('Content-Type', 'application/octet-stream').send(png).expect(201);
    const second = await request(app).post('/api/media-files').set(admin)
      .set('Content-Type', 'application/octet-stream').send(png).expect(201);
    await request(app).put('/api/products/spiral-vase').set(admin).send({
      ...productBody(), imageUrl: `https://cdn.example${first.body.url}`,
    }).expect(200);
    await request(app).get('/api/media-files').expect(401);
    const library = await request(app).get('/api/media-files').set(admin).expect(200);
    expect(library.headers['cache-control']).toBe('private, no-store');
    expect(library.body.items.find((item: { url: string }) => item.url === first.body.url).inUse).toBe(true);
    expect(library.body.items.find((item: { url: string }) => item.url === second.body.url).inUse).toBe(false);
    await request(app).get(second.body.url).expect(200);
  });
  it('requires admin upload and publicly serves the original image with its detected MIME type', async () => {
    await request(app).post('/api/media-files').set('Content-Type', 'application/octet-stream').send(png).expect(401);
    const { body } = await request(app).post('/api/media-files').set(admin)
      .set('Content-Type', 'application/octet-stream').send(png).expect(201);
    expect(body.url).toMatch(/^\/api\/media-files\/[a-f0-9]{24}$/);
    const downloaded = await request(app).get(body.url).expect('Content-Type', 'image/png')
      .expect('X-Content-Type-Options', 'nosniff').expect(200);
    expect(downloaded.body).toEqual(png);
    await request(app).get('/api/media-files/not-an-id').expect(404);
    await request(app).get('/api/media-files/000000000000000000000000').expect(404);
  });
  it('rejects nonimages, SVG, truncated files, video uploads and oversized images', async () => {
    for (const data of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      Buffer.from('not an image'),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'),
    ]) {
      await request(app).post('/api/media-files').set(admin)
        .set('Content-Type', 'application/octet-stream').send(data).expect(400);
    }
    await request(app).post('/api/media-files').set(admin)
      .set('Content-Type', 'application/octet-stream').send(Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413);
  });
});

describe('model files', () => {
  const stl = Buffer.alloc(84 + 50); // header + one empty triangle

  const upload = async () =>
    (
      await request(app)
        .post('/api/model-files')
        .set(admin)
        .set('Content-Type', 'application/octet-stream')
        .set('X-File-Name', 'my vase.stl')
        .send(stl)
        .expect(201)
    ).body as { url: string };

  it('coordinates last-reference cleanup with simultaneous model reuse and rejects stale drafts', async () => {
    const { url } = await upload();
    const mesh = {
      url, format: 'stl', fileName: 'shared.stl', sizeBytes: stl.length,
      triangleCount: 1, parts: [], plates: [], selectedPlates: [],
    };
    const { body: product } = await request(app).post('/api/products').set(admin)
      .send({ ...productBody(), mesh }).expect(201);
    let counted!: () => void;
    const checking = new Promise<void>((resolve) => { counted = resolve; });
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const originalCount = db.products.countDocuments.bind(db.products);
    vi.spyOn(db.products, 'countDocuments').mockImplementationOnce(async () => {
      const count = await originalCount({ 'mesh.url': url });
      counted();
      await gate;
      return count;
    });
    const removed = request(app).delete(`/api/products/${product.id}`).set(admin).then((response) => response);
    await checking;
    const created = request(app).post('/api/products').set(admin)
      .send({ ...productBody(), name: 'Concurrent reuse', mesh }).then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 20));
    resume();
    expect((await removed).status).toBe(204);
    expect((await created).status).toBe(400);
    expect(await db.products.countDocuments({ 'mesh.url': url })).toBe(0);
    await request(app).get(url).expect(404);
    await request(app).post('/api/products').set(admin).send({ ...productBody(), mesh }).expect(400);
    await request(app).post('/api/products').set(admin).send(productBody()).expect(201);
  });

  it('stores uploads (admin only) and serves them back', async () => {
    await request(app).post('/api/model-files').set('Content-Type', 'application/octet-stream').send(stl).expect(401);
    const { url } = await upload();
    expect(url).toMatch(/^\/api\/model-files\/[0-9a-f]{24}$/);
    const download = await request(app).get(url).buffer(true).expect(200);
    expect(Buffer.compare(download.body, stl)).toBe(0);
    expect(download.headers['cache-control']).toContain('immutable');
  });

  it('rejects files that are not models', async () => {
    await request(app)
      .post('/api/model-files')
      .set(admin)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('tiny'))
      .expect(400);
  });

  it('deletes a model file once the last product using it is gone', async () => {
    const { url } = await upload();
    const mesh = {
      url,
      format: 'stl' as const,
      fileName: 'my vase.stl',
      sizeBytes: stl.length,
      triangleCount: 1,
      parts: [],
      plates: [],
      selectedPlates: [],
    };
    const a = (await request(app).post('/api/products').set(admin).send({ ...productBody(), mesh }).expect(201)).body;
    const b = (await request(app).post('/api/products').set(admin).send({
      ...productBody(), mesh: { ...mesh, url: url.toUpperCase() },
    }).expect(201)).body;

    await request(app).delete(`/api/products/${a.id}`).set(admin).expect(204);
    await request(app).get(url).expect(200); // still used by b
    await request(app).put(`/api/products/${b.id}`).set(admin).send({ ...productBody(), revision: b.revision, mesh: null }).expect(200);
    await request(app).get(url).expect(404);
  });
});
