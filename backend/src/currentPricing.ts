import type { CatalogPricing } from './domain/types';
import { catalogPricing, DEFAULT_PRICING } from './domain/utils/pricing';
import type { Storage } from './storage';

/** Catalog rates from the shop's saved settings (or the defaults), including the private hourly and per-kilogram rates. */
export async function currentPricing(db: Storage): Promise<CatalogPricing> {
  return catalogPricing((await db.settings.getPricing()) ?? DEFAULT_PRICING);
}
