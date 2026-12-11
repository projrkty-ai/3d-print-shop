import type { PlacedOrder, PlateSlicing, PrintVariant, Product } from './types';
import { publicSlicing } from './utils/printVariants';

/** A sliced variant as the shop stores it. */
export const testVariant = (id: string, label = `Variant ${id}`, nozzleMm = 0.4): PrintVariant => ({
  id, label, nozzleMm, layerHeightMm: 0.2, material: 'PLA', enabled: true,
  presets: { printer: 'Printer', process: 'Process', filament: 'Filament' },
  measurements: { printMinutes: 60, filaments: [{ material: 'PLA', grams: 10 }] },
});

/** The slicing setup customers receive from the API: offered variants only, without presets or measurements. */
export function publishedSlicing(
  product: Product, plates: Pick<PlateSlicing, 'plateId' | 'variants' | 'defaultVariantId'>[],
): Product['slicing'] {
  return publicSlicing({
    ...product,
    slicing: plates.map((plate) => ({
      ...plate, matrix: { printers: [], processes: [], filaments: [] }, support: false, overrides: {},
    })),
  });
}

/** An order as the shop confirms it, by default a catalog order of $10. */
export const placedOrder = (patch: Partial<PlacedOrder> = {}): PlacedOrder => ({
  id: 'o', number: 'PF-1', status: 'received', source: 'catalog', customerNote: '', items: [],
  price: { mode: 'fixed', handlingFee: 0, estimated: null, reviewed: null, total: 10 },
  currency: 'USD', adminNote: '', trackingToken: 'T'.repeat(43),
  customer: { name: 'A', email: 'a@example.com', address: { line1: '', city: '', postalCode: '', country: 'PL' } },
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
  ...patch,
});
