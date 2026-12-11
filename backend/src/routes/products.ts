import { Router } from 'express';
import { MongoServerError, ObjectId, type Filter } from 'mongodb';
import { t, tText } from '../i18n';
import type { Product } from '../domain/types';
import { uniqueSlug } from '../domain/utils/ids';
import { validateProduct } from '../domain/utils/validation';
import type { AdminAuth } from '../auth';
import { modelFileId, releaseModelFile, withoutMongoId, type Collections } from '../db';
import { HttpError, notFound } from '../http';
import { productInput, productListQuery, type ProductInput } from '../schemas';
import { sanitizeDescription } from '../description';
import { withCatalogMutation } from '../catalogMutation';
import { templateVolumeCm3 } from '../../../shared/domain/utils/productFeatures';
import { canonicalJson } from '../../../shared/domain/utils/canonicalJson';

function assertValid(product: Product) {
  const problems = validateProduct(product);
  if (problems.length > 0) throw new HttpError(400, t('productProblems'), problems);
}

/** Uploaded model files must come from this API; other mesh URLs (e.g. bundled demos) are site paths or https. */
function assertMeshUrl(input: ProductInput) {
  const url = input.mesh?.url;
  if (url && !(/^\/(?!\/)\S+$/.test(url) && !url.includes('\\'))
    && !(/^https:\/\//i.test(url) && URL.canParse(url) && !/[\s\\]/.test(url)
      && !new URL(url).username && !new URL(url).password)) {
    throw new HttpError(400, t('productProblems'), [t('modelUrl')]);
  }
}

async function assertReferencedUploads(db: Collections, input: ProductInput) {
  const modelId = modelFileId(input.mesh?.url);
  if (modelId && (await db.modelFiles.find({ _id: modelId }).limit(1).toArray()).length === 0) {
    throw new HttpError(400, t('productProblems'), [t('modelNotFound')]);
  }
  const descriptionUrls = input.descriptionFormat === 'html'
    ? Array.from(input.description.matchAll(/(?:src|poster)="([^"]*)"/g), (match) => match[1]) : [];
  const urls = [input.imageUrl, ...(input.gallery?.map(({ url }) => url) ?? []), ...descriptionUrls];
  const ids = [...new Set(urls.flatMap((url) => {
    const match = /^\/api\/media-files\/([a-f0-9]{24})\/?(?:[?#].*)?$/i.exec(url);
    return match ? [match[1].toLowerCase()] : [];
  }))];
  if (ids.length && (await db.mediaFiles.find({
    _id: { $in: ids.map((id) => new ObjectId(id)) },
  }).toArray()).length !== ids.length) {
    throw new HttpError(400, t('productProblems'), [t('imageNotFound')]);
  }
}

export function productsRouter(db: Collections, { isAdmin, requireAdmin }: AdminAuth) {
  const router = Router();

  /** Customers see published products; admins see everything. */
  router.get('/', async (req, res) => {
    const query = productListQuery.parse(req.query);
    const admin = isAdmin(req);
    res.vary('Authorization').vary('Cookie');
    const filter: Filter<Product> = admin ? {} : { published: true };
    if (admin && query.published !== undefined) {
      filter.published = query.published === 'true';
    }
    if (query.search?.trim()) {
      const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [{ name: { $regex: escaped, $options: 'i' } }, { category: { $regex: escaped, $options: 'i' } }];
    }
    if (query.category?.trim()) filter.category = query.category.trim();
    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      const price: { $gte?: number; $lte?: number } = {};
      if (query.minPrice !== undefined) price.$gte = query.minPrice;
      if (query.maxPrice !== undefined) price.$lte = query.maxPrice;
      filter.basePrice = price;
    }
    if (query.engraving === 'true') filter['engraving.enabled'] = true;
    if (query.texture === 'true') filter['texture.enabled'] = true;

    const limit = query.limit;
    const sortField = query.sort === 'price-desc' || query.sort === 'price-asc'
      ? 'basePrice' : query.sort === 'name' ? 'name' : 'createdAt';
    const direction = query.sort === 'price-desc' ? -1 : 1;
    const total = await db.products.countDocuments(filter);
    let pageFilter = filter;
    if (query.cursor !== undefined) {
      const cursorProduct = await db.products.findOne({ $and: [filter, { id: query.cursor }] }, withoutMongoId);
      if (!cursorProduct) throw new HttpError(400, t('invalidProductCursor'));
      const value = cursorProduct[sortField];
      pageFilter = { $and: [filter, { $or: [
        { [sortField]: { [direction === 1 ? '$gt' : '$lt']: value } },
        { [sortField]: value, id: { $gt: cursorProduct.id } },
      ] }] };
    }
    const items = await db.products.find(pageFilter, withoutMongoId).sort({ [sortField]: direction, id: 1 }).limit(limit).toArray();
    res.setHeader('X-Total-Count', String(total));
    res.setHeader('Cache-Control', admin ? 'private, no-store' : 'public, max-age=30');
    res.json(items);
  });

  router.get('/:id', async (req, res) => {
    const admin = isAdmin(req);
    res.vary('Authorization').vary('Cookie');
    res.setHeader('Cache-Control', admin ? 'private, no-store' : 'public, max-age=30');
    const product = await db.products.findOne({ id: req.params.id }, withoutMongoId);
    if (!product || (!product.published && !admin)) throw notFound('Product');
    res.json(product);
  });

  /**
   * Ids in use now or ever ordered, reviewed or shared. Reusing a deleted product's id would hand its
   * reviews, and past customers' review and reorder rights, to an unrelated product.
   */
  const takenIds = async () => new Set<string>((await Promise.all([
    db.products.distinct('id'), db.reviews.distinct('productId'),
    db.orders.distinct('items.productId') as Promise<string[]>, db.sharedConfigurations.distinct('productId'),
  ])).flat());

  /** The id is derived from the name and made unique; any id in the body is ignored. */
  router.post('/', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const input = productInput.parse(req.body);
    if (input.descriptionFormat === 'html') input.description = sanitizeDescription(input.description);
    assertMeshUrl(input);
    await assertReferencedUploads(db, input);
    const now = new Date().toISOString();
    const product: Product = { ...input, revision: 1, id: '', createdAt: now, updatedAt: now };
    if (product.template) product.model.volumeCm3 = templateVolumeCm3(product, product.template.minCompartments);
    assertValid(product);
    for (let attempt = 0; ; attempt++) {
      product.id = uniqueSlug(input.name, await takenIds());
      try {
        await db.products.insertOne({ ...product });
        break;
      } catch (error) {
        if (!(error instanceof MongoServerError && error.code === 11000 && error.keyPattern?.id) || attempt >= 5) throw error;
      }
    }
    res.status(201).location(`/api/products/${product.id}`).json(product);
  }));

  router.put('/:id', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const input = productInput.parse(req.body);
    if (input.descriptionFormat === 'html') input.description = sanitizeDescription(input.description);
    assertMeshUrl(input);
    await assertReferencedUploads(db, input);
    const existing = await db.products.findOne({ id: req.params.id }, withoutMongoId);
    if (!existing) throw notFound('Product');
    if (input.template && existing.template) {
      const geometry = (product: ProductInput | Product) => ({
        template: { ...product.template, version: undefined },
        dimensions: { widthMm: product.model.widthMm, depthMm: product.model.depthMm, heightMm: product.model.heightMm },
      });
      if (canonicalJson(geometry(input)) !== canonicalJson(geometry(existing)) && input.template.version <= existing.template.version) {
        throw new HttpError(400, tText('Changing template geometry requires a new template version.'));
      }
    }
    const revision = existing.revision ?? 1;
    if ((input.revision ?? (existing.revision === undefined ? 1 : 0)) !== revision) {
      throw new HttpError(409, tText('This product changed in another editor. Reload or explicitly reapply your edits.'));
    }
    const product: Product = { ...input, revision: revision + 1, id: existing.id, createdAt: existing.createdAt, updatedAt: new Date().toISOString() };
    if (product.template) product.model.volumeCm3 = templateVolumeCm3(product, product.template.minCompartments);
    assertValid(product);
    const { matchedCount } = await db.products.replaceOne({
      id: product.id, ...(existing.revision === undefined ? { revision: { $exists: false } } : { revision }),
    }, product);
    if (matchedCount === 0) {
      if (!await db.products.findOne({ id: product.id }, withoutMongoId)) throw notFound('Product');
      throw new HttpError(409, tText('This product changed in another editor. Your draft has not been saved.'));
    }
    if (existing.mesh?.url !== product.mesh?.url) await releaseModelFile(db, existing.mesh?.url);
    res.json(product);
  }));

  router.delete('/:id', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const deleted = await db.products.findOneAndDelete({ id: req.params.id }, withoutMongoId);
    if (!deleted) throw notFound('Product');
    await releaseModelFile(db, deleted.mesh?.url);
    res.status(204).end();
  }));

  return router;
}
