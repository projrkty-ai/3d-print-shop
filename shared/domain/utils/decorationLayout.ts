import {
  EXTRUDED_DEPTH_MM, EXTRUDED_LINE_SPACING, EXTRUDED_POSITION_MAX_MM, EXTRUDED_SIZE_MM,
} from '../config';
import type { DecorationLayout, Dimensions, ExtrudedTextLayout, MeshPlate, Product, TextLayout, TextureLayout } from '../types';

export const DEFAULT_TEXT_LAYOUT: Readonly<TextLayout> = {
  centerX: 50, centerY: 50, horizontalAlign: 'center', verticalAlign: 'middle',
};
/**
 * Starting point for an administrator placement, and the area an unplaced texture fits into
 * (keeping its proportions): one picture on the front, never wrapping around the whole model.
 */
export const DEFAULT_TEXTURE_LAYOUT: Readonly<TextureLayout> = {
  centerX: 50, centerY: 50, width: 30, height: 60,
};

/** Starting values when the shop adds 3D lettering: upright on the front, sized to the model. */
export function defaultExtrudedTextLayout(model: Dimensions): ExtrudedTextLayout {
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    x: 0,
    y: round(-model.depthMm / 2),
    z: round(model.heightMm / 2),
    rotationDeg: 0,
    tiltDeg: 0,
    sizeMm: Math.min(EXTRUDED_SIZE_MM.max, Math.max(EXTRUDED_SIZE_MM.min, Math.round(model.heightMm * 0.12))),
    depthMm: 1.5,
    lineSpacing: 1.2,
    horizontalAlign: 'center',
    verticalAlign: 'middle',
    defaultText: '',
  };
}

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
  extrudedPosition: (axis: string, maxMm: number) => string;
  extrudedRotation: string;
  extrudedTilt: string;
  extrudedSize: (min: number, max: number) => string;
  extrudedDepth: (min: number, max: number) => string;
  extrudedSpacing: (min: number, max: number) => string;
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
  errors.push(...extrudedTextLayoutErrors(layout.extrudedText, labels));
  return errors;
}

function extrudedTextLayoutErrors(lettering: ExtrudedTextLayout | undefined, labels: LayoutValidationLabels): string[] {
  if (!lettering) return [];
  const errors: string[] = [];
  const within = (value: number, min: number, max: number) => Number.isFinite(value) && value >= min && value <= max;
  for (const axis of ['x', 'y', 'z'] as const) {
    if (!within(lettering[axis], -EXTRUDED_POSITION_MAX_MM, EXTRUDED_POSITION_MAX_MM)) {
      errors.push(labels.extrudedPosition(axis.toUpperCase(), EXTRUDED_POSITION_MAX_MM));
    }
  }
  if (!within(lettering.rotationDeg, -360, 360)) errors.push(labels.extrudedRotation);
  if (!within(lettering.tiltDeg, 0, 90)) errors.push(labels.extrudedTilt);
  if (!within(lettering.sizeMm, EXTRUDED_SIZE_MM.min, EXTRUDED_SIZE_MM.max)) {
    errors.push(labels.extrudedSize(EXTRUDED_SIZE_MM.min, EXTRUDED_SIZE_MM.max));
  }
  if (!within(lettering.depthMm, EXTRUDED_DEPTH_MM.min, EXTRUDED_DEPTH_MM.max)) {
    errors.push(labels.extrudedDepth(EXTRUDED_DEPTH_MM.min, EXTRUDED_DEPTH_MM.max));
  }
  if (!within(lettering.lineSpacing, EXTRUDED_LINE_SPACING.min, EXTRUDED_LINE_SPACING.max)) {
    errors.push(labels.extrudedSpacing(EXTRUDED_LINE_SPACING.min, EXTRUDED_LINE_SPACING.max));
  }
  if (!['left', 'center', 'right'].includes(lettering.horizontalAlign)) errors.push(labels.horizontalAlignment);
  if (!['top', 'middle', 'bottom'].includes(lettering.verticalAlign)) errors.push(labels.verticalAlignment);
  // The default text itself is checked by validateProduct, with the same rules as customer text.
  return errors;
}
