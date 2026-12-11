import { describe, expect, it } from 'vitest';
import { createSeedProducts } from './domain/data/seedProducts';
import { defaultCustomization } from './domain/utils/customization';
import { calculatePrice } from './domain/utils/pricing';
import { componentFit, configurationFeatureErrors, engravingFit, materialAdvice, productFeatureErrors, templateVolumeCm3, uniformDimensions } from '../../shared/domain/utils/productFeatures';
import { organizerTriangles, templateStl } from './templateGeometry';
import { stlTriangles, trueScaleGlb } from './arGeometry';
import type { Product } from './domain/types';

function organizer(): Product {
  const product = structuredClone(createSeedProducts()[0]);
  return { ...product, mesh: null, model: { widthMm: 100, depthMm: 80, heightMm: 40, volumeCm3: 1 },
    template: { kind: 'organizer', version: 2, minCompartments: 1, maxCompartments: 5, wallMm: 2 } };
}

describe('shop-owned physical product rules', () => {
  it('generates measured template material volume and higher compartment prices without client mesh trust', () => {
    const product = organizer();
    product.model.volumeCm3 = templateVolumeCm3(product, 1);
    const base = { ...defaultCustomization(product), template: { version: 2, compartments: 1 } };
    const divided = { ...base, template: { version: 2, compartments: 5 } };
    expect(configurationFeatureErrors(product, divided)).toEqual([]);
    expect(calculatePrice(product, divided).unitPrice).toBeGreaterThan(calculatePrice(product, base).unitPrice);
    const triangles = organizerTriangles(product, divided);
    const volumeMm3 = Math.abs(triangles.reduce((sum, [a,b,c]) => sum + (
      a[0] * (b[1]*c[2] - b[2]*c[1]) + a[1] * (b[2]*c[0] - b[0]*c[2]) + a[2] * (b[0]*c[1] - b[1]*c[0])
    ) / 6, 0));
    expect(volumeMm3 / 1000).toBeCloseTo(templateVolumeCm3(product, 5), 5);
    const stl = stlTriangles(templateStl(product, divided));
    expect(stl).toHaveLength(triangles.length);
    const vertices = stl.flat();
    expect(Math.max(...vertices.map((p) => p[2]))).toBe(40);
    expect(Math.max(...vertices.map((p) => p[1])) - Math.min(...vertices.map((p) => p[1]))).toBe(80);
    expect(configurationFeatureErrors(product, { ...base, template: { version: 1, compartments: 1 } })).not.toEqual([]);
    expect(configurationFeatureErrors(product, { ...base, template: { version: 2, compartments: 6 } })).not.toEqual([]);
    expect(configurationFeatureErrors(product, { ...base, dimensions: { widthMm: 20, depthMm: 16, heightMm: 8 } })).not.toEqual([]);
  });

  it('distinguishes measured lettering size and highlights anchors beyond the region', () => {
    const product = organizer();
    product.engraving.enabled = true;
    product.engravingRegion = { widthMm: 40, heightMm: 10, minLetterMm: 2, evidence: 'workshop test 12', blocking: true };
    const normal = { ...defaultCustomization(product), engravingText: 'ABCDEFGHIJ' };
    const small = { ...normal, dimensions: { widthMm: 50, depthMm: 40, heightMm: 20 } };
    expect(engravingFit(product, normal)[0].letterMm).toBeGreaterThan(engravingFit(product, small)[0].letterMm);
    product.decorationLayout = { text: { centerX: 95, centerY: 50, horizontalAlign: 'center', verticalAlign: 'middle' } };
    expect(engravingFit(product, normal)[0].outside).toBe(true);
    expect(configurationFeatureErrors(product, normal).some((error) => error.includes('lettering'))).toBe(true);
  });

  it('never turns unknown or safety-critical material requirements into a guarantee', () => {
    const product = organizer();
    expect(materialAdvice(product, { temperatureC: 20, outdoor: false, finish: '', safetyCritical: false }).outcome).toBe('needs review');
    product.materialProfile = { name: 'Reviewed PLA', reviewedAt: '2026-11-28', evidence: 'manufacturer datasheet', limitations: 'Decorative only',
      maxTemperatureC: 40, outdoor: false, finishes: ['matte'] };
    expect(materialAdvice(product, { temperatureC: 20, outdoor: false, finish: 'matte', safetyCritical: false }).outcome).toBe('suitable');
    expect(materialAdvice(product, { temperatureC: 20, outdoor: false, finish: 'unknown', safetyCritical: false }).outcome).toBe('needs review');
    expect(materialAdvice(product, { temperatureC: 45, outdoor: false, finish: '', safetyCritical: false }).outcome).toBe('unsuitable');
    expect(materialAdvice(product, { temperatureC: 20, outdoor: false, finish: '', safetyCritical: true }).outcome).toBe('needs review');
  });

  it('requires reciprocal reviewed component interfaces and equal approved scales', () => {
    const base = organizer(), lid = organizer();
    base.component = { family: 'bins', version: 1, role: 'base', compatibleRoles: ['lid'], minScale: 1, maxScale: 2, evidence: 'fit trial' };
    lid.component = { ...base.component, role: 'lid', compatibleRoles: ['base'] };
    expect(componentFit(base, base.model, lid, lid.model)).toEqual([]);
    expect(componentFit(base, base.model, lid, { widthMm: 200, depthMm: 160, heightMm: 80 })).not.toEqual([]);
    lid.component.version = 2;
    expect(componentFit(base, base.model, lid, lid.model)).not.toEqual([]);
  });

  it('accepts every proportional size rounded to 0.1 mm, including tall narrow models and their fitting parts', () => {
    const tall = { widthMm: 20.3, depthMm: 20.3, heightMm: 200 };
    const at = (model: typeof tall, scale: number) => ({ widthMm: Math.round(model.widthMm * scale * 10) / 10,
      depthMm: Math.round(model.depthMm * scale * 10) / 10, heightMm: Math.round(model.heightMm * scale * 10) / 10 });
    const base = organizer(), lid = organizer();
    base.model = { ...tall, volumeCm3: 1 };
    lid.model = { widthMm: 21.7, depthMm: 21.7, heightMm: 10, volumeCm3: 1 };
    base.component = { family: 'bins', version: 1, role: 'base', compatibleRoles: ['lid'], minScale: 0.5, maxScale: 2, evidence: 'fit trial' };
    lid.component = { ...base.component, role: 'lid', compatibleRoles: ['base'] };
    for (let percent = 50; percent <= 120; percent++) {
      expect(uniformDimensions(tall, at(tall, percent / 100)), `${percent}%`).toBe(true);
      expect(componentFit(base, at(tall, percent / 100), lid, at(lid.model, percent / 100)), `${percent}%`).toEqual([]);
    }
    expect(uniformDimensions(tall, { ...tall, heightMm: 199 })).toBe(false);
    expect(componentFit(base, at(tall, 1), lid, at(lid.model, 1.02))).not.toEqual([]);
  });

  it('blocks configured publication without rights evidence while preserving attestation meaning', () => {
    const product = organizer();
    product.published = true;
    product.rights = { required: true, designer: 'Designer', source: 'source', license: 'CC', version: '4', attribution: 'By Designer',
      authorizationEvidence: '', reviewed: false };
    expect(productFeatureErrors(product).some((error) => error.includes('rights review'))).toBe(true);
    product.rights.authorizationEvidence = 'signed authorization';
    product.rights.reviewed = true;
    expect(productFeatureErrors(product)).toEqual([]);
  });

  it('exports 100 mm at 0.1 m with an unnormalized, dimensioned GLB', () => {
    const product = organizer();
    const c = { ...defaultCustomization(product), template: { version: 2, compartments: 1 } };
    const glb = trueScaleGlb(organizerTriangles(product, c), c.dimensions);
    expect(glb.readUInt32LE(8)).toBe(glb.length);
    const length = glb.readUInt32LE(12);
    const json = JSON.parse(glb.subarray(20, 20 + length).toString());
    expect(json.accessors[0].max[0] - json.accessors[0].min[0]).toBeCloseTo(0.1, 8);
    expect(json.accessors[0].max[1]).toBeCloseTo(0.04, 8);
    expect(() => trueScaleGlb(organizerTriangles(product, c), { widthMm: 100, depthMm: 100, heightMm: 100 })).toThrow('cannot stretch');
    expect(() => stlTriangles(Buffer.from('solid invalid'))).toThrow('invalid geometry');
  });
});
