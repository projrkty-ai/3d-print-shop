import { useCallback, useEffect, useState, type SetStateAction } from 'react';
import { MAX_QUANTITY } from '../config';
import type { Customization, Dimensions, Product, SurfaceCustomization } from '../types';
import { defaultCustomization, normalizeCustomizationWithReport, type CustomizationRepair } from '../utils/customization';
import { t } from '../i18n';
import { calculatePrice } from '../utils/pricing';
import { productDimensionsError } from '../utils/scaling';

type SavedDimensions = { [Axis in keyof Dimensions]: number | null };
export type SavedCustomization = Omit<Customization, 'dimensions' | 'template' | 'fitWith'> & {
  /** A cleared numeric input is NaN in memory and null in JSON. */
  dimensions: SavedDimensions;
  template?: { version: number; compartments: number | null };
  fitWith?: Omit<NonNullable<Customization['fitWith']>, 'dimensions'> & { dimensions: SavedDimensions };
};

export interface ProductDraft {
  version: 1;
  customization: SavedCustomization;
  quantity: number;
  pendingRepairs?: CustomizationRepair[];
  unitPrice?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isSavedDimensions = (value: unknown): value is SavedDimensions =>
  isRecord(value) && ['widthMm', 'depthMm', 'heightMm'].every((axis) =>
    value[axis] === null || (typeof value[axis] === 'number' && Number.isFinite(value[axis])));

/**
 * Fills in what older storefronts did not save: choices per plate (every plate then has the root's
 * choices) and colors per part.
 */
export function withSavedDefaults<T extends object>(customization: T) {
  return { plates: {}, partColors: {}, ...customization };
}

/** Saved choices of one surface, in drafts, saved configurations and the cart. */
export function isSurfaceCustomization(value: unknown): value is SurfaceCustomization {
  return isRecord(value) &&
    typeof value.colorId === 'string' &&
    isRecord(value.partColors) && Object.values(value.partColors).every((color) => typeof color === 'string') &&
    typeof value.engravingText === 'string' &&
    typeof value.engravingFont === 'string' &&
    (value.engravingColorId === null || typeof value.engravingColorId === 'string') &&
    (value.textureDataUrl === null || (
      typeof value.textureDataUrl === 'string' && value.textureDataUrl.length <= 3_000_000 &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(value.textureDataUrl)
    )) &&
    // Absent in data saved before the shop texture library, 3D lettering and print variants.
    (value.textureId === undefined || value.textureId === null || typeof value.textureId === 'string') &&
    (value.extrudedText === undefined || typeof value.extrudedText === 'string') &&
    (value.extrudedSizeMm === undefined || (typeof value.extrudedSizeMm === 'number' && Number.isFinite(value.extrudedSizeMm))) &&
    (value.variantId === undefined || typeof value.variantId === 'string');
}

export function isProductDraft(value: unknown): value is ProductDraft {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.customization)) return false;
  const customization = withSavedDefaults(value.customization);
  const dimensions = customization.dimensions;
  return isSurfaceCustomization(customization) && isSavedDimensions(dimensions) &&
    (customization.template === undefined || (isRecord(customization.template) &&
      typeof customization.template.version === 'number' && Number.isInteger(customization.template.version) && customization.template.version > 0 &&
      (customization.template.compartments === null || (typeof customization.template.compartments === 'number' && Number.isFinite(customization.template.compartments))))) &&
    (customization.fitWith === undefined || (isRecord(customization.fitWith) &&
      typeof customization.fitWith.productId === 'string' &&
      typeof customization.fitWith.revision === 'number' && Number.isInteger(customization.fitWith.revision) && customization.fitWith.revision > 0 &&
      isSavedDimensions(customization.fitWith.dimensions))) &&
    isRecord(customization.plates) && Object.values(customization.plates).every(isSurfaceCustomization) &&
    typeof value.quantity === 'number' && Number.isInteger(value.quantity) && value.quantity >= 1 && value.quantity <= MAX_QUANTITY &&
    (value.unitPrice === undefined || (typeof value.unitPrice === 'number' && Number.isFinite(value.unitPrice) && value.unitPrice >= 0)) &&
    (value.pendingRepairs === undefined || (Array.isArray(value.pendingRepairs) && value.pendingRepairs.every((repair) =>
      isRecord(repair) && (repair.plateId === null || typeof repair.plateId === 'string') &&
      typeof repair.field === 'string' && (repair.before === null || typeof repair.before === 'string') &&
      (repair.after === null || typeof repair.after === 'string'))));
}

export function saveCustomization(customization: Customization): SavedCustomization {
  const { template, fitWith, ...rest } = customization;
  const saveDimensions = ({ widthMm, depthMm, heightMm }: Dimensions): SavedDimensions => ({
    widthMm: Number.isFinite(widthMm) ? widthMm : null,
    depthMm: Number.isFinite(depthMm) ? depthMm : null,
    heightMm: Number.isFinite(heightMm) ? heightMm : null,
  });
  return {
    ...rest, dimensions: saveDimensions(customization.dimensions),
    ...(template && { template: { ...template, compartments: Number.isFinite(template.compartments) ? template.compartments : null } }),
    ...(fitWith && { fitWith: { ...fitWith, dimensions: saveDimensions(fitWith.dimensions) } }),
  };
}

export function restoreCustomization(customization: SavedCustomization): Customization {
  const { template, fitWith, ...rest } = withSavedDefaults(customization);
  const restoreDimensions = ({ widthMm, depthMm, heightMm }: SavedDimensions): Dimensions => ({
    widthMm: widthMm ?? NaN, depthMm: depthMm ?? NaN, heightMm: heightMm ?? NaN,
  });
  return {
    ...rest, dimensions: restoreDimensions(customization.dimensions),
    ...(template && { template: { ...template, compartments: template.compartments ?? NaN } }),
    ...(fitWith && { fitWith: { ...fitWith, dimensions: restoreDimensions(fitWith.dimensions) } }),
  };
}

export function useProductDraft(product: Product, isolated?: { customization: Customization; quantity: number; unitPrice?: number }) {
  const key = `printforge.productDraft:${product.id}`;
  const [saved, setSaved] = useState<ProductDraft>(() => {
    if (isolated) return {
      version: 1, customization: saveCustomization(isolated.customization), quantity: isolated.quantity,
      pendingRepairs: normalizeCustomizationWithReport(product, isolated.customization).changes, unitPrice: isolated.unitPrice,
    };
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isProductDraft(parsed)) return {
          ...parsed, pendingRepairs: [
            ...(parsed.pendingRepairs ?? []),
            ...normalizeCustomizationWithReport(product, restoreCustomization(parsed.customization)).changes.filter((change) =>
              !parsed.pendingRepairs?.some((old) => JSON.stringify(old) === JSON.stringify(change))),
          ],
        };
        console.warn(`Ignoring invalid data saved under "${key}".`);
      }
    } catch (error) { console.warn(`Could not restore "${key}" from localStorage`, error); }
    return { version: 1, customization: saveCustomization(defaultCustomization(product)), quantity: 1 };
  });
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  useEffect(() => {
    if (isolated) return;
    try {
      localStorage.setItem(key, JSON.stringify(saved));
      setPersistenceError(null);
    } catch (error) {
      console.warn(`Could not persist "${key}" to localStorage`, error);
      setPersistenceError(t("Your changes could not be saved in this browser. Storage may be full or blocked. Keep this page open to avoid losing your configuration."));
    }
  }, [key, saved, isolated]);
  const setDraft = useCallback((update: SetStateAction<Customization>) => {
    setSaved((previous) => {
      const next = typeof update === 'function' ? update(restoreCustomization(previous.customization)) : update;
      const result = normalizeCustomizationWithReport(product, next);
      const pendingRepairs = [...(previous.pendingRepairs ?? []), ...result.changes.filter((change) =>
        !previous.pendingRepairs?.some((old) => JSON.stringify(old) === JSON.stringify(change)))];
      const unitPrice = pendingRepairs.length || productDimensionsError(product, result.customization.dimensions)
        ? previous.unitPrice : calculatePrice(product, result.customization).unitPrice;
      return {
        ...previous, customization: saveCustomization(next), pendingRepairs,
        // An unfinished compartment count has no price; NaN would be saved as null and void the whole draft.
        unitPrice: unitPrice !== undefined && Number.isFinite(unitPrice) ? unitPrice : previous.unitPrice,
      };
    });
  }, [setSaved, product]);
  const setRepairs = useCallback((pendingRepairs: CustomizationRepair[]) => {
    setSaved((previous) => ({ ...previous, pendingRepairs }));
  }, []);
  const forgetPrice = useCallback(() => setSaved((previous) => ({ ...previous, unitPrice: undefined })), []);
  const setQuantity = useCallback((quantity: number) => {
    setSaved((previous) => ({ ...previous, quantity }));
  }, [setSaved]);
  return {
    draft: restoreCustomization(saved.customization), setDraft, quantity: saved.quantity, setQuantity, persistenceError,
    repairs: saved.pendingRepairs ?? [], setRepairs, oldPrice: saved.unitPrice ?? null, forgetPrice,
  };
}
