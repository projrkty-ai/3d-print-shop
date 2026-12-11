import type { Customization, Dimensions, EngravingRegion, Product, SurfaceCustomization } from '../types';
import { AXES, scaleRatios } from './sizing';
import { customizationSurfaces } from './customization';
import { engravingLines } from './engraving';
import { PRINT_MAX_MM, PRINT_MIN_MM } from '../config';

/** English source text; each application passes its own translator. */
export type ConfigurationFeatureMessage =
  | 'Choose a supported compartment count for the current template version.'
  | 'Parametric templates require proportional dimensions.'
  | 'Scaled template walls must be at least 0.8 mm thick.'
  | 'This product does not support a parametric template.'
  | 'lettering does not meet the workshop measurement rules.'
  | 'The referenced component changed or is no longer available. Review compatibility again.'
  | 'The workshop has not approved these component interfaces as compatible.'
  | 'These components need the same approved proportional scale.';

/** Problems an administrator must fix before saving or publishing. */
export type ProductFeatureMessage =
  | 'Engraving measurements require positive dimensions and workshop evidence.'
  | 'Organizer templates need valid bounded compartments, measurable walls, and no uploaded mesh.'
  | 'Material profiles require review date, evidence, limits and a finite temperature limit.'
  | 'Component interfaces require an evidenced version and valid scale range.'
  | 'Publication requires an explicit rights review with designer, source, license version and authorization evidence.';

export function templateVolumeCm3(product: Product, compartments: number): number {
  const template = product.template;
  if (!template) return product.model.volumeCm3;
  const { widthMm: w, depthMm: d, heightMm: h } = product.model;
  const t = template.wallMm;
  return (w * d * t + 2 * t * (w + d - 2 * t) * (h - t)
    + (compartments - 1) * t * (d - 2 * t) * (h - t)) / 1000;
}

export function engravingFit(product: Product, customization: Customization) {
  const ratios = scaleRatios(product.model, customization.dimensions);
  return customizationSurfaces(product, customization).flatMap(({ plate, choices }) => {
    const region = plate?.engravingRegion ?? product.engravingRegion;
    if (!region || !choices.engravingText.trim()) return [];
    return [{ plateId: plate?.id ?? null, name: plate?.name ?? product.name,
      ...measureEngraving(region, choices, ratios.widthMm, ratios.heightMm,
        (plate?.decorationLayout ?? product.decorationLayout)?.text, plate?.model ?? product.model) }];
  });
}

function measureEngraving(region: EngravingRegion, choices: SurfaceCustomization, sx: number, sy: number,
  anchor: { centerX: number; centerY: number } | undefined, model: Dimensions) {
  const lines = engravingLines(choices.engravingText);
  const width = region.widthMm * sx;
  const height = region.heightMm * sy;
  // Conservative character envelope, not a font-specific manufacturing guarantee.
  const letterMm = Math.min(height / (lines.length * 1.3),
    width / (Math.max(1, ...lines.map((line) => [...line].length)) * 0.8));
  const outside = !!anchor && (Math.abs((anchor.centerX - 50) / 100 * model.widthMm) > region.widthMm / 2
    || Math.abs((anchor.centerY - 50) / 100 * model.heightMm) > region.heightMm / 2);
  return { widthMm: width, heightMm: height, letterMm, minimumMm: region.minLetterMm,
    outside, tooSmall: letterMm < region.minLetterMm, blocking: region.blocking, evidence: region.evidence };
}

/** Sizes are rounded to 0.1 mm, so each side may be off by half of that (plus float noise). */
const ROUNDING_MM = 0.0501;

/**
 * Range of uniform scales that round to these dimensions, or null when no single scale does.
 * Comparing against one axis' scale would magnify that axis' rounding on tall, narrow models.
 */
function uniformScaleRange(model: Dimensions, dimensions: Dimensions): { min: number; max: number } | null {
  if (AXES.some((axis) => !Number.isFinite(dimensions[axis]) || dimensions[axis] <= 0)) return null;
  const min = Math.max(...AXES.map((axis) => (dimensions[axis] - ROUNDING_MM) / model[axis]));
  const max = Math.min(...AXES.map((axis) => (dimensions[axis] + ROUNDING_MM) / model[axis]));
  return min <= max ? { min, max } : null;
}

export function uniformDimensions(model: Dimensions, dimensions: Dimensions): boolean {
  return uniformScaleRange(model, dimensions) !== null;
}

export function componentFit(product: Product, dimensions: Dimensions, other: Product, otherDimensions: Dimensions,
  translate: (message: ConfigurationFeatureMessage) => string = (message) => message): string[] {
  const a = product.component;
  const b = other.component;
  if (!a || !b || a.family !== b.family || a.version !== b.version
    || !a.compatibleRoles.includes(b.role) || !b.compatibleRoles.includes(a.role)) {
    return [translate('The workshop has not approved these component interfaces as compatible.')];
  }
  const scale = uniformScaleRange(product.model, dimensions);
  const otherScale = uniformScaleRange(other.model, otherDimensions);
  if (!scale || !otherScale
    || [dimensions, otherDimensions].some((dims) => AXES.some((axis) => dims[axis] < PRINT_MIN_MM || dims[axis] > PRINT_MAX_MM))
    // One scale must satisfy both parts and both approved ranges.
    || Math.max(scale.min, otherScale.min, a.minScale, b.minScale)
      > Math.min(scale.max, otherScale.max, a.maxScale, b.maxScale)) {
    return [translate('These components need the same approved proportional scale.')];
  }
  return [];
}

export function configurationFeatureErrors(product: Product, customization: Customization, products?: Map<string, Product>,
  translate: (message: ConfigurationFeatureMessage) => string = (message) => message): string[] {
  const errors: string[] = [];
  if (product.template) {
    const selection = customization.template;
    if (!selection || selection.version !== product.template.version || !Number.isInteger(selection.compartments)
      || selection.compartments < product.template.minCompartments || selection.compartments > product.template.maxCompartments) {
      errors.push(translate('Choose a supported compartment count for the current template version.'));
    }
    if (!uniformDimensions(product.model, customization.dimensions)) errors.push(translate('Parametric templates require proportional dimensions.'));
    if (product.template.wallMm * customization.dimensions.widthMm / product.model.widthMm < 0.8) {
      errors.push(translate('Scaled template walls must be at least 0.8 mm thick.'));
    }
  } else if (customization.template) errors.push(translate('This product does not support a parametric template.'));
  for (const fit of engravingFit(product, customization)) {
    if (fit.blocking && (fit.tooSmall || fit.outside)) errors.push(`${fit.name}: ${translate('lettering does not meet the workshop measurement rules.')}`);
  }
  if (customization.fitWith && products) {
    const other = products.get(customization.fitWith.productId);
    if (!other?.published || (other.revision ?? 1) !== customization.fitWith.revision) {
      errors.push(translate('The referenced component changed or is no longer available. Review compatibility again.'));
    } else errors.push(...componentFit(product, customization.dimensions, other, customization.fitWith.dimensions, translate));
  }
  return errors;
}

export function productFeatureErrors(product: Product, translate: (message: ProductFeatureMessage) => string = (message) => message): string[] {
  const errors: string[] = [];
  for (const region of [product.engravingRegion, ...(product.mesh?.plates.map((plate) => plate.engravingRegion) ?? [])]) {
    if (region && (![region.widthMm, region.heightMm, region.minLetterMm].every((n) => Number.isFinite(n) && n > 0)
      || !region.evidence.trim())) errors.push(translate('Engraving measurements require positive dimensions and workshop evidence.'));
  }
  const template = product.template;
  if (template && (product.mesh || template.kind !== 'organizer' || !Number.isInteger(template.version) || template.version < 1
    || !Number.isInteger(template.minCompartments) || !Number.isInteger(template.maxCompartments)
    || template.minCompartments < 1 || template.maxCompartments > 20 || template.minCompartments > template.maxCompartments
    || !Number.isFinite(template.wallMm) || template.wallMm < 0.8
    || product.model.widthMm / template.maxCompartments <= template.wallMm * 2
    || product.model.depthMm <= template.wallMm * 2 || product.model.heightMm <= template.wallMm)) {
    errors.push(translate('Organizer templates need valid bounded compartments, measurable walls, and no uploaded mesh.'));
  }
  const profile = product.materialProfile;
  if (profile && (!profile.evidence.trim() || !profile.limitations.trim() || !profile.name.trim()
    || !Number.isFinite(profile.maxTemperatureC) || !Number.isFinite(Date.parse(profile.reviewedAt)))) {
    errors.push(translate('Material profiles require review date, evidence, limits and a finite temperature limit.'));
  }
  const component = product.component;
  if (component && (!component.family.trim() || !component.evidence.trim() || !Number.isInteger(component.version)
    || component.version < 1 || !Number.isFinite(component.minScale) || !Number.isFinite(component.maxScale)
    || component.minScale <= 0 || component.maxScale < component.minScale)) errors.push(translate('Component interfaces require an evidenced version and valid scale range.'));
  const rights = product.rights;
  if (product.published && rights?.required && (!rights.reviewed || !rights.designer.trim() || !rights.source.trim()
    || !rights.license.trim() || !rights.version.trim() || !rights.authorizationEvidence.trim())) {
    errors.push(translate('Publication requires an explicit rights review with designer, source, license version and authorization evidence.'));
  }
  return errors;
}

export function materialAdvice(product: Product, use: { temperatureC: number | null; outdoor: boolean; finish: string; safetyCritical: boolean }) {
  const profile = product.materialProfile;
  if (!profile || use.temperatureC === null || !Number.isFinite(use.temperatureC) || use.safetyCritical) {
    return { outcome: 'needs review', reason: 'Unknown or safety-critical requirements require workshop review; no medical, food-contact or load-bearing guarantee.' } as const;
  }
  if (use.finish && !profile.finishes.includes(use.finish)) {
    return { outcome: 'needs review', reason: 'Unknown or safety-critical requirements require workshop review; no medical, food-contact or load-bearing guarantee.' } as const;
  }
  if (use.temperatureC > profile.maxTemperatureC || (use.outdoor && !profile.outdoor)) {
    return { outcome: 'unsuitable', reason: 'The requested environment or finish exceeds the shop-reviewed profile.' } as const;
  }
  return { outcome: 'suitable', reason: 'The requested conditions are within the reviewed profile, subject to its stated limitations.' } as const;
}
