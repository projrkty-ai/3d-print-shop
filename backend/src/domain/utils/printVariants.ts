import { slicingErrors as sharedSlicingErrors, type SlicingLabels } from '../../../../shared/domain/utils/printVariants';
export {
  SLICING_LIMITS, chosenVariant, interpolatePrice, measurementsAt, measurementsPrice, offeredVariants, publicSlicing, summarizeVariant, surfaceSlicing,
  usesVariantPricing, variantOriginalPrice, variantPriceAt, variantPriceKey, variantPricePoints, variantPrices, variantScalePrices,
} from '../../../../shared/domain/utils/printVariants';
import type { Product } from '../types';
import { t } from '../../i18n';
import { formatScale } from './scaling';

export const slicingLabels: SlicingLabels = {
  formatScale,
  wholeModel: t('wholeModel'),
  slicingNeedsModel: t('slicingNeedsModel'),
  slicingTemplate: t('slicingTemplate'),
  slicingPlate: t('slicingPlate'),
  slicingDuplicatePlate: (plate) => t('slicingDuplicatePlate', plate),
  slicingVariantCount: (plate, max) => t('slicingVariantCount', plate, max),
  slicingVariantIds: (plate) => t('slicingVariantIds', plate),
  slicingDefault: (plate) => t('slicingDefault', plate),
  slicingIncomplete: (plates) => t('slicingIncomplete', plates),
  variantLabel: (index) => t('variantLabel', index),
  variantNozzle: t('variantNozzle'),
  variantMaterial: t('variantMaterial'),
  variantMeasurements: t('variantMeasurements'),
  variantTime: t('variantTime'),
  variantFilament: t('variantFilament'),
  variantGrams: t('variantGrams'),
  variantScales: t('variantScales'),
  variantScaleMissing: (scales) => t('variantScaleMissing', scales),
};

/** Problems with the product's slicing setup (part of `validateProduct`). */
export const slicingErrors = (product: Product) => sharedSlicingErrors(product, slicingLabels);
