import { describe, expect, it } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import type { Product } from '../types';
import {
  configuredItemSurfaces,
  defaultCustomization,
  patchCustomizationSurface,
} from './customization';

function productWithTwoPlates(): Product {
  const product = createSeedProducts()[0];
  if (!product.mesh) throw new Error('Expected the seed product to have a model file.');
  product.mesh = {
    ...product.mesh,
    selectedPlates: [1, 2],
    plates: [
      { id: 1, name: 'Base', objectCount: 1, parts: [] },
      { id: 2, name: 'Lid', objectCount: 1, parts: [] },
    ],
  };
  return product;
}

describe('configured item surfaces', () => {
  it('uses the root appearance and texture for non-plate products', () => {
    const product = createSeedProducts()[0];
    product.mesh = null;
    const customization = defaultCustomization(product);
    customization.textureDataUrl = 'data:image/png;base64,root';
    const [surface] = configuredItemSurfaces({
      customization,
      colorName: 'Red',
      colorHex: '#d33a2c',
      parts: [{ name: 'Body', colorName: 'Red', colorHex: '#d33a2c' }],
      plates: [],
    });

    expect(surface).toMatchObject({
      plate: null,
      appearance: { colorName: 'Red', colorHex: '#d33a2c' },
      choices: customization,
      textureDataUrl: 'data:image/png;base64,root',
    });
  });

  it('uses each selected plate appearance and only that plate’s texture', () => {
    const product = productWithTwoPlates();
    const customization = defaultCustomization(product);
    customization.textureDataUrl = 'data:image/png;base64,root';
    customization.plates['1'] = {
      ...customization.plates['1'],
      colorId: 'gold',
      textureDataUrl: 'data:image/png;base64,base',
    };
    const surfaces = configuredItemSurfaces({
      customization,
      colorName: 'Red',
      colorHex: '#d33a2c',
      plates: [
        { id: 1, name: 'Base', objectCount: 1, appearance: { colorName: 'Gold', colorHex: '#c9a227' } },
        { id: 2, name: 'Lid', objectCount: 1, appearance: { colorName: 'Blue', colorHex: '#1f8a8a' } },
      ],
    });

    expect(surfaces.map(({ appearance }) => appearance.colorHex)).toEqual(['#c9a227', '#1f8a8a']);
    expect(surfaces.map(({ textureDataUrl }) => textureDataUrl)).toEqual([
      'data:image/png;base64,base',
      null,
    ]);
    expect(surfaces.map(({ choices }) => choices.colorId)).toEqual(['gold', customization.plates['2'].colorId]);
  });
});

describe('patchCustomizationSurface', () => {
  it('patches a root surface after repairing removed options', () => {
    const product = createSeedProducts()[0];
    product.mesh = null;
    const customization = defaultCustomization(product);
    customization.colorId = 'removed';

    const patched = patchCustomizationSurface(product, customization, null, { engravingText: 'Root text' });

    expect(patched.colorId).toBe(product.colors[0]?.id);
    expect(patched.engravingText).toBe('Root text');
    expect(patched.plates).toEqual({});
  });

  it('patches only the requested included plate and drops choices for removed plates', () => {
    const product = productWithTwoPlates();
    const customization = defaultCustomization(product);
    customization.plates['1'] = { ...customization.plates['1'], engravingText: 'Base text', colorId: 'removed' };
    customization.plates['2'] = { ...customization.plates['2'], engravingText: 'Lid text' };
    const patched = patchCustomizationSurface(product, customization, 1, { textureDataUrl: 'base-texture' });

    expect(patched.plates['1']).toMatchObject({ engravingText: 'Base text', textureDataUrl: 'base-texture' });
    expect(patched.plates['1'].colorId).toBe(product.colors[0]?.id);
    expect(patched.plates['2'].engravingText).toBe('Lid text');
    expect(patched.engravingText).toBe(customization.engravingText);

    product.mesh!.selectedPlates = [1];
    const afterPlateRemoval = patchCustomizationSurface(product, patched, 2, { engravingText: 'stale edit' });
    expect(afterPlateRemoval.plates).not.toHaveProperty('2');
  });
});
