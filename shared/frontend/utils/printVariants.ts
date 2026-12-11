import { slicingErrors as sharedSlicingErrors } from '../../domain/utils/printVariants';
export {
  SLICING_LIMITS, chosenVariant, interpolatePrice, measurementsPrice, offeredVariants, publicSlicing, summarizeVariant, surfaceSlicing,
  usesVariantPricing, variantOriginalPrice, variantPriceAt, variantPriceKey, variantPricePoints, variantPrices, variantScalePrices,
} from '../../domain/utils/printVariants';
import {
  slicingDefault, slicingDuplicatePlate, slicingIncomplete, slicingVariantCount, slicingVariantIds, variantLabelError, variantScaleMissing,
} from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import type { Product } from '@app/types';
import { formatScale } from '@app/utils/scaling';

/** Problems with the product's slicing setup (part of `validateProduct`). */
export const slicingErrors = (product: Product) => sharedSlicingErrors(product, {
  formatScale,
  wholeModel: t("Model"),
  slicingNeedsModel: t("Print variants need a 3D model file."),
  slicingTemplate: t("Parametric templates are priced by volume and cannot have print variants."),
  slicingPlate: t("Print variants refer to a plate that is not in the model file."),
  slicingDuplicatePlate, slicingVariantCount, slicingVariantIds, slicingDefault, slicingIncomplete,
  variantLabel: variantLabelError,
  variantNozzle: t("nozzle and layer height must be greater than 0."),
  variantMaterial: t("unknown material."),
  variantMeasurements: t("print time and filament are missing."),
  variantTime: t("print time must be greater than 0."),
  variantFilament: t("enter the filament used."),
  variantGrams: t("filament weight must be greater than 0."),
  variantScales: t("scaled measurements must have distinct scales above 0 other than 100%."),
  variantScaleMissing,
});
