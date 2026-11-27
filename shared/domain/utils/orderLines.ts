import type { AppearanceSummary, CartItem, Customization, DecorationLayout, Dimensions, MeshPart, Product, SurfaceCustomization } from '../types';
import { engravingColor } from './pricing';
import { customizationSurfaces } from './customization';
import { decorationLayoutFor } from './decorationLayout';

export type ConfigurationSummary = Pick<CartItem, 'sizeLabel' | 'colorName' | 'colorHex' | 'parts' | 'plates' | 'engravingColor' | 'decorationLayout'>;

export interface ConfigurationLabels {
  formatDimensions: (dimensions: Dimensions) => string;
  original: string;
  multiColor: string;
}

/**
 * Readable snapshot of a configured product, stored with cart items and orders so they
 * stay understandable even if the product is later edited or deleted.
 * Expects a customization already passed through `normalizeCustomization`.
 */
export function summarizeConfiguration(product: Product, customization: Customization, labels: ConfigurationLabels): ConfigurationSummary {
  const surfaces = customizationSurfaces(product, customization);
  const appearances = surfaces.map(({ choices, parts, plate }) => summarizeAppearance(product, choices, parts, labels, decorationLayoutFor(product, plate)));
  const plates = surfaces.flatMap(({ plate }, i) => plate
    ? [{ id: plate.id, name: plate.name, objectCount: plate.objectCount, appearance: appearances[i] }]
    : []);
  return {
    ...appearances[0],
    sizeLabel: labels.formatDimensions(customization.dimensions),
    ...(plates.length > 0 && { plates }),
  };
}

function summarizeAppearance(product: Product, customization: SurfaceCustomization, parts: MeshPart[], labels: ConfigurationLabels, layout?: DecorationLayout): AppearanceSummary {
  const textColor = engravingColor(product, customization);
  const common = {
    ...(textColor && { engravingColor: { name: textColor.name, hex: textColor.hex } }),
    ...(layout && { decorationLayout: structuredClone(layout) }),
  };
  if (parts.length > 0) {
    const choices = parts.map((part) => {
      const filament = product.colors.find((c) => c.id === customization.partColors[part.key]);
      return { name: part.name, colorName: filament?.name ?? labels.original, colorHex: filament?.hex ?? part.fileColor };
    });
    return { ...common, colorName: labels.multiColor, colorHex: choices[0].colorHex, parts: choices };
  }

  const color = product.colors.find((c) => c.id === customization.colorId) ?? product.colors[0];
  return { ...common, colorName: color.name, colorHex: color.hex };
}
