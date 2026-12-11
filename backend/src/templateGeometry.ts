import { tText } from './i18n';
import type { Customization, Product } from './domain/types';
import { configurationFeatureErrors } from '../../shared/domain/utils/productFeatures';
import { HttpError } from './http';

type Point = [number, number, number];
export type Triangle = [Point, Point, Point];

export function organizerTriangles(product: Product, customization: Customization): Triangle[] {
  if (!product.template || !customization.template) throw new HttpError(400, tText('Choose an approved template.'));
  const errors = configurationFeatureErrors(product, customization, undefined, tText);
  if (errors.length) throw new HttpError(400, tText('Invalid template configuration.'), errors);
  const n = customization.template.compartments;
  const { widthMm: w, depthMm: d, heightMm: h } = product.model;
  const t = product.template.wallMm;
  const xs = [-w / 2, -w / 2 + t];
  for (let i = 1; i < n; i++) xs.push(-w / 2 + i * w / n - t / 2, -w / 2 + i * w / n + t / 2);
  xs.push(w / 2 - t, w / 2);
  const ys = [0, t, h];
  const zs = [-d / 2, -d / 2 + t, d / 2 - t, d / 2];
  const filled = (x: number, y: number, z: number) => x >= 0 && x < xs.length - 1 && y >= 0 && y < 2 && z >= 0 && z < 3
    && (y === 0 || z !== 1 || x % 2 === 0);
  const triangles: Triangle[] = [];
  const add = (points: Point[]) => {
    const scaled = points.map(([x, y, z]): Point => [
      x * customization.dimensions.widthMm / w,
      y * customization.dimensions.heightMm / h,
      z * customization.dimensions.depthMm / d,
    ]);
    triangles.push([scaled[0], scaled[1], scaled[2]], [scaled[0], scaled[2], scaled[3]]);
  };
  for (let x = 0; x < xs.length - 1; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 3; z++) {
    if (!filled(x, y, z)) continue;
    const a = xs[x], b = xs[x + 1], c = ys[y], e = ys[y + 1], f = zs[z], g = zs[z + 1];
    if (!filled(x - 1, y, z)) add([[a,c,f],[a,c,g],[a,e,g],[a,e,f]]);
    if (!filled(x + 1, y, z)) add([[b,c,g],[b,c,f],[b,e,f],[b,e,g]]);
    if (!filled(x, y - 1, z)) add([[a,c,g],[a,c,f],[b,c,f],[b,c,g]]);
    if (!filled(x, y + 1, z)) add([[a,e,f],[a,e,g],[b,e,g],[b,e,f]]);
    if (!filled(x, y, z - 1)) add([[b,c,f],[a,c,f],[a,e,f],[b,e,f]]);
    if (!filled(x, y, z + 1)) add([[a,c,g],[b,c,g],[b,e,g],[a,e,g]]);
  }
  return triangles;
}

export function trianglesStl(triangles: Triangle[]): Buffer {
  const data = Buffer.alloc(84 + triangles.length * 50);
  data.write('PrintForge server-owned template v1');
  data.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, i) => triangle.flat().forEach((value, j) => data.writeFloatLE(value, 84 + i * 50 + 12 + j * 4)));
  return data;
}

/** Template geometry is manufactured in millimeters, never normalized camera units. */
export function templateStl(product: Product, customization: Customization): Buffer {
  // STL uses Z-up; reversing winding compensates for the axis swap.
  const zUp = ([x, y, z]: Point): Point => [x, z, y];
  return trianglesStl(organizerTriangles(product, customization).map<Triangle>(([a, b, c]) => [zUp(a), zUp(c), zUp(b)]));
}
