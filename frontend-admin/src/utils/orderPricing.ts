import { priceMeasurements, type FilamentSlot } from '../../../shared/domain/utils/orderPricing';
import type { MeasurementsInput } from '../types';

export { filamentSlots, measuredByParts, type FilamentSlot } from '../../../shared/domain/utils/orderPricing';

/** Price of one copy as the server will calculate it, or null when a filament is unknown. */
export function copyPrice(input: MeasurementsInput, slots: FilamentSlot[], hourlyRate: number): number | null {
  const priced = priceMeasurements(input, slots, hourlyRate, { unknownFilament: (key) => key });
  return typeof priced === 'string' ? null : priced.unitPrice;
}
