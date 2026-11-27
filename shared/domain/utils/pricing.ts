import type { ColorOption, Customization, Dimensions, PriceLine, Product, SurfaceCustomization } from '../types';
import { minUniformScale, scaleDimensions, scaledVolumeCm3 } from './sizing';
import { includedProductPlates, plateParts } from './meshPlates';
import { customizationSurfaces } from './customization';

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
  const smallest = sizePrice(product, scaleDimensions(product.model, minUniformScale(product.model)));
  const deltas = product.colors.map((c) => c.priceDelta);
  // Multi-color models can keep their file colors at no extra cost.
  const plates = includedProductPlates(product);
  const canKeepAllOriginal = plates.length > 0
    ? plates.every((plate) => plateParts(product, plate).length > 0)
    : Boolean(product.mesh?.parts.length);
  const cheapestColor = canKeepAllOriginal ? Math.min(0, ...deltas) : deltas.length ? Math.min(...deltas) : 0;
  return roundCents(smallest.amount + cheapestColor);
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
