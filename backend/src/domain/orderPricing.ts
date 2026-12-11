import { priceMeasurements as sharedPriceMeasurements, type FilamentSlot } from '../../../shared/domain/utils/orderPricing';
import { t } from '../i18n';
import type { MeasurementsInput } from './types';

export { filamentSlots, withItemTotals, type FilamentSlot, type PricedMeasurements } from '../../../shared/domain/utils/orderPricing';
export { roundCents } from '../../../shared/domain/utils/pricing';

/** Price of one copy; unknown filaments are a problem (a message), or priced like the first slot with `lenient`. */
export const priceMeasurements = (input: MeasurementsInput, slots: FilamentSlot[], hourlyRate: number, { lenient = false } = {}) =>
  sharedPriceMeasurements(input, slots, hourlyRate, { lenient, unknownFilament: (key) => t('unknownFilamentKey', key) });
