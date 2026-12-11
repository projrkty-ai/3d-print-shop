import type { Product } from '../types';

export const RECOVERY_PREFIX = 'printforge.productDraft.';
const VERSION = 1;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export interface ProductRecovery {
  version: 1;
  productId: string;
  baseRevision: number;
  savedAt: number;
  base: Product;
  draft: Product;
  reselectModel: string | null;
}

export function productRevision(product: Product): number {
  return product.revision ?? 1;
}

export function recoveryKey(productId: string): string {
  return RECOVERY_PREFIX + (productId ? `product.${encodeURIComponent(productId)}` : 'new');
}

function hasFields(value: unknown, fields: Record<string, 'string' | 'number' | 'boolean'>): boolean {
  return !!value && typeof value === 'object' && Object.entries(fields)
    .every(([key, type]) => typeof (value as Record<string, unknown>)[key] === type);
}

function validRegion(value: unknown): boolean {
  return value === undefined || hasFields(value, { widthMm: 'number', heightMm: 'number', minLetterMm: 'number', evidence: 'string', blocking: 'boolean' });
}

function stringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isProduct(value: unknown, id: string): value is Product {
  if (!value || typeof value !== 'object') return false;
  const product = value as Product;
  const numbers = (value: object, keys: string[]) => keys.every((key) => typeof (value as Record<string, unknown>)[key] === 'number');
  const validPart = (part: unknown) => hasFields(part, { key: 'string', name: 'string', fileColor: 'string' });
  return product.id === id && typeof product.name === 'string' && typeof product.description === 'string' &&
    typeof product.category === 'string' && typeof product.material === 'string' &&
    typeof product.imageUrl === 'string' && typeof product.published === 'boolean' &&
    ['vase', 'cylinder', 'box', 'sphere'].includes(product.shape) &&
    typeof product.createdAt === 'string' && typeof product.updatedAt === 'string' &&
    numbers(product, ['basePrice', 'fixedFee', 'productionDays']) &&
    !!product.model && numbers(product.model, ['widthMm', 'depthMm', 'heightMm', 'volumeCm3']) &&
    !!product.engraving && Array.isArray(product.engraving.fonts) && product.engraving.fonts.every((font) => typeof font === 'string') &&
    numbers(product.engraving, ['maxLength', 'maxLines', 'price', 'colorPrice']) &&
    typeof product.engraving.enabled === 'boolean' && typeof product.engraving.colorChoice === 'boolean' &&
    !!product.texture && typeof product.texture.enabled === 'boolean' && numbers(product.texture, ['price']) &&
    Array.isArray(product.colors) && product.colors.every((color) => color && typeof color.id === 'string' &&
      typeof color.name === 'string' && typeof color.hex === 'string' && typeof color.priceDelta === 'number') &&
    validRegion(product.engravingRegion) &&
    (product.template === undefined || (hasFields(product.template, {
      kind: 'string', version: 'number', minCompartments: 'number', maxCompartments: 'number', wallMm: 'number',
    }) && product.template.kind === 'organizer')) &&
    (product.materialProfile === undefined || (hasFields(product.materialProfile, {
      name: 'string', reviewedAt: 'string', evidence: 'string', limitations: 'string', maxTemperatureC: 'number', outdoor: 'boolean',
    }) && stringArray(product.materialProfile.finishes))) &&
    (product.component === undefined || (hasFields(product.component, {
      family: 'string', version: 'number', role: 'string', minScale: 'number', maxScale: 'number', evidence: 'string',
    }) && stringArray(product.component.compatibleRoles))) &&
    (product.rights === undefined || hasFields(product.rights, {
      required: 'boolean', designer: 'string', source: 'string', license: 'string', version: 'string',
      attribution: 'string', authorizationEvidence: 'string', reviewed: 'boolean',
    })) &&
    (product.gallery === undefined || (Array.isArray(product.gallery) && product.gallery.every((item) =>
      hasFields(item, { type: 'string', url: 'string', alt: 'string' })))) &&
    (product.mesh === null || (!!product.mesh && Array.isArray(product.mesh.plates) && Array.isArray(product.mesh.parts) &&
      product.mesh.parts.every(validPart) && product.mesh.plates.every((plate) => plate &&
        typeof plate.id === 'number' && typeof plate.name === 'string' && Array.isArray(plate.parts) &&
        plate.parts.every(validPart) && validRegion(plate.engravingRegion)) &&
      Array.isArray(product.mesh.selectedPlates) && typeof product.mesh.url === 'string'));
}

function serialize(value: Product | ProductRecovery): string {
  return JSON.stringify(value, (_key, value: unknown) =>
    typeof value === 'number' && !Number.isFinite(value) ? { __printforgeNumber: String(value) } : value);
}

function parse(value: string): unknown {
  return JSON.parse(value, (_key, value: unknown) => {
    if (value && typeof value === 'object' && Object.keys(value).length === 1 && '__printforgeNumber' in value) {
      const number = (value as { __printforgeNumber: unknown }).__printforgeNumber;
      if (number === 'NaN') return NaN;
      if (number === 'Infinity') return Infinity;
      if (number === '-Infinity') return -Infinity;
    }
    return value;
  });
}

/** File objects/object URLs do not survive reload; never advertise them as recoverable assets. */
export function makeRecovery(base: Product, draft: Product, reselectModel: string | null = null): ProductRecovery {
  const local = structuredClone(draft);
  if (local.mesh?.url.startsWith('blob:')) {
    reselectModel = local.mesh.fileName;
    local.mesh = null;
  }
  // Strip other transient object URLs, including rich-description/media URLs.
  const sanitized = parse(serialize(local).replace(/blob:[^\s"'<>\\]+/g, '')) as Product;
  return {
    version: VERSION, productId: base.id, baseRevision: productRevision(base),
    savedAt: Date.now(), base: structuredClone(base), draft: sanitized, reselectModel,
  };
}

export function readRecovery(productId: string, storage: Storage = sessionStorage): ProductRecovery | null {
  const raw = storage.getItem(recoveryKey(productId));
  if (!raw) return null;
  const value = parse(raw) as ProductRecovery;
  if (!value || value.version !== VERSION || value.productId !== productId ||
    !Number.isInteger(value.baseRevision) || value.baseRevision < 1 ||
    !Number.isFinite(value.savedAt) || value.savedAt > Date.now() || Date.now() - value.savedAt > MAX_AGE_MS ||
    !isProduct(value.base, productId) || !isProduct(value.draft, productId) ||
    productRevision(value.base) !== value.baseRevision ||
    (value.reselectModel !== null && typeof value.reselectModel !== 'string')) {
    throw new Error('Invalid or expired product recovery.');
  }
  return makeRecovery(value.base, value.draft, value.reselectModel);
}

export function writeRecovery(value: ProductRecovery, storage: Storage = sessionStorage): void {
  storage.setItem(recoveryKey(value.productId), serialize(value));
}

export function clearRecovery(productId: string, storage: Storage = sessionStorage): void {
  storage.removeItem(recoveryKey(productId));
}

export function clearProductRecoveries(storage: Storage = sessionStorage): void {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(RECOVERY_PREFIX)) storage.removeItem(key);
  }
}

export function productDifferences(base: Product, local: Product, server: Product) {
  return (Object.keys({ ...base, ...local, ...server }) as (keyof Product)[])
    .filter((key) => !['id', 'revision', 'updatedAt', 'createdAt'].includes(key))
    .filter((key) => JSON.stringify(base[key]) !== JSON.stringify(local[key]) ||
      JSON.stringify(base[key]) !== JSON.stringify(server[key]))
    .map((field) => ({ field, base: base[field], local: local[field], server: server[field] }));
}
