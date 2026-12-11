import { Router } from 'express';
import type { AdminAuth } from '../auth';
import type { PricingSettings } from '../domain/types';
import { DEFAULT_PRICING, publicCatalogPricing, roundCents } from '../domain/utils/pricing';
import { currentPricing } from '../currentPricing';
import { pricingSettingsInput } from '../schemas';
import type { Storage } from '../storage';

/** Shop-wide pricing; only derived catalog rates are public, mutations remain admin-only. */
export function settingsRouter(db: Storage, { isAdmin, requireAdmin }: AdminAuth) {
  const router = Router();

  /** Public derived catalog rates, including when there are no products yet. */
  router.get('/catalog-pricing', async (req, res) => {
    const pricing = await currentPricing(db);
    const admin = isAdmin(req);
    res.vary('Authorization').vary('Cookie').set('Cache-Control', admin ? 'private, no-store' : 'public, max-age=30');
    // Admins also receive the hourly and per-kilogram rates (to price sliced print variants).
    res.json(admin ? pricing : publicCatalogPricing(pricing));
  });

  /** The saved rates, or the defaults (`updatedAt: null`) until the admin saves them. */
  router.get('/pricing', requireAdmin, async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json((await db.settings.getPricing()) ?? DEFAULT_PRICING);
  });

  router.put('/pricing', requireAdmin, async (req, res) => {
    const input = pricingSettingsInput.parse(req.body);
    const settings: PricingSettings = {
      hourlyRate: roundCents(input.hourlyRate),
      handlingFee: roundCents(input.handlingFee),
      filamentPricePerKg: Object.fromEntries(Object.entries(input.filamentPricePerKg).map(([material, price]) => [material, roundCents(price)])) as PricingSettings['filamentPricePerKg'],
      updatedAt: new Date().toISOString(),
    };
    await db.settings.putPricing(settings);
    res.json(settings);
  });

  return router;
}
