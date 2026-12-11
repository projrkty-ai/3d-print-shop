import { t } from '../i18n';
import type { Product } from '../types';
import type { CustomizationRepair } from './customization';
import { surfaceSlicing } from './printVariants';

const fieldLabels: Record<string, () => string> = {
  plate: () => t("Plate"),
  dimensions: () => t("Size"),
  template: () => t("Compartments"),
  fitWith: () => t("Check fit with"),
  colorId: () => t("Color"),
  engravingText: () => t("Engraving"),
  engravingFont: () => t("Font"),
  engravingColorId: () => t("Text color"),
  textureDataUrl: () => t("Custom picture"),
  textureId: () => t("Shop texture"),
  extrudedText: () => t("3D lettering text"),
  extrudedSizeMm: () => t("Lettering size"),
  variantId: () => t("Print quality"),
};

/** What a repaired choice is called in the configurator. */
export function repairFieldLabel({ field }: CustomizationRepair): string {
  if (field.startsWith('partColors.')) return `${t("Color")} (${field.slice('partColors.'.length)})`;
  return fieldLabels[field]?.() ?? field;
}

/** A repaired value as customers know it; ids of options the shop removed have no name left to show. */
export function repairValueLabel(product: Product, { field, plateId }: CustomizationRepair, value: string | null): string {
  if (value === null || value === '') return '—';
  if (field === 'textureDataUrl') return t("Image");
  if (field === 'textureId') return product.texture.options?.find((option) => option.id === value)?.name ?? value;
  if (field === 'variantId') {
    const slicing = surfaceSlicing(product, plateId === null ? null : { id: Number(plateId) });
    return slicing?.variants.find((variant) => variant.id === value)?.label ?? value;
  }
  if (field === 'extrudedSizeMm') return `${value} mm`;
  return value;
}
