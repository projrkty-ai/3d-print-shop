import {
  productDimensionsError as sharedProductDimensionsError, scalingErrors as sharedScalingErrors, type ScalingLabels,
} from '../../../../shared/domain/utils/scaling';
export {
  nearestAllowed, orderDimensions, percentScaleRange, printScale, scaleRange, scalingEnabled, slicedScales, type ScaleRange,
} from '../../../../shared/domain/utils/scaling';
import { LOCALE } from '../config';
import type { Dimensions, Product } from '../types';
import { t } from '../../i18n';
import { validateDimensions } from './sizing';

const percentFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
export const formatScale = (scale: number) => `${percentFormat.format(scale * 100)}%`;

export const productDimensionsError = (product: Product, dims: Dimensions) => sharedProductDimensionsError(product, dims, {
  validateDimensions, scaleOutsideRange: (min, max) => t('scaleOutsideRange', min, max),
});

export const scalingLabels: ScalingLabels = {
  scalingValues: t('scalingValues'),
  scalingRange: t('scalingRange'),
  scalingTooSmall: (minMm, percent) => t('scalingTooSmall', minMm, percent),
  scalingTooLarge: (maxMm, percent) => t('scalingTooLarge', maxMm, percent),
};

export const scalingErrors = (product: Product) => sharedScalingErrors(product, scalingLabels);
