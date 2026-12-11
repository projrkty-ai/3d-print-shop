import { tText } from '../i18n';
import { Router } from 'express';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Collections } from '../db';
import { modelFileId, withoutMongoId } from '../db';
import { HttpError, notFound } from '../http';
import { defaultCustomization } from '../domain/utils/customization';
import { organizerTriangles, templateStl } from '../templateGeometry';
import { stlToYUp, stlTriangles, trueScaleGlb } from '../arGeometry';
import { configurationFeatureErrors, uniformDimensions } from '../../../shared/domain/utils/productFeatures';
import { PRINT_MAX_MM, PRINT_MIN_MM } from '../domain/config';

const options = z.object({
  widthMm: z.coerce.number().min(PRINT_MIN_MM).max(PRINT_MAX_MM),
  depthMm: z.coerce.number().min(PRINT_MIN_MM).max(PRINT_MAX_MM),
  heightMm: z.coerce.number().min(PRINT_MIN_MM).max(PRINT_MAX_MM),
  compartments: z.coerce.number().int().min(1).max(20).optional(),
});

export function productAssetsRouter(db: Collections) {
  const router = Router();
  router.get('/:id/:format', async (req, res) => {
    if (req.params.format !== 'model.stl' && req.params.format !== 'model.glb') throw notFound('Endpoint');
    const product = await db.products.findOne({ id: req.params.id, published: true }, withoutMongoId);
    if (!product) throw notFound('Product');
    const input = options.parse(req.query);
    const dimensions = { widthMm: input.widthMm, depthMm: input.depthMm, heightMm: input.heightMm };
    if (!uniformDimensions(product.model, dimensions)) throw new HttpError(400, tText('Use proportional dimensions for the physical model.'));
    const customization = { ...defaultCustomization(product), dimensions,
      ...(product.template && { template: { version: product.template.version, compartments: input.compartments ?? product.template.minCompartments } }) };
    const errors = configurationFeatureErrors(product, customization, undefined, tText);
    if (errors.length) throw new HttpError(400, tText('Invalid physical configuration.'), errors);
    if (req.params.format === 'model.stl') {
      if (!product.template) throw new HttpError(400, tText('STL generation is available for approved templates.'));
      res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).send(templateStl(product, customization));
      return;
    }
    let triangles;
    if (product.template) triangles = organizerTriangles(product, customization);
    else {
      if (product.mesh?.format !== 'stl' || product.mesh.plates.length) {
        throw new HttpError(400, tText('True-scale AR currently supports single-plate STL models and approved templates. Use the dimensioned view for this product.'));
      }
      const id = modelFileId(product.mesh.url);
      let data: Buffer;
      if (id) {
        if (!await db.modelFiles.find({ _id: id }).next()) throw notFound('Model file');
        const chunks: Buffer[] = [];
        for await (const chunk of db.modelFiles.openDownloadStream(id)) chunks.push(Buffer.from(chunk));
        data = Buffer.concat(chunks);
      } else if (/^\/models\/[a-z0-9_-]+\.stl$/i.test(product.mesh.url)) {
        data = await readFile(fileURLToPath(new URL(`../../public${product.mesh.url}`, import.meta.url))).catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw notFound('Model file');
          throw error;
        });
      } else throw new HttpError(400, tText('AR requires a shop-hosted validated model; remote assets are not fetched.'));
      triangles = stlToYUp(stlTriangles(data));
    }
    res.set({ 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'no-store' }).send(trueScaleGlb(triangles, dimensions));
  });
  return router;
}
