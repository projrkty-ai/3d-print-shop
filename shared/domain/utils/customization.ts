import { EXTRUDED_SIZE_FACTORS } from '../config';
import type {
  AppearanceSummary, CartItem, Customization, DecorationLayout, Dimensions, ExtrudedTextLayout, MeshPart, MeshPlate, Product,
  SurfaceCustomization, TextureOption,
} from '../types';
import { AXES, baseDimensions } from './sizing';
import { decorationLayoutFor } from './decorationLayout';
import { includedProductPlates, plateParts } from './meshPlates';
import { normalizeEngravingText } from './engraving';
import { chosenVariant, usesVariantPricing } from './printVariants';
import { orderDimensions, scalingEnabled } from './scaling';

/** A shop texture the product currently offers, or null (unknown id, or textures are off). */
export function textureOption(product: Product, id: string | null | undefined): TextureOption | null {
  if (!id || !product.texture.enabled) return null;
  return product.texture.options?.find((option) => option.id === id) ?? null;
}

/** Customers may upload their own picture (older products without the setting always allowed it). */
export function allowsCustomTexture(product: Product): boolean {
  return product.texture.enabled && product.texture.allowCustom !== false;
}

/** True when customers have any texture to apply: a shop texture or their own picture. */
export function offersTexture(product: Product): boolean {
  return allowsCustomTexture(product) || (product.texture.enabled && (product.texture.options?.length ?? 0) > 0);
}

/** Sizes the customer may choose for the 3D lettering, around the shop's size. */
export function extrudedSizeBounds(lettering: ExtrudedTextLayout): { min: number; max: number } {
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    min: round(Math.max(1, lettering.sizeMm * EXTRUDED_SIZE_FACTORS.min)),
    max: round(lettering.sizeMm * EXTRUDED_SIZE_FACTORS.max),
  };
}

export function clampExtrudedSizeMm(lettering: ExtrudedTextLayout, sizeMm: number | undefined): number {
  if (typeof sizeMm !== 'number' || !Number.isFinite(sizeMm)) return lettering.sizeMm;
  const { min, max } = extrudedSizeBounds(lettering);
  return Math.round(Math.min(max, Math.max(min, sizeMm)) * 10) / 10;
}

/** The 3D lettering on a surface — the shop's placement with the customer's text and size — or null. */
export function extrudedTextChoice(layout: DecorationLayout | undefined, choices: SurfaceCustomization) {
  const lettering = layout?.extrudedText;
  if (!lettering) return null;
  const text = typeof choices.extrudedText === 'string' ? choices.extrudedText : lettering.defaultText;
  if (!text.trim()) return null;
  return { lettering, text, sizeMm: clampExtrudedSizeMm(lettering, choices.extrudedSizeMm) };
}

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
function normalizeSurface(product: Product, c: SurfaceCustomization, parts: MeshPart[], plate?: MeshPlate, priced = true): SurfaceCustomization {
  const fallback = defaultSurfaceCustomization(product);
  // Sliced products: the chosen print variant, repaired to the default when no longer offered.
  const variant = priced && usesVariantPricing(product) ? chosenVariant(product, plate ?? null, c) : null;
  const libraryTexture = textureOption(product, c.textureId);
  const lettering = decorationLayoutFor(product, plate)?.extrudedText;
  const letteringSize = lettering && clampExtrudedSizeMm(lettering, c.extrudedSizeMm);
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
    // A shop texture replaces an uploaded picture; only one texture is applied to a surface.
    ...(libraryTexture
      ? { textureDataUrl: null, textureId: libraryTexture.id }
      : { textureDataUrl: allowsCustomTexture(product) ? c.textureDataUrl : null }),
    // 3D lettering choices exist only as differences from the shop's suggestion.
    ...(lettering && typeof c.extrudedText === 'string' && c.extrudedText !== lettering.defaultText && { extrudedText: c.extrudedText }),
    ...(lettering && letteringSize !== undefined && letteringSize !== lettering.sizeMm && { extrudedSizeMm: letteringSize }),
    ...(variant && { variantId: variant.id }),
  };
}

/**
 * The choices for one plate. Configurations made before plates had their own appearance (or the product
 * had plates) have none: every plate shares the configuration's own choices. Undefined for a plate that
 * the shop added to a set configured plate by plate.
 */
function plateChoices(c: Customization, plate: MeshPlate): SurfaceCustomization | undefined {
  return Object.keys(c.plates ?? {}).length > 0 ? c.plates[plate.id] : c;
}

export function normalizeCustomization(product: Product, c: Customization): Customization {
  const plates = includedProductPlates(product);
  return {
    // With plates, variants belong to the plates' appearances.
    ...normalizeSurface(product, c, product.mesh?.parts ?? [], undefined, plates.length === 0),
    // Products that can't be scaled are always printed at their original size.
    dimensions: isDimensions(c.dimensions) ? orderDimensions(product, c.dimensions) : baseDimensions(product.model),
    plates: Object.fromEntries(plates.map((plate) => [
      plate.id,
      normalizeSurface(product, plateChoices(c, plate) ?? defaultSurfaceCustomization(product), plateParts(product, plate), plate),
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
  if (isDimensions(input.dimensions) && !scalingEnabled(product)
    && AXES.some((axis) => Number.isFinite(input.dimensions[axis]) && input.dimensions[axis] !== customization.dimensions[axis])) {
    const size = (dims: Dimensions) => `${AXES.map((axis) => dims[axis]).join(' × ')} mm`;
    changes.push({ plateId: null, field: 'dimensions', before: size(input.dimensions), after: size(customization.dimensions) });
  }
  const compare = (before: SurfaceCustomization, after: SurfaceCustomization, plateId: string | null, plate?: MeshPlate) => {
    // Optional choices: absent means the shop's default, which is not a choice that could be lost.
    for (const field of ['textureId', 'variantId'] as const) {
      if (before[field] && before[field] !== after[field]) changes.push({ plateId, field, before: before[field], after: after[field] ?? null });
    }
    const lettering = decorationLayoutFor(product, plate)?.extrudedText;
    const text = after.extrudedText ?? lettering?.defaultText ?? null;
    if (typeof before.extrudedText === 'string' && before.extrudedText !== text) {
      changes.push({ plateId, field: 'extrudedText', before: before.extrudedText, after: text });
    }
    const sizeMm = after.extrudedSizeMm ?? lettering?.sizeMm;
    if (typeof before.extrudedSizeMm === 'number' && before.extrudedSizeMm !== sizeMm) {
      changes.push({ plateId, field: 'extrudedSizeMm', before: String(before.extrudedSizeMm), after: sizeMm === undefined ? null : String(sizeMm) });
    }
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
    const before = plateChoices(input, plate);
    if (before) compare(before, customization.plates[plate.id], String(plate.id), plate);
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
    // The target keeps its own 3D placement; an unchanged suggestion returns the target to its own.
    if (fields.includes('lettering') && decorationLayoutFor(product, plates.find((entry) => entry.id === sourceId))?.extrudedText) {
      Object.assign(patch, { extrudedText: source.extrudedText, extrudedSizeMm: source.extrudedSizeMm });
    }
    if (fields.includes('texture')) Object.assign(patch, { textureDataUrl: source.textureDataUrl, textureId: source.textureId });
    // Normalized again: the target may offer no 3D lettering, or a different size range.
    customization.plates[id] = normalizeSurface(product, { ...customization.plates[id], ...patch }, plateParts(product, plate), plate);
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
    ? plates.map((plate) => ({ plate, choices: plateChoices(c, plate)!, parts: plateParts(product, plate) }))
    : [{ plate: null, choices: c, parts: product.mesh?.parts ?? [] }];
}

export type ConfiguredItem = Pick<
  CartItem,
  'customization' | 'colorName' | 'colorHex' | 'parts' | 'plates' | 'engravingColor' | 'decorationLayout' | 'texture' | 'printVariant'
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
    texture: item.texture,
    printVariant: item.printVariant,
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
  const normalizeSurfaceText = <T extends SurfaceCustomization>(choices: T): T => ({
    ...choices,
    engravingText: normalizeEngravingText(choices.engravingText),
    ...(typeof choices.extrudedText === 'string' && { extrudedText: normalizeEngravingText(choices.extrudedText) }),
  });
  return {
    ...normalizeSurfaceText(c),
    plates: Object.fromEntries(Object.entries(c.plates).map(([id, choices]) => [id, normalizeSurfaceText(choices)])),
  };
}
