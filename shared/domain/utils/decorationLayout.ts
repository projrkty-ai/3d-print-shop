import type { DecorationLayout, MeshPlate, Product, TextLayout, TextureLayout } from '../types';

export const DEFAULT_TEXT_LAYOUT: Readonly<TextLayout> = {
  centerX: 50, centerY: 50, horizontalAlign: 'center', verticalAlign: 'middle',
};
export const DEFAULT_TEXTURE_LAYOUT: Readonly<TextureLayout> = {
  centerX: 50, centerY: 50, width: 100, height: 100,
};

export function decorationLayoutFor(product: Product, plate?: MeshPlate | null): DecorationLayout | undefined {
  return plate ? plate.decorationLayout : product.decorationLayout;
}

export interface LayoutValidationLabels {
  text: string;
  texture: string;
  horizontalAlignment: string;
  verticalAlignment: string;
  layoutPositionError: (label: string, axis: 'centerX' | 'centerY') => string;
  textureDimensionError: (axis: 'width' | 'height') => string;
}

export function decorationLayoutErrors(layout: DecorationLayout | undefined, labels: LayoutValidationLabels): string[] {
  if (!layout) return [];
  const errors: string[] = [];
  const point = (value: { centerX: number; centerY: number }, label: string) => {
    for (const axis of ['centerX', 'centerY'] as const) {
      if (!Number.isFinite(value[axis]) || value[axis] < 0 || value[axis] > 100) {
        errors.push(labels.layoutPositionError(label, axis));
      }
    }
  };
  if (layout.text) {
    point(layout.text, labels.text);
    if (!['left', 'center', 'right'].includes(layout.text.horizontalAlign)) errors.push(labels.horizontalAlignment);
    if (!['top', 'middle', 'bottom'].includes(layout.text.verticalAlign)) errors.push(labels.verticalAlignment);
  }
  if (layout.texture) {
    point(layout.texture, labels.texture);
    for (const axis of ['width', 'height'] as const) {
      const value = layout.texture[axis];
      if (!Number.isFinite(value) || value < 1 || value > 100) errors.push(labels.textureDimensionError(axis));
    }
  }
  return errors;
}
