import type { AppearanceSummary, Product, SurfaceCustomization } from '@app/types';
import { configuredItemSurfaces, extrudedTextChoice, type ConfiguredItem } from '@app/utils/customization';
import type { ConfiguredModel, ConfiguredSurface } from '@app/utils/modelThumbnail';
import { orderedTextureUrl } from '@app/utils/texture';

/**
 * Part key → color as ordered. Snapshots record each part's key; for older ones, the product's
 * current filament colors stand in for the chosen filaments.
 */
function orderedPartColors(appearance: AppearanceSummary, choices: SurfaceCustomization, product: Product) {
  if (appearance.parts?.length && appearance.parts.every((part) => part.key)) {
    return Object.fromEntries(appearance.parts.map((part) => [part.key!, part.colorHex]));
  }
  return Object.fromEntries(Object.entries(choices.partColors ?? {}).flatMap(([key, colorId]) => {
    const color = product.colors.find((option) => option.id === colorId);
    return color ? [[key, color.hex]] : [];
  }));
}

/**
 * What to draw for an ordered or carted item. Colors, text, placement and texture come from the
 * item's own snapshot; only the 3D geometry comes from the product, which must still exist.
 */
export function configuredSurfaces(item: ConfiguredItem, product: Product): (ConfiguredSurface & { name: string | null })[] {
  return configuredItemSurfaces(item).map(({ plate, appearance, choices }) => {
    const model = plate ? product.mesh?.plates.find((candidate) => candidate.id === plate.id)?.model : undefined;
    const lettering = extrudedTextChoice(appearance.decorationLayout, choices);
    return {
      name: plate?.name ?? null,
      plate: plate && product.mesh ? plate.id : null,
      color: appearance.colorHex,
      partColors: orderedPartColors(appearance, choices, product),
      engravingText: choices.engravingText ?? '',
      engravingFont: choices.engravingFont ?? 'Arial',
      engravingColor: choices.engravingText?.trim() ? appearance.engravingColor?.hex ?? null : null,
      textureUrl: orderedTextureUrl(appearance, choices),
      layout: appearance.decorationLayout,
      extrudedText: lettering && {
        layout: lettering.lettering, text: lettering.text, sizeMm: lettering.sizeMm, modelMm: model ?? product.model,
      },
      ...(model && { sizeMm: Math.max(model.widthMm, model.depthMm, model.heightMm) }),
    };
  });
}

export function configuredModel(item: ConfiguredItem, product: Product): ConfiguredModel {
  return {
    shape: product.shape,
    mesh: product.mesh ? { url: product.mesh.url, plates: product.mesh.selectedPlates } : null,
    surfaces: configuredSurfaces(item, product).map(({ name: _name, ...surface }) => surface),
  };
}
