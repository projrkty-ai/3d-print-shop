import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRICING } from './domain/utils/pricing';
import { createApp } from './app';
import type { CatalogModel, CatalogOrderInput, Order, OrderItem, PlacedOrder, WorkflowActionInput } from './domain/types';
import { createMailer } from './mail/mailer';
import { createModelSearch } from './modelSearch';
import { createOrder as placeOrder, previewOrder, updateOrder } from './orders';
import { releaseModelFile, seedProducts, type Storage } from './storage';
import { deleteAllOrders, openTestStorage, updateProduct } from './storage/testStorage';
import { templateStl } from './templateGeometry';
import { withCatalogMutation } from './catalogMutation';
import { applyGuestAction, applyWorkflowAction, guestWorkflow, manufacturingPackage, mutateOrder, workflowOf } from './orderWorkflow';

let db: Storage;
let stop: (() => Promise<void>) | undefined;
const admin = { Authorization: 'Bearer workflow-test-admin' };
const input: CatalogOrderInput = {
  customer: { name: 'Private customer', email: 'private@example.com', address: { line1: 'Private address', city: 'City', postalCode: '30-001', country: 'PL' } },
  items: [{ productId: 'spiral-vase', quantity: 2, customization: {
    dimensions: { widthMm: 110, depthMm: 110, heightMm: 200 }, colorId: 'white', partColors: {},
    engravingText: '', engravingFont: 'Georgia', engravingColorId: null, textureDataUrl: null, plates: {},
  } }],
};
beforeAll(async () => {
  ({ storage: db, stop } = await openTestStorage('workflow'));
}, 120000);
afterAll(async () => stop?.());
beforeEach(async () => {
  vi.restoreAllMocks();
  await deleteAllOrders(db);
  await seedProducts(db, { reset: true });
});
const mailer = createMailer({ from: 'Shop <shop@example.com>' });
type PlacedCatalogOrder = PlacedOrder & { items: OrderItem<CatalogModel>[] };
/** The order's items as catalog items. */
const catalogItems = (order: Pick<Order, 'items'>) => order.items.map((item) => {
  if (item.model.source !== 'catalog') throw new Error('Not a catalog item.');
  return { ...item, model: item.model };
});
async function createOrder(database: Storage, order: CatalogOrderInput): Promise<PlacedCatalogOrder> {
  const placed = await placeOrder(database, createModelSearch({ providers: [] }), order);
  return { ...placed, items: catalogItems(placed) };
}
const load = async (id: string) => (await db.orders.get(id))!;
const patch = (order: Order, status: Order['status'], correction = false, reason?: string) =>
  updateOrder(db, mailer, order.id, { status, correction, reason, revision: workflowOf(order).revision });
async function action(order: Order, data: WorkflowActionInput) {
  const { workflowAction } = await import('./orderWorkflow');
  const parsed = workflowAction.parse({ ...data, revision: workflowOf(order).revision });
  return mutateOrder(db, order.id, parsed.revision, (o, w) => applyWorkflowAction(o, w, parsed));
}
describe('atomic operational workflow', () => {
  it('rejects impossible and stale updates; appends corrections atomically and preserves manual payment', async () => {
    const order = await createOrder(db, input);
    await expect(patch(order, 'shipped')).rejects.toThrow('Invalid transition');
    const results = await Promise.allSettled([patch(order, 'paid'), patch(order, 'cancelled')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const winner = await load(order.id);
    expect(winner.workflow!.history).toHaveLength(1);
    expect(winner.workflow!.revision).toBe(2);
    expect(winner.payment!.status).toBe('not_tracked');
    await expect(patch(winner, 'received', true)).rejects.toThrow('reason');
    const corrected = await patch(winner, 'received', true, 'Corrected manual entry');
    expect(corrected.workflow!.history.at(-1)).toMatchObject({ correction: true, to: 'received', note: 'Corrected manual entry' });
  });
  it('records unavailable earlier history for legacy orders without rewriting their status', async () => {
    const placed = await createOrder(db, input);
    await db.orders.update(placed.id, { workflow: undefined, status: 'printing' });
    const legacy = await load(placed.id);
    expect(workflowOf(legacy)).toMatchObject({ historyAvailable: false, revision: 0, history: [] });
    const updated = await patch(legacy, 'paid', true, 'Legacy correction');
    expect(updated.workflow!.historyAvailable).toBe(false);
    expect(updated.workflow!.history[0].from).toBe('printing');
  });
  it('normalizes expectedRevision/reason aliases and rejects conflicting ones', async () => {
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    const order = await createOrder(db, input);
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ status: 'paid', revision: 1, expectedRevision: 2 }).expect(400);
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ revision: 1 }).expect(400);
    const paid = await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ status: 'paid', expectedRevision: 1 }).expect(200);
    expect(paid.body.workflow.revision).toBe(2);
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ status: 'received', expectedRevision: 2, correction: true, reason: '' }).expect(400);
    const corrected = await request(app).patch(`/api/orders/${order.id}`).set(admin).send({
      status: 'received', expectedRevision: 2, correction: true, reason: 'Corrected offline entry',
    }).expect(200);
    expect(corrected.body.workflow.history.at(-1)).toMatchObject({ correction: true, note: 'Corrected offline entry' });
  });
});
describe('private proof and quality APIs', () => {
  it('verifies guest token, binds approval to version and cannot bypass printing gate', async () => {
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    let order: Order = await createOrder(db, input);
    const token = (order as Awaited<ReturnType<typeof createOrder>>).trackingToken;
    order = await action(order, { action: 'proof', description: 'Exact lettering arrangement' });
    order = await patch(order, 'paid');
    await expect(patch(order, 'printing')).rejects.toThrow('approval');
    await request(app).post('/api/orders/track/workflow').send({ number: order.number, token: 'x'.repeat(43), action: 'proof', revision: order.workflow!.revision, version: 1, outcome: 'approved' }).expect(404);
    const approved = await request(app).post('/api/orders/track/workflow').send({ number: order.number, token, action: 'proof', revision: order.workflow!.revision, version: 1, outcome: 'approved' }).expect(200);
    expect(approved.body.proof.decision.version).toBe(1);
    order = await load(order.id);
    order = await action(order, { action: 'proof', description: 'Replacement layout' });
    expect(order.workflow!.proofs[1].decision).toBeUndefined();
    await expect(patch(order, 'printing')).rejects.toThrow('approval');
    await request(app).post('/api/orders/track/workflow').send({ number: order.number, token, action: 'proof', revision: order.workflow!.revision, version: 1, outcome: 'approved' }).expect(409);
    const before = JSON.stringify(order.items);
    await request(app).post('/api/orders/track/workflow').send({ number: order.number, token, action: 'proof', revision: order.workflow!.revision, version: 2, outcome: 'correction', comment: 'Move text left' }).expect(200);
    order = await load(order.id);
    expect(JSON.stringify(order.items)).toBe(before);
    expect(order.price).toEqual((await load(order.id)).price);
    const tracked = await request(app).post('/api/orders/track').send({ number: order.number, token }).expect(200);
    expect(tracked.body.workflow.inspections).toBeUndefined();
    expect(tracked.body.workflow.proofs).toBeUndefined();
    await request(app).get(`/api/orders/${order.id}/package`).expect(401);
    await request(app).patch(`/api/orders/${order.id}`).set(admin).send({ status: 'printing' }).expect(409);
  });
  it('gates corrections that skip production and ships the proof approved for the latest production run', async () => {
    let order: Order = await createOrder(db, input);
    const token = (order as Awaited<ReturnType<typeof createOrder>>).trackingToken;
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    const approve = async (version: number) => {
      await request(app).post('/api/orders/track/workflow').send({ number: order.number, token, action: 'proof',
        revision: order.workflow!.revision, version, outcome: 'approved' }).expect(200);
      order = await load(order.id);
    };
    order = await action(order, { action: 'proof', description: 'First layout' });
    order = await patch(order, 'paid');
    await expect(patch(order, 'shipped', true, 'Skip ahead')).rejects.toThrow('approval');
    await expect(patch(order, 'delivered', true, 'Skip ahead')).rejects.toThrow('approval');
    await approve(1);
    order = await patch(order, 'printing');
    expect(order.workflow!.productionProofVersion).toBe(1);
    order = await patch(order, 'paid', true, 'Layout changed');
    order = await action(order, { action: 'proof', description: 'Second layout' });
    await approve(2);
    order = await patch(order, 'printing');
    expect(order.workflow!.productionProofVersion).toBe(2);
  });
  it('stores proof images privately outside order documents and rejects forged image bytes', async () => {
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    const order = await createOrder(db, input);
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6AAAAAElFTkSuQmCC';
    const published = await request(app).post(`/api/orders/${order.id}/workflow`).set(admin).send({
      action: 'proof', revision: 1, description: 'Private arrangement', image,
    }).expect(200);
    expect(published.body.workflow.proofs[0].image).toBe(image);
    const stored = await load(order.id);
    expect(stored.workflow!.proofs[0].image).toBeUndefined();
    expect(stored.workflow!.proofs[0].imageAssetId).toMatch(/^[a-f0-9]{24}$/);
    const tracked = await request(app).post('/api/orders/track').send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(tracked.body.workflow.proof.image).toBe(image);
    expect(tracked.body.workflow.proof.imageAssetId).toBeUndefined();
    await request(app).post(`/api/orders/${order.id}/workflow`).set(admin).send({
      action: 'proof', revision: 2, description: 'Invalid', image: 'data:image/png;base64,YWJj',
    }).expect(400);
    await request(app).post(`/api/orders/${order.id}/workflow`).set(admin).send({
      action: 'proof', revision: 1, description: 'Stale', image,
    }).expect(409);
    expect(await db.orderAssets.ids()).toHaveLength(1);
    await request(app).delete(`/api/orders/${order.id}`).set(admin).expect(204);
    expect(await db.orderAssets.ids()).toHaveLength(0);
  });
  it('gates every unit, records private evidence, enforces defect window and links immutable remakes', async () => {
    let order: Order = await createOrder(db, input);
    order = await action(order, { action: 'policy', proofRequired: false, inspectionRequired: true, checklist: ['Surface'], defectWindowDays: 7 });
    order = await patch(await patch(order, 'paid'), 'printing');
    await expect(patch(order, 'shipped')).rejects.toThrow('inspection');
    order = await action(order, { action: 'inspection', line: 0, unit: 1, checks: [{ label: 'Surface', passed: false }], outcome: 'fail', evidence: 'Private operator observation' });
    await expect(patch(order, 'shipped', true, 'Cannot bypass quality')).rejects.toThrow('inspection');
    const originalItems = structuredClone(order.items);
    const failedId = order.workflow!.inspections[0].id;
    order = await action(order, { action: 'remake', inspectionId: failedId, reason: 'Surface defect', specification: 'original' });
    expect(order.workflow!.remakes[0].items).toEqual([{ ...originalItems[0], quantity: 1, lineTotal: originalItems[0].unitPrice }]);
    expect(order.workflow!.inspections[0].outcome).toBe('fail');
    for (const unit of [1, 2]) order = await action(order, { action: 'inspection', line: 0, unit, checks: [{ label: 'Surface', passed: true }], outcome: 'pass' });
    order = await patch(await patch(order, 'shipped'), 'delivered');
    order = await mutateOrder(db, order.id, order.workflow!.revision, (o, w) => applyGuestAction(o, w, { action: 'defect', revision: w.revision, line: 0, unit: 2, comment: 'Crack discovered' }));
    expect(guestWorkflow(order).defects).toHaveLength(1);
    expect(guestWorkflow(order)).not.toHaveProperty('inspections');
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(order.workflow!.deliveredAt!) + 8 * 86400000);
    await expect(mutateOrder(db, order.id, order.workflow!.revision, (o, w) => applyGuestAction(o, w, { action: 'defect', revision: w.revision, line: 0, unit: 1, comment: 'Late' }))).rejects.toThrow('window');
  });
  it('keeps texture images out of stored remakes but includes them in the remake package', async () => {
    const texture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6AAAAAElFTkSuQmCC';
    await updateProduct(db, 'spiral-vase', ({ texture }) => ({ texture: { ...texture, enabled: true } }));
    let order: Order = await createOrder(db, { ...input, items: [input.items[0],
      { ...input.items[0], customization: { ...input.items[0].customization, textureDataUrl: texture } }] });
    order = await patch(await patch(order, 'paid'), 'printing');
    order = await action(order, { action: 'inspection', line: 1, unit: 1, outcome: 'fail',
      checks: order.workflow!.checklist.map((label) => ({ label, passed: false })) });
    order = await action(order, { action: 'remake', inspectionId: order.workflow!.inspections[0].id, reason: 'Surface', specification: 'original' });
    const remake = order.workflow!.remakes[0];
    expect(JSON.stringify(order.workflow)).not.toContain(texture);
    expect(catalogItems(order)[1].model.customization.textureDataUrl).toBe(texture);
    const pkg = await manufacturingPackage(db, order, remake.id);
    expect(pkg.items).toEqual([{ ...order.items[1], quantity: 1, lineTotal: order.items[1].unitPrice }]);
    catalogItems(remake)[0].model.customization.textureDataUrl = 'data:legacy';
    expect((await manufacturingPackage(db, order, remake.id)).items[0].model.customization.textureDataUrl).toBe('data:legacy');
  });
  it('pins original production approval separately from an approved remake correction and gates remake fulfillment', async () => {
    let order: Order = await createOrder(db, input);
    order = await action(order, { action: 'proof', description: 'Original agreed arrangement' });
    order = await mutateOrder(db, order.id, order.workflow!.revision, (o, w) => applyGuestAction(o, w, { action: 'proof', revision: w.revision, version: 1, outcome: 'approved' }));
    order = await patch(await patch(order, 'paid'), 'printing');
    order = await patch(await patch(order, 'shipped'), 'delivered');
    const originalItems = structuredClone(order.items);
    order = await mutateOrder(db, order.id, order.workflow!.revision, (o, w) => applyGuestAction(o, w, { action: 'defect', revision: w.revision, line: 0, unit: 1, comment: 'Arrangement needs a remake' }));
    const defectId = order.workflow!.defects[0].id;
    order = await action(order, { action: 'proof', description: 'Corrected decoration arrangement' });
    await expect(action(order, { action: 'remake', defectId, reason: 'Correction', specification: 'approved-correction', proofVersion: 2 })).rejects.toThrow('approved proof');
    order = await mutateOrder(db, order.id, order.workflow!.revision, (o, w) => applyGuestAction(o, w, { action: 'proof', revision: w.revision, version: 2, outcome: 'approved' }));
    order = await action(order, { action: 'remake', defectId, reason: 'Agreed arrangement correction', specification: 'approved-correction', proofVersion: 2 });
    const id = order.workflow!.remakes[0].id;
    expect((await manufacturingPackage(db, order)).proof!.version).toBe(1);
    expect((await manufacturingPackage(db, order, id)).proof!.version).toBe(2);
    expect(order.items).toEqual(originalItems);
    await expect(action(order, { action: 'remake-status', id, status: 'fulfilled', note: 'Cannot skip inspection' })).rejects.toThrow('transition');
    order = await action(order, { action: 'remake-status', id, status: 'printing', note: 'Started' });
    order = await action(order, { action: 'remake-status', id, status: 'failed', note: 'Quality failed' });
    await expect(action(order, { action: 'remake-status', id, status: 'fulfilled', note: 'Cannot fulfill failure' })).rejects.toThrow('transition');
    order = await action(order, { action: 'remake-status', id, status: 'printing', note: 'Reworked' });
    order = await action(order, { action: 'remake-status', id, status: 'passed', note: 'Inspection passed' });
    order = await action(order, { action: 'remake-status', id, status: 'fulfilled', note: 'Handed off' });
    expect(order.workflow!.remakes[0].history).toHaveLength(5);
    expect(order.status).toBe('delivered');
    expect(order.items).toEqual(originalItems);
  });
});
describe('pinned manufacturing assets', () => {
  it('rejects stale previews without creating assets and places unreviewed orders at the current prices', async () => {
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    const reviewed = await request(app).post('/api/orders/preview').send(input).expect('Cache-Control', 'no-store').expect(200);
    expect(reviewed.body.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(await db.orders.count()).toBe(0);
    await updateProduct(db, 'spiral-vase', ({ basePrice }) => ({ basePrice: basePrice + 1, revision: 2 }));
    await request(app).post('/api/orders').send({ ...input, pricingDigest: reviewed.body.digest }).expect(409);
    expect(await db.orders.count()).toBe(0);
    expect(await db.orderAssets.ids()).toHaveLength(0);
    const current = await request(app).post('/api/orders/preview').send(input).expect(200);
    const created = await request(app).post('/api/orders').send({ ...input, pricingDigest: current.body.digest }).expect(201);
    expect(created.body.price.total).toBe(current.body.total);
    const unreviewed = await request(app).post('/api/orders').send(input).expect('Cache-Control', 'no-store').expect(201);
    expect(unreviewed.body.price.total).toBe(current.body.total);
  });
  it('loads referenced component products before validating compatibility', async () => {
    const other = (await db.products.list({ publishedOnly: true })).find(({ id }) => id !== 'spiral-vase')!;
    const component = { family: 'approved-modular', version: 1, minScale: 0.5, maxScale: 2, evidence: 'Workshop-tested interface' };
    await updateProduct(db, 'spiral-vase', () => ({ component: { ...component, role: 'base', compatibleRoles: ['lid'] } }));
    await updateProduct(db, other.id, () => ({ revision: 3, component: { ...component, role: 'lid', compatibleRoles: ['base'] } }));
    const compatible = { ...input, items: [{ ...input.items[0], customization: {
      ...input.items[0].customization, fitWith: { productId: other.id, revision: 3, dimensions: other.model },
    } }] };
    const preview = await previewOrder(db, compatible);
    const created = await createOrder(db, { ...compatible, pricingDigest: preview.digest });
    expect(created.items[0].model.customization.fitWith!.productId).toBe(other.id);
    expect(created.items[0].model.manufacturing!.component!.role).toBe('base');
    expect(created.items[0].model.manufacturing!.fitReference).toMatchObject({ productId: other.id, productRevision: 3, component: { role: 'lid' } });
    await updateProduct(db, other.id, () => ({ revision: 4 }));
    await expect(previewOrder(db, compatible)).rejects.toThrow('order');
  });
  it('previews repaired choices, preserves batch IDs, and checks price and product revisions before pinning', async () => {
    const batched = { ...input, items: [{ ...input.items[0], batchId: 'batch-one', customization: { ...input.items[0].customization, colorId: 'removed-color' } }] };
    const preview = await previewOrder(db, batched);
    expect(preview.items[0].model.batchId).toBe('batch-one');
    expect(preview.items[0].model.customization.colorId).not.toBe('removed-color');
    expect(preview.digest).toMatch(/^[a-f0-9]{64}$/);
    const { dimensions, ...appearance } = batched.items[0].customization;
    const reversed = { ...batched, items: [{ ...batched.items[0], customization: { ...appearance, dimensions } }] };
    expect((await previewOrder(db, reversed)).digest).toBe(preview.digest);
    expect(await db.orders.count()).toBe(0);
    const order = await createOrder(db, { ...batched, pricingDigest: preview.digest });
    expect(order.items[0].model.batchId).toBe('batch-one');
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    const reordered = await request(app).post('/api/orders/track/reorder').send({ number: order.number, token: order.trackingToken }).expect(200);
    expect(reordered.body[0].batchId).toBe('batch-one');
    await db.orders.delete(order.id);
    await updateProduct(db, 'spiral-vase', () => ({ revision: 2 }));
    await expect(createOrder(db, { ...batched, pricingDigest: preview.digest })).rejects.toThrow('revisions changed');
    expect(await db.orders.count()).toBe(0);
    expect(await db.orderAssets.ids()).toHaveLength(0);
    const revisionPreview = await previewOrder(db, batched);
    expect(revisionPreview.digest).not.toBe(preview.digest);
    await db.settings.putPricing({ ...DEFAULT_PRICING, handlingFee: DEFAULT_PRICING.handlingFee + 1 });
    await expect(createOrder(db, { ...batched, pricingDigest: revisionPreview.digest })).rejects.toThrow('revisions changed');
    await db.settings.putPricing(DEFAULT_PRICING);
  });
  it('shares one pinned model between the lines of an order and removes every copy with it', async () => {
    const bytes = Buffer.from('solid shared\nendsolid shared\n');
    const uploadId = await db.modelFiles.upload('shared.stl', bytes, {});
    await updateProduct(db, 'spiral-vase', () => ({ mesh: { url: `/api/model-files/${uploadId}`,
      format: 'stl', fileName: 'shared.stl', sizeBytes: bytes.length, triangleCount: 1, parts: [], plates: [], selectedPlates: [] } }));
    const order = await createOrder(db, { ...input, items: [input.items[0], { ...input.items[0], quantity: 3 }] });
    expect(await db.orderAssets.ids()).toHaveLength(1);
    expect(order.items[1].model.manufacturing!.assets).toEqual(order.items[0].model.manufacturing!.assets);
    expect((await manufacturingPackage(db, order)).assets).toHaveLength(1);
    const app = createApp({ db, adminToken: 'workflow-test-admin' });
    await request(app).delete(`/api/orders/${order.id}`).set(admin).expect(204);
    expect(await db.orderAssets.ids()).toHaveLength(0);
  });
  it('checks features on normalized choices, so omitted plates and unused options are not failures', async () => {
    await updateProduct(db, 'spiral-vase', ({ engraving }) => ({
      engraving: { ...engraving, enabled: true },
      engravingRegion: { widthMm: 40, heightMm: 10, minLetterMm: 0.1, evidence: 'trial', blocking: true },
      mesh: { url: '/models/x.stl', format: 'stl', fileName: 'x.stl', sizeBytes: 1, triangleCount: 1, parts: [],
        plates: [1, 2].map((id) => ({ id, name: `Plate ${id}`, objectCount: 1, parts: [], model: { widthMm: 110, depthMm: 110, heightMm: 200, volumeCm3: 100 } })),
        selectedPlates: [1, 2] },
    }));
    await expect(previewOrder(db, input)).resolves.toMatchObject({ digest: expect.any(String) });
  });
  it('rejects invalid templates before normalization and pins server-generated STL at the ordered dimensions', async () => {
    await updateProduct(db, 'spiral-vase', () => ({
      template: { kind: 'organizer', version: 2, minCompartments: 2, maxCompartments: 6, wallMm: 1.2 },
    }));
    const product = (await db.products.get('spiral-vase'))!;
    const selection = { ...input, items: [{ ...input.items[0], customization: {
      ...input.items[0].customization, dimensions: product.model, template: { version: 2, compartments: 3 },
    } }] };
    await expect(previewOrder(db, { ...selection, items: [{ ...selection.items[0], customization: {
      ...selection.items[0].customization, template: { version: 2, compartments: 20 },
    } }] })).rejects.toThrow('order');
    const preview = await previewOrder(db, selection);
    const order = await createOrder(db, { ...selection, pricingDigest: preview.digest });
    const pkg = await manufacturingPackage(db, order);
    expect(pkg.items[0].model.manufacturing!.geometryAtOrderedDimensions).toBe(true);
    expect(pkg.items[0].model.manufacturing!.preparedVolumeCm3).toBeGreaterThan(0);
    expect(pkg.assets[0].name).toBe('organizer-v2-3.stl');
    const expected = templateStl(product, selection.items[0].customization);
    expect(Buffer.from(pkg.assets[0].base64, 'base64')).toEqual(expected);
    expect(pkg.assets[0].sha256).toBe(createHash('sha256').update(expected).digest('hex'));
    await updateProduct(db, product.id, () => ({ template: { ...product.template!, version: 3 } }));
    expect((await manufacturingPackage(db, order)).assets[0]).toEqual(pkg.assets[0]);
  });
  it('runs checkout review before pinning and serializes successful order capture with catalog cleanup', async () => {
    expect((await previewOrder(db, input)).items[0].model.manufacturing).toBeUndefined();
    await expect(createOrder(db, { ...input, pricingDigest: '0'.repeat(64) })).rejects.toThrow('revisions changed');
    expect(await db.orders.count()).toBe(0);
    expect(await db.orderAssets.ids()).toHaveLength(0);
    const bytes = Buffer.from('solid fixture\nendsolid fixture\n');
    const uploadId = await db.modelFiles.upload('fixture.stl', bytes, {});
    const url = `/api/model-files/${uploadId}`;
    await updateProduct(db, 'spiral-vase', () => ({
      mesh: { url, format: 'stl', fileName: 'fixture.stl', sizeBytes: bytes.length, triangleCount: 1, parts: [], plates: [], selectedPlates: [] },
    }));
    let entered!: () => void;
    const inserting = new Promise<void>((resolve) => { entered = resolve; });
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const insert = db.orders.insert.bind(db.orders);
    vi.spyOn(db.orders, 'insert').mockImplementationOnce(async (order, secrets) => {
      entered(); await gate; return insert(order, secrets);
    });
    const placing = createOrder(db, input);
    await inserting;
    let cleaned = false;
    const cleanup = withCatalogMutation(db, async () => {
      cleaned = true;
      await db.products.delete('spiral-vase');
      await releaseModelFile(db, url);
    });
    await Promise.resolve();
    expect(cleaned).toBe(false);
    resume();
    const order = await placing;
    await cleanup;
    expect(cleaned).toBe(true);
    expect(await db.modelFiles.find(uploadId)).not.toBeNull();
    expect(Buffer.from((await manufacturingPackage(db, order)).assets[0].base64, 'base64')).toEqual(bytes);
  });
  it('hashes actual bytes, retains uploaded originals and remains reproducible after replacement without PII', async () => {
    const bytes = Buffer.from('solid fixture\nendsolid fixture\n');
    const uploadId = await db.modelFiles.upload('fixture.stl', bytes, {});
    const sourceUrl = `/api/model-files/${uploadId}`;
    const product = (await db.products.get('spiral-vase'))!;
    const rights = { required: true, reviewed: true, designer: 'Workshop designer', source: 'catalog-design-v1',
      license: 'CC0', version: '1.0', attribution: 'Workshop', authorizationEvidence: 'Shop-owned design' };
    await updateProduct(db, product.id, () => ({ revision: 8, rights, mesh: { url: sourceUrl, format: 'stl', fileName: 'fixture.stl', sizeBytes: 999999, triangleCount: 1, parts: [], plates: [], selectedPlates: [] } }));
    const order = await createOrder(db, input);
    const before = await manufacturingPackage(db, order);
    expect(before.assets[0].sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(before.assets[0].sizeBytes).toBe(bytes.length);
    expect(before.items[0].model.manufacturing!.productRevision).toBe(8);
    expect(before.items[0].model.manufacturing!.rights).toEqual(rights);
    await db.products.delete(product.id);
    await releaseModelFile(db, sourceUrl);
    expect(await db.modelFiles.find(uploadId)).not.toBeNull();
    await seedProducts(db, { reset: true });
    expect(await db.modelFiles.find(uploadId)).not.toBeNull();
    expect(await manufacturingPackage(db, order)).toEqual(before);
    const json = JSON.stringify(before);
    for (const secret of ['Private customer', 'private@example.com', 'Private address', order.trackingToken]) expect(json).not.toContain(secret);
  });
  it('never fetches untrusted remote assets and rejects missing historical pins', async () => {
    await updateProduct(db, 'spiral-vase', () => ({ mesh: { url: 'https://127.0.0.1/private', format: 'stl', fileName: 'remote.stl', sizeBytes: 1, triangleCount: 1, parts: [], plates: [], selectedPlates: [] } }));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(createOrder(db, input)).rejects.toThrow('remote assets are not fetched');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await db.orders.count()).toBe(0);
    await expect(createOrder(db, { ...input, items: [
      { ...input.items[0], productId: 'twisted-star-vase' }, input.items[0],
    ] })).rejects.toThrow('remote assets are not fetched');
    expect(await db.orderAssets.ids()).toHaveLength(0);
    await seedProducts(db, { reset: true });
    const order = await createOrder(db, input);
    const historical = { ...order, items: catalogItems(order).map(({ model: { manufacturing: _m, ...model }, ...item }) => ({ ...item, model })) };
    await expect(manufacturingPackage(db, historical)).rejects.toThrow('Historical order');
  });
});
