import { PRINT_MATERIALS } from '../types';
import type {
  CatalogPricing, ColorOption, Customization, Dimensions, PriceLine, PricingSettings, PrintMaterial, Product, SurfaceCustomization,
} from '../types';
import { scaleDimensions, scaledVolumeCm3 } from './sizing';
import { printScale, scaleRange } from './scaling';
import { includedProductPlates, plateParts } from './meshPlates';
import { customizationSurfaces, defaultCustomization, textureOption } from './customization';
import { chosenVariant, offeredVariants, surfaceSlicing, usesVariantPricing, variantPriceAt } from './printVariants';
import { templateVolumeCm3 } from './productFeatures';

export const roundCents = (value: number) => Math.round(value * 100) / 100;

/** Used until the admin saves the shop's own rates. */
export const DEFAULT_PRICING: PricingSettings = {
  hourlyRate: 2,
  handlingFee: 5,
  filamentPricePerKg: { PLA: 25, PETG: 28, ABS: 26, ASA: 32, TPU: 40, resin: 60 },
  updatedAt: null,
};

/** Estimates: 1.3 g/cm³ density, 30% printed volume, 20 g/hour throughput. */
export function catalogPricing(settings: PricingSettings): CatalogPricing {
  const gramsPerCm3 = 1.3 * 0.3;
  return {
    ratesPerCm3: Object.fromEntries(PRINT_MATERIALS.map((material) => [
      material, gramsPerCm3 / 20 * settings.hourlyRate + gramsPerCm3 / 1000 * settings.filamentPricePerKg[material],
    ])) as CatalogPricing['ratesPerCm3'],
    handlingFee: settings.handlingFee,
    updatedAt: settings.updatedAt,
    hourlyRate: settings.hourlyRate,
    filamentPricePerKg: { ...settings.filamentPricePerKg },
  };
}

/** Catalog rates as customers receive them: without the shop's hourly and per-kilogram rates. */
export function publicCatalogPricing({ hourlyRate: _hourly, filamentPricePerKg: _perKg, ...pricing }: CatalogPricing): CatalogPricing {
  return pricing;
}

/** Free-text names like "PLA+ (multi-color)" map to standard materials; unknown names use PLA. */
export function catalogMaterial(name: string): PrintMaterial {
  return PRINT_MATERIALS.find((material) => new RegExp(`\\b${material}\\b`, 'i').test(name)) ?? 'PLA';
}

/**
 * Current catalog rate, or the legacy base price minus fixed fee divided by original volume.
 */
export function pricePerCm3(product: Product): number {
  if (product.catalogPricing) return product.catalogPricing.ratesPerCm3[catalogMaterial(product.material)];
  return (product.basePrice - product.fixedFee) / product.model.volumeCm3;
}

export interface SizePrice {
  volumeCm3: number;
  /** Rounded print price, excluding order handling for dynamic catalog products. */
  amount: number;
  /** Sliced pricing: the print variant of every priced plate (or of the model) and its price at this size. */
  variants?: { plate: string | null; label: string; price: number }[];
  /** Uniform scale of the print (1 = original size). */
  scale?: number;
}

/**
 * Bare print at the selected volume; only legacy products include a per-print fixed fee.
 * Products with sliced print variants cost the chosen variants' prices at the print's scale,
 * interpolated between the scales they were sliced at (the default variants when no
 * customization is given).
 */
export function sizePrice(product: Product, dims: Dimensions, customization?: Customization): SizePrice {
  const volumeCm3 = scaledVolumeCm3(product.model, dims);
  if (usesVariantPricing(product)) {
    const scale = printScale(product, dims);
    const variants = customizationSurfaces(product, customization ?? defaultCustomization(product)).map(({ plate, choices }) => {
      const variant = chosenVariant(product, plate, choices);
      const price = variant ? variantPriceAt(product, plate?.id ?? null, variant, scale) ?? 0 : 0;
      return { plate: plate?.name ?? null, label: variant?.label ?? '', price: roundCents(price) };
    });
    return { volumeCm3, amount: roundCents(variants.reduce((sum, variant) => sum + variant.price, 0)), variants, scale };
  }
  if (product.catalogPricing) return { volumeCm3, amount: roundCents(volumeCm3 * pricePerCm3(product)) };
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

/** Price of the bare print with the cheapest offered variants (or by volume) at this size. */
function cheapestPrint(product: Product, dims: Dimensions): number {
  if (!usesVariantPricing(product)) return sizePrice(product, dims).amount;
  const scale = printScale(product, dims);
  return customizationSurfaces(product, defaultCustomization(product)).reduce((sum, { plate }) => {
    const prices = offeredVariants(surfaceSlicing(product, plate))
      .map((variant) => roundCents(variantPriceAt(product, plate?.id ?? null, variant, scale) ?? 0));
    return sum + Math.min(...prices);
  }, 0);
}

/** Lowest price a customer can pay for the product (smallest size, cheapest variants and colors). */
export function startingPrice(product: Product): number {
  const scale = Math.max(scaleRange(product).min, product.template ? 0.8 / product.template.wallMm : 0);
  const smallest = cheapestPrint(product, scaleDimensions(product.model, scale));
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
  return roundCents(smallest + cheapest);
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
  /** Names a customer's own picture next to shop textures in the price note. */
  customPicture: string;
}

export function calculatePrice(product: Product, customization: Customization, labels: PriceLabels): PriceBreakdown {
  const print = sizePrice(product, customization.dimensions, customization);
  if (product.template && customization.template) {
    const baseline = templateVolumeCm3(product, product.template.minCompartments);
    const ratio = templateVolumeCm3(product, customization.template.compartments) / baseline;
    print.volumeCm3 *= ratio;
    print.amount = product.catalogPricing
      ? roundCents(print.volumeCm3 * pricePerCm3(product))
      : roundCents(product.fixedFee + (product.basePrice - product.fixedFee)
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
  const textures = surfaces.flatMap(({ choices }) => {
    const option = textureOption(product, choices.textureId);
    return option ? [{ name: option.name, library: true }]
      : product.texture.enabled && choices.textureDataUrl ? [{ name: labels.customPicture, library: false }] : [];
  });
  if (textures.length > 0) {
    // Name the chosen shop textures; a set with only uploaded pictures keeps a plain line.
    const note = textures.some(({ library }) => library) ? [...new Set(textures.map(({ name }) => name))].join(', ') : undefined;
    lines.push({ label: labels.pictureTexture, amount: product.texture.price, ...(note && { note }) });
  }
  return { lines, unitPrice: roundCents(lines.reduce((sum, line) => sum + line.amount, 0)) };
}
