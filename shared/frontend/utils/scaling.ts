import {
  productDimensionsError as sharedProductDimensionsError, scalingErrors as sharedScalingErrors,
} from '../../domain/utils/scaling';
export {
  nearestAllowed, orderDimensions, percentScaleRange, printScale, scaleRange, scalingEnabled, slicedScales, type ScaleRange,
} from '../../domain/utils/scaling';
import { scaleOutsideRange, scalingTooLarge, scalingTooSmall } from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { LOCALE } from '@app/config';
import type { Dimensions, Product } from '@app/types';
import { validateDimensions } from '@app/utils/sizing';

const percentFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
export const formatScale = (scale: number) => `${percentFormat.format(scale * 100)}%`;

/** Why the product can't be ordered in this size (printer limits or the shop's scaling range), or null. */
export const productDimensionsError = (product: Product, dims: Dimensions) =>
  sharedProductDimensionsError(product, dims, { validateDimensions, scaleOutsideRange });

/** Problems with the product's scaling setup (part of `validateProduct`). */
export const scalingErrors = (product: Product) => sharedScalingErrors(product, {
  scalingValues: t("Enter the smallest and largest scale in percent."),
  scalingRange: t("The smallest scale must be at most 100% and the largest at least 100%, and they must differ."),
  scalingTooSmall, scalingTooLarge,
});
