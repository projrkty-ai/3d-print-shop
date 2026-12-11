import { tText } from './i18n';
import type { Triangle } from './templateGeometry';
import type { Dimensions } from './domain/types';
import { HttpError } from './http';

export function stlTriangles(data: Buffer): Triangle[] {
  const vertices: number[] = [];
  if (data.length >= 84 && data.readUInt32LE(80) * 50 + 84 === data.length) {
    const count = data.readUInt32LE(80);
    if (!count || count > 500_000) throw new HttpError(400, tText('AR requires a model with 1 to 500,000 triangles.'));
    for (let i = 0; i < count; i++) for (let j = 0; j < 9; j++) vertices.push(data.readFloatLE(84 + i * 50 + 12 + j * 4));
  } else {
    for (const match of data.toString('utf8').matchAll(/\bvertex\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)/g)) {
      vertices.push(Number(match[1]), Number(match[2]), Number(match[3]));
      if (vertices.length > 4_500_000) throw new HttpError(400, tText('AR model is too complex.'));
    }
  }
  if (!vertices.length || vertices.length % 9 || vertices.some((value) => !Number.isFinite(value))) {
    throw new HttpError(400, tText('The STL contains invalid geometry.'));
  }
  const result: Triangle[] = [];
  for (let i = 0; i < vertices.length; i += 9) result.push([
    [vertices[i], vertices[i+1], vertices[i+2]], [vertices[i+3], vertices[i+4], vertices[i+5]],
    [vertices[i+6], vertices[i+7], vertices[i+8]],
  ]);
  return result;
}

/**
 * STL is Z-up with the front at -Y; glTF is Y-up with the front at +Z. This is the same
 * -90° rotation about X as the storefront preview, so the AR model is never a mirror image.
 */
export function stlToYUp(triangles: Triangle[]): Triangle[] {
  const rotate = ([x, y, z]: Triangle[0]): Triangle[0] => [x, z, y === 0 ? 0 : -y];
  return triangles.map<Triangle>(([a, b, c]) => [rotate(a), rotate(b), rotate(c)]);
}

/** Fit the validated mesh bounding box to explicit manufactured dimensions, in meters. */
export function trueScaleGlb(triangles: Triangle[], dimensions: Dimensions): Buffer {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const triangle of triangles) for (const point of triangle) point.forEach((value, axis) => {
    min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value);
  });
  if (max.some((value, axis) => value <= min[axis])) throw new HttpError(400, tText('AR requires a three-dimensional model.'));
  const target = [dimensions.widthMm, dimensions.heightMm, dimensions.depthMm].map((value) => value / 1000);
  // Scale by the longest side: its 0.1 mm rounding is the smallest relative error.
  const longest = target.indexOf(Math.max(...target));
  const factor = target[longest] / (max[longest] - min[longest]);
  const extents = max.map((value, axis) => (value - min[axis]) * factor);
  if (extents.some((value, axis) => Math.abs(value - target[axis]) > 0.0002)) {
    throw new HttpError(400, tText('Model measurements do not match the approved dimensions. AR cannot stretch the mesh to invent a fit.'));
  }
  const binary = Buffer.alloc(triangles.length * 9 * 4);
  let offset = 0;
  for (const triangle of triangles) for (const point of triangle) point.forEach((value, axis) => {
    const origin = axis === 1 ? min[axis] : (min[axis] + max[axis]) / 2;
    binary.writeFloatLE((value - origin) * factor, offset);
    offset += 4;
  });
  const json = {
    asset: { version: '2.0', generator: 'PrintForge true-scale export' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binary.length, target: 34962 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: triangles.length * 3, type: 'VEC3',
      min: [-extents[0]/2, 0, -extents[2]/2], max: [extents[0]/2, extents[1], extents[2]/2] }],
  };
  const raw = Buffer.from(JSON.stringify(json));
  const padded = Buffer.alloc(Math.ceil(raw.length / 4) * 4, 0x20);
  raw.copy(padded);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + padded.length + binary.length, 8);
  header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binary.length); binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, padded, binHeader, binary]);
}
