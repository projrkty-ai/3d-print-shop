import { describe, expect, it } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import { copyPlateAppearance, defaultCustomization, normalizeCustomizationWithReport } from './customization';
import { parsePersonalizationCsv } from './personalizationCsv';
import { adjustReliefPixels, DEFAULT_TEXTURE_ADJUSTMENTS, prepareTexture } from '../../../shared/frontend/utils/texturePreparation';
import { isProductDraft, restoreCustomization, saveCustomization } from '../store/useProductDraft';

function fixture() {
  const product = createSeedProducts()[0];
  product.mesh = { ...product.mesh!, selectedPlates: [1, 2, 3], plates: [
    { id: 1, name: 'Source', objectCount: 1, parts: [{ key: 'source-only', name: 'Part', fileColor: '#000' }] },
    { id: 2, name: 'Target', objectCount: 1, parts: [] },
    { id: 3, name: 'Other', objectCount: 1, parts: [] },
  ] };
  product.texture.enabled = true;
  return { product, customization: defaultCustomization(product) };
}
describe('configuration repairs and selective copying', () => {
  it('initializes template defaults and retains template and component selections during normalization and copying', () => {
    const { product } = fixture();
    product.template = { kind: 'organizer', version: 2, minCompartments: 1, maxCompartments: 6, wallMm: 2 };
    product.component = { family: 'bins', version: 1, role: 'base', compatibleRoles: ['lid'], minScale: 1, maxScale: 2, evidence: 'fit trial' };
    const customization = defaultCustomization(product);
    expect(customization.template).toEqual({ version: 2, compartments: 1 });
    customization.template = { version: 2, compartments: 3 };
    customization.fitWith = { productId: 'paired', revision: 4, dimensions: { widthMm: 20, depthMm: 30, heightMm: 40 } };
    const normalized = normalizeCustomizationWithReport(product, customization).customization;
    expect(normalized.template).toEqual(customization.template);
    expect(normalized.fitWith).toEqual(customization.fitWith);
    const copied = copyPlateAppearance(product, normalized, 1, [2], ['lettering']).customization;
    expect(copied.template).toEqual(customization.template);
    expect(copied.fitWith).toEqual(customization.fitWith);
    const saved = JSON.parse(JSON.stringify(saveCustomization(copied))) as ReturnType<typeof saveCustomization>;
    expect(isProductDraft({ version: 1, quantity: 1, customization: saved })).toBe(true);
    expect(restoreCustomization(saved).template).toEqual(customization.template);
    expect(restoreCustomization(saved).fitWith).toEqual(customization.fitWith);
    customization.template.compartments = NaN;
    customization.fitWith.dimensions.widthMm = NaN;
    const unfinished = saveCustomization(customization);
    expect(isProductDraft({ version: 1, quantity: 1, customization: unfinished })).toBe(true);
    expect(restoreCustomization(unfinished).template?.compartments).toBeNaN();
    expect(restoreCustomization(unfinished).fitWith?.dimensions.widthMm).toBeNaN();
  });
  it('repairs template and component selections the product no longer offers', () => {
    const { product } = fixture();
    const saved = { ...defaultCustomization(product), template: { version: 1, compartments: 9 },
      fitWith: { productId: 'paired', revision: 4, dimensions: { widthMm: 20, depthMm: 30, heightMm: 40 } } };
    const removed = normalizeCustomizationWithReport(product, saved);
    expect(removed.customization.template).toBeUndefined();
    expect(removed.customization.fitWith).toBeUndefined();
    expect(removed.changes).toEqual([
      { plateId: null, field: 'template', before: '9', after: null },
      { plateId: null, field: 'fitWith', before: 'paired', after: null },
    ]);
    product.template = { kind: 'organizer', version: 2, minCompartments: 1, maxCompartments: 6, wallMm: 2 };
    expect(normalizeCustomizationWithReport(product, saved).customization.template).toEqual({ version: 2, compartments: 6 });
    const unfinished = { ...saved, fitWith: undefined, template: { version: 2, compartments: NaN } };
    expect(normalizeCustomizationWithReport(product, unfinished).changes).toEqual([]);
  });
  it('returns shared parts to their file color when the copied source has no override', () => {
    const { product } = fixture();
    const part = { key: 'shared', name: 'Shared', fileColor: '#000' };
    product.mesh!.plates.forEach((plate) => { plate.parts = [part]; });
    const customization = defaultCustomization(product);
    customization.plates['2'].partColors = { shared: product.colors[0].id };
    expect(copyPlateAppearance(product, customization, 1, [2], ['filament']).customization.plates['2'].partColors).toEqual({});
  });
  it('reports exactly the affected color, leaves other plates and unfinished dimensions alone', () => {
    const { product, customization } = fixture();
    customization.plates['2'].colorId = 'removed';
    customization.dimensions.widthMm = NaN;
    const { customization: repaired, changes } = normalizeCustomizationWithReport(product, customization);
    expect(changes).toEqual([{ plateId: '2', field: 'colorId', before: 'removed', after: product.colors[0].id }]);
    expect(repaired.plates['1']).toEqual(customization.plates['1']);
    expect(repaired.dimensions.widthMm).toBeNaN();
    expect(normalizeCustomizationWithReport(product, repaired).changes).toEqual([]);
  });
  it('copies lettering to multiple targets without overwriting textures, dimensions or layout', () => {
    const { product, customization } = fixture();
    customization.plates['1'].engravingText = 'Source text';
    customization.plates['2'].textureDataUrl = 'existing texture';
    product.decorationLayout = { texture: { centerX: 20, centerY: 30, width: 40, height: 50 } };
    const layout = structuredClone(product.decorationLayout);
    const result = copyPlateAppearance(product, customization, 1, [2, 3], ['lettering']);
    expect(result.customization.plates['2'].engravingText).toBe('Source text');
    expect(result.customization.plates['3'].engravingText).toBe('Source text');
    expect(result.customization.plates['2'].textureDataUrl).toBe('existing texture');
    expect(result.customization.dimensions).toEqual(customization.dimensions);
    expect(product.decorationLayout).toEqual(layout);
    expect(customization.plates['2'].engravingText).toBe('');
  });
  it('reports unsupported part keys without installing them on targets', () => {
    const { product, customization } = fixture();
    customization.plates['1'].partColors = { 'source-only': product.colors[0].id };
    const result = copyPlateAppearance(product, customization, 1, [2], ['filament']);
    expect(result.incompatible).toEqual([{ plateId: 2, partKey: 'source-only' }]);
    expect(result.customization.plates['2'].partColors).toEqual({});
  });
});
describe('bounded personalized CSV', () => {
  it('isolates row text, quoted commas/newlines and approved colors for every included plate', () => {
    const { product, customization } = fixture();
    const rows = parsePersonalizationCsv(`text,colorId\r\n"Anna, ""A""",${product.colors[0].id}\r\n"Bob\nB",`, product, customization);
    expect(rows[0].errors).toHaveLength(3); // Parsed quotes still obey the existing engraving character policy.
    expect(rows[1].errors).toEqual([]);
    expect(rows[0].customization.plates['2'].engravingText).toBe('Anna, "A"');
    expect(rows[1].customization.plates['2'].engravingText).toBe('Bob\nB');
    rows[0].customization.plates['2'].engravingText = 'Mutated';
    expect(rows[1].customization.plates['2'].engravingText).toBe('Bob\nB');
    expect(customization.plates['2'].engravingText).toBe('');
  });
  it('identifies invalid rows before submission and rejects malformed/unbounded files', () => {
    const { product, customization } = fixture();
    const rows = parsePersonalizationCsv('text,colorId\nGood,\n,bogus', product, customization);
    expect(rows[0].errors).toEqual([]);
    expect(rows[1].row).toBe(3);
    expect(rows[1].errors.join(' ')).toContain('not approved');
    expect(rows[1].errors).toContain('Text is required.');
    expect(() => parsePersonalizationCsv('text\n"unfinished', product, customization)).toThrow('Unclosed');
    expect(() => parsePersonalizationCsv(`text\n${'Name\n'.repeat(51)}`, product, customization)).toThrow('50');
    expect(() => parsePersonalizationCsv('x'.repeat(65_537), product, customization)).toThrow('64 KiB');
  });
});
describe('relief texture preparation', () => {
  it('reset reproduces the exact accepted default source', async () => {
    expect(await prepareTexture('original-image', { ...DEFAULT_TEXTURE_ADJUSTMENTS })).toBe('original-image');
  });
  it('grayscales, tunes brightness/contrast and inverts opaque pixels', () => {
    const data = new Uint8ClampedArray([255, 0, 0, 20, 0, 0, 0, 0]);
    adjustReliefPixels(data, 10, 0, true);
    expect(data[0]).toBe(data[1]);
    expect(data[1]).toBe(data[2]);
    expect(data[3]).toBe(255);
    expect(data[4]).toBe(245);
  });
  it('rejects invalid crop and adjustment limits before decoding', async () => {
    await expect(prepareTexture('source', { ...DEFAULT_TEXTURE_ADJUSTMENTS, cropX: 20 })).rejects.toThrow('Invalid');
    await expect(prepareTexture('source', { ...DEFAULT_TEXTURE_ADJUSTMENTS, brightness: 101 })).rejects.toThrow('Invalid');
  });
});
