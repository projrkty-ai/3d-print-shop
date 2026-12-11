import { Router } from 'express';
import { t, tText } from '../i18n';
import type { CatalogPricing, Product } from '../domain/types';
import { uniqueSlug } from '../domain/utils/ids';
import { publicCatalogPricing, startingPrice } from '../domain/utils/pricing';
import { publicSlicing, variantPrices, variantScalePrices } from '../domain/utils/printVariants';
import { validateProduct } from '../domain/utils/validation';
import { currentPricing } from '../currentPricing';
import type { AdminAuth } from '../auth';
import { DuplicateProductIdError, modelFileId, releaseModelFile, type ProductFilter, type Storage } from '../storage';
import { HttpError, notFound } from '../http';
import { productInput, productListQuery, type ProductInput } from '../schemas';
import { assertModelUrl } from './modelFiles';
import { sanitizeDescription } from '../description';
import { withCatalogMutation } from '../catalogMutation';
import { templateVolumeCm3 } from '../../../shared/domain/utils/productFeatures';
import { canonicalJson, compareCodeUnits } from '../../../shared/domain/utils/canonicalJson';

function assertValid(product: Product, catalogPricing: CatalogPricing) {
  const problems = validateProduct({ ...product, catalogPricing });
  if (problems.length > 0) throw new HttpError(400, t('productProblems'), problems);
}

/**
 * A product as returned by the API, with the current catalog rates and the price of every offered
 * print variant. Customers don't receive the shop's rates, slicer presets or measurements.
 */
function productResponse(product: Product, pricing: CatalogPricing, admin: boolean): Product {
  const priced = { ...product, catalogPricing: pricing };
  const scalePrices = variantScalePrices(priced);
  const prices = product.slicing && {
    variantPrices: variantPrices(priced),
    ...(Object.keys(scalePrices).length > 0 && { variantScalePrices: scalePrices }),
  };
  if (admin) return { ...product, catalogPricing: { ...pricing, ...prices } };
  const { slicing: _private, ...rest } = product;
  const slicing = publicSlicing(product);
  return { ...rest, ...(slicing && { slicing }), catalogPricing: { ...publicCatalogPricing(pricing), ...prices } };
}

async function assertReferencedUploads(db: Storage, input: ProductInput) {
  const modelId = modelFileId(input.mesh?.url);
  if (modelId && !await db.modelFiles.find(modelId)) {
    throw new HttpError(400, t('productProblems'), [t('modelNotFound')]);
  }
  const descriptionUrls = input.descriptionFormat === 'html'
    ? Array.from(input.description.matchAll(/(?:src|poster)="([^"]*)"/g), (match) => match[1]) : [];
  const urls = [input.imageUrl, ...(input.gallery?.map(({ url }) => url) ?? []), ...(input.texture.options?.map(({ url }) => url) ?? []), ...descriptionUrls];
  const ids = [...new Set(urls.flatMap((url) => {
    const match = /^\/api\/media-files\/([a-f0-9]{24})\/?(?:[?#].*)?$/i.exec(url);
    return match ? [match[1].toLowerCase()] : [];
  }))];
  if ((await Promise.all(ids.map((id) => db.mediaFiles.find(id)))).includes(null)) {
    throw new HttpError(400, t('productProblems'), [t('imageNotFound')]);
  }
}

export function productsRouter(db: Storage, { isAdmin, requireAdmin }: AdminAuth) {
  const router = Router();

  /** Customers see published products; admins see everything. */
  router.get('/', async (req, res) => {
    const query = productListQuery.parse(req.query);
    const admin = isAdmin(req);
    res.vary('Authorization').vary('Cookie');
    const filter: ProductFilter = {
      published: admin ? query.published && query.published === 'true' : true,
      search: query.search?.trim() || undefined,
      category: query.category?.trim() || undefined,
      engraving: query.engraving === 'true' || undefined,
      texture: query.texture === 'true' || undefined,
    };

    const { limit } = query;
    const pricing = await currentPricing(db);
    const respond = (total: number, items: Product[]) => {
      res.setHeader('X-Total-Count', String(total));
      res.setHeader('Cache-Control', admin ? 'private, no-store' : 'public, max-age=30');
      res.json(items.map((product) => productResponse(product, pricing, admin)));
    };
    const byPrice = query.sort === 'price-asc' || query.sort === 'price-desc';
    if (byPrice || query.minPrice !== undefined || query.maxPrice !== undefined) {
      // Displayed prices follow the shop's current rates, so they are calculated, never stored.
      const candidates = await db.products.priced(filter);
      const prices = candidates.map((product) => ({ id: product.id, price: startingPrice({ ...product, description: '', imageUrl: '', catalogPricing: pricing }) }))
        .filter(({ price }) => price >= (query.minPrice ?? -Infinity) && price <= (query.maxPrice ?? Infinity));
      if (byPrice) {
        const sign = query.sort === 'price-desc' ? -1 : 1;
        const ids = prices.sort((a, b) => sign * (a.price - b.price) || compareCodeUnits(a.id, b.id)).map(({ id }) => id);
        const start = query.cursor === undefined ? 0 : ids.indexOf(query.cursor) + 1;
        if (query.cursor !== undefined && start === 0) throw new HttpError(400, t('invalidProductCursor'));
        const pageIds = ids.slice(start, start + limit);
        const page = await db.products.getMany(pageIds);
        return respond(ids.length, page.sort((a, b) => pageIds.indexOf(a.id) - pageIds.indexOf(b.id)));
      }
      filter.ids = prices.map(({ id }) => id);
    }

    const page = await db.products.page(filter, { sort: query.sort === 'name' ? 'name' : 'createdAt', after: query.cursor, limit });
    if (!page) throw new HttpError(400, t('invalidProductCursor'));
    respond(page.total, page.items);
  });

  router.get('/:id', async (req, res) => {
    const admin = isAdmin(req);
    res.vary('Authorization').vary('Cookie');
    res.setHeader('Cache-Control', admin ? 'private, no-store' : 'public, max-age=30');
    const product = await db.products.get(String(req.params.id));
    if (!product || (!product.published && !admin)) throw notFound('Product');
    res.json(productResponse(product, await currentPricing(db), admin));
  });

  /**
   * Ids in use now or ever ordered, reviewed or shared. Reusing a deleted product's id would hand its
   * reviews, and past customers' review and reorder rights, to an unrelated product.
   */
  const takenIds = async () => new Set<string>((await Promise.all([
    db.products.ids(), db.reviews.productIds(), db.orders.productIds(), db.sharedConfigurations.productIds(),
  ])).flat());

  /** The id is derived from the name and made unique; any id in the body is ignored. */
  router.post('/', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const input = productInput.parse(req.body);
    if (input.descriptionFormat === 'html') input.description = sanitizeDescription(input.description);
    assertModelUrl(input.mesh?.url);
    await assertReferencedUploads(db, input);
    const now = new Date().toISOString();
    const product: Product = { ...input, revision: 1, id: '', createdAt: now, updatedAt: now };
    if (product.template) product.model.volumeCm3 = templateVolumeCm3(product, product.template.minCompartments);
    const pricing = await currentPricing(db);
    assertValid(product, pricing);
    for (let attempt = 0; ; attempt++) {
      product.id = uniqueSlug(input.name, await takenIds());
      try {
        await db.products.insert(product);
        break;
      } catch (error) {
        if (!(error instanceof DuplicateProductIdError) || attempt >= 5) throw error;
      }
    }
    res.status(201).location(`/api/products/${product.id}`).json(productResponse(product, pricing, true));
  }));

  router.put('/:id', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const input = productInput.parse(req.body);
    if (input.descriptionFormat === 'html') input.description = sanitizeDescription(input.description);
    assertModelUrl(input.mesh?.url);
    await assertReferencedUploads(db, input);
    const existing = await db.products.get(String(req.params.id));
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
    const pricing = await currentPricing(db);
    assertValid(product, pricing);
    if (!await db.products.replace(product, existing.revision ?? null)) {
      if (!await db.products.get(product.id)) throw notFound('Product');
      throw new HttpError(409, tText('This product changed in another editor. Your draft has not been saved.'));
    }
    if (existing.mesh?.url !== product.mesh?.url) await releaseModelFile(db, existing.mesh?.url);
    res.json(productResponse(product, pricing, true));
  }));

  router.delete('/:id', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const deleted = await db.products.delete(String(req.params.id));
    if (!deleted) throw notFound('Product');
    await releaseModelFile(db, deleted.mesh?.url);
    res.status(204).end();
  }));

  return router;
}
