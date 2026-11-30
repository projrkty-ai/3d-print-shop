import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { MAX_QUANTITY } from '../domain/config';
import type { Collections } from '../db';
import { HttpError, notFound } from '../http';
import { priceOrderItems } from '../orders';
import { customization } from '../schemas';
import { t } from '../i18n';
import { validateTextureImages } from '../textures';

const shareInput = z.object({
  productId: z.string().trim().min(1).max(120),
  customization,
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});

export function sharedConfigurationsRouter(db: Collections) {
  const router = Router();
  router.post('/', async (req, res) => {
    const input = shareInput.parse(req.body);
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 3_000_000) {
      throw new HttpError(413, t('sharedTooLarge'));
    }
    await validateTextureImages([input.customization]);
    const product = await db.products.findOne({ id: input.productId, published: true });
    if (!product) throw notFound('Product');
    const fitId = input.customization.fitWith?.productId;
    const fit = fitId ? await db.products.findOne({ id: fitId, published: true }) : null;
    const [item] = priceOrderItems({
      customer: { name: '', email: '', address: { line1: '', city: '', postalCode: '', country: '' } },
      items: [input],
    }, new Map([product, ...(fit ? [fit] : [])].map((entry) => [entry.id, entry])));
    const id = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await db.sharedConfigurations.insertOne({
      id, expiresAt, productId: product.id, customization: item.customization, quantity: item.quantity,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ id, expiresAt: expiresAt.toISOString() });
  });
  router.get('/:id', async (req, res) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(req.params.id)) throw notFound('Endpoint');
    const shared = await db.sharedConfigurations.findOne({
      id: req.params.id, expiresAt: { $gt: new Date() },
    });
    if (!shared || !await db.products.findOne({ id: shared.productId, published: true })) throw notFound('Endpoint');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ productId: shared.productId, customization: shared.customization, quantity: shared.quantity });
  });
  return router;
}
