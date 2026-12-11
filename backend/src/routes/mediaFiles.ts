import express, { Router } from 'express';
import { t } from '../i18n';
import { fileTypeFromBuffer } from 'file-type';
import type { AdminAuth } from '../auth';
import type { MediaLibrary } from '../domain/types';
import type { Storage } from '../storage';
import { HttpError, notFound } from '../http';
import { sendDownload } from '../download';
import { withCatalogMutation } from '../catalogMutation';

const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** Everything that may point at an uploaded image: products (also their shop textures) and the textures orders were placed with. */
async function mediaReferences(db: Storage): Promise<string> {
  return JSON.stringify(await Promise.all([db.products.mediaReferences(), db.orders.assetSourceUrls()])).toLowerCase();
}

export function mediaFilesRouter(db: Storage, { requireAdmin }: AdminAuth) {
  const router = Router();
  router.get('/', requireAdmin, async (_req, res) => {
    const [files, referenced] = await Promise.all([db.mediaFiles.list(), mediaReferences(db)]);
    const items = files.map(({ id, length, metadata }) => ({
      id, url: `/api/media-files/${id}`, sizeBytes: length,
      uploadedAt: typeof metadata.uploadedAt === 'string' ? metadata.uploadedAt : null, inUse: referenced.includes(id),
    }));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, unusedCount: items.filter((item) => !item.inUse).length } satisfies MediaLibrary);
  });
  router.delete('/:id', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    const file = await db.mediaFiles.find(String(req.params.id).toLowerCase());
    if (!file) throw notFound('Image');
    if ((await mediaReferences(db)).includes(file.id)) throw new HttpError(409, t('mediaReferenced'));
    await db.mediaFiles.delete(file.id);
    res.status(204).end();
  }));
  router.post('/', requireAdmin, express.raw({ type: 'application/octet-stream', limit: IMAGE_MAX_BYTES }), async (req, res) => {
    const data: unknown = req.body;
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new HttpError(400, t('imageBody'));
    }
    let type: Awaited<ReturnType<typeof fileTypeFromBuffer>>;
    try {
      type = await fileTypeFromBuffer(data);
    } catch (error) {
      if (!(error instanceof Error && (error.name === 'EndOfStreamError' || error.message === 'End-Of-Stream'))) throw error;
      throw new HttpError(400, t('invalidImage'));
    }
    if (!type || !ALLOWED_IMAGES.has(type.mime)) {
      throw new HttpError(400, t('imageTypes'));
    }
    const id = await db.mediaFiles.upload(`image.${type.ext}`, data, { contentType: type.mime, uploadedAt: new Date().toISOString() });
    const url = `/api/media-files/${id}`;
    res.status(201).location(url).json({ url });
  });
  router.get('/:id', async (req, res) => {
    const file = await db.mediaFiles.find(String(req.params.id).toLowerCase());
    if (!file) throw notFound('Image');
    const contentType: unknown = file.metadata.contentType;
    if (typeof contentType !== 'string' || !ALLOWED_IMAGES.has(contentType)) throw notFound('Image');
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(file.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    sendDownload(db.mediaFiles.openDownloadStream(file.id), res);
  });
  return router;
}
