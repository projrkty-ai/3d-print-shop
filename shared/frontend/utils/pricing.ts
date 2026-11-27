import { calculatePrice as calculateSharedPrice, pricePerCm3, type SizePrice } from '../../domain/utils/pricing';
export { pricePerCm3, sizePrice, engravingColor, startingPrice, type SizePrice } from '../../domain/utils/pricing';
import { fixedFeeLabel, printSetLabel, printLabel, colorPriceLabel } from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { CURRENCY, LOCALE } from '@app/config';
import type { Customization, Product } from '@app/types';
import { formatDimensions, formatVolume } from '@app/utils/sizing';

export type { PriceLine } from '@app/types';

export type { PriceBreakdown } from '../../domain/utils/pricing';

/** Explains a print price, e.g. "$5.00 fixed fee + 11.9 cm³ × $0.284/cm³". */
export function describeSizePrice(product: Product, price: SizePrice): string {
  const material = `${formatVolume(price.volumeCm3)} × ${formatRate(pricePerCm3(product))}`;
  return product.fixedFee > 0 ? fixedFeeLabel(formatPrice(product.fixedFee), material) : material;
}

/** Expects dimensions that already passed `validateDimensions`. */
export function calculatePrice(product: Product, customization: Customization) {
  return calculateSharedPrice(product, customization, {
    printSetLabel, printLabel, colorPriceLabel, formatDimensions, describeSizePrice,
    print: t("Print"), engraving: t("Engraving"),
    coloredEngraving: t("Colored engraving"), pictureTexture: t("Picture texture"),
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
