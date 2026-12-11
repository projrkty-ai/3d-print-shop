import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSeedProducts } from './domain/data/seedProducts';
import type { CatalogItemInput, CatalogModel, CatalogOrderInput, Customization, Order, OrderItem, PlacedOrder, Product } from './domain/types';
import { DEFAULT_PRICING, startingPrice } from './domain/utils/pricing';
import { createApp } from './app';
import { seedProducts, type Storage } from './storage';
import { deleteAllOrders, openTestStorage, updateProduct } from './storage/testStorage';

const TOKEN = 'test-admin-token';
const TEXTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6AAAAAElFTkSuQmCC';
const admin = { Authorization: `Bearer ${TOKEN}` };

let db: Storage;
let stop: (() => Promise<void>) | undefined;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  ({ storage: db, stop } = await openTestStorage('test'));
  app = createApp({ db, adminToken: TOKEN });
}, 120_000);

afterAll(async () => {
  await stop?.();
});
afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  app = createApp({ db, adminToken: TOKEN });
  await deleteAllOrders(db);
  await seedProducts(db, { reset: true });
  await db.settings.putPricing(DEFAULT_PRICING);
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

/** The configured product of a catalog order's item. */
const catalogModel = (order: Order, index = 0) => order.items[index].model as CatalogModel;

/** Catalog products as customers order them: with the digest of the prices they reviewed. */
const checkout = async (items: CatalogItemInput[]): Promise<CatalogOrderInput> => {
  const input: CatalogOrderInput = {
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
      ...negative, colors: colors.map((color) => ({ ...color, priceDelta: -0.1 })),
    }).expect(200);
    expect(valid.body.colors.every((color: { priceDelta: number }) => color.priceDelta === -0.1)).toBe(true);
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
    expect(await db.products.count()).toBe(createSeedProducts().length);
  });

  it('rejects nonscalar and invalid list query values instead of passing them to the database', async () => {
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
    expect((await db.products.list()).filter(({ name }) => name === 'Concurrent Vase')).toHaveLength(4);
    vi.spyOn(db.products, 'replace').mockImplementationOnce(async () => {
      await db.products.delete('spiral-vase');
      return false;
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
    await db.sharedConfigurations.insert('E'.repeat(43), input, new Date(0));
    await request(app).get(`/api/shared-configurations/${'E'.repeat(43)}`).expect(404);
  });

  it('limits share creation independently from link reads', async () => {
    const isolated = createApp({ db, adminToken: TOKEN });
    const input = { productId: 'spiral-vase', customization: spiralVase(), quantity: 1 };
    let saved = '';
    for (let i = 0; i < 10; i++) {
      saved = (await request(isolated).post('/api/shared-configurations').send(input).expect(201)).body.id;
    }
    await request(isolated).post('/api/shared-configurations').send(input).expect(429);
    await request(isolated).get(`/api/shared-configurations/${saved}`).expect(200);
  });

  it('paginates every sort deterministically, including ties, without changing the total', async () => {
    const seed = createSeedProducts()[0];
    await db.products.deleteAll();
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
    expect(order.price.total).toBe(5.02); // Two complete sets: 2 × rounded(0.25 cm³ × $0.04875/cm³), plus one handling fee.
    expect(order.items[0].model.plates).toEqual(
      plates.map(({ model: _model, parts: _parts, ...plate }) => expect.objectContaining(plate)),
    );
    expect(order.items[0].model.priceLines[0]).toMatchObject({
      amount: 0.01,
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
    await updateProduct(db, 'spiral-vase', () => ({ published: false }));
    const retry = await request(app).post('/api/orders').send(input).expect(201);
    expect(retry.body).toMatchObject({ id: first.body.id, trackingToken: first.body.trackingToken, adminNote: '' });
    const changed = await request(app).post('/api/orders').send({ ...input, customerNote: 'New note' }).expect(201);
    expect(changed.body).toMatchObject({ id: first.body.id, changesIgnored: true });
    expect(await db.orders.count()).toBe(1);

    for (const path of ['/api/orders', '/api/orders?view=summary']) {
      expect((await request(app).get(path).set(admin).expect(200)).body[0]).not.toHaveProperty('checkout');
    }
    expect((await request(app).get(`/api/orders/${first.body.id}`).set(admin).expect(200)).body).not.toHaveProperty('checkout');
    expect(JSON.stringify(await db.orders.get(first.body.id))).not.toContain(key);
  });

  it('recovers across backend processes and still places separate orders for other or missing keys', async () => {
    const input = { ...await checkout([line]), checkoutKey: key };
    // Another process has the same database but its own locks, which are kept per storage object.
    const other = createApp({ db: { ...db }, adminToken: TOKEN });
    const results = await Promise.all([app, other].map((server) => request(server).post('/api/orders').send(input).expect(201)));
    expect(results[0].body.id).toBe(results[1].body.id);
    expect(await db.orders.count()).toBe(1);
    await request(app).post('/api/orders').send({ ...input, checkoutKey: 'L'.repeat(43) }).expect(201);
    const { checkoutKey: _key, ...without } = input;
    for (let i = 0; i < 2; i++) await request(app).post('/api/orders').send(without).expect(201);
    expect(await db.orders.count()).toBe(4);
    await request(app).post('/api/orders').send({ ...input, checkoutKey: 'guessable' }).expect(400);
  });
});

describe('product ids', () => {
  it('never gives a new product the id of a deleted one that was ordered, reviewed or shared', async () => {
    // Reviews and links can't be deleted, so these get their own shop.
    const shop = await openTestStorage('product-ids');
    try {
      await seedProducts(shop.storage);
      const isolated = createApp({ db: shop.storage, adminToken: TOKEN });
      const recreate = async (name: string) => {
        const { body } = await request(isolated).post('/api/products').set(admin).send({ ...productBody(), name }).expect(201);
        await request(isolated).delete(`/api/products/${body.id}`).set(admin).expect(204);
        return body.id as string;
      };
      const input = await checkout([{ productId: 'spiral-vase', quantity: 1, customization: spiralVase() }]);
      const { body: order } = await request(isolated).post('/api/orders').send({ ...input, pricingDigest: undefined }).expect(201);
      const shared = await request(isolated).get('/api/products/pen-holder').expect(200);
      await request(isolated).post('/api/shared-configurations').send({
        productId: 'pen-holder', quantity: 1, customization: spiralVase({ dimensions: shared.body.model }),
      }).expect(201);
      for (const id of ['spiral-vase', 'pen-holder']) await request(isolated).delete(`/api/products/${id}`).set(admin).expect(204);
      expect(await recreate('Spiral Vase')).toBe('spiral-vase-2');
      expect(await recreate('Pen Holder')).toBe('pen-holder-2');
      await request(isolated).delete(`/api/orders/${order.id}`).set(admin).expect(204);
      expect(await recreate('Spiral Vase')).toBe('spiral-vase');
      await shop.storage.reviews.insert({ id: 'r', productId: 'spiral-vase', orderId: 'o', author: 'A', rating: 5, text: 'Nice',
        status: 'approved', createdAt: '2026-01-01' });
      expect(await recreate('Spiral Vase')).toBe('spiral-vase-2');
    } finally {
      await shop.stop();
    }
  }, 60_000);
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
    await updateProduct(db, 'spiral-vase', ({ model }) => ({ model: { ...model, volumeCm3: Number.MAX_VALUE } }));
    await request(app).post('/api/orders').send(input).expect(400);
    const body = productBody();
    await updateProduct(db, 'spiral-vase', () => ({
      model: body.model, colors: body.colors.map((color) => ({ ...color, priceDelta: -1000 })),
    }));
    await request(app).post('/api/orders').send(input).expect(400);
    expect(await db.orders.count()).toBe(0);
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
    expect(await db.orders.count()).toBe(0);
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
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ status: 'delivered', revision: order.workflow.revision, correction: true, reason: 'Imported completed delivery' }).expect(200);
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
    await deleteAllOrders(db);
    const stored = withoutToken(order);
    const reported: Order[] = [
      { ...stored, id: 'report-1', number: 'report-1', createdAt: '2026-01-01T10:00:00.000Z', status: 'received' },
      { ...stored, id: 'report-2', number: 'report-2', createdAt: '2026-01-01T23:59:59.999Z', status: 'cancelled' },
      { ...stored, id: 'report-3', number: 'report-3', createdAt: '2026-01-02T00:00:00.000Z', status: 'printing' },
    ];
    for (const entry of reported) await db.orders.insert(entry);
    await request(app).get('/api/reports/orders').expect(401);
    const result = await request(app).get('/api/reports/orders?from=2026-01-01&to=2026-01-01').set(admin).expect(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body).toEqual({
      orderCount: 2, cancelledCount: 1, unpricedCount: 0, totals: [{ currency: 'USD', amount: order.price.total }],
      daily: [{ date: '2026-01-01', count: 2 }],
      products: [{ productId: 'spiral-vase', productName: 'Spiral Vase', quantity: 1 }],
    });
    await request(app).get('/api/reports/orders?from=2026-01-02&to=2026-01-01').set(admin).expect(400);
    await request(app).get('/api/reports/orders?from=2026-02-31').set(admin).expect(400);
    const empty = await request(app).get('/api/reports/orders?from=2025-01-01&to=2025-01-02').set(admin).expect(200);
    expect(empty.body).toEqual({ orderCount: 0, cancelledCount: 0, unpricedCount: 0, totals: [], daily: [], products: [] });
  });

  it('allows guest tracking only with the one-time token and never exposes the stored hash', async () => {
    const response = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    const order = response.body;
    expect(response.headers['cache-control']).toBe('no-store');
    expect(order.trackingToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(order).not.toHaveProperty('trackingTokenHash');
    const stored = (await db.orders.findByNumber(order.number))!;
    expect(stored.trackingTokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(order.trackingToken);
    expect(stored.order).not.toHaveProperty('trackingTokenHash');
    const tracked = await request(app).post('/api/orders/track')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(tracked.headers['cache-control']).toBe('no-store');
    expect(tracked.body).toEqual({
      number: order.number, source: 'catalog', status: 'received', createdAt: order.createdAt,
      priceMode: 'fixed', handlingFee: 5, total: order.price.total,
      currency: order.currency,
      workflow: { revision: 1, proofRequired: false, defectWindowDays: 30, defects: [] },
      items: order.items.map((item: OrderItem<CatalogModel>) => ({
        productName: item.model.productName, quantity: item.quantity, lineTotal: item.lineTotal,
      })),
    });
    await request(app).post('/api/orders/track').send({ number: order.number, token: 'A'.repeat(43) }).expect(404);
    await request(app).post('/api/orders/track').send({ number: 'missing', token: order.trackingToken }).expect(404);
    await request(app).post('/api/orders/track/reorder').send({ number: order.number, token: 'A'.repeat(43) }).expect(404);
    const reorder = await request(app).post('/api/orders/track/reorder')
      .send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(reorder.headers['cache-control']).toBe('no-store');
    expect(reorder.body).toEqual(order.items.map(({ model: { productId, customization }, quantity }: OrderItem<CatalogModel>) =>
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
    // Orders placed before tracking codes existed have none, so no code opens them.
    await db.orders.insert({ ...stored.order, id: 'without-token', number: 'PF-260101-OLD2' });
    await request(app).post('/api/orders/track').send({ number: 'PF-260101-OLD2', token: order.trackingToken }).expect(404);
  });

  it('paginates orders with identical timestamps and counts the whole filtered result', async () => {
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase(), quantity: 1,
    }])).expect(201);
    await deleteAllOrders(db);
    for (let i = 0; i < 5; i++) {
      await db.orders.insert({ ...withoutToken(order), id: `order-${i}`, number: `PF-TEST-${i}`, createdAt: '2026-01-01T00:00:00.000Z' });
    }
    const first = await request(app).get('/api/orders?limit=2').set(admin).expect(200);
    const second = await request(app).get(`/api/orders?limit=2&cursor=${first.body[1].id}`).set(admin).expect(200);
    const third = await request(app).get(`/api/orders?limit=2&cursor=${second.body[1].id}`).set(admin).expect(200);
    expect([first, second, third].map((page) => page.headers['x-total-count'])).toEqual(['5', '5', '5']);
    expect([...first.body, ...second.body, ...third.body].map((item) => item.id))
      .toEqual(['order-4', 'order-3', 'order-2', 'order-1', 'order-0']);
    const summary = await request(app).get('/api/orders?view=summary&limit=2').set(admin).expect(200);
    expect(summary.body.map((order: Order) => order.id)).toEqual(first.body.map((order: Order) => order.id));
    expect(summary.body[0]).not.toHaveProperty('workflow');
    expect(summary.body[0]).not.toHaveProperty('trackingTokenHash');
    expect(first.body[0].items[0].model).toHaveProperty('customization');
    expect(summary.body[0].items[0].model).not.toHaveProperty('customization');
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
    expect(order.items[0].model.plates.map((plate: NonNullable<CatalogModel['plates']>[number]) => plate.appearance?.decorationLayout)).toEqual([first, second]);
    expect(order.items[0].model.customization).not.toHaveProperty('decorationLayout');
    expect(order.items[0].model.customization.plates['1']).not.toHaveProperty('decorationLayout');
    await request(app).put('/api/products/twisted-star-vase').set(admin).send({
      ...updated, revision: saved.revision, mesh: { ...updated.mesh, plates: plates.map((plate) => ({ ...plate, decorationLayout: {} })) },
    }).expect(200);
    const retained = (await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200)).body as Order;
    expect(catalogModel(retained).plates?.map((plate) => plate.appearance?.decorationLayout)).toEqual([first, second]);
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
    expect(order.items[0].model.decorationLayout).toEqual({ text, texture });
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
    expect(order.price.total).toBe(5.83 + 3 + 5 + 3 + 7 + 5);
    expect(order.items[0].model.customization.plates).toEqual({
      '1': { ...first, engravingText: 'First' }, '2': second,
    });
    expect(order.items[0].model.plates).toMatchObject([
      { id: 1, appearance: { parts: [{ name: 'Body', colorName: 'Silk Gold' }], engravingColor: { name: 'Silk Gold' } } },
      { id: 2, appearance: { parts: [{ name: 'Body', colorName: 'Signal Red' }] } },
    ]);
    expect(order.items[0].model.priceLines.map((line: { label: string }) => line.label)).toEqual([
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
    // $4.63 estimated print + $3 Silk Gold + $5 engraving, × 2, plus $5 handling once.
    expect(body).toMatchObject({ status: 'received', source: 'catalog', price: { mode: 'fixed', total: 30.26, handlingFee: 5 }, currency: 'USD', adminNote: '' });
    expect(body.payment).toEqual({
      status: 'not_tracked', provider: null, amountMinor: 3026, currency: 'USD', createdAt: body.createdAt,
    });
    expect(body.number).toMatch(/^PF-\d{6}-[A-HJ-NP-Z2-9]{4}$/);
    expect(body.items[0]).toMatchObject({
      model: { source: 'catalog', productName: 'Spiral Vase', sizeLabel: '110 × 110 × 200 mm', colorName: 'Silk Gold' },
      unitPrice: 12.63,
      lineTotal: 25.26,
    });
    expect(body.items[0].model.customization.engravingText).toBe('Anna');
    expect(body.items[0].model.priceLines.map((l: { label: string }) => l.label)).toEqual([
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
    expect(body.items[0].model.parts).toEqual([
      { key: 'material:Base:#2b2b2e', name: 'Base', colorName: 'Original', colorHex: '#2b2b2e' },
      { key: 'material:Body:#1f8a8a', name: 'Body', colorName: 'Silk Gold', colorHex: '#c9a227' },
      { key: 'material:Rim:#c9a227', name: 'Rim', colorName: 'Original', colorHex: '#c9a227' },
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
    expect(await db.orders.count()).toBe(0);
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
      .send({ status: 'shipped', adminNote: 'Tracking 123', revision: first.workflow?.revision ?? 0, correction: true, reason: 'Imported shipped order' })
      .expect(200);
    expect(updated.body).toMatchObject({ status: 'shipped', adminNote: 'Tracking 123', price: first.price });

    const shipped = (await request(app).get('/api/orders?status=shipped').set(admin).expect(200)).body as Order[];
    expect(shipped.map((o) => o.id)).toEqual([first.id]);
    await request(app).get('/api/orders?status=lost').set(admin).expect(400);
    await request(app).patch(`/api/orders/${first.id}`).set(admin).send({ status: 'lost' }).expect(400);
    await request(app).patch(`/api/orders/${first.id}`).set(admin).send({ total: 0 }).expect(400);

    await request(app).delete(`/api/orders/${second.id}`).set(admin).expect(204);
    await request(app).get(`/api/orders/${second.id}`).set(admin).expect(404);
  });
});

const withoutToken = ({ trackingToken: _token, ...order }: PlacedOrder): Order => order;

/** An uploaded picture to offer as a shop texture. */
const uploadImage = async (): Promise<string> => (await request(app).post('/api/media-files').set(admin)
  .set('Content-Type', 'application/octet-stream').send(Buffer.from(TEXTURE.split(',')[1], 'base64')).expect(201)).body.url;

/** Saves a product over whatever revision is stored, as the only open editor would. */
const saveProduct = async (id: string, body: object) => {
  const { revision = 1 } = (await db.products.get(id))!;
  return request(app).put(`/api/products/${id}`).set(admin).send({ ...body, revision });
};

const expectStatus = (status: number, response: request.Response) => {
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  return response;
};

describe('shop rates, shop textures and 3D lettering', () => {
  it('prints fixed-size products at their original size whatever size is sent', async () => {
    const box = productBody('keepsake-box');
    const customization = spiralVase({ dimensions: { widthMm: 40, depthMm: 40, heightMm: 40 } });
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{ productId: 'keepsake-box', customization, quantity: 1 }])).expect(201);
    expect(order.items[0].model.customization.dimensions).toEqual({ widthMm: box.model.widthMm, depthMm: box.model.depthMm, heightMm: box.model.heightMm });
    expect(order.items[0].model.sizeLabel).toContain('80 × 80 × 80 mm');
  });

  it('uses current rates for catalog reads and checkout, charges handling once and preserves placed prices', async () => {
    const rates = { ...DEFAULT_PRICING, hourlyRate: 10, handlingFee: 7, filamentPricePerKg: { ...DEFAULT_PRICING.filamentPricePerKg, PLA: 50, PETG: 60 } };
    await request(app).put('/api/settings/pricing').set(admin).send({
      hourlyRate: rates.hourlyRate, handlingFee: rates.handlingFee, filamentPricePerKg: rates.filamentPricePerKg,
    }).expect(200);
    const product = (await request(app).get('/api/products/spiral-vase').expect(200)).body as Product;
    expect(product.catalogPricing?.ratesPerCm3.PLA).toBeCloseTo(0.2145);
    expect(product.catalogPricing?.handlingFee).toBe(7);
    expect((await db.products.get(product.id))?.catalogPricing).toBeUndefined();
    const list = (await request(app).get('/api/products').expect(200)).body as Product[];
    expect(list.find((item) => item.id === product.id)?.catalogPricing).toEqual(product.catalogPricing);
    expect((await request(app).get('/api/settings/catalog-pricing').expect(200)).body).toEqual(product.catalogPricing);
    const items = [
      { productId: product.id, customization: spiralVase(), quantity: 2 },
      { productId: 'pen-holder', customization: spiralVase({ dimensions: { widthMm: 80, depthMm: 80, heightMm: 100 } }), quantity: 1 },
    ];
    const { body: placed } = await request(app).post('/api/orders').send(await checkout(items)).expect(201);
    expect(placed.items.map((item: { unitPrice: number }) => item.unitPrice)).toEqual([20.38, 13.1]);
    expect(placed.price).toMatchObject({ handlingFee: 7, total: 60.86 });

    await request(app).put('/api/settings/pricing').set(admin).send({
      hourlyRate: 20, handlingFee: 9, filamentPricePerKg: rates.filamentPricePerKg,
    }).expect(200);
    const changed = (await request(app).get('/api/products/spiral-vase').expect(200)).body as Product;
    expect(changed.catalogPricing?.ratesPerCm3.PLA).toBeCloseTo(0.4095);
    const next = (await request(app).post('/api/orders').send(await checkout(items)).expect(201)).body;
    expect(next.price.total).toBeGreaterThan(placed.price.total);
    expect(next.price.handlingFee).toBe(9);
    expect((await request(app).get(`/api/orders/${placed.id}`).set(admin).expect(200)).body).toEqual(withoutToken(placed));

    const updated = (expectStatus(200, await saveProduct('spiral-vase', {
      ...productBody(), catalogPricing: { ratesPerCm3: {}, handlingFee: 0 }, basePrice: 1000, fixedFee: 999,
    }))).body as Product;
    // Admins also receive the hourly and per-kilogram rates; customers only the derived ones.
    expect(changed.catalogPricing).not.toHaveProperty('hourlyRate');
    expect(updated.catalogPricing).toEqual({ ...changed.catalogPricing, hourlyRate: 20, filamentPricePerKg: rates.filamentPricePerKg });
    expect((await db.products.get(product.id))?.catalogPricing).toBeUndefined();
    expect((await request(app).post('/api/orders').send(await checkout(items)).expect(201)).body.price.total).toBe(next.price.total);
  });

  it('offers shop textures, snapshots the chosen one and rejects textures that are no longer offered', async () => {
    const body = productBody();
    const marble = { id: 'marble', name: 'Marble', url: await uploadImage() };
    expectStatus(200, await saveProduct('spiral-vase', {
      ...body, texture: { enabled: true, price: 7, options: [marble], allowCustom: false },
    }));
    const saved = (await request(app).get('/api/products/spiral-vase').expect(200)).body as Product;
    expect(saved.texture).toEqual({ enabled: true, price: 7, options: [marble], allowCustom: false });

    const { body: order } = await request(app).post('/api/orders').send(await checkout([{
      productId: 'spiral-vase', customization: spiralVase({ textureId: 'marble' }), quantity: 1,
    }])).expect(201);
    expect(order.price.total).toBe(4.63 + 7 + 5);
    expect(order.items[0].model.customization).toMatchObject({ textureId: 'marble', textureDataUrl: null });
    expect(order.items[0].model.texture).toEqual({ source: 'library', ...marble });
    expect(order.items[0].model.priceLines.at(-1)).toEqual({ label: 'Picture texture', amount: 7, note: 'Marble' });

    // The order keeps its snapshot when the shop later renames or removes the texture.
    expectStatus(200, await saveProduct('spiral-vase', {
      ...body, texture: { enabled: true, price: 7, options: [{ ...marble, id: 'marble-2', name: 'Renamed' }] },
    }));
    const stored = (await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200)).body as Order;
    expect(catalogModel(stored).texture).toEqual({ source: 'library', ...marble });

    expectStatus(200, await saveProduct('spiral-vase', {
      ...body, texture: { enabled: true, price: 7, options: [marble], allowCustom: false },
    }));
    const stale = await request(app).post('/api/orders').send(await checkout([
      { productId: 'spiral-vase', customization: spiralVase({ textureId: 'removed' }), quantity: 1 },
      { productId: 'spiral-vase', customization: spiralVase({ textureDataUrl: TEXTURE }), quantity: 1 },
    ])).expect(400);
    expect(stale.body.details).toEqual([
      expect.stringMatching(/^Item 1 \(Spiral Vase\): the chosen texture is no longer available/),
      expect.stringMatching(/^Item 2 \(Spiral Vase\): your own texture pictures are no longer accepted/),
    ]);
  });

  it('pins shop textures for production and keeps their pictures while products or orders use them', async () => {
    const url = await uploadImage();
    const options = [{ id: 'marble', name: 'Marble', url }, { id: 'waves', name: 'Waves', url: '/models/textures/waves.png' }];
    expectStatus(200, await saveProduct('spiral-vase', { ...productBody(), texture: { enabled: true, price: 7, options } }));
    await request(app).delete(url).set(admin).expect(409);
    const items = ['marble', 'waves', 'marble'].map((textureId) => ({ productId: 'spiral-vase', customization: spiralVase({ textureId }), quantity: 1 }));
    const { body: order } = await request(app).post('/api/orders').send(await checkout(items)).expect(201);
    expect(order.items.map((item: OrderItem<CatalogModel>) => item.model.manufacturing!.manualDecoration)).toEqual([true, true, true]);
    const { body: pack } = await request(app).get(`/api/orders/${order.id}/package`).set(admin).expect(200);
    expect(pack.assets.map((asset: { sourceUrl: string }) => asset.sourceUrl)).toEqual([url, '/models/textures/waves.png']);
    expect(`data:image/png;base64,${pack.assets[0].base64}`).toBe(TEXTURE);

    const reorder = await request(app).post('/api/orders/track/reorder').send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(reorder.body[0].customization.textureId).toBe('marble');
    const { body: shared } = await request(app).post('/api/shared-configurations').send(items[0]).expect(201);
    expect((await request(app).get(`/api/shared-configurations/${shared.id}`).expect(200)).body.customization.textureId).toBe('marble');

    expectStatus(200, await saveProduct('spiral-vase', productBody()));
    await request(app).delete(url).set(admin).expect(409);
    expect((await request(app).get('/api/media-files').set(admin).expect(200)).body.items)
      .toContainEqual(expect.objectContaining({ url, inUse: true }));
    await request(app).delete(`/api/orders/${order.id}`).set(admin).expect(204);
    await request(app).delete(url).set(admin).expect(204);
    expectStatus(400, await saveProduct('spiral-vase', { ...productBody(), texture: { enabled: true, price: 7, options } }));
  });

  it('protects the shop rates and rejects invalid ones', async () => {
    await request(app).get('/api/settings/pricing').expect(401);
    const { updatedAt: _updatedAt, ...rates } = DEFAULT_PRICING;
    await request(app).put('/api/settings/pricing').send(rates).expect(401);
    for (const invalid of [{ ...rates, hourlyRate: -1 }, { ...rates, handlingFee: '5' }, { ...rates, filamentPricePerKg: { PLA: 1 } }, { ...rates, extra: 1 }]) {
      await request(app).put('/api/settings/pricing').set(admin).send(invalid).expect(400);
    }
    const saved = await request(app).put('/api/settings/pricing').set(admin).send({ ...rates, hourlyRate: 2.345 }).expect(200);
    expect(saved.body).toEqual({ ...rates, hourlyRate: 2.35, updatedAt: expect.any(String) });
    expect((await request(app).get('/api/settings/pricing').set(admin).expect(200)).body).toEqual(saved.body);
    expect((await request(app).get('/api/settings/catalog-pricing').expect(200)).body).not.toHaveProperty('hourlyRate');
  });

  it('asks for a new review when only the handling fee changed', async () => {
    const input = await checkout([{ productId: 'spiral-vase', customization: spiralVase(), quantity: 1 }]);
    await db.settings.putPricing({ ...DEFAULT_PRICING, handlingFee: 6 });
    await request(app).post('/api/orders').send(input).expect(409);
  });

  it('rejects texture libraries with external images or no texture source at all', async () => {
    const body = productBody();
    const option = { id: 'marble', name: 'Marble', url: await uploadImage() };
    for (const url of ['https://images.example/marble.png', '//images.example/marble.png', 'javascript:alert(1)', '']) {
      expectStatus(400, await saveProduct('spiral-vase', {
        ...body, texture: { enabled: true, price: 7, options: [{ ...option, url }] },
      }));
    }
    const noSource = expectStatus(400, await saveProduct('spiral-vase', {
      ...body, texture: { enabled: true, price: 7, options: [], allowCustom: false },
    }));
    expect(noSource.body.details).toEqual(['Offer at least one shop texture or let customers upload their own picture.']);
    const duplicate = expectStatus(400, await saveProduct('spiral-vase', {
      ...body, texture: { enabled: true, price: 7, options: [option, { ...option, name: 'Copy' }] },
    }));
    expect(duplicate.body.details).toEqual(['Each shop texture needs a unique id.']);
  });

  it('stores 3D lettering placement and snapshots it with the customer text and clamped size', async () => {
    const body = productBody();
    const extrudedText = {
      x: 0, y: -55, z: 100, rotationDeg: 15, tiltDeg: 0, sizeMm: 12, depthMm: 1.5, lineSpacing: 1.2,
      horizontalAlign: 'center', verticalAlign: 'middle', defaultText: 'Hello',
    };
    expectStatus(200, await saveProduct('spiral-vase', {
      ...body, decorationLayout: { extrudedText },
    }));

    const { body: order } = await request(app).post('/api/orders').send(await checkout([
      { productId: 'spiral-vase', customization: spiralVase({ extrudedText: 'Dla Ani  \n\n', extrudedSizeMm: 99 }), quantity: 1 },
      { productId: 'spiral-vase', customization: spiralVase(), quantity: 1 },
    ])).expect(201);
    // The shop placement travels with the order; the text is normalized and the size clamped.
    expect(order.items[0].model.decorationLayout?.extrudedText).toEqual(extrudedText);
    expect(order.items[0].model.customization).toMatchObject({ extrudedText: 'Dla Ani', extrudedSizeMm: 24 });
    expect(order.items[1].model.customization).not.toHaveProperty('extrudedText');

    const invalid = await request(app).post('/api/orders').send(await checkout([
      { productId: 'spiral-vase', customization: spiralVase({ extrudedText: '日本' }), quantity: 1 },
    ])).expect(400);
    expect(invalid.body.details).toEqual([expect.stringMatching(/Item 1 .*Latin letters/)]);

    const badLayout = expectStatus(400, await saveProduct('spiral-vase', {
      ...body, decorationLayout: { extrudedText: { ...extrudedText, tiltDeg: 180, defaultText: '№' } },
    }));
    expect(badLayout.body.details).toEqual([
      '3D lettering: tilt must be between 0 and 90 degrees.',
      expect.stringContaining('3D lettering suggested text:'),
    ]);
  });
});

describe('displayed prices in the product list', () => {
  const list = async (query: string) => (await request(app).get(`/api/products?${query}`).expect(200));

  it('filters, sorts and pages by the price customers see, not the legacy base price', async () => {
    await updateProduct(db, 'spiral-vase', () => ({ basePrice: 100_000 }));
    const shown = ((await list('limit=100')).body as Product[]).map((product) => ({ id: product.id, price: startingPrice(product) }));
    const ascending = [...shown].sort((a, b) => a.price - b.price || (a.id < b.id ? -1 : 1));
    expect(((await list('sort=price-asc')).body as Product[]).map(({ id }) => id)).toEqual(ascending.map(({ id }) => id));
    const descending = [...shown].sort((a, b) => b.price - a.price || (a.id < b.id ? -1 : 1)).map(({ id }) => id);
    const paged: string[] = [];
    for (let cursor = ''; ;) {
      const page = await list(`sort=price-desc&limit=2${cursor && `&cursor=${cursor}`}`);
      expect(page.headers['x-total-count']).toBe(String(shown.length));
      if (page.body.length === 0) break;
      paged.push(...page.body.map(({ id }: Product) => id));
      cursor = paged.at(-1)!;
    }
    expect(paged).toEqual(descending);

    const limit = ascending[2].price;
    const cheap = shown.filter(({ price }) => price <= limit).map(({ id }) => id).sort();
    const filtered = await list(`maxPrice=${limit}&sort=name`);
    expect(filtered.body.map(({ id }: Product) => id).sort()).toEqual(cheap);
    expect(filtered.headers['x-total-count']).toBe(String(cheap.length));
    expect((await list(`minPrice=${limit + 0.01}`)).body).toHaveLength(shown.length - cheap.length);
    await request(app).get('/api/products?sort=price-asc&cursor=missing').expect(400);
  });
});

describe('products saved by earlier versions', () => {
  it('completes plate selections and color parts once, leaving current products alone', async () => {
    const parts = [{ key: 'body', name: 'Body', fileColor: '#ffffff' }];
    const plates = [{ id: 1, name: 'Base', objectCount: 1 }, { id: 2, name: 'Lid', objectCount: 1, parts: [] }];
    type Mesh = NonNullable<Product['mesh']>;
    /** Stores a mesh as an earlier version did: without plate selections, with one `plate`. */
    const storeMesh = (id: string, changes: object) => updateProduct(db, id, ({ mesh }) => {
      const { plates: _plates, selectedPlates: _selected, ...older } = mesh!;
      return { mesh: { ...older, ...changes } as Mesh };
    });
    await storeMesh('twisted-star-vase', { parts, plates, plate: 2 });
    await storeMesh('tricolor-star-vase', {});
    const untouched = await db.products.get('star-vase-set');
    await db.prepare();
    const { mesh } = (await db.products.get('twisted-star-vase'))!;
    expect(mesh).toMatchObject({ selectedPlates: [2], plates: [{ id: 1, parts }, { id: 2, parts: [] }] });
    expect(mesh).not.toHaveProperty('plate');
    expect((await db.products.get('tricolor-star-vase'))!.mesh).toMatchObject({ plates: [], selectedPlates: [] });
    expect(await db.products.get('star-vase-set')).toEqual(untouched);
    expect((await request(app).get('/api/products/spiral-vase').expect(200)).body.mesh).toBeNull();
    const upgraded = await db.products.list();
    await db.prepare();
    expect(await db.products.list()).toEqual(upgraded);
    await request(app).get('/api/products').expect(200);
  });
});

describe('product editors of earlier versions', () => {
  it('accepts products saved before plate support, filling in no plates', async () => {
    const body = productBody('twisted-star-vase');
    const { plates: _plates, selectedPlates: _selected, ...oldMesh } = body.mesh!;
    const { body: saved } = await request(app).put('/api/products/twisted-star-vase').set(admin).send({ ...body, mesh: oldMesh }).expect(200);
    expect(saved.mesh).toMatchObject({ plates: [], selectedPlates: [] });
  });

  it('stores the chosen plate of a multi-plate project', async () => {
    const body = productBody('twisted-star-vase');
    const { selectedPlates: _selected, ...mesh } = body.mesh!;
    // As sent before several plates could be selected: one `plate`, and plates without their own parts.
    const plates = [{ id: 1, name: 'Vase', objectCount: 1 }, { id: 2, name: 'Minis', objectCount: 2 }];
    const ok = await request(app).put('/api/products/twisted-star-vase').set(admin).send({ ...body, mesh: { ...mesh, plates, plate: 2 } }).expect(200);
    expect(ok.body.mesh.selectedPlates).toEqual([2]);
    const bad = await request(app).put('/api/products/twisted-star-vase').set(admin)
      .send({ ...body, revision: ok.body.revision, mesh: { ...mesh, plates, plate: 9 } }).expect(400);
    expect(bad.body.details).toEqual(['Choose at least one valid, distinct plate for this product.']);
  });
});

describe('sliced print variants', () => {
  const presets = { printer: 'Snapmaker U1 (0.4 nozzle)', process: '0.20 Standard @Snapmaker U1 (0.4 nozzle)', filament: 'Generic PLA @U1 0.4 nozzle' };
  const variant = (id: string, printMinutes: number, grams: number, enabled = true) => ({
    id, label: `Quality ${id}`, presets, nozzleMm: 0.4, layerHeightMm: 0.2, material: 'PLA' as const,
    measurements: { printMinutes, filaments: [{ material: 'PLA' as const, grams }] },
    sliced: { printMinutes: printMinutes + 1, filaments: [{ material: 'PLA' as const, grams }], slicedAt: '2026-11-08T10:00:00.000Z' },
    // the Star Vase Set scales from 60% to 140%
    scaled: [
      { scale: 0.6, measurements: { printMinutes: printMinutes / 4, filaments: [{ material: 'PLA' as const, grams: grams / 5 }] } },
      { scale: 1.4, measurements: { printMinutes: printMinutes * 2.5, filaments: [{ material: 'PLA' as const, grams: grams * 2.8 }] } },
    ],
    enabled,
  });
  const slicing = (plateId: number, variants: ReturnType<typeof variant>[]) => ({
    plateId, matrix: { printers: [presets.printer], processes: [presets.process], filaments: [presets.filament] },
    support: plateId === 1, overrides: { sparse_infill_density: '20%' }, variants, defaultVariantId: variants[0].id,
  });
  const setBody = () => ({
    ...productBody('star-vase-set'),
    slicing: [
      slicing(1, [variant('fine', 120, 100), variant('draft', 60, 40), variant('hidden', 5, 5, false)]),
      slicing(2, [variant('standard', 30, 20)]),
    ],
  });

  it('keeps the measurements for admins and publishes only labels and prices', async () => {
    const saved = (expectStatus(200, await saveProduct('star-vase-set', setBody()))).body as Product;
    expect(saved.slicing?.[0].variants[0].measurements).toEqual({ printMinutes: 120, filaments: [{ material: 'PLA', grams: 100 }] });
    // default rates: $2/h, PLA $25/kg
    expect(saved.catalogPricing?.variantPrices).toEqual({ '1:fine': 6.5, '1:draft': 3, '2:standard': 1.5 });
    const published = (await request(app).get('/api/products/star-vase-set').expect(200)).body as Product;
    expect(published.slicing).toEqual([
      { plateId: 1, defaultVariantId: 'fine', variants: [
        { id: 'fine', label: 'Quality fine', nozzleMm: 0.4, layerHeightMm: 0.2, material: 'PLA', enabled: true },
        { id: 'draft', label: 'Quality draft', nozzleMm: 0.4, layerHeightMm: 0.2, material: 'PLA', enabled: true },
      ] },
      { plateId: 2, defaultVariantId: 'standard', variants: [
        { id: 'standard', label: 'Quality standard', nozzleMm: 0.4, layerHeightMm: 0.2, material: 'PLA', enabled: true },
      ] },
    ]);
    expect(published.catalogPricing).toMatchObject({ variantPrices: saved.catalogPricing?.variantPrices });
    // 30 min + 20 g and 300 min + 280 g
    expect(published.catalogPricing?.variantScalePrices?.['1:fine']).toEqual([{ scale: 0.6, price: 1.5 }, { scale: 1.4, price: 17 }]);
    expect(published.catalogPricing?.variantScalePrices).not.toHaveProperty('1:hidden');
    expect(published.catalogPricing).not.toHaveProperty('hourlyRate');
    const list = (await request(app).get('/api/products').expect(200)).body as Product[];
    expect(JSON.stringify(list)).not.toContain('Generic PLA @U1');
  });

  it('prices checkout from the chosen variants and snapshots how the shop prints each plate', async () => {
    expectStatus(200, await saveProduct('star-vase-set', setBody()));
    const base = spiralVase({ dimensions: { widthMm: 117.6, depthMm: 95.9, heightMm: 180 } });
    const customization: Customization = {
      ...base,
      plates: { 1: { ...base, variantId: 'draft' }, 2: { ...base, variantId: 'hidden' } },
    };
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{ productId: 'star-vase-set', customization, quantity: 2 }])).expect(201);
    const [item] = order.items;
    // draft $3.00 + standard $1.50 (the disabled variant falls back to the default) at original size
    expect(item.model.priceLines[0]).toMatchObject({ amount: 4.5 });
    expect(item.model.customization.plates['2'].variantId).toBe('standard');
    const stored = (await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200)).body as Order;
    const draft = { id: 'draft', label: 'Quality draft', nozzleMm: 0.4, layerHeightMm: 0.2, material: 'PLA' };
    expect(catalogModel(stored).plates?.[0].appearance?.printVariant).toEqual({
      ...draft, presets, support: true, overrides: { sparse_infill_density: '20%' },
    });
    expect(catalogModel(stored).plates?.[1].appearance?.printVariant).toMatchObject({ id: 'standard', support: false });
    // Customers see which variant they chose, not how the shop slices it.
    expect(item.model.plates[0].appearance.printVariant).toEqual(draft);
    const preview = await request(app).post('/api/orders/preview').send(await checkout([{ productId: 'star-vase-set', customization, quantity: 2 }])).expect(200);
    for (const body of [order, preview.body]) expect(JSON.stringify(body)).not.toMatch(/Snapmaker|sparse_infill_density/);
    // The manufacturing package tells the workshop how to print each plate.
    const { body: pack } = await request(app).get(`/api/orders/${order.id}/package`).set(admin).expect(200);
    expect(pack.items[0].model.plates[0].appearance.printVariant.presets).toEqual(presets);
    expect(order.price.total).toBe(item.lineTotal + order.price.handlingFee);

    // later rate changes reprice the catalog, not the placed order
    await request(app).put('/api/settings/pricing').set(admin).send({
      hourlyRate: 10, handlingFee: DEFAULT_PRICING.handlingFee, filamentPricePerKg: DEFAULT_PRICING.filamentPricePerKg,
    }).expect(200);
    const repriced = (await request(app).get('/api/products/star-vase-set').expect(200)).body as Product;
    expect(repriced.catalogPricing?.variantPrices?.['1:draft']).toBe(11);
    expect((await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200)).body.price.total).toBe(order.price.total);
  });

  it('prices scaled sets from the variants sliced at that scale and keeps sizes within the shop range', async () => {
    expectStatus(200, await saveProduct('star-vase-set', setBody()));
    const large = spiralVase({ dimensions: { widthMm: 164.6, depthMm: 134.3, heightMm: 252 } });
    const customization: Customization = { ...large, plates: { 1: { ...large, variantId: 'draft' }, 2: large } };
    const { body: order } = await request(app).post('/api/orders').send(await checkout([{ productId: 'star-vase-set', customization, quantity: 1 }])).expect(201);
    // draft 150 min + 112 g = $7.80, standard 75 min + 56 g = $3.90 at 140%
    expect(order.items[0].model.priceLines[0]).toMatchObject({ amount: 11.7 });
    expect(order.items[0].model.priceLines[0].note).toContain('at 140% of the original size');

    const tooLarge = spiralVase({ dimensions: { widthMm: 176.4, depthMm: 143.9, heightMm: 270 } });
    const { body: error } = await request(app).post('/api/orders')
      .send(await checkout([{ productId: 'star-vase-set', customization: { ...tooLarge, plates: { 1: tooLarge, 2: tooLarge } }, quantity: 1 }])).expect(400);
    expect(error.details).toEqual([expect.stringContaining('Choose a size from 60% to 140% of the original.')]);
  });

  it('requires variants sliced at the ends of the scale range', async () => {
    const body = setBody();
    body.scaling = { enabled: true, minScale: 0.5, maxScale: 1.4 };
    const { body: error } = expectStatus(400, await saveProduct('star-vase-set', body));
    expect(error.details).toContainEqual('Vase, Quality fine: not sliced at 50%: slice the variants again after changing the scaling.');
    // fixed-size products need no other scales
    body.scaling = { enabled: false, minScale: 0.5, maxScale: 1.4 };
    body.slicing.forEach((entry) => entry.variants.forEach((v) => { delete (v as { scaled?: unknown }).scaled; }));
    expectStatus(200, await saveProduct('star-vase-set', body));
    body.scaling = { enabled: true, minScale: 1.2, maxScale: 1.9 };
    const { body: rangeError } = expectStatus(400, await saveProduct('star-vase-set', body));
    expect(rangeError.details).toEqual(expect.arrayContaining([
      'The smallest scale must be at most 100% and the largest at least 100%, and they must differ.',
      'At the largest scale the model must fit 270 mm: use at most 150%.',
    ]));
  });

  it('rejects variants that do not cover every included plate', async () => {
    const body = { ...setBody(), slicing: [setBody().slicing[0]] };
    const { body: error } = expectStatus(400, await saveProduct('star-vase-set', body));
    expect(error.details).toEqual([expect.stringContaining('Mini vases')]);
    const zeroTime = setBody();
    zeroTime.slicing[1].variants[0].measurements.printMinutes = 0;
    expect((expectStatus(400, await saveProduct('star-vase-set', zeroTime))).body.details)
      .toEqual([expect.stringContaining('print time must be greater than 0')]);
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
    expect((await db.products.get('spiral-vase'))?.imageUrl).not.toBe(body.url);
    await request(app).get(body.url).expect(404);
    for (const input of [
      { ...productBody(), gallery: [{ type: 'image', url: body.url, alt: '' }] },
      { ...productBody(), descriptionFormat: 'html', description: `<img src="${body.url}">` },
    ]) {
      await request(app).put('/api/products/spiral-vase').set(admin).send(input).expect(400);
    }
    const current = await db.products.get('spiral-vase');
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
    const current = await db.products.get('spiral-vase');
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
    const isUsed = db.products.isMeshUrlUsed.bind(db.products);
    vi.spyOn(db.products, 'isMeshUrlUsed').mockImplementationOnce(async (checked) => {
      const used = await isUsed(checked);
      counted();
      await gate;
      return used;
    });
    const removed = request(app).delete(`/api/products/${product.id}`).set(admin).then((response) => response);
    await checking;
    const created = request(app).post('/api/products').set(admin)
      .send({ ...productBody(), name: 'Concurrent reuse', mesh }).then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 20));
    resume();
    expect((await removed).status).toBe(204);
    expect((await created).status).toBe(400);
    expect(await db.products.isMeshUrlUsed(url)).toBe(false);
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
