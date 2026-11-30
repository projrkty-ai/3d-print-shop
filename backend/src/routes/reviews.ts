import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { MongoServerError } from 'mongodb';
import { z } from 'zod';
import type { AdminAuth } from '../auth';
import type { Collections } from '../db';
import { HttpError, notFound } from '../http';
import { validTrackingToken } from '../tracking';
import { t } from '../i18n';

const reviewInput = z.object({
  productId: z.string().trim().min(1).max(120),
  number: z.string().trim().min(1).max(100),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  author: z.string().trim().min(1).max(80),
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().min(1).max(2000),
});

export function reviewsRouter(db: Collections, { requireAdmin }: AdminAuth) {
  const router = Router();
  router.post('/ratings', async (req, res) => {
    const { productIds } = z.object({
      productIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
    }).parse(req.body);
    const published = await db.products.find({ id: { $in: productIds }, published: true }, { projection: { id: 1 } }).toArray();
    const ids = published.map(({ id }) => id);
    const ratings = await db.reviews.aggregate([
      { $match: { productId: { $in: ids }, status: 'approved' } },
      { $group: { _id: '$productId', count: { $sum: 1 }, average: { $avg: '$rating' } } },
      { $project: { _id: 0, productId: '$_id', count: 1, average: 1 } },
    ]).toArray();
    res.json(ratings);
  });
  router.get('/', async (req, res) => {
    const { productId } = z.object({ productId: z.string().trim().min(1).max(120) }).parse(req.query);
    const product = await db.products.findOne({ id: productId, published: true });
    if (!product) throw notFound('Product');
    const reviews = await db.reviews.find({ productId, status: 'approved' }, {
      projection: { _id: 0, orderId: 0, status: 0 },
    }).sort({ createdAt: -1, id: 1 }).limit(100).toArray();
    res.json(reviews);
  });
  router.post('/', async (req, res) => {
    const input = reviewInput.parse(req.body);
    const order = await db.orders.findOne({ number: input.number });
    if (!validTrackingToken(order, input.token) || !order || order.status !== 'delivered'
      || !order.items.some((item) => item.productId === input.productId)) throw notFound('Order');
    if (!await db.products.findOne({ id: input.productId, published: true })) throw notFound('Product');
    const review = {
      id: randomUUID(), productId: input.productId, orderId: order.id,
      author: input.author, rating: input.rating, text: input.text,
      status: 'pending' as const, createdAt: new Date().toISOString(),
    };
    try {
      await db.reviews.insertOne(review);
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) throw new HttpError(409, t('duplicateReview'));
      throw error;
    }
    res.status(201).json({ id: review.id, status: review.status });
  });
  router.get('/moderation', requireAdmin, async (_req, res) => {
    const reviews = await db.reviews.find({}, { projection: { _id: 0, orderId: 0 } })
      .sort({ createdAt: -1, id: 1 }).limit(500).toArray();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(reviews);
  });
  router.patch('/:id', requireAdmin, async (req, res) => {
    const { status } = z.object({ status: z.enum(['approved', 'rejected']) }).parse(req.body);
    const result = await db.reviews.findOneAndUpdate({ id: req.params.id }, { $set: { status } }, {
      projection: { _id: 0, orderId: 0 }, returnDocument: 'after',
    });
    if (!result) throw notFound('Endpoint');
    res.json(result);
  });
  return router;
}
