import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { MAX_QUANTITY } from '../domain/config';
import type { Storage } from '../storage';
import { currentPricing } from '../currentPricing';
import { HttpError, notFound } from '../http';
import { priceCatalogItems } from '../orders/catalog';
import { customization } from '../schemas';
import { t } from '../i18n';
import { validateTextureImages } from '../textures';

const shareInput = z.object({
  productId: z.string().trim().min(1).max(120),
  customization,
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});

export function sharedConfigurationsRouter(db: Storage) {
  const router = Router();
  router.post('/', async (req, res) => {
    const input = shareInput.parse(req.body);
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 3_000_000) {
      throw new HttpError(413, t('sharedTooLarge'));
    }
    await validateTextureImages([input.customization]);
    const product = await db.products.get(input.productId);
    if (!product?.published) throw notFound('Product');
    const fitId = input.customization.fitWith?.productId;
    const fit = fitId ? await db.products.get(fitId) : null;
    const catalogPricing = await currentPricing(db);
    const [item] = priceCatalogItems([input], new Map([product, ...(fit?.published ? [fit] : [])].map((entry) => [entry.id, { ...entry, catalogPricing }])));
    const id = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await db.sharedConfigurations.insert(id, { productId: product.id, customization: item.model.customization, quantity: item.quantity }, expiresAt);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ id, expiresAt: expiresAt.toISOString() });
  });
  router.get('/:id', async (req, res) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(req.params.id)) throw notFound('Endpoint');
    const shared = await db.sharedConfigurations.get(req.params.id);
    if (!shared || !(await db.products.get(shared.productId))?.published) throw notFound('Endpoint');
    res.setHeader('Cache-Control', 'no-store');
    res.json(shared);
  });
  return router;
}
