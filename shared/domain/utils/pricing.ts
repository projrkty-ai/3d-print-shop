import type { ColorOption, Customization, Dimensions, PriceLine, Product, SurfaceCustomization } from '../types';
import { minUniformScale, scaleDimensions, scaledVolumeCm3 } from './sizing';
import { includedProductPlates, plateParts } from './meshPlates';
import { customizationSurfaces } from './customization';
import { templateVolumeCm3 } from './productFeatures';

export const roundCents = (value: number) => Math.round(value * 100) / 100;

/**
 * Material rate: the part of the original-size price not covered by the fixed fee,
 * spread over the base model's volume. This keeps the original size at exactly the base price.
 */
export function pricePerCm3(product: Product): number {
  return (product.basePrice - product.fixedFee) / product.model.volumeCm3;
}

export interface SizePrice {
  volumeCm3: number;
  /** Fixed fee + material, rounded to cents. */
  amount: number;
}

/** Price of the bare print at the given size: fixed fee + material volume × rate. */
export function sizePrice(product: Product, dims: Dimensions): SizePrice {
  const volumeCm3 = scaledVolumeCm3(product.model, dims);
  // Same as volume × pricePerCm3, but dividing last keeps exact cases (e.g. 50% → $8.375) exact.
  const material = ((product.basePrice - product.fixedFee) * volumeCm3) / product.model.volumeCm3;
  return { volumeCm3, amount: roundCents(product.fixedFee + material) };
}

/** The filament the engraved letters are filled with, or null for plain engraving in the print color. */
export function engravingColor(product: Product, customization: SurfaceCustomization): ColorOption | null {
  const { enabled, colorChoice } = product.engraving;
  if (!enabled || !colorChoice || customization.engravingText.trim() === '') return null;
  return product.colors.find((c) => c.id === customization.engravingColorId) ?? null;
}

/** Lowest price a customer can pay for the product (smallest size, cheapest color choice). */
export function startingPrice(product: Product): number {
  const scale = Math.max(minUniformScale(product.model), product.template ? 0.8 / product.template.wallMm : 0);
  const smallest = sizePrice(product, scaleDimensions(product.model, scale));
  const deltas = product.colors.map((c) => c.priceDelta);
  const plates = includedProductPlates(product);
  const partCounts = plates.length > 0
    ? plates.map((plate) => plateParts(product, plate).length)
    : [product.mesh?.parts.length ?? 0];
  const bodySlots = partCounts.reduce((sum, count) => sum + Math.max(1, count), 0);
  const discounts = deltas.filter((delta) => delta < 0).sort((a, b) => a - b);
  const filamentPrice = (slots: number) => {
    if (discounts.length > 0) return discounts.slice(0, slots).reduce((sum, delta) => sum + delta, 0);
    // File colors are free; single-color surfaces must select at least one offered filament.
    return partCounts.includes(0) && deltas.length > 0 ? Math.min(...deltas) : 0;
  };
  let cheapest = filamentPrice(bodySlots);
  if (product.engraving.enabled && product.engraving.colorChoice) {
    cheapest = Math.min(cheapest,
      filamentPrice(bodySlots + partCounts.length) + product.engraving.price + product.engraving.colorPrice);
  }
  return roundCents(smallest.amount + cheapest);
}

export interface PriceBreakdown {
  lines: PriceLine[];
  unitPrice: number;
}

export interface PriceLabels {
  printSetLabel: (count: number, dimensions: string) => string;
  printLabel: (dimensions: string) => string;
  colorPriceLabel: (name: string) => string;
  formatDimensions: (dimensions: Dimensions) => string;
  describeSizePrice: (product: Product, price: SizePrice) => string;
  print: string;
  engraving: string;
  coloredEngraving: string;
  pictureTexture: string;
}

export function calculatePrice(product: Product, customization: Customization, labels: PriceLabels): PriceBreakdown {
  const print = sizePrice(product, customization.dimensions);
  if (product.template && customization.template) {
    const baseline = templateVolumeCm3(product, product.template.minCompartments);
    const ratio = templateVolumeCm3(product, customization.template.compartments) / baseline;
    print.volumeCm3 *= ratio;
    print.amount = roundCents(product.fixedFee + (product.basePrice - product.fixedFee)
      * scaledVolumeCm3(product.model, customization.dimensions) / product.model.volumeCm3 * ratio);
  }
  const plateCount = product.mesh?.selectedPlates.length ?? 0;
  const dimensions = labels.formatDimensions(customization.dimensions);
  const lines: PriceLine[] = [{
    label: plateCount > 1 ? labels.printSetLabel(plateCount, dimensions) : labels.printLabel(dimensions),
    amount: print.amount,
    note: labels.describeSizePrice(product, print),
  }];

  const surfaces = customizationSurfaces(product, customization);
  const usage = new Map<string, string[]>();
  const use = (colorId: string | undefined, user: string) => {
    if (colorId) usage.set(colorId, [...(usage.get(colorId) ?? []), user]);
  };
  for (const { plate, choices, parts } of surfaces) {
    const label = (name: string) => plate ? `${plate.name}: ${name}` : name;
    if (parts.length === 0) use(choices.colorId, label(labels.print));
    else parts.forEach((part) => use(choices.partColors[part.key], label(part.name)));
    use(engravingColor(product, choices)?.id, label(labels.engraving));
  }
  lines.push(...product.colors.flatMap((color) => {
    const users = usage.get(color.id);
    if (!users || color.priceDelta === 0) return [];
    const note = users.length === 1 && users[0] === labels.print ? undefined : users.join(', ');
    return [{ label: labels.colorPriceLabel(color.name), amount: color.priceDelta, ...(note && { note }) }];
  }));

  if (product.engraving.enabled && surfaces.some(({ choices }) => choices.engravingText.trim() !== '')) {
    lines.push({ label: labels.engraving, amount: product.engraving.price });
    const textColors = surfaces.flatMap(({ choices }) => {
      const color = engravingColor(product, choices);
      return color ? [color.name] : [];
    });
    if (textColors.length > 0 && product.engraving.colorPrice > 0) {
      lines.push({ label: labels.coloredEngraving, amount: product.engraving.colorPrice, note: [...new Set(textColors)].join(', ') });
    }
  }
  if (product.texture.enabled && surfaces.some(({ choices }) => choices.textureDataUrl)) {
    lines.push({ label: labels.pictureTexture, amount: product.texture.price });
  }
  return { lines, unitPrice: roundCents(lines.reduce((sum, line) => sum + line.amount, 0)) };
}
