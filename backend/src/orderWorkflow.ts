import { t, tText } from './i18n';
import { createHash, randomUUID } from 'node:crypto';
import { readFile as readLocalFile } from 'node:fs/promises';
import { z } from 'zod';
import { decodeImageDataUrl } from './textures';
import type { CatalogModel, Order, OrderItem, OrderStatus, Product } from './domain/types';
import { withOrderMutation } from './catalogMutation';
import { INSPECTION_STATUSES, needsCorrection, PRE_PRODUCTION_STATUSES, type GuestActionInput, type GuestOrderWorkflow, type ManufacturingAsset, type ManufacturingPackage, type OrderWorkflow, type RemakeJob, type WorkflowActionInput } from '../../shared/domain/orderWorkflow';
import { customizationSurfaces, extrudedTextChoice } from './domain/utils/customization';
import { decorationLayoutFor } from './domain/utils/decorationLayout';
import { HttpError, notFound } from './http';
import { modelFileId, readFile, type Storage, type StoredOrderChanges } from './storage';
import { templateStl } from './templateGeometry';
import { canonicalJson } from '../../shared/domain/utils/canonicalJson';
import { templateVolumeCm3 } from '../../shared/domain/utils/productFeatures';

export const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const revision = z.number().int().nonnegative();
const note = z.string().trim().max(5000);
const image = z.string().max(8_000_000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/);
export const workflowAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('policy'), revision, proofRequired: z.boolean(), inspectionRequired: z.boolean(),
    checklist: z.array(z.string().trim().min(1).max(200)).min(1).max(30).refine((labels) => new Set(labels).size === labels.length, 'Checklist labels must be unique.'), defectWindowDays: z.number().int().min(1).max(365) }),
  z.object({ action: z.literal('proof'), revision, description: note.min(1), image: image.optional() }),
  z.object({ action: z.literal('inspection'), revision, line: z.number().int().nonnegative(), unit: z.number().int().positive(),
    checks: z.array(z.object({ label: z.string().min(1).max(200), passed: z.boolean() })).min(1).max(30),
    evidence: note.optional(), outcome: z.enum(['pass', 'fail']) }),
  z.object({ action: z.literal('remake'), revision, defectId: z.string().optional(), inspectionId: z.string().optional(),
    reason: note.min(1), specification: z.enum(['original', 'approved-correction']), proofVersion: z.number().int().positive().optional() }),
  z.object({ action: z.literal('remake-status'), revision, id: z.string(), status: z.enum(['printing', 'passed', 'failed', 'fulfilled']), note: note.min(1) }),
]);
export const guestAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('proof'), revision, version: z.number().int().positive(), outcome: z.enum(['approved', 'correction']), comment: note.optional() }),
  z.object({ action: z.literal('defect'), revision, line: z.number().int().nonnegative(), unit: z.number().int().positive(), comment: note.min(1), evidence: image.optional() }),
]);

// Compile-time guard: both schemas must describe exactly the shared action contracts plus the order revision.
type Revised<Action> = Action extends object ? Action & { revision: number } : never;
type Same<A, B> = [A, B] extends [B, A] ? true : never;
const _workflowActionMatches: Same<z.infer<typeof workflowAction>, Revised<WorkflowActionInput>> = true;
const _guestActionMatches: Same<z.infer<typeof guestAction>, Revised<GuestActionInput>> = true;
void _workflowActionMatches;
void _guestActionMatches;

export function workflowOf(order: Order): OrderWorkflow {
  return order.workflow ?? {
    revision: 0, historyAvailable: false, history: [], proofRequired: false, proofs: [],
    inspectionRequired: false, checklist: ['Dimensions', 'Appearance', 'Structural integrity'],
    inspections: [], defectWindowDays: 30, defects: [], remakes: [],
  };
}
export function guestWorkflow(order: Order): GuestOrderWorkflow {
  const w = workflowOf(order);
  const proof = w.proofs.at(-1) ? structuredClone(w.proofs.at(-1)) : undefined;
  if (proof) delete proof.imageAssetId;
  return { revision: w.revision, proofRequired: w.proofRequired, proof,
    defectWindowDays: w.defectWindowDays, deliveredAt: w.deliveredAt,
    ...(w.deliveredAt && { defectDeadline: new Date(Date.parse(w.deliveredAt) + w.defectWindowDays * 86400000).toISOString() }),
    defects: w.defects.map(({ evidence: _e, evidenceAssetId: _a, ...entry }) => entry) };
}
function requireApproval(w: OrderWorkflow) {
  const proof = w.proofs.at(-1);
  if (w.proofRequired && (!proof || proof.decision?.outcome !== 'approved' || proof.decision.version !== proof.version)) {
    throw new HttpError(409, tText('Printing requires approval of the current proof.'));
  }
}
function requireInspections(order: Order, w: OrderWorkflow) {
  for (const [line, item] of order.items.entries()) for (let unit = 1; unit <= item.quantity; unit++) {
    const latest = w.inspections.filter((i) => i.line === line && i.unit === unit).at(-1);
    if (latest?.outcome === 'fail' || (w.inspectionRequired && (!latest || latest.outcome !== 'pass'))) {
      throw new HttpError(409, tText('Every required unit must pass inspection before fulfillment.'));
    }
  }
}
/**
 * Changes an order and counts its workflow revision up. With the `expected` revision (the one the
 * sender saw) an order changed since is refused; without it the change is made to the order as it is
 * now. `mutate` may edit `w`, returns the order's other changes, and runs again if another process
 * saved the order in the meantime.
 */
export async function mutateOrder(
  db: Storage, id: string, expected: number | undefined,
  mutate: (order: Order, w: OrderWorkflow) => StoredOrderChanges | Promise<StoredOrderChanges>,
): Promise<Order> {
  return withOrderMutation(db, async () => {
    for (let attempt = 1; ; attempt++) {
      const order = await db.orders.get(id);
      if (!order) throw notFound('Order');
      const w = structuredClone(workflowOf(order));
      if (expected !== undefined && w.revision !== expected) throw new HttpError(409, tText('Order changed. Reload before retrying.'));
      const changes = await mutate(order, w);
      w.revision++;
      const updated = await db.orders.update(id, { ...changes, workflow: w, updatedAt: new Date().toISOString() }, order.workflow?.revision ?? null);
      if (updated) return updated;
      if (expected !== undefined || attempt >= 5) throw new HttpError(409, tText('Order changed. Reload before retrying.'));
    }
  });
}

/**
 * Records a status change in the workflow history, after checking what every way of changing the
 * status must respect: unusual moves need a correction with a reason, production needs the approval
 * of a required proof, and shipping needs passed inspections.
 */
export function changeStatus(order: Order, w: OrderWorkflow, status: OrderStatus, { correction = false, reason }: { correction?: boolean; reason?: string }) {
  const operatorNote = reason?.trim();
  if (needsCorrection(order, status) && !correction) throw new HttpError(409, tText('Invalid transition. Use an explicit correction with a reason.'));
  if (correction && !operatorNote) throw new HttpError(400, tText('A correction reason is required.'));
  const production = status === 'queued' || status === 'printing';
  // A correction may skip the printing status, but never the approval that gates it.
  const skipsProduction = (status === 'done' || status === 'shipped' || status === 'delivered')
    && [...PRE_PRODUCTION_STATUSES, 'rejected', 'cancelled'].includes(order.status);
  if (production || skipsProduction) {
    requireApproval(w);
    // Restarted production uses the latest approval; proofs made after delivery belong to remakes.
    if (w.proofRequired && (w.productionProofVersion === undefined || !w.deliveredAt)) {
      w.productionProofVersion = w.proofs.at(-1)?.version;
    }
  }
  if (status === 'shipped' || status === 'delivered') requireInspections(order, w);
  const at = new Date().toISOString();
  w.history.push({ at, from: order.status, to: status, correction, ...(operatorNote && { note: operatorNote }) });
  if (status === 'delivered' && !w.deliveredAt) w.deliveredAt = at;
}
function validUnit(order: Order, line: number, unit: number) {
  if (!order.items[line] || unit > order.items[line].quantity) throw new HttpError(400, tText('Unknown order line or unit.'));
}
export function applyWorkflowAction(order: Order, w: OrderWorkflow, input: z.infer<typeof workflowAction>, imageAssetId?: string): StoredOrderChanges {
  const at = new Date().toISOString();
  if (input.action === 'policy') {
    if (!PRE_PRODUCTION_STATUSES.includes(order.status)) throw new HttpError(409, tText('Review and inspection policy must be set before production.'));
    if (!input.proofRequired && w.proofs.length > 0) throw new HttpError(409, tText('A published proof cannot bypass customer approval.'));
    Object.assign(w, { proofRequired: input.proofRequired, inspectionRequired: input.inspectionRequired, checklist: input.checklist, defectWindowDays: input.defectWindowDays });
  } else if (input.action === 'proof') {
    if (!PRE_PRODUCTION_STATUSES.includes(order.status) && order.status !== 'delivered') throw new HttpError(409, tText('Proofs must be prepared before production, or after delivery for a remake correction.'));
    w.proofRequired = true;
    w.proofs.push({ version: (w.proofs.at(-1)?.version ?? 0) + 1, createdAt: at, description: input.description, ...(imageAssetId && { imageAssetId }) });
  } else if (input.action === 'inspection') {
    if (!INSPECTION_STATUSES.includes(order.status)) throw new HttpError(409, tText('Inspect units only after production has started.'));
    validUnit(order, input.line, input.unit);
    if (input.checks.length !== w.checklist.length || !w.checklist.every((label, i) => input.checks[i]?.label === label)) throw new HttpError(400, tText('Submit the complete current checklist in order.'));
    if (input.outcome === 'pass' && input.checks.some((c) => !c.passed)) throw new HttpError(400, tText('A passing inspection requires every check to pass.'));
    w.inspections.push({ id: randomUUID(), at, line: input.line, unit: input.unit, checks: input.checks, outcome: input.outcome, evidence: input.evidence });
  } else if (input.action === 'remake') {
    const defect = input.defectId ? w.defects.find((d) => d.id === input.defectId) : undefined;
    const inspection = input.inspectionId ? w.inspections.find((i) => i.id === input.inspectionId && i.outcome === 'fail') : undefined;
    if (!defect && !inspection) throw new HttpError(400, tText('Link a reported defect or failed inspection.'));
    let approvedProof;
    if (input.specification === 'approved-correction') {
      const proof = w.proofs.find((p) => p.version === input.proofVersion && p.decision?.outcome === 'approved');
      if (!proof) throw new HttpError(409, tText('A correction must refer to an explicitly approved proof.'));
      approvedProof = structuredClone(proof);
    }
    const source = defect || inspection;
    const item = mapTextures(structuredClone(order.items[source!.line]), () => null);
    w.remakes.push({ id: randomUUID(), at, reason: input.reason, specification: input.specification,
      defectId: input.defectId, inspectionId: input.inspectionId, proofVersion: input.proofVersion,
      proof: approvedProof, items: [{ ...item, quantity: 1, lineTotal: item.unitPrice }], status: 'pending', history: [] });
  } else {
    const remake = w.remakes.find((r) => r.id === input.id);
    if (!remake) throw new HttpError(404, tText('Remake not found.'));
    const allowed: Record<string, string[]> = { pending: ['printing'], printing: ['passed', 'failed'], failed: ['printing'], passed: ['fulfilled'], fulfilled: [] };
    if (!allowed[remake.status].includes(input.status)) throw new HttpError(409, tText('Invalid remake transition.'));
    remake.status = input.status;
    remake.history.push({ at, status: input.status, note: input.note });
  }
  return {};
}
/** Catalog items only: other models carry no texture images. */
function mapTextures(item: OrderItem, texture: (current: string | null, plateId?: string) => string | null): OrderItem {
  if (item.model.source !== 'catalog') return item;
  const { customization } = item.model;
  return { ...item, model: { ...item.model, customization: {
    ...customization, textureDataUrl: texture(customization.textureDataUrl),
    ...(customization.plates && { plates: Object.fromEntries(Object.entries(customization.plates).map(([id, surface]) =>
      [id, { ...surface, textureDataUrl: texture(surface.textureDataUrl, id) }])) }),
  } } };
}
/**
 * Remakes are stored without texture images: ordered items never change, and repeating megabytes of
 * images for every remake would outgrow MongoDB's 16 MB document limit. Older remakes kept their own.
 */
function remakeItems(order: Order, w: OrderWorkflow, remake: RemakeJob): OrderItem[] {
  const source = w.defects.find((d) => d.id === remake.defectId) ?? w.inspections.find((i) => i.id === remake.inspectionId);
  const model = source && order.items[source.line]?.model;
  const original = model?.source === 'catalog' ? model.customization : undefined;
  return remake.items.map((item) => mapTextures(item, (current, plateId) => current
    ?? (plateId === undefined ? original : original?.plates?.[plateId])?.textureDataUrl ?? null));
}
export function applyGuestAction(order: Order, w: OrderWorkflow, input: z.infer<typeof guestAction>, evidenceAssetId?: string): StoredOrderChanges {
  const at = new Date().toISOString();
  if (input.action === 'proof') {
    const proof = w.proofs.at(-1);
    if (!proof || proof.version !== input.version) throw new HttpError(409, tText('The proof was replaced. Review the latest version.'));
    if (proof.decision) throw new HttpError(409, tText('This proof already has a decision. Ask the shop for a new version.'));
    if (input.outcome === 'correction' && !input.comment?.trim()) throw new HttpError(400, tText('Describe the correction needed.'));
    proof.decision = { version: input.version, at, outcome: input.outcome, comment: input.comment };
  } else {
    validUnit(order, input.line, input.unit);
    if (order.status !== 'delivered' || !w.deliveredAt || Date.now() > Date.parse(w.deliveredAt) + w.defectWindowDays * 86400000) throw new HttpError(409, tText('Defect reporting is outside the delivery policy window.'));
    w.defects.push({ id: randomUUID(), at, line: input.line, unit: input.unit, comment: input.comment, ...(evidenceAssetId && { evidenceAssetId }) });
  }
  return {};
}

export async function withWorkflowImage<T>(db: Storage, dataUrl: string | undefined, work: (assetId?: string) => Promise<T>): Promise<T> {
  if (!dataUrl) return work();
  const { data: bytes, mime } = await decodeImageDataUrl(dataUrl, 'Private image bytes do not match the declared image format.');
  const assetId = await db.orderAssets.upload('private-workflow-image', bytes, { mime, sha256: digest(bytes) });
  try { return await work(assetId); }
  catch (error) { await db.orderAssets.delete(assetId); throw error; }
}
async function imageDataUrl(db: Storage, id: string): Promise<string> {
  const file = await db.orderAssets.find(id);
  const bytes = file && await readFile(db.orderAssets, id);
  if (!bytes) throw new HttpError(409, tText('Private evidence image is missing.'));
  if (digest(bytes) !== file.metadata.sha256) throw new HttpError(409, tText('Private evidence image checksum mismatch.'));
  return `data:${file.metadata.mime};base64,${bytes.toString('base64')}`;
}
export async function hydrateOrderWorkflow(db: Storage, order: Order, guest = false): Promise<Order> {
  const copy = structuredClone(order);
  const w = copy.workflow;
  if (!w) return copy;
  const proofs = guest ? w.proofs.slice(-1) : [...w.proofs, ...w.remakes.flatMap((r) => r.proof ? [r.proof] : [])];
  for (const proof of proofs) if (proof.imageAssetId) {
    proof.image = await imageDataUrl(db, proof.imageAssetId);
    delete proof.imageAssetId;
  }
  if (!guest) for (const defect of w.defects) if (defect.evidenceAssetId) defect.evidence = await imageDataUrl(db, defect.evidenceAssetId);
  return copy;
}
export function workflowAssetIds(order: Order): string[] {
  const w = workflowOf(order);
  return [...new Set([
    ...order.items.flatMap(({ model }) => (model.source === 'catalog' && model.manufacturing?.assets.map((a) => a.id)) || []),
    ...w.proofs.flatMap((p) => p.imageAssetId ? [p.imageAssetId] : []),
    ...w.defects.flatMap((d) => d.evidenceAssetId ? [d.evidenceAssetId] : []),
  ])];
}
const BUNDLED_MODELS = ['twisted-star-vase.stl', 'twisted-star-vase.3mf', 'tricolor-star-vase.3mf', 'star-vase-project.3mf'];
const BUNDLED_TEXTURES = ['textures/terrazzo.png', 'textures/sunset.png', 'textures/waves.png'];

/** A file bundled with the API under /models, or null when the URL isn't one of `names`. */
async function readBundled(url: string, names: string[]): Promise<Buffer | null> {
  const name = url.startsWith('/models/') ? url.slice('/models/'.length) : '';
  return names.includes(name) ? readLocalFile(new URL(`../public/models/${name}`, import.meta.url)) : null;
}

async function readModel(db: Storage, product: Product, url: string): Promise<Buffer> {
  const id = modelFileId(url);
  const bytes = id ? await readFile(db.modelFiles, id) : await readBundled(url, BUNDLED_MODELS);
  if (!bytes) throw new HttpError(400, t(id ? 'modelMissing' : 'modelNotPinnable', product.name));
  return bytes;
}

async function readShopTexture(db: Storage, product: Product, texture: { name: string; url: string }): Promise<Buffer> {
  const id = /^\/api\/media-files\/([a-f0-9]{24})$/i.exec(texture.url)?.[1];
  const bytes = id ? await readFile(db.mediaFiles, id.toLowerCase()) : await readBundled(texture.url, BUNDLED_TEXTURES);
  if (!bytes) throw new HttpError(400, t('shopTextureMissing', texture.name, product.name));
  return bytes;
}

/** Shop textures applied to the item, once each: plates often share one. */
function shopTextures(model: CatalogModel) {
  const textures = [model.texture, ...(model.plates ?? []).map((plate) => plate.appearance?.texture)]
    .flatMap((texture) => texture?.source === 'library' ? [texture] : []);
  return [...new Map(textures.map((texture) => [texture.url, texture])).values()];
}

/** `pinnedFiles` (by source URL) lets the lines of one order share a single copy of each model and shop texture. */
export async function pinManufacturing(db: Storage, item: OrderItem<CatalogModel>, product: Product, productsById?: Map<string, Product>,
  pinnedFiles = new Map<string, ManufacturingAsset>()): Promise<OrderItem<CatalogModel>> {
  const { customization } = item.model;
  const assets: ManufacturingAsset[] = [];
  /** Uploaded by this line; deleted again when the line fails. */
  const uploaded: string[] = [];
  const pin = async (name: string, bytes: Buffer, sourceUrl?: string) => {
    const id = await db.orderAssets.upload(name, bytes, {});
    uploaded.push(id);
    const asset: ManufacturingAsset = { id, name, sha256: digest(bytes), sizeBytes: bytes.length, ...(sourceUrl && { sourceUrl }) };
    assets.push(asset);
    if (sourceUrl) pinnedFiles.set(sourceUrl, asset);
  };
  const pinSource = async (name: string, sourceUrl: string, read: () => Promise<Buffer>) => {
    const shared = pinnedFiles.get(sourceUrl);
    if (shared) assets.push({ ...shared, name });
    else await pin(name, await read(), sourceUrl);
  };
  try {
    if (product.template) {
      await pin(`organizer-v${product.template.version}-${customization.template!.compartments}.stl`, templateStl(product, customization));
    }
    const { mesh } = product;
    if (mesh) await pinSource(mesh.fileName, mesh.url, () => readModel(db, product, mesh.url));
    for (const texture of shopTextures(item.model)) {
      await pinSource(`shop-texture-${texture.id}`, texture.url, () => readShopTexture(db, product, texture));
    }
    const textures = [customization, ...Object.values(customization.plates)];
    for (const [index, surface] of textures.entries()) if (surface.textureDataUrl) {
      await pin(`texture-${index}`, Buffer.from(surface.textureDataUrl.slice(surface.textureDataUrl.indexOf(',') + 1), 'base64'));
    }
    const model = { ...product.model, shape: product.shape };
    const referenced = customization.fitWith && productsById?.get(customization.fitWith.productId);
    const fitReference = referenced ? { productId: referenced.id, productRevision: referenced.revision ?? 1,
      model: referenced.model, ...(referenced.component && { component: referenced.component }) } : undefined;
    const preparedVolumeCm3 = product.template && customization.template
      ? templateVolumeCm3(product, customization.template.compartments)
        * customization.dimensions.widthMm / product.model.widthMm
        * customization.dimensions.depthMm / product.model.depthMm
        * customization.dimensions.heightMm / product.model.heightMm
      : undefined;
    const specification = { model, material: product.material, materialProfile: product.materialProfile,
      template: product.template, mesh: product.mesh, customization,
      rights: product.rights, component: product.component, engravingRegion: product.engravingRegion, fitReference, preparedVolumeCm3,
      decorationLayout: product.decorationLayout,
      printVariants: [item.model.printVariant, ...(item.model.plates ?? []).map((plate) => plate.appearance?.printVariant)].filter((variant) => !!variant) };
    const manualDecoration = textures.some((surface) => !!(surface.engravingText.trim() || surface.textureDataUrl || surface.textureId))
      || customizationSurfaces(product, customization).some(({ plate, choices }) =>
        extrudedTextChoice(decorationLayoutFor(product, plate), choices) !== null);
    return { ...item, model: { ...item.model, manufacturing: { productRevision: product.revision ?? 1,
      material: product.material, ...(product.materialProfile && { materialProfile: product.materialProfile }),
      specificationSha256: digest(canonicalJson(specification)), model, ...(product.template && { template: product.template }),
      ...(product.rights && { rights: product.rights }), ...(product.component && { component: product.component }),
      ...(product.engravingRegion && { engravingRegion: product.engravingRegion }), ...(fitReference && { fitReference }),
      geometryAtOrderedDimensions: !!product.template,
      ...(preparedVolumeCm3 !== undefined && { preparedVolumeCm3 }),
      mesh: product.mesh, assets, manualDecoration } } };
  } catch (error) {
    // The line that first pinned a shared file owns it; the caller cleans that line up.
    for (const id of uploaded) await db.orderAssets.delete(id);
    throw error;
  }
}
const isCatalogItem = (item: OrderItem): item is OrderItem<CatalogModel> => item.model.source === 'catalog';

export async function manufacturingPackage(db: Storage, order: Order, remakeId?: string): Promise<ManufacturingPackage> {
  const w = workflowOf(order);
  const remake = remakeId ? w.remakes.find((r) => r.id === remakeId) : undefined;
  if (remakeId && !remake) throw new HttpError(404, tText('Remake not found.'));
  const items = remake ? remakeItems(order, w, remake) : order.items;
  if (!items.every(isCatalogItem)) throw new HttpError(409, tText('Manufacturing packages are available for catalog products only.'));
  if (items.some((i) => !i.model.manufacturing)) throw new HttpError(409, tText('Historical order has no pinned model revision; a reproducible package is unavailable.'));
  const assets = [];
  const included = new Set<string>();
  for (const item of items) for (const asset of item.model.manufacturing!.assets) {
    if (included.has(asset.id)) continue;
    included.add(asset.id);
    const bytes = await readFile(db.orderAssets, asset.id);
    if (!bytes || digest(bytes) !== asset.sha256) throw new HttpError(409, tText('Pinned asset checksum mismatch.'));
    assets.push({ ...asset, base64: bytes.toString('base64') });
  }
  const storedProof = remake?.proof ?? w.proofs.find((p) => p.version === w.productionProofVersion);
  const proof = storedProof ? structuredClone(storedProof) : undefined;
  if (proof?.imageAssetId) {
    proof.image = await imageDataUrl(db, proof.imageAssetId);
    delete proof.imageAssetId;
  }
  if (proof?.decision) delete proof.decision.comment;
  return { format: 'printforge-manufacturing-v1', orderId: order.id, revision: w.revision,
    ...(remake && { remakeId: remake.id }), ...(proof && { proof }),
    items, assets, instructions: 'Use pinned geometry/template with ordered dimensions, plate selections and filament mapping. Generated template STL assets with geometryAtOrderedDimensions=true are already scaled to the ordered millimeters; do not scale them again. Print each plate with the presets, support and overrides of its printVariant, when it has one. Lettering, layout and texture images in customization require manual decoration; they are not baked into uploaded geometry. Shop textures (texture.source=library) are the assets with the same sourceUrl. Raised 3D lettering is placed by decorationLayout.extrudedText, with the text and size of customization (extrudedText, extrudedSizeMm) when present. An attached approved proof defines the agreed decoration arrangement only; it does not authorize changing materials, dimensions or price. No printer G-code is supplied.' };
}
