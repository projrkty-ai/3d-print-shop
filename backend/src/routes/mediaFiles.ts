import express, { Router } from 'express';
import { t } from '../i18n';
import { fileTypeFromBuffer } from 'file-type';
import { ObjectId } from 'mongodb';
import type { AdminAuth } from '../auth';
import type { Collections } from '../db';
import { HttpError, notFound } from '../http';
import { sendDownload } from '../download';
import { withCatalogMutation } from '../catalogMutation';

const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export function mediaFilesRouter(db: Collections, { requireAdmin }: AdminAuth) {
  const router = Router();
  router.get('/', requireAdmin, async (_req, res) => {
    const files = await db.mediaFiles.find({}).toArray();
    const products = await db.products.find({}, { projection: { description: 1, gallery: 1, imageUrl: 1 } }).toArray();
    const referenced = JSON.stringify(products).toLowerCase();
    const items = files.map((file) => {
      const url = `/api/media-files/${file._id.toHexString()}`;
      return { id: file._id.toHexString(), url, sizeBytes: file.length, uploadedAt: file.uploadDate, inUse: referenced.includes(file._id.toHexString()) };
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, unusedCount: items.filter((item) => !item.inUse).length });
  });
  router.delete('/:id', requireAdmin, async (req, res) => withCatalogMutation(db, async () => {
    if (typeof req.params.id !== 'string' || !ObjectId.isValid(req.params.id)) throw notFound('Image');
    const id = new ObjectId(req.params.id);
    const [file] = await db.mediaFiles.find({ _id: id }).toArray();
    if (!file) throw notFound('Image');
    const products = await db.products.find({}, { projection: { description: 1, gallery: 1, imageUrl: 1 } }).toArray();
    if (JSON.stringify(products).toLowerCase().includes(id.toHexString())) throw new HttpError(409, t('mediaReferenced'));
    await db.mediaFiles.delete(id).catch((error: unknown) => {
      if (error instanceof Error && /not found/i.test(error.message)) throw notFound('Image');
      throw error;
    });
    res.status(204).end();
  }));
  router.post('/', requireAdmin, express.raw({ type: 'application/octet-stream', limit: IMAGE_MAX_BYTES }), async (req, res) => {
    const data: Buffer | null = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data || data.length === 0) {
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
    const upload = db.mediaFiles.openUploadStream(`image.${type.ext}`, { metadata: { contentType: type.mime } });
    await new Promise<void>((resolve, reject) => {
      upload.once('finish', resolve);
      upload.once('error', reject);
      upload.end(data);
    });
    const url = `/api/media-files/${upload.id.toHexString()}`;
    res.status(201).location(url).json({ url });
  });
  router.get('/:id', async (req, res) => {
    if (typeof req.params.id !== 'string' || !ObjectId.isValid(req.params.id)) throw notFound('Image');
    const id = new ObjectId(req.params.id);
    const [file] = await db.mediaFiles.find({ _id: id }).toArray();
    if (!file) throw notFound('Image');
    const contentType: string | null = typeof file.metadata?.contentType === 'string' ? file.metadata.contentType : null;
    if (!contentType || !ALLOWED_IMAGES.has(contentType)) throw notFound('Image');
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(file.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    sendDownload(db.mediaFiles.openDownloadStream(id), res);
  });
  return router;
}
