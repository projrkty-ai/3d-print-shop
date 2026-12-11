import {
  ENGRAVING_ALLOWED, EXTRUDED_TEXT_ALLOWED, EXTRUDED_TEXT_MAX_LENGTH, EXTRUDED_TEXT_MAX_LINES,
  MAX_ENGRAVING_LINES, PRINT_MAX_MM, PRINT_MIN_MM,
} from '../config';
import type { Customization, DecorationLayout, Dimensions, EngravingLimits, Product } from '../types';
import { engravingCharCount, engravingLines } from './engraving';
import { AXES, type Axis } from './sizing';
import { allowsCustomTexture, customizationSurfaces, extrudedTextChoice, textureOption } from './customization';
import { decorationLayoutFor } from './decorationLayout';
import { startingPrice } from './pricing';
import { productFeatureErrors, type ProductFeatureMessage } from './productFeatures';

export interface ValidationLabels {
  axisLabels: Record<Axis, string>;
  decorationLayoutErrors: (layout: DecorationLayout | undefined) => string[];
  scalingErrors: (product: Product) => string[];
  slicingErrors: (product: Product) => string[];
  productFeatureError: (message: ProductFeatureMessage) => string;
  modelDimensionError: (label: string, min: number, max: number) => string;
  modelVolumeError: (volume: number, box: number) => string;
  colorNameError: (index: number) => string;
  colorHexError: (name: string, hex: string) => string;
  colorPriceError: (name: string) => string;
  colorPartNameError: (index: number) => string;
  engravingMaxLinesError: (max: number) => string;
  engravingLinesError: (max: number) => string;
  engravingLengthError: (max: number) => string;
  nameRequired: string;
  basePrice: string;
  productionDays: string;
  fixedFee: string;
  excessiveFee: string;
  modelVolume: string;
  addColor: string;
  duplicateColorIds: string;
  duplicatePlateIds: string;
  duplicatePartKeys: string;
  negativeConfigurationPrice: string;
  invalidPlateMeasurements: string;
  choosePlates: string;
  engravingLength: string;
  engravingPrice: string;
  engravingFont: string;
  coloredPrice: string;
  texturePrice: string;
  singleLine: string;
  engravingCharacters: string;
  textureName: (index: number) => string;
  textureImage: (name: string) => string;
  textureIds: string;
  textureSource: string;
  textureUnavailable: string;
  customTextureUnavailable: string;
  extrudedDefault: string;
  extrudedLines: (max: number) => string;
  extrudedLength: (max: number) => string;
  extrudedCharacters: string;
}

/**
 * Largest volume a box of these dimensions can hold, allowing for how measurements are stored:
 * sides rounded to 0.1 mm and volume to 0.1 cm³. Without it, solid blocks are rejected at random.
 */
const maxVolumeCm3 = (model: Dimensions, count = 1) =>
  ((model.widthMm + 0.05) * (model.depthMm + 0.05) * (model.heightMm + 0.05) / 1000 + 0.05) * count + 1e-9;

export function createValidation(labels: ValidationLabels) {
  const HEX_COLOR = /^#[0-9a-f]{6}$/i;

  const isNonNegative = (n: number) => Number.isFinite(n) && n >= 0;

  function customizationEngravingErrors(product: Product, customization: Customization) {
    if (!product.engraving.enabled) return [];
    return customizationSurfaces(product, customization).flatMap(({ plate, choices }) => {
      const message = validateEngraving(choices.engravingText, product.engraving);
      return message ? [{ plateId: plate?.id ?? null, message: plate ? `${plate.name}: ${message}` : message }] : [];
    });
  }

  /** Problems with the effective 3D lettering of each surface (the customer's text, or the unchanged suggestion). */
  function customizationExtrudedTextErrors(product: Product, customization: Customization) {
    return customizationSurfaces(product, customization).flatMap(({ plate, choices }) => {
      const choice = extrudedTextChoice(decorationLayoutFor(product, plate), choices);
      const message = choice && validateExtrudedText(choice.text);
      return message ? [{ plateId: plate?.id ?? null, message: plate ? `${plate.name}: ${message}` : message }] : [];
    });
  }

  /**
   * Texture choices the product no longer accepts, e.g. a shop texture the admin removed after the
   * customer added the item to the cart. Reported instead of silently printing without the texture.
   * Expects the customization as sent, before `normalizeCustomization` repairs it.
   */
  function customizationTextureErrors(product: Product, customization: Customization) {
    return customizationSurfaces(product, customization).flatMap(({ plate, choices }) => {
      // As sent, a plate may be missing; it then gets the default appearance, without a texture.
      const message = choices?.textureId && !textureOption(product, choices.textureId)
        ? labels.textureUnavailable
        : !choices?.textureId && choices?.textureDataUrl && !allowsCustomTexture(product)
          ? labels.customTextureUnavailable
          : null;
      return message ? [{ plateId: plate?.id ?? null, message: plate ? `${plate.name}: ${message}` : message }] : [];
    });
  }

  function layoutErrors(layout: DecorationLayout | undefined): string[] {
    const errors = [...labels.decorationLayoutErrors(layout)];
    const message = layout?.extrudedText && validateExtrudedText(layout.extrudedText.defaultText);
    if (message) errors.push(`${labels.extrudedDefault} ${message}`);
    return errors;
  }

  /** Returns a list of human-readable problems; empty when the product can be saved. */
  function validateProduct(product: Product): string[] {
    const errors: string[] = productFeatureErrors(product, labels.productFeatureError);
    errors.push(...layoutErrors(product.decorationLayout));
    product.mesh?.plates.forEach((plate) => {
      errors.push(...layoutErrors(plate.decorationLayout).map((message) => `${plate.name}: ${message}`));
    });

    if (!product.name.trim()) errors.push(labels.nameRequired);
    if (!isNonNegative(product.basePrice)) errors.push(labels.basePrice);
    if (!Number.isInteger(product.productionDays) || product.productionDays < 0) {
      errors.push(labels.productionDays);
    }

    if (!isNonNegative(product.fixedFee)) {
      errors.push(labels.fixedFee);
    } else if (product.fixedFee > product.basePrice) {
      errors.push(labels.excessiveFee);
    }

    const { model } = product;
    let dimensionsValid = true;
    for (const axis of AXES) {
      const value = model[axis];
      if (!Number.isFinite(value) || value < PRINT_MIN_MM || value > PRINT_MAX_MM) {
        dimensionsValid = false;
        errors.push(
          labels.modelDimensionError(labels.axisLabels[axis], PRINT_MIN_MM, PRINT_MAX_MM),
        );
      }
    }
    if (!Number.isFinite(model.volumeCm3) || model.volumeCm3 <= 0) {
      errors.push(labels.modelVolume);
    } else if (dimensionsValid) {
      // A solid block filling the bounding box is the most a model can contain; more means a unit mix-up (mm³ vs cm³).
      const plateCount = product.mesh ? Math.max(1, product.mesh.selectedPlates.length) : 1;
      const boundingBoxCm3 = (model.widthMm * model.depthMm * model.heightMm * plateCount) / 1000;
      if (model.volumeCm3 > maxVolumeCm3(model, plateCount)) {
        errors.push(
          labels.modelVolumeError(model.volumeCm3, boundingBoxCm3),
        );
      }
    }

    if (product.colors.length === 0) errors.push(labels.addColor);
    if (new Set(product.colors.map((color) => color.id)).size !== product.colors.length) {
      errors.push(labels.duplicateColorIds);
    }
    product.colors.forEach((color, i) => {
      const name = color.name.trim() || `#${i + 1}`;
      if (!color.name.trim()) errors.push(labels.colorNameError(i + 1));
      if (!HEX_COLOR.test(color.hex)) errors.push(labels.colorHexError(name, color.hex));
      if (!Number.isFinite(color.priceDelta)) errors.push(labels.colorPriceError(name));
    });
    if (dimensionsValid && model.volumeCm3 > 0 && Number.isFinite(model.volumeCm3)
      && isNonNegative(product.basePrice) && isNonNegative(product.fixedFee)
      && product.colors.every((color) => Number.isFinite(color.priceDelta))
      && startingPrice(product) < 0) {
      errors.push(labels.negativeConfigurationPrice);
    }

    const { mesh } = product;
    if (mesh) {
      if (new Set(mesh.plates.map((plate) => plate.id)).size !== mesh.plates.length) {
        errors.push(labels.duplicatePlateIds);
      }
      for (const parts of [mesh.parts, ...mesh.plates.map((plate) => plate.parts)]) {
        if (new Set(parts.map((part) => part.key)).size !== parts.length) {
          errors.push(labels.duplicatePartKeys);
          break;
        }
      }
      for (const plate of mesh.plates.filter((plate) => mesh.selectedPlates.includes(plate.id))) {
        if (!plate.model) continue;
        const model = plate.model;
        if (AXES.some((axis) => !Number.isFinite(model[axis]) || model[axis] <= 0 || model[axis] > PRINT_MAX_MM)
          || !Number.isFinite(model.volumeCm3) || model.volumeCm3 <= 0 || model.volumeCm3 > maxVolumeCm3(model)) {
          errors.push(`${plate.name}: ${labels.invalidPlateMeasurements}`);
        }
      }
      const ids = mesh.selectedPlates;
      if (
        (mesh.plates.length > 0 && ids.length === 0) ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !mesh.plates.some((plate) => plate.id === id))
      ) {
        errors.push(labels.choosePlates);
      }
    }

    product.mesh?.parts.forEach((part, i) => {
      if (!part.name.trim()) errors.push(labels.colorPartNameError(i + 1));
    });

    if (product.engraving.enabled) {
      const { maxLength, price, fonts } = product.engraving;
      if (!Number.isInteger(maxLength) || maxLength < 1) {
        errors.push(labels.engravingLength);
      }
      const { maxLines } = product.engraving;
      if (!Number.isInteger(maxLines) || maxLines < 1 || maxLines > MAX_ENGRAVING_LINES) {
        errors.push(labels.engravingMaxLinesError(MAX_ENGRAVING_LINES));
      }
      if (!isNonNegative(price)) errors.push(labels.engravingPrice);
      if (fonts.length === 0) errors.push(labels.engravingFont);
      if (product.engraving.colorChoice && !isNonNegative(product.engraving.colorPrice)) {
        errors.push(labels.coloredPrice);
      }
    }

    if (product.texture.enabled && !isNonNegative(product.texture.price)) {
      errors.push(labels.texturePrice);
    }
    const textureOptions = product.texture.options ?? [];
    textureOptions.forEach((option, i) => {
      if (!option.name.trim()) errors.push(labels.textureName(i + 1));
      if (!option.url.trim()) errors.push(labels.textureImage(option.name.trim() || `#${i + 1}`));
    });
    if (new Set(textureOptions.map((option) => option.id)).size !== textureOptions.length) errors.push(labels.textureIds);
    if (product.texture.enabled && product.texture.allowCustom === false && textureOptions.length === 0) {
      errors.push(labels.textureSource);
    }

    errors.push(...labels.scalingErrors(product), ...labels.slicingErrors(product));

    return errors;
  }

  /** Returns an error message for 3D lettering text, or null if it is acceptable. */
  function validateExtrudedText(text: string): string | null {
    const lines = engravingLines(text);
    if (lines.length > EXTRUDED_TEXT_MAX_LINES) return labels.extrudedLines(EXTRUDED_TEXT_MAX_LINES);
    if (engravingCharCount(lines.join('\n')) > EXTRUDED_TEXT_MAX_LENGTH) return labels.extrudedLength(EXTRUDED_TEXT_MAX_LENGTH);
    if (!lines.every((line) => EXTRUDED_TEXT_ALLOWED.test(line))) return labels.extrudedCharacters;
    return null;
  }

  /** Returns an error message for engraving text, or null if it is acceptable. */
  function validateEngraving(text: string, { maxLength, maxLines }: EngravingLimits): string | null {
    const lines = engravingLines(text);
    if (lines.length > maxLines) {
      return maxLines === 1
        ? labels.singleLine
        : labels.engravingLinesError(maxLines);
    }
    if (engravingCharCount(lines.join('\n')) > maxLength) {
      return labels.engravingLengthError(maxLength);
    }
    if (!lines.every((line) => ENGRAVING_ALLOWED.test(line))) {
      return labels.engravingCharacters;
    }
    return null;
  }

  return {
    customizationEngravingErrors, customizationExtrudedTextErrors, customizationTextureErrors,
    validateProduct, validateEngraving, validateExtrudedText,
  };
}
