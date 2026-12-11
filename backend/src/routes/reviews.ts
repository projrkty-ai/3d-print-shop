import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AdminAuth } from '../auth';
import { DuplicateReviewError, type Storage } from '../storage';
import { HttpError, notFound } from '../http';
import { trackedOrder } from '../tracking';
import { t } from '../i18n';

const reviewInput = z.object({
  productId: z.string().trim().min(1).max(120),
  number: z.string().trim().min(1).max(100),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  author: z.string().trim().min(1).max(80),
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().min(1).max(2000),
});

export function reviewsRouter(db: Storage, { requireAdmin }: AdminAuth) {
  const router = Router();
  router.post('/ratings', async (req, res) => {
    const { productIds } = z.object({
      productIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
    }).parse(req.body);
    const published = (await db.products.getMany(productIds)).filter((product) => product.published);
    res.json(await db.reviews.ratings(published.map(({ id }) => id)));
  });
  router.get('/', async (req, res) => {
    const { productId } = z.object({ productId: z.string().trim().min(1).max(120) }).parse(req.query);
    if (!(await db.products.get(productId))?.published) throw notFound('Product');
    res.json(await db.reviews.approved(productId, 100));
  });
  router.post('/', async (req, res) => {
    const input = reviewInput.parse(req.body);
    const order = await trackedOrder(db, input.number, input.token);
    if (!order || order.status !== 'delivered'
      || !order.items.some(({ model }) => model.source === 'catalog' && model.productId === input.productId)) throw notFound('Order');
    if (!(await db.products.get(input.productId))?.published) throw notFound('Product');
    const review = {
      id: randomUUID(), productId: input.productId, orderId: order.id,
      author: input.author, rating: input.rating, text: input.text,
      status: 'pending' as const, createdAt: new Date().toISOString(),
    };
    try {
      await db.reviews.insert(review);
    } catch (error) {
      if (error instanceof DuplicateReviewError) throw new HttpError(409, t('duplicateReview'));
      throw error;
    }
    res.status(201).json({ id: review.id, status: review.status });
  });
  router.get('/moderation', requireAdmin, async (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await db.reviews.list(500));
  });
  router.patch('/:id', requireAdmin, async (req, res) => {
    const { status } = z.object({ status: z.enum(['approved', 'rejected']) }).parse(req.body);
    const result = await db.reviews.setStatus(String(req.params.id), status);
    if (!result) throw notFound('Endpoint');
    res.json(result);
  });
  return router;
}
