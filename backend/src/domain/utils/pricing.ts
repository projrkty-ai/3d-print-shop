import { calculatePrice as calculateSharedPrice, pricePerCm3, type SizePrice } from '../../../../shared/domain/utils/pricing';
export {
  DEFAULT_PRICING, catalogMaterial, catalogPricing, pricePerCm3, publicCatalogPricing, roundCents, sizePrice, engravingColor,
  startingPrice, type SizePrice,
} from '../../../../shared/domain/utils/pricing';
import { CURRENCY, LOCALE } from '../config';
import type { Customization, Product } from '../types';
import { formatDimensions, formatVolume } from './sizing';
import { formatScale } from './scaling';
import { t } from '../../i18n';

export type { PriceLine } from '../types';

export type { PriceBreakdown } from '../../../../shared/domain/utils/pricing';

/** Explains a print price, e.g. "$5.00 fixed fee + 11.9 cm³ × $0.284/cm³". */
export function describeSizePrice(product: Product, price: SizePrice): string {
  if (price.variants) {
    const variants = price.variants.map(({ plate, label, price: amount }) => `${plate ? `${plate}: ` : ''}${label} (${formatPrice(amount)})`);
    return t('variantPriceNote', variants.join('; '), formatScale(price.scale ?? 1));
  }
  const material = `${formatVolume(price.volumeCm3)} × ${formatRate(pricePerCm3(product))}`;
  return !product.catalogPricing && product.fixedFee > 0 ? t('fixedPrice', formatPrice(product.fixedFee), material) : material;
}

/** Expects dimensions that already passed `validateDimensions`. */
export function calculatePrice(product: Product, customization: Customization) {
  return calculateSharedPrice(product, customization, {
    printSetLabel: (count, dimensions) => t('printSet', count, dimensions),
    printLabel: (dimensions) => t('printDimensions', dimensions),
    colorPriceLabel: (name) => t('color', name),
    formatDimensions, describeSizePrice, print: t('print'), engraving: t('engraving'),
    coloredEngraving: t('coloredEngraving'), pictureTexture: t('pictureTexture'), customPicture: t('customPicture'),
  });
}

const formatter = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CURRENCY });

export function formatPrice(amount: number): string {
  return formatter.format(amount);
}

const rateFormatter = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: CURRENCY,
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

/** Price per cm³; shows a third decimal because rates are often fractions of a cent. */
export function formatRate(amountPerCm3: number): string {
  return `${rateFormatter.format(amountPerCm3)}/cm³`;
}

export function formatDelta(amount: number): string {
  if (amount === 0) return '';
  return `${amount > 0 ? '+' : '−'}${formatPrice(Math.abs(amount))}`;
}
