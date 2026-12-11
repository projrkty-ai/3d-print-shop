import { describe, expect, it } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import type { ExtrudedTextLayout, PlateSlicing, Product } from '../types';
import { copyPlateAppearance, defaultCustomization, normalizeCustomizationWithReport } from './customization';
import { calculatePrice, catalogPricing, DEFAULT_PRICING, sizePrice, startingPrice } from './pricing';
import { slicingErrors, usesVariantPricing } from './printVariants';
import { scaleDimensions } from './sizing';
import { validateProduct } from './validation';

const PICTURE = 'data:image/png;base64,AA==';
const lettering = (defaultText: string, sizeMm: number): ExtrudedTextLayout => ({
  x: 0, y: -50, z: 50, rotationDeg: 0, tiltDeg: 0, sizeMm, depthMm: 1.5, lineSpacing: 1.2,
  horizontalAlign: 'center', verticalAlign: 'middle', defaultText,
});

/** The Star Vase Set (plates 1 and 2) with 3D lettering on the given plates. */
function starSet(letteringOn: Record<number, ExtrudedTextLayout> = { 1: lettering('VASE', 20), 2: lettering('MINI', 6) }): Product {
  const product = createSeedProducts().find(({ id }) => id === 'star-vase-set')!;
  return {
    ...product,
    mesh: { ...product.mesh!, plates: product.mesh!.plates.map((plate) => ({ ...plate, decorationLayout: { extrudedText: letteringOn[plate.id] } })) },
  };
}

const organizer = (): Product => {
  const product = createSeedProducts().find(({ id }) => id === 'pen-holder')!;
  return {
    ...product, mesh: null, scaling: undefined, catalogPricing: catalogPricing(DEFAULT_PRICING),
    template: { kind: 'organizer', version: 1, minCompartments: 2, maxCompartments: 4, wallMm: 2 },
  };
};

describe('catalog options in customization repairs', () => {
  it('reports removed textures, print variants and lettering, but not the defaults that replace nothing', () => {
    const product = starSet({ 2: lettering('MINI', 6) });
    const defaults = defaultCustomization(product);
    expect(normalizeCustomizationWithReport(product, defaults).changes).toEqual([]);
    const { changes, customization } = normalizeCustomizationWithReport(product, {
      ...defaults,
      plates: {
        1: { ...defaults.plates[1], textureId: 'removed', variantId: 'removed', extrudedText: 'Anna' },
        // The suggested text and size, sent explicitly, are not lost.
        2: { ...defaults.plates[2], extrudedText: 'MINI', extrudedSizeMm: 100 },
      },
    });
    expect(changes).toEqual([
      { plateId: '1', field: 'textureId', before: 'removed', after: null },
      { plateId: '1', field: 'variantId', before: 'removed', after: 'n4-l20' },
      { plateId: '1', field: 'extrudedText', before: 'Anna', after: null },
      { plateId: '2', field: 'extrudedSizeMm', before: '100', after: '12' },
    ]);
    expect(customization.plates[2]).toMatchObject({ extrudedSizeMm: 12 });
  });

  it('reports the original size replacing a chosen one on products that can no longer be scaled', () => {
    const product: Product = { ...starSet(), scaling: { enabled: false, minScale: 1, maxScale: 1 } };
    const defaults = defaultCustomization(product);
    const { changes } = normalizeCustomizationWithReport(product, { ...defaults, dimensions: scaleDimensions(product.model, 0.5) });
    expect(changes).toEqual([{ plateId: null, field: 'dimensions', before: '58.8 × 48 × 90 mm', after: '117.6 × 95.9 × 180 mm' }]);
    expect(normalizeCustomizationWithReport(product, { ...defaults, dimensions: { ...defaults.dimensions, widthMm: Number.NaN } }).changes).toEqual([]);
  });
});

describe('copying plate appearance', () => {
  const configured = (product: Product) => {
    const defaults = defaultCustomization(product);
    const textureId = product.texture.options![0].id;
    return {
      ...defaults,
      plates: {
        1: { ...defaults.plates[1], textureId, extrudedText: 'Anna', extrudedSizeMm: 30 },
        2: { ...defaults.plates[2], textureDataUrl: PICTURE, extrudedText: 'Ola' },
      },
    };
  };

  it('copies shop textures over uploaded pictures and lettering within the target plate\'s sizes', () => {
    const product = starSet();
    const input = configured(product);
    const { customization } = copyPlateAppearance(product, input, 1, [2], ['lettering', 'texture']);
    expect(customization.plates[2]).toMatchObject({
      textureId: input.plates[1].textureId, textureDataUrl: null, extrudedText: 'Anna', extrudedSizeMm: 12,
    });
    const back = copyPlateAppearance(product, input, 2, [1], ['texture']).customization.plates[1];
    expect(back).toMatchObject({ textureDataUrl: PICTURE, extrudedText: 'Anna' });
    expect(back).not.toHaveProperty('textureId');
  });

  it('keeps the target\'s 3D text when the source plate has no 3D lettering', () => {
    const product = starSet({ 2: lettering('MINI', 6) });
    const { customization } = copyPlateAppearance(product, configured(product), 1, [2], ['lettering']);
    expect(customization.plates[2].extrudedText).toBe('Ola');
  });
});

describe('parametric templates at the shop rates', () => {
  it('prices the generated volume at the current rate and never by print variants', () => {
    const product = organizer();
    const price = (compartments: number) => calculatePrice(product, { ...defaultCustomization(product), template: { version: 1, compartments } }).unitPrice;
    expect(price(2)).toBe(sizePrice(product, product.model).amount);
    expect(price(4)).toBeGreaterThan(price(2));
    // The legacy base price and per-print fee no longer matter.
    expect(calculatePrice({ ...product, basePrice: 900, fixedFee: 800 }, defaultCustomization(product)).unitPrice).toBe(price(2));
    expect(startingPrice(product)).toBeLessThanOrEqual(price(2));

    const slicing: PlateSlicing[] = [{
      plateId: null, matrix: { printers: [], processes: [], filaments: [] }, support: false, overrides: {}, defaultVariantId: null, variants: [],
    }];
    expect(usesVariantPricing({ ...product, slicing })).toBe(false);
    expect(slicingErrors({ ...product, slicing })).toEqual(['Parametric templates are priced by volume and cannot have print variants.']);
    expect(validateProduct({ ...product, slicing })).toContain('Parametric templates are priced by volume and cannot have print variants.');
  });
});
