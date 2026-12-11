import type { AppearanceSummary, CartItem, Customization, Dimensions, MeshPart, Product, SurfaceCustomization } from '../types';
import { AXES, baseDimensions } from './sizing';
import { includedProductPlates, plateParts } from './meshPlates';
import { normalizeEngravingText } from './engraving';

export function defaultSurfaceCustomization(product: Product): SurfaceCustomization {
  return {
    colorId: product.colors[0]?.id ?? '',
    // Every part starts in the color the designer gave it in the file.
    partColors: {},
    engravingText: '',
    engravingFont: product.engraving.fonts[0] ?? 'Arial',
    engravingColorId: null,
    textureDataUrl: null,
  };
}

export function defaultCustomization(product: Product): Customization {
  const plates = includedProductPlates(product);
  return {
    ...defaultSurfaceCustomization(product),
    dimensions: baseDimensions(product.model),
    plates: Object.fromEntries(plates.map((plate) => [plate.id, defaultSurfaceCustomization(product)])),
    ...(product.template && { template: { version: product.template.version, compartments: product.template.minCompartments } }),
  };
}

/** Saved or submitted data may predate the current shape, so the declared type is still checked at runtime. */
const isDimensions = (value: Dimensions | null | undefined): value is Dimensions =>
  typeof value === 'object' && value !== null && AXES.every((axis) => typeof value[axis] === 'number');

/**
 * Repairs choices that no longer match the product (e.g. an admin removed a color
 * while a customer had it selected) and drops options the product doesn't offer.
 * Dimensions are kept as typed — they are validated separately so the customer sees why.
 */
function normalizeSurface(product: Product, c: SurfaceCustomization, parts: MeshPart[]): SurfaceCustomization {
  const fallback = defaultSurfaceCustomization(product);
  return {
    colorId: product.colors.some((col) => col.id === c.colorId) ? c.colorId : fallback.colorId,
    // Keep only choices for parts that still exist, with colors that are still offered.
    partColors: Object.fromEntries(
      parts.flatMap((part) => {
        const colorId = c.partColors?.[part.key];
        return colorId && product.colors.some((col) => col.id === colorId) ? [[part.key, colorId]] : [];
      }),
    ),
    engravingText: product.engraving.enabled ? c.engravingText : '',
    engravingFont: product.engraving.fonts.includes(c.engravingFont) ? c.engravingFont : fallback.engravingFont,
    engravingColorId:
      product.engraving.enabled &&
      product.engraving.colorChoice &&
      product.colors.some((col) => col.id === c.engravingColorId)
        ? c.engravingColorId
        : null,
    textureDataUrl: product.texture.enabled ? c.textureDataUrl : null,
  };
}

export function normalizeCustomization(product: Product, c: Customization): Customization {
  const plates = includedProductPlates(product);
  return {
    ...normalizeSurface(product, c, product.mesh?.parts ?? []),
    dimensions: isDimensions(c.dimensions) ? c.dimensions : baseDimensions(product.model),
    plates: Object.fromEntries(plates.map((plate) => [
      plate.id,
      normalizeSurface(product, c.plates?.[plate.id] ?? defaultSurfaceCustomization(product), plateParts(product, plate)),
    ])),
    ...(c.template && { template: { ...c.template } }),
    ...(c.fitWith && { fitWith: { ...c.fitWith, dimensions: { ...c.fitWith.dimensions } } }),
  };
}

export interface CustomizationRepair {
  plateId: string | null;
  field: string;
  before: string | null;
  after: string | null;
}

/** Report customer-owned changes only; unfinished numeric inputs remain untouched. */
export function normalizeCustomizationWithReport(product: Product, input: Customization) {
  const customization = normalizeCustomization(product, input);
  const changes: CustomizationRepair[] = [];
  // A selection the shop no longer offers has no control to change it, so it would block ordering forever.
  const { template } = product;
  if (template && input.template?.version !== template.version) {
    const previous = input.template?.compartments;
    const compartments = Math.min(template.maxCompartments, Math.max(template.minCompartments,
      Number.isInteger(previous) ? previous! : template.minCompartments));
    customization.template = { version: template.version, compartments };
    changes.push({ plateId: null, field: 'template', before: previous === undefined ? null : String(previous), after: String(compartments) });
  } else if (!template && input.template) {
    delete customization.template;
    changes.push({ plateId: null, field: 'template', before: String(input.template.compartments), after: null });
  }
  if (!product.component && input.fitWith) {
    delete customization.fitWith;
    changes.push({ plateId: null, field: 'fitWith', before: input.fitWith.productId, after: null });
  }
  const compare = (before: SurfaceCustomization, after: SurfaceCustomization, plateId: string | null) => {
    for (const field of ['colorId', 'engravingText', 'engravingFont', 'engravingColorId', 'textureDataUrl'] as const) {
      if (before[field] !== after[field]) changes.push({
        plateId, field, before: before[field], after: after[field],
      });
    }
    for (const key of new Set([...Object.keys(before.partColors ?? {}), ...Object.keys(after.partColors)])) {
      if (before.partColors?.[key] !== after.partColors[key]) changes.push({
        plateId, field: `partColors.${key}`, before: before.partColors?.[key] ?? null, after: after.partColors[key] ?? null,
      });
    }
  };
  const plates = includedProductPlates(product);
  if (plates.length === 0) compare(input, customization, null);
  for (const plate of plates) {
    const before = input.plates?.[plate.id];
    if (before) compare(before, customization.plates[plate.id], String(plate.id));
    else changes.push({ plateId: String(plate.id), field: 'plate', before: null, after: plate.name });
  }
  for (const id of Object.keys(input.plates ?? {})) {
    if (!plates.some((plate) => String(plate.id) === id)) changes.push({ plateId: id, field: 'plate', before: id, after: null });
  }
  return { customization, changes };
}

export type AppearanceCopyField = 'filament' | 'lettering' | 'texture';

/** Preview the complete operation, including unsupported part overrides, before committing. */
export function copyPlateAppearance(
  product: Product, input: Customization, sourceId: number, targetIds: number[], fields: AppearanceCopyField[],
) {
  const customization = normalizeCustomization(product, input);
  const source = customization.plates[sourceId];
  const incompatible: { plateId: number; partKey: string }[] = [];
  if (!source) return { customization, incompatible };
  const plates = includedProductPlates(product);
  for (const id of new Set(targetIds)) {
    const plate = plates.find((entry) => entry.id === id);
    if (!plate || id === sourceId) continue;
    const patch: Partial<SurfaceCustomization> = {};
    if (fields.includes('filament')) {
      patch.colorId = source.colorId;
      const keys = new Set(plateParts(product, plate).map((part) => part.key));
      patch.partColors = { ...customization.plates[id].partColors };
      // Shared parts left in their file color on the source return to it on the target too.
      const sourcePlate = plates.find((entry) => entry.id === sourceId);
      for (const part of sourcePlate?.parts ?? []) delete patch.partColors[part.key];
      for (const [key, color] of Object.entries(source.partColors)) {
        if (keys.has(key)) patch.partColors[key] = color;
        else incompatible.push({ plateId: id, partKey: key });
      }
    }
    if (fields.includes('lettering')) Object.assign(patch, {
      engravingText: source.engravingText, engravingFont: source.engravingFont, engravingColorId: source.engravingColorId,
    });
    if (fields.includes('texture')) patch.textureDataUrl = source.textureDataUrl;
    customization.plates[id] = { ...customization.plates[id], ...patch };
  }
  return { customization, incompatible };
}

export function patchCustomizationSurface(
  product: Product,
  customization: Customization,
  plateId: number | null,
  patch: Partial<SurfaceCustomization>,
): Customization {
  const normalized = normalizeCustomization(product, customization);
  if (plateId === null) return { ...normalized, ...patch };
  const key = String(plateId);
  const current = normalized.plates[key];
  if (!current) return normalized;
  return {
    ...normalized,
    plates: { ...normalized.plates, [key]: { ...current, ...patch } },
  };
}

export function customizationSurfaces(product: Product, c: Customization) {
  const plates = includedProductPlates(product);
  return plates.length > 0
    ? plates.map((plate) => ({ plate, choices: c.plates[plate.id], parts: plateParts(product, plate) }))
    : [{ plate: null, choices: c, parts: product.mesh?.parts ?? [] }];
}

export type ConfiguredItem = Pick<
  CartItem,
  'customization' | 'colorName' | 'colorHex' | 'parts' | 'plates' | 'engravingColor' | 'decorationLayout'
>;

export interface ConfiguredItemSurface {
  plate: NonNullable<CartItem['plates']>[number] | null;
  appearance: AppearanceSummary;
  choices: SurfaceCustomization;
  textureDataUrl: string | null;
}

/** Resolves the customer-selected appearance and choices for every displayed surface. */
export function configuredItemSurfaces(item: ConfiguredItem): ConfiguredItemSurface[] {
  const rootAppearance: AppearanceSummary = {
    colorName: item.colorName,
    colorHex: item.colorHex,
    engravingColor: item.engravingColor,
    parts: item.parts,
    decorationLayout: item.decorationLayout,
  };
  const plates = item.plates?.length ? item.plates : [];
  if (plates.length > 0) {
    return plates.map((plate) => {
      // Orders placed before plates had their own appearance share the item's choices.
      const choices = item.customization.plates?.[String(plate.id)] ?? item.customization;
      return {
        plate,
        appearance: plate.appearance ?? rootAppearance,
        choices,
        textureDataUrl: choices.textureDataUrl,
      };
    });
  }
  return [{
    plate: null,
    appearance: rootAppearance,
    choices: item.customization,
    textureDataUrl: item.customization.textureDataUrl,
  }];
}

export function normalizeCustomizationText(c: Customization): Customization {
  return {
    ...c,
    engravingText: normalizeEngravingText(c.engravingText),
    plates: Object.fromEntries(Object.entries(c.plates).map(([id, choices]) => [
      id, { ...choices, engravingText: normalizeEngravingText(choices.engravingText) },
    ])),
  };
}
