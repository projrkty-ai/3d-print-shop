import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { createSeedProducts } from './domain/data/seedProducts';
import type { Customization, Order, OrderSource, PlacedOrder, ProjectProduct, TrackedOrder } from './domain/types';
import type { ModelSearch } from './modelSearch';
import { seedPrintSettings, seedProducts, type Storage } from './storage';
import { deleteAllOrders, deleteAllPrinters, openTestStorage } from './storage/testStorage';

const TOKEN = 'test-admin-token';
const admin = { Authorization: `Bearer ${TOKEN}` };
const STL = readFileSync(new URL('../public/models/twisted-star-vase.stl', import.meta.url));
const rates = { hourlyRate: 3, handlingFee: 4.5, filamentPricePerKg: { PLA: 20, PETG: 30, ABS: 25, ASA: 35, TPU: 50, resin: 60 } };

let db: Storage;
let stop: (() => Promise<void>) | undefined;
let app: ReturnType<typeof createApp>;
const sent: { to: string; subject: string; text: string }[] = [];
const project = vi.fn<ModelSearch['project']>();

beforeAll(async () => {
  ({ storage: db, stop } = await openTestStorage('orders'));
}, 120_000);
afterAll(async () => {
  await stop?.();
});
beforeEach(async () => {
  // Requests are limited per app, and these tests make many.
  app = createApp({
    db, adminToken: TOKEN,
    modelSearch: { search: vi.fn(), popular: vi.fn(), projectFromUrl: () => null, project, downloadFile: vi.fn() },
    mailer: {
      transport: 'smtp', from: 'shop@example.com',
      async send(message) {
        sent.push({ to: message.to.address, subject: message.subject, text: message.text });
        return { delivery: 'sent', messageId: `<${sent.length}@example.com>` };
      },
    },
  });
  await deleteAllOrders(db);
  await seedProducts(db, { reset: true });
  await seedPrintSettings(db, { reset: true });
  await db.settings.putPricing({ ...rates, updatedAt: null });
  sent.length = 0;
  project.mockRejectedValue(new Error('offline'));
});

const customer = {
  name: 'Anna Nowak', email: 'anna@example.com',
  address: { line1: 'Długa 1', city: 'Kraków', postalCode: '30-001', country: 'Poland' },
};
const vase: Customization = {
  dimensions: { widthMm: 110, depthMm: 110, heightMm: 200 }, colorId: 'white', partColors: {},
  engravingText: '', engravingFont: 'Georgia', engravingColorId: null, textureDataUrl: null, plates: {},
};
const printable: ProjectProduct = {
  id: 'planter-set', title: 'Planter set', description: '', published: true,
  project: { source: 'printables', id: '12345', title: 'Planter', description: '', thumbnailUrl: null, url: 'https://www.printables.com/model/12345', author: null, license: null },
  items: [{ file: { id: '9', name: 'planter.stl', sizeBytes: null, thumbnailUrl: null }, settings: { quantity: 1, scalePercent: 100, filaments: [{ material: 'PLA', color: 'green' }] } }],
  measurements: { printMinutes: 60, filaments: [{ material: 'PLA', grams: 100 }] },
  sourceOrder: { id: 'x', number: 'PJ-1' },
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
};

/** The body placing an order of every source, as the storefront sends it. */
async function orderBodies(): Promise<Record<OrderSource, object>> {
  const upload = (await request(app).post('/api/uploads').set('Content-Type', 'application/octet-stream').set('X-File-Name', 'vase.stl').send(STL).expect(201)).body;
  await db.projectProducts.insert(printable);
  const bodies: Record<OrderSource, object> = {
    // Without `source`, as older storefronts check out.
    catalog: { items: [{ productId: 'spiral-vase', customization: vase, quantity: 2 }] },
    upload: {
      source: 'upload',
      items: [{ fileId: upload.fileId, uploadKey: upload.uploadKey, quantity: 1, nozzleId: 'nozzle-0-4', layerHeightId: 'layer-0-2', parts: [{ key: 'model', name: 'Model', filamentId: 'pla', colorId: 'black' }] }],
    },
    project: {
      source: 'project',
      project: { source: 'printables', id: '12345', title: 'Planter', url: 'https://www.printables.com/model/12345', thumbnailUrl: null, author: null },
      items: [{ file: { id: '9', name: 'planter.stl' }, settings: { quantity: 3, scalePercent: 100, filaments: [{ material: 'PETG', color: 'red' }] } }],
      sameSettingsForAll: true,
    },
    printOnDemand: { source: 'printOnDemand', productId: printable.id, sets: 2 },
  };
  for (const [source, body] of Object.entries(bodies)) bodies[source as OrderSource] = { customer, ...body };
  return bodies;
}

/** Places one order of every source, one after another. */
async function placeEach(): Promise<Record<OrderSource, PlacedOrder>> {
  const bodies = await orderBodies();
  const place = async (body: object) => (await request(app).post('/api/orders').send(body).expect(201)).body as PlacedOrder;
  return {
    catalog: await place(bodies.catalog), upload: await place(bodies.upload), project: await place(bodies.project), printOnDemand: await place(bodies.printOnDemand),
  };
}

/** Only the response to placing an order carries the guest's tracking code. */
function asStored(placed: Order): Order {
  const { trackingToken: _trackingToken, ...order } = placed as PlacedOrder;
  return order;
}

describe('orders of every source', () => {
  it('are placed alike: received, numbered by source, with a log book, and a fixed price or a quote to come', async () => {
    const orders = await placeEach();
    for (const [source, order] of Object.entries(orders)) {
      expect(order, source).toMatchObject({ source, status: 'received', customer, customerNote: '', adminNote: '', currency: 'USD' });
      expect(await db.logBook.list(order.id), source).toEqual([expect.objectContaining({ type: 'status', from: null, to: 'received' })]);
    }
    expect(Object.values(orders).map((order) => order.number.slice(0, 2))).toEqual(['PF', 'CP', 'PJ', 'PJ']);
    // Catalog products and Print on Demand as offered have a price; uploads and projects are quoted.
    expect(Object.values(orders).map((order) => [order.price.mode, order.price.total])).toEqual([
      ['fixed', orders.catalog.price.total], ['quote', null], ['quote', null], ['fixed', 4.5 + 2 * (3 + 2)],
    ]);
    expect(orders.catalog.price.total).toBeGreaterThan(0);
    expect(orders.catalog.items[0]).toMatchObject({ model: { source: 'catalog', productId: 'spiral-vase' }, quantity: 2 });
  });

  it('are listed together, newest first, filtered by status and source, for admins only', async () => {
    const orders = await placeEach();
    await request(app).get('/api/orders').expect(401);
    await request(app).get(`/api/orders/${orders.upload.id}`).expect(401);
    const all = (await request(app).get('/api/orders').set(admin).expect(200)).body as Order[];
    expect(all.map((order) => order.source)).toEqual(['printOnDemand', 'project', 'upload', 'catalog']);
    expect((await request(app).get('/api/orders?source=upload').set(admin).expect(200)).body.map((o: Order) => o.id)).toEqual([orders.upload.id]);
    expect((await request(app).get('/api/orders?limit=1').set(admin).expect(200)).body).toHaveLength(1);
    await request(app).patch(`/api/orders/${orders.project.id}`).set(admin).send({ status: 'rejected', adminNote: 'No file' }).expect(200);
    expect((await request(app).get('/api/orders?status=rejected').set(admin).expect(200)).body.map((o: Order) => o.id)).toEqual([orders.project.id]);
    expect((await request(app).get('/api/orders?status=received&source=project').set(admin).expect(200)).body).toEqual([]);
    expect((await request(app).get('/api/orders?status=bogus').set(admin).expect(400)).body.error).toContain('Unknown status');
    await request(app).get('/api/orders?source=bogus').set(admin).expect(400);
    expect((await request(app).get(`/api/orders/${orders.catalog.id}`).set(admin).expect(200)).body).toEqual(asStored(orders.catalog));
    await request(app).get('/api/orders/missing').set(admin).expect(404);
  });

  it('go through the same statuses, each change logged and optionally emailed with its template', async () => {
    const orders = await placeEach();
    for (const order of Object.values(orders)) {
      const path = `/api/orders/${order.id}`;
      if (order.price.mode === 'quote') {
        // Only orders with a price can be quoted.
        expect((await request(app).patch(path).set(admin).send({ status: 'quoted' }).expect(400)).body.error)
          .toBe('Set the price before marking the order as quoted.');
        await request(app).patch(path).set(admin).send({ status: 'quoted', price: 19.999, notify: true }).expect(200);
      }
      for (const status of ['paid', 'printing', 'shipped', 'delivered'] as const) {
        await request(app).patch(path).set(admin).send({ status, notify: status === 'shipped', note: status === 'shipped' ? 'Tracking 123' : undefined }).expect(200);
      }
      const saved = (await request(app).get(path).set(admin).expect(200)).body as Order;
      expect(saved.status, order.source).toBe('delivered');
      const log = await db.logBook.list(order.id);
      expect(log.filter((entry) => entry.type === 'status').map((entry) => entry.type === 'status' && entry.to).reverse(), order.source)
        .toEqual(['received', ...(order.price.mode === 'quote' ? ['quoted'] : []), 'paid', 'printing', 'shipped', 'delivered']);
    }
    // The same template for every source: the quote states the price, the shipping email the note.
    expect(sent.filter((mail) => mail.subject.startsWith('Your price for order')).map((mail) => mail.text.includes('Price: $20.00'))).toEqual([true, true]);
    const shipped = sent.filter((mail) => mail.subject.includes('has shipped'));
    expect(shipped.map((mail) => mail.subject)).toEqual(Object.values(orders).map((order) => `Your order ${order.number} has shipped`));
    expect(shipped.every((mail) => mail.text.includes('Tracking 123'))).toBe(true);
  });

  it('keep a fixed price, and let the shop set, change and withdraw a quote', async () => {
    const orders = await placeEach();
    for (const order of [orders.catalog, orders.printOnDemand]) {
      expect((await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ price: 1 }).expect(409)).body.error)
        .toBe('This order was placed at a fixed price, which cannot change. Only orders that need a quote can be priced.');
      // Sending the unchanged price with other changes is fine.
      await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ price: order.price.total, adminNote: 'ok' }).expect(200);
    }
    const path = `/api/orders/${orders.upload.id}`;
    expect((await request(app).patch(path).set(admin).send({ price: 24.999, adminNote: 'Needs supports' }).expect(200)).body)
      .toMatchObject({ status: 'received', adminNote: 'Needs supports', price: { mode: 'quote', total: 25 } });
    expect((await request(app).patch(path).set(admin).send({ price: null }).expect(200)).body.price.total).toBeNull();
    for (const body of [{}, { price: -1 }, { price: '12' }, { status: 'approved' }, { items: [] }, { status: 'received', notify: 'yes' }]) {
      await request(app).patch(path).set(admin).send(body).expect(400);
    }
    await request(app).patch('/api/orders/missing').set(admin).send({ status: 'rejected' }).expect(404);
    await request(app).patch(path).send({ status: 'rejected' }).expect(401);
  });

  it('are measured alike, item by item; a fixed price stays, a quote order gets the measured price', async () => {
    const orders = await placeEach();
    // Catalog items are measured by material, like projects.
    const catalog = (await request(app).put(`/api/orders/${orders.catalog.id}/items/0/review`).set(admin)
      .send({ printMinutes: 120, filaments: [{ key: 'PLA', grams: 200 }] }).expect(200)).body as Order;
    expect(catalog.items[0].review).toMatchObject({ unitPrice: 6 + 4, filaments: [{ key: 'PLA', label: 'PLA', pricePerKg: 20 }] });
    expect(catalog.price).toMatchObject({ mode: 'fixed', reviewed: orders.catalog.price.handlingFee + 2 * 10, total: orders.catalog.price.total });
    // An uploaded model with parts is measured by its parts.
    await request(app).put(`/api/orders/${orders.upload.id}/items/0/review`).set(admin).send({ printMinutes: 60, filaments: [{ key: 'PLA', grams: 10 }] }).expect(400);
    const upload = (await request(app).put(`/api/orders/${orders.upload.id}/items/0/review`).set(admin)
      .send({ printMinutes: 60, filaments: [{ key: 'model', grams: 100 }] }).expect(200)).body as Order;
    expect(upload.price).toMatchObject({ mode: 'quote', reviewed: 4.5 + 3 + 8, total: null });
    await request(app).put(`/api/orders/${orders.upload.id}/items/1/review`).set(admin).send({ printMinutes: 60, filaments: [{ key: 'model', grams: 1 }] }).expect(404);
  });

  it('are deleted with their log book, and uploaded files with the order', async () => {
    const orders = await placeEach();
    const fileId = orders.upload.items[0].model.source === 'upload' ? orders.upload.items[0].model.fileId : '';
    for (const order of Object.values(orders)) {
      await request(app).delete(`/api/orders/${order.id}`).expect(401);
      await request(app).delete(`/api/orders/${order.id}`).set(admin).expect(204);
      await request(app).delete(`/api/orders/${order.id}`).set(admin).expect(404);
      expect(await db.logBook.list(order.id)).toEqual([]);
    }
    expect(await db.customerFiles.find(fileId)).toBeNull();
    expect(await db.orders.list({ limit: 10 })).toEqual([]);
  });

  it('keep customer data and shop notes apart, and reject unknown sources', async () => {
    const order = (await request(app).post('/api/orders').send({
      customer, customerNote: '  Gift  ', items: [{ productId: 'spiral-vase', customization: vase, quantity: 1 }],
    }).expect(201)).body as Order;
    expect(order.customerNote).toBe('Gift');
    await request(app).post('/api/orders').send({ customer, source: 'fax', items: [] }).expect(400);
    await request(app).post('/api/orders').send({ customer, source: 'catalog', items: [] }).expect(400);
    expect(createSeedProducts().some((product) => product.id === 'spiral-vase')).toBe(true);
  });
});

describe('workflow of orders of every source', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6AAAAAElFTkSuQmCC';
  const patch = (order: Order, body: object) => request(app).patch(`/api/orders/${order.id}`).set(admin).send(body);
  const act = (order: Order, body: object) => request(app).post(`/api/orders/${order.id}/workflow`).set(admin).send(body);
  const guest = (order: PlacedOrder) => ({ number: order.number, token: order.trackingToken });
  const statusLog = async (order: Order) => (await db.logBook.list(order.id)).flatMap((entry) => (entry.type === 'status' && entry.from ? [[entry.from, entry.to]] : [])).reverse();

  it('places each order once per checkout key and answers a retry as the first time', async () => {
    const bodies = await orderBodies();
    for (const [index, [source, body]] of Object.entries(bodies).entries()) {
      const input = { ...body, checkoutKey: String(index).repeat(43) };
      const { body: placed } = await request(app).post('/api/orders').send(input).expect('Cache-Control', 'no-store').expect(201);
      expect(placed.trackingToken, source).toMatch(/^[\w-]{43}$/);
      // The shop works on the order before the customer's browser asks again.
      await patch(placed, { adminNote: 'Private note', ...(placed.price.mode === 'quote' && { price: 99 }) }).expect(200);
      await request(app).put(`/api/orders/${placed.id}/items/0/review`).set(admin)
        .send({ printMinutes: 60, filaments: [{ key: { catalog: 'PLA', upload: 'model', project: 'PETG', printOnDemand: 'PLA' }[source as OrderSource], grams: 10 }] }).expect(200);
      const { body: retried } = await request(app).post('/api/orders').send(input).expect(201);
      expect(retried, source).toMatchObject({ id: placed.id, number: placed.number, trackingToken: placed.trackingToken, adminNote: '' });
      // A quote the shop has not sent yet stays private.
      expect(retried.price.total, source).toBe(placed.price.total);
      if (placed.price.mode === 'quote') {
        expect(retried.price, source).toMatchObject({ total: null, reviewed: null });
        expect(retried.items[0], source).not.toHaveProperty('review');
      }
      expect(retried).not.toHaveProperty('changesIgnored');
      const { body: changed } = await request(app).post('/api/orders').send({ ...input, customerNote: 'Other' }).expect(201);
      expect(changed, source).toMatchObject({ id: placed.id, changesIgnored: true });
      expect(await db.orders.count()).toBe(index + 1);
    }
  });

  it('shows guests the status, names of the models and a quote only once it was sent', async () => {
    const orders = await placeEach();
    const track = async (order: PlacedOrder) => (await request(app).post('/api/orders/track').send(guest(order)).expect(200)).body as TrackedOrder;
    expect(await Promise.all(Object.values(orders).map(async (order) => {
      const tracked = await track(order);
      return [tracked.source, tracked.priceMode, tracked.total === order.price.total, tracked.items.map(({ productName, quantity }) => [productName, quantity])];
    }))).toEqual([
      ['catalog', 'fixed', true, [['Spiral Vase', 2]]],
      ['upload', 'quote', true, [['vase.stl', 1]]],
      ['project', 'quote', true, [['planter.stl', 3]]],
      ['printOnDemand', 'fixed', true, [['Planter set', 2]]],
    ]);
    await patch(orders.upload, { price: 30 }).expect(200);
    expect((await track(orders.upload)).total).toBeNull();
    await patch(orders.upload, { status: 'quoted' }).expect(200);
    expect((await track(orders.upload)).total).toBe(30);
    await request(app).post('/api/orders/track').send({ ...guest(orders.upload), token: orders.project.trackingToken }).expect(404);
    // Only catalog products can be put in the cart again.
    expect((await request(app).post('/api/orders/track/reorder').send(guest(orders.catalog)).expect(200)).body).toEqual([
      expect.objectContaining({ productId: 'spiral-vase', quantity: 2 }),
    ]);
    expect((await request(app).post('/api/orders/track/reorder').send(guest(orders.upload)).expect(200)).body).toEqual([]);
  });

  it('gates production by proofs and shipping by inspections, and follows defects to remakes', async () => {
    const orders = await placeEach();
    for (const [source, order] of Object.entries(orders)) {
      const { quantity } = order.items[0];
      if (order.price.mode === 'quote') await patch(order, { status: 'quoted', price: 20 }).expect(200);
      const current = async () => (await request(app).get(`/api/orders/${order.id}`).set(admin).expect(200)).body as Order;
      const revision = async () => (await current()).workflow!.revision;
      await act(order, { action: 'policy', revision: await revision(), proofRequired: true, inspectionRequired: true, checklist: ['Surface'], defectWindowDays: 14 }).expect(200);
      await act(order, { action: 'proof', revision: await revision(), description: 'Arrangement', image: PNG }).expect(200);
      await patch(order, { status: 'paid' }).expect(200);
      expect((await patch(order, { status: 'printing' }).expect(409)).body.error, source).toContain('approval');
      await request(app).post('/api/orders/track/workflow').send({ ...guest(order), action: 'proof', revision: await revision(), version: 1, outcome: 'approved' }).expect(200);
      await patch(order, { status: 'printing' }).expect(200);
      await patch(order, { status: 'done' }).expect(200);
      expect((await patch(order, { status: 'shipped', correction: true, reason: 'Hurry' }).expect(409)).body.error, source).toContain('inspection');
      for (let unit = 1; unit <= quantity; unit++) {
        await act(order, { action: 'inspection', revision: await revision(), line: 0, unit, checks: [{ label: 'Surface', passed: true }], outcome: 'pass' }).expect(200);
      }
      await act(order, { action: 'inspection', revision: await revision(), line: 0, unit: quantity + 1, checks: [{ label: 'Surface', passed: true }], outcome: 'pass' }).expect(400);
      for (const status of ['shipped', 'delivered']) await patch(order, { status }).expect(200);
      await request(app).post('/api/orders/track/workflow').send({ ...guest(order), action: 'defect', revision: await revision(), line: 0, unit: 1, comment: 'Crack' }).expect(200);
      const { workflow } = await current();
      const remade = (await act(order, { action: 'remake', revision: workflow!.revision, defectId: workflow!.defects[0].id, reason: 'Crack', specification: 'original' }).expect(200)).body as Order;
      expect(remade.workflow!.remakes[0].items, source).toMatchObject([{ model: { source }, quantity: 1 }]);
      // Both the log book and the workflow tell every status change.
      expect(remade.workflow!.history.map(({ from, to }) => [from, to]), source).toEqual(await statusLog(order));
      // Files are pinned for catalog products only, so only those have a manufacturing package.
      await request(app).get(`/api/orders/${order.id}/package`).set(admin).expect(source === 'catalog' ? 200 : 409);
      await request(app).get(`/api/orders/${order.id}/remakes/${remade.workflow!.remakes[0].id}/package`).set(admin).expect(source === 'catalog' ? 200 : 409);
    }
  });

  it('counts every change in the revision, refuses stale ones and accepts changes without a revision', async () => {
    for (const order of Object.values(await placeEach())) {
      expect(order.workflow?.revision).toBe(1);
      expect((await patch(order, { adminNote: 'A', revision: 1 }).expect(200)).body.workflow.revision).toBe(2);
      expect((await patch(order, { adminNote: 'B', revision: 1 }).expect(409)).body.error).toBe('Order changed. Reload before retrying.');
      const filaments = [{ key: { catalog: 'PLA', upload: 'model', project: 'PETG', printOnDemand: 'PLA' }[order.source], grams: 10 }];
      const review = (body: object) => request(app).put(`/api/orders/${order.id}/items/0/review`).set(admin).send({ printMinutes: 60, filaments, ...body });
      await review({ revision: 1 }).expect(409);
      expect((await review({ revision: 2 }).expect(200)).body.workflow.revision).toBe(3);
      expect((await review({}).expect(200)).body.workflow.revision).toBe(4);
      expect((await patch(order, { adminNote: 'C' }).expect(200)).body).toMatchObject({ adminNote: 'C', workflow: { revision: 5 } });
      // Changes sent at once are all made.
      await Promise.all(['D', 'E', 'F'].map((adminNote) => patch(order, { adminNote }).expect(200)));
      expect((await db.orders.get(order.id))?.workflow?.revision).toBe(8);
    }
  });

  it('asks for a reason for moves outside the usual way and keeps it private', async () => {
    const { project: order } = await placeEach();
    expect((await patch(order, { status: 'shipped' }).expect(409)).body.error).toContain('correction');
    await patch(order, { status: 'shipped', correction: true }).expect(400);
    const shipped = (await patch(order, { status: 'shipped', correction: true, reason: 'Sent with another order', price: 10, notify: true, note: 'Tracking 7' }).expect(200)).body as Order;
    expect(shipped.workflow!.history).toEqual([expect.objectContaining({ from: 'received', to: 'shipped', correction: true, note: 'Sent with another order' })]);
    expect(sent.at(-1)?.text).toContain('Tracking 7');
    expect(sent.at(-1)?.text).not.toContain('another order');
    const { body: tracked } = await request(app).post('/api/orders/track').send(guest(order)).expect(200);
    expect(JSON.stringify(tracked)).not.toContain('another order');
    await patch(order, { status: 'received', correction: true, reason: 'Wrong order' }).expect(200);
    expect(await statusLog(order)).toEqual([['received', 'shipped'], ['shipped', 'received']]);
  });

  it('records the amount to pay with the price, also when a quote changes or is withdrawn', async () => {
    const orders = await placeEach();
    expect(orders.catalog.payment).toMatchObject({ status: 'not_tracked', amountMinor: Math.round(orders.catalog.price.total! * 100) });
    expect(orders.upload.payment).toBeUndefined();
    expect((await patch(orders.upload, { price: 24.5 }).expect(200)).body.payment).toMatchObject({ status: 'not_tracked', amountMinor: 2450, currency: 'USD' });
    expect((await patch(orders.upload, { price: 25 }).expect(200)).body.payment.amountMinor).toBe(2500);
    expect((await patch(orders.upload, { price: null }).expect(200)).body).not.toHaveProperty('payment');
  });

  it('keeps queues, gates and revisions together', async () => {
    const model = (await request(app).post('/api/printer-models').set(admin)
      .send({ name: 'Snapmaker U1', plate: { widthMm: 270, depthMm: 270, heightMm: 270 }, maxColors: 4 }).expect(201)).body;
    const printer = (await request(app).post('/api/printers').set(admin).send({ name: 'U1-01', modelId: model.id }).expect(201)).body;
    try {
      const { printOnDemand: order } = await placeEach();
      const queued = { status: 'queued', queue: { printerId: printer.id, printMinutes: 60 } };
      await act(order, { action: 'proof', revision: 1, description: 'Arrangement' }).expect(200);
      await patch(order, { status: 'paid' }).expect(200);
      expect((await patch(order, queued).expect(409)).body.error).toContain('approval');
      await request(app).post('/api/orders/track/workflow').send({ ...guest(order), action: 'proof', revision: 3, version: 1, outcome: 'approved' }).expect(200);
      const waiting = (await patch(order, queued).expect(200)).body as Order;
      expect(waiting).toMatchObject({ status: 'queued', printJob: { printerId: printer.id, previousStatus: 'paid' }, workflow: { revision: 5, productionProofVersion: 1 } });
      // Leaving the queue is everyday work: no correction, but recorded, and refused with a stale revision.
      const leave = (query: string) => request(app).delete(`/api/orders/${order.id}/print-job${query}`).set(admin);
      await leave('?revision=4').expect(409);
      const left = (await leave('?revision=5').expect(200)).body as Order;
      expect(left).toMatchObject({ status: 'paid', workflow: { revision: 6 } });
      expect(left.printJob ?? null).toBeNull();
      expect(left.workflow!.history.at(-1)).toMatchObject({ from: 'queued', to: 'paid', correction: false });
      expect(await statusLog(order)).toEqual(left.workflow!.history.map(({ from, to }) => [from, to]));
      await leave('').expect(409);
    } finally {
      await deleteAllOrders(db);
      await deleteAllPrinters(db);
    }
  });

  it('reports orders of every source and lets only buyers of catalog products review them', async () => {
    const orders = await placeEach();
    await patch(orders.project, { status: 'quoted', price: 40 }).expect(200);
    const { body: report } = await request(app).get('/api/reports/orders').set(admin).expect(200);
    const total = orders.catalog.price.total! + orders.printOnDemand.price.total! + 40;
    expect(report).toMatchObject({
      orderCount: 4, cancelledCount: 0, unpricedCount: 1, totals: [{ currency: 'USD', amount: Math.round(total * 100) / 100 }],
      products: [{ productId: 'spiral-vase', productName: 'Spiral Vase', quantity: 2 }],
    });
    for (const order of [orders.catalog, orders.upload]) await patch(order, { status: 'delivered', correction: true, reason: 'Handed over' }).expect(200);
    const review = { productId: 'spiral-vase', author: 'Anna', rating: 5, text: 'Great' };
    await request(app).post('/api/reviews').send({ ...review, ...guest(orders.upload) }).expect(404);
    await request(app).post('/api/reviews').send({ ...review, ...guest(orders.catalog) }).expect(201);
  });
});
