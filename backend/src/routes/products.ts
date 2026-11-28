import { Router } from 'express';
import { t } from '../i18n';
import type { Product } from '../domain/types';
import { uniqueSlug } from '../domain/utils/ids';
import { validateProduct } from '../domain/utils/validation';
import type { AdminAuth } from '../auth';
import { releaseModelFile, withoutMongoId, type Collections } from '../db';
import { HttpError, notFound } from '../http';
import { productInput, type ProductInput } from '../schemas';
import { sanitizeDescription } from '../description';

function assertValid(product: Product) {
  const problems = validateProduct(product);
  if (problems.length > 0) throw new HttpError(400, t('productProblems'), problems);
}

/** Uploaded model files must come from this API; other mesh URLs (e.g. bundled demos) are site paths or https. */
function assertMeshUrl(input: ProductInput) {
  const url = input.mesh?.url;
  if (url && !/^(\/|https:\/\/)/.test(url)) {
    throw new HttpError(400, t('productProblems'), [t('modelUrl')]);
  }
}

export function productsRouter(db: Collections, { isAdmin, requireAdmin }: AdminAuth) {
  const router = Router();

  /** Customers see published products; admins see everything. */
  router.get('/', async (req, res) => {
    const filter: Record<string, unknown> = isAdmin(req) ? {} : { published: true };
    if (isAdmin(req) && typeof req.query.published === 'string') {
      if (req.query.published !== 'true' && req.query.published !== 'false') throw new HttpError(400, 'published must be true or false');
      filter.published = req.query.published === 'true';
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const escaped = req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [{ name: { $regex: escaped, $options: 'i' } }, { category: { $regex: escaped, $options: 'i' } }];
    }
    if (typeof req.query.category === 'string' && req.query.category.trim()) filter.category = req.query.category.trim();
    if (req.query.minPrice !== undefined || req.query.maxPrice !== undefined) {
      const price: Record<string, number> = {};
      if (req.query.minPrice !== undefined) price.$gte = Number(req.query.minPrice);
      if (req.query.maxPrice !== undefined) price.$lte = Number(req.query.maxPrice);
      if (!Number.isFinite(price.$gte ?? 0) || !Number.isFinite(price.$lte ?? 0)) throw new HttpError(400, 'Invalid price filter');
      filter.basePrice = price;
    }
    if (req.query.engraving === 'true') filter['engraving.enabled'] = true;
    if (req.query.texture === 'true') filter['texture.enabled'] = true;

    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 100));
    const sort: Record<string, 1 | -1> = req.query.sort === 'price-desc' ? { basePrice: -1 } : req.query.sort === 'name' ? { name: 1 } : { createdAt: 1 };
    if (typeof req.query.cursor === 'string') {
      // Cursor is the product id; findOne is used to place the next page deterministically.
      const cursorProduct = await db.products.findOne({ id: req.query.cursor }, { projection: { createdAt: 1 } });
      if (cursorProduct) Object.assign(filter, { createdAt: { $gt: cursorProduct.createdAt } });
    }
    const items = await db.products.find(filter, withoutMongoId).sort(sort).limit(limit).toArray();
    res.setHeader('X-Total-Count', String(await db.products.countDocuments(filter)));
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json(items);
  });

  router.get('/:id', async (req, res) => {
    const product = await db.products.findOne({ id: req.params.id }, withoutMongoId);
    if (!product || (!product.published && !isAdmin(req))) throw notFound('Product');
    res.json(product);
  });

  /** The id is derived from the name and made unique; any id in the body is ignored. */
  router.post('/', requireAdmin, async (req, res) => {
    const input = productInput.parse(req.body);
    if (input.descriptionFormat === 'html') input.description = sanitizeDescription(input.description);
    assertMeshUrl(input);
    const now = new Date().toISOString();
    const takenIds = await db.products.distinct('id');
    const product: Product = { ...input, id: uniqueSlug(input.name, takenIds), createdAt: now, updatedAt: now };
    assertValid(product);
    await db.products.insertOne({ ...product });
    res.status(201).location(`/api/products/${product.id}`).json(product);
  });

  router.put('/:id', requireAdmin, async (req, res) => {
    const input = productInput.parse(req.body);
    if (input.descriptionFormat === 'html') input.description = sanitizeDescription(input.description);
    assertMeshUrl(input);
    const existing = await db.products.findOne({ id: req.params.id }, withoutMongoId);
    if (!existing) throw notFound('Product');
    const product: Product = { ...input, id: existing.id, createdAt: existing.createdAt, updatedAt: new Date().toISOString() };
    assertValid(product);
    await db.products.replaceOne({ id: product.id }, product);
    if (existing.mesh?.url !== product.mesh?.url) await releaseModelFile(db, existing.mesh?.url);
    res.json(product);
  });

  router.delete('/:id', requireAdmin, async (req, res) => {
    const deleted = await db.products.findOneAndDelete({ id: req.params.id }, withoutMongoId);
    if (!deleted) throw notFound('Product');
    await releaseModelFile(db, deleted.mesh?.url);
    res.status(204).end();
  });

  return router;
}
