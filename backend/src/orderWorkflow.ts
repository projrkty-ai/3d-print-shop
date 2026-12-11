import { t, tText } from './i18n';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { decodeImageDataUrl } from './textures';
import type { Order, OrderItem, Product } from './domain/types';
import { ORDER_TRANSITIONS, type GuestActionInput, type GuestOrderWorkflow, type ManufacturingAsset, type ManufacturingPackage, type OrderWorkflow, type RemakeJob, type WorkflowActionInput } from '../../shared/domain/orderWorkflow';
import { modelFileId, withoutOrderSecrets, type Collections } from './db';
import { HttpError, notFound } from './http';
import { templateStl } from './templateGeometry';
import { orderUpdate as orderPatch } from './schemas';
import { canonicalJson } from '../../shared/domain/utils/canonicalJson';
import { templateVolumeCm3 } from '../../shared/domain/utils/productFeatures';
export { orderPatch };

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
export async function mutateOrder(db: Collections, id: string, expected: number, mutate: (order: Order, w: OrderWorkflow) => Partial<Order>) {
  const order = await db.orders.findOne({ id });
  if (!order) throw notFound('Order');
  const w = structuredClone(workflowOf(order));
  if (w.revision !== expected) throw new HttpError(409, tText('Order changed. Reload before retrying.'));
  const changes = mutate(order, w);
  w.revision++;
  const updated = await db.orders.findOneAndUpdate(
    { id, ...(order.workflow ? { 'workflow.revision': expected } : { workflow: { $exists: false } }) },
    { $set: { ...changes, workflow: w, updatedAt: new Date().toISOString() } },
    { ...withoutOrderSecrets, returnDocument: 'after' },
  );
  if (!updated) throw new HttpError(409, tText('Order changed. Reload before retrying.'));
  return updated;
}
export function patchOrder(order: Order, w: OrderWorkflow, input: z.infer<typeof orderPatch>): Partial<Order> {
  const { status, adminNote, trackingUrl, correction, note: operatorNote } = input;
  if (status && status !== order.status) {
    if (!ORDER_TRANSITIONS[order.status].includes(status) && !correction) throw new HttpError(409, tText('Invalid transition. Use an explicit correction with a reason.'));
    if (correction && !operatorNote) throw new HttpError(400, tText('A correction reason is required.'));
    const production = status === 'printing';
    // A correction may skip the printing status, but never the approval that gates it.
    const skipsProduction = (status === 'shipped' || status === 'delivered')
      && ['pending', 'paid', 'cancelled'].includes(order.status);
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
  return { ...(status && { status }), ...(adminNote !== undefined && { adminNote }), ...(trackingUrl !== undefined && { trackingUrl }) };
}
function validUnit(order: Order, line: number, unit: number) {
  if (!order.items[line] || unit > order.items[line].quantity) throw new HttpError(400, tText('Unknown order line or unit.'));
}
export function applyWorkflowAction(order: Order, w: OrderWorkflow, input: z.infer<typeof workflowAction>, imageAssetId?: string): Partial<Order> {
  const at = new Date().toISOString();
  if (input.action === 'policy') {
    if (order.status !== 'pending' && order.status !== 'paid') throw new HttpError(409, tText('Review and inspection policy must be set before production.'));
    if (!input.proofRequired && w.proofs.length > 0) throw new HttpError(409, tText('A published proof cannot bypass customer approval.'));
    Object.assign(w, { proofRequired: input.proofRequired, inspectionRequired: input.inspectionRequired, checklist: input.checklist, defectWindowDays: input.defectWindowDays });
  } else if (input.action === 'proof') {
    if (!['pending', 'paid', 'delivered'].includes(order.status)) throw new HttpError(409, tText('Proofs must be prepared before production, or after delivery for a remake correction.'));
    w.proofRequired = true;
    w.proofs.push({ version: (w.proofs.at(-1)?.version ?? 0) + 1, createdAt: at, description: input.description, ...(imageAssetId && { imageAssetId }) });
  } else if (input.action === 'inspection') {
    if (!['printing', 'shipped', 'delivered'].includes(order.status)) throw new HttpError(409, tText('Inspect units only after production has started.'));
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
const mapTextures = (item: OrderItem, texture: (current: string | null, plateId?: string) => string | null): OrderItem => ({
  ...item, customization: {
    ...item.customization, textureDataUrl: texture(item.customization.textureDataUrl),
    ...(item.customization.plates && { plates: Object.fromEntries(Object.entries(item.customization.plates).map(([id, surface]) =>
      [id, { ...surface, textureDataUrl: texture(surface.textureDataUrl, id) }])) }),
  },
});
/**
 * Remakes are stored without texture images: ordered items never change, and repeating megabytes of
 * images for every remake would outgrow MongoDB's 16 MB document limit. Older remakes kept their own.
 */
function remakeItems(order: Order, w: OrderWorkflow, remake: RemakeJob): OrderItem[] {
  const source = w.defects.find((d) => d.id === remake.defectId) ?? w.inspections.find((i) => i.id === remake.inspectionId);
  const original = source && order.items[source.line]?.customization;
  return remake.items.map((item) => mapTextures(item, (current, plateId) => current
    ?? (plateId === undefined ? original : original?.plates?.[plateId])?.textureDataUrl ?? null));
}
export function applyGuestAction(order: Order, w: OrderWorkflow, input: z.infer<typeof guestAction>, evidenceAssetId?: string): Partial<Order> {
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

async function readAsset(db: Collections, id: string) {
  const stream = db.orderAssets.openDownloadStream(new ObjectId(id));
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
export async function withWorkflowImage<T>(db: Collections, dataUrl: string | undefined, work: (assetId?: string) => Promise<T>): Promise<T> {
  if (!dataUrl) return work();
  const { data: bytes, mime } = await decodeImageDataUrl(dataUrl, 'Private image bytes do not match the declared image format.');
  const upload = db.orderAssets.openUploadStream('private-workflow-image', { metadata: { mime, sha256: digest(bytes) } });
  await new Promise<void>((resolve, reject) => { upload.on('finish', resolve).on('error', reject); upload.end(bytes); });
  try { return await work(upload.id.toHexString()); }
  catch (error) { await db.orderAssets.delete(upload.id); throw error; }
}
async function imageDataUrl(db: Collections, id: string): Promise<string> {
  const file = await db.orderAssets.find({ _id: new ObjectId(id) }).next();
  if (!file) throw new HttpError(409, tText('Private evidence image is missing.'));
  const bytes = await readAsset(db, id);
  if (digest(bytes) !== file.metadata?.sha256) throw new HttpError(409, tText('Private evidence image checksum mismatch.'));
  return `data:${file.metadata?.mime};base64,${bytes.toString('base64')}`;
}
export async function hydrateOrderWorkflow(db: Collections, order: Order, guest = false): Promise<Order> {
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
    ...order.items.flatMap((i) => i.manufacturing?.assets.map((a) => a.id) ?? []),
    ...w.proofs.flatMap((p) => p.imageAssetId ? [p.imageAssetId] : []),
    ...w.defects.flatMap((d) => d.evidenceAssetId ? [d.evidenceAssetId] : []),
  ])];
}
/** `pinnedModels` lets the lines of one order share a single copy of each source model. */
export async function pinManufacturing(db: Collections, item: OrderItem, product: Product, productsById?: Map<string, Product>,
  pinnedModels = new Map<string, ManufacturingAsset>()): Promise<OrderItem> {
  const assets: ManufacturingAsset[] = [];
  const shared = product.mesh ? pinnedModels.get(product.mesh.url) : undefined;
  try {
    if (product.template) {
      const bytes = templateStl(product, item.customization);
      const name = `organizer-v${product.template.version}-${item.customization.template!.compartments}.stl`;
      const upload = db.orderAssets.openUploadStream(name);
      await new Promise<void>((resolve, reject) => { upload.on('finish', resolve).on('error', reject); upload.end(bytes); });
      assets.push({ id: upload.id.toHexString(), name, sha256: digest(bytes), sizeBytes: bytes.length });
    }
    if (shared) assets.push({ ...shared, name: product.mesh!.fileName });
    else if (product.mesh) {
      const id = modelFileId(product.mesh.url);
      const bundledNames = ['twisted-star-vase.stl', 'twisted-star-vase.3mf', 'tricolor-star-vase.3mf', 'star-vase-project.3mf'];
      const bundledName = product.mesh.url.startsWith('/models/') ? product.mesh.url.slice('/models/'.length) : '';
      let bytes: Buffer;
      if (id) {
        const chunks: Buffer[] = [];
        if (!await db.modelFiles.find({ _id: id }).next()) throw new HttpError(400, t('modelMissing', product.name));
        for await (const chunk of db.modelFiles.openDownloadStream(id)) chunks.push(Buffer.from(chunk));
        bytes = Buffer.concat(chunks);
      } else if (bundledNames.includes(bundledName)) {
        bytes = await readFile(new URL(`../public/models/${bundledName}`, import.meta.url));
      } else {
        throw new HttpError(400, t('modelNotPinnable', product.name));
      }
      const upload = db.orderAssets.openUploadStream(product.mesh.fileName);
      await new Promise<void>((resolve, reject) => { upload.on('finish', resolve).on('error', reject); upload.end(bytes); });
      const asset = { id: upload.id.toHexString(), name: product.mesh.fileName, sha256: digest(bytes), sizeBytes: bytes.length, sourceUrl: product.mesh.url };
      assets.push(asset);
      pinnedModels.set(product.mesh.url, asset);
    }
    const textures = [item.customization, ...Object.values(item.customization.plates)];
    for (const [index, surface] of textures.entries()) if (surface.textureDataUrl) {
      const bytes = Buffer.from(surface.textureDataUrl.slice(surface.textureDataUrl.indexOf(',') + 1), 'base64');
      const name = `texture-${index}`;
      const upload = db.orderAssets.openUploadStream(name);
      await new Promise<void>((resolve, reject) => { upload.on('finish', resolve).on('error', reject); upload.end(bytes); });
      assets.push({ id: upload.id.toHexString(), name, sha256: digest(bytes), sizeBytes: bytes.length });
    }
    const model = { ...product.model, shape: product.shape };
    const referenced = item.customization.fitWith && productsById?.get(item.customization.fitWith.productId);
    const fitReference = referenced ? { productId: referenced.id, productRevision: referenced.revision ?? 1,
      model: referenced.model, ...(referenced.component && { component: referenced.component }) } : undefined;
    const preparedVolumeCm3 = product.template && item.customization.template
      ? templateVolumeCm3(product, item.customization.template.compartments)
        * item.customization.dimensions.widthMm / product.model.widthMm
        * item.customization.dimensions.depthMm / product.model.depthMm
        * item.customization.dimensions.heightMm / product.model.heightMm
      : undefined;
    const specification = { model, material: product.material, materialProfile: product.materialProfile,
      template: product.template, mesh: product.mesh, customization: item.customization,
      rights: product.rights, component: product.component, engravingRegion: product.engravingRegion, fitReference, preparedVolumeCm3 };
    return { ...item, manufacturing: { productRevision: product.revision ?? 1,
      material: product.material, ...(product.materialProfile && { materialProfile: product.materialProfile }),
      specificationSha256: digest(canonicalJson(specification)), model, ...(product.template && { template: product.template }),
      ...(product.rights && { rights: product.rights }), ...(product.component && { component: product.component }),
      ...(product.engravingRegion && { engravingRegion: product.engravingRegion }), ...(fitReference && { fitReference }),
      geometryAtOrderedDimensions: !!product.template,
      ...(preparedVolumeCm3 !== undefined && { preparedVolumeCm3 }),
      mesh: product.mesh, assets, manualDecoration: textures.some((p) => !!(p.engravingText.trim() || p.textureDataUrl)) } };
  } catch (error) {
    // The line that first pinned a shared model owns it; the caller cleans that line up.
    for (const asset of assets) if (asset.id !== shared?.id) await db.orderAssets.delete(new ObjectId(asset.id));
    throw error;
  }
}
export async function manufacturingPackage(db: Collections, order: Order, remakeId?: string): Promise<ManufacturingPackage> {
  const w = workflowOf(order);
  const remake = remakeId ? w.remakes.find((r) => r.id === remakeId) : undefined;
  if (remakeId && !remake) throw new HttpError(404, tText('Remake not found.'));
  const items = remake ? remakeItems(order, w, remake) : order.items;
  if (items.some((i) => !i.manufacturing)) throw new HttpError(409, tText('Historical order has no pinned model revision; a reproducible package is unavailable.'));
  const assets = [];
  const included = new Set<string>();
  for (const item of items) for (const asset of item.manufacturing!.assets) {
    if (included.has(asset.id)) continue;
    included.add(asset.id);
    const bytes = await readAsset(db, asset.id);
    if (digest(bytes) !== asset.sha256) throw new HttpError(409, tText('Pinned asset checksum mismatch.'));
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
    items, assets, instructions: 'Use pinned geometry/template with ordered dimensions, plate selections and filament mapping. Generated template STL assets with geometryAtOrderedDimensions=true are already scaled to the ordered millimeters; do not scale them again. Lettering, layout and texture images in customization require manual decoration; they are not baked into uploaded geometry. An attached approved proof defines the agreed decoration arrangement only; it does not authorize changing materials, dimensions or price. No printer G-code is supplied.' };
}
