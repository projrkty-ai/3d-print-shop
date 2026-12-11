import type * as THREE from 'three';
import { analyzeMesh, MeshFileError, parseMeshFile, type MeshAnalysis } from './mesh';
import { CUSTOM_MODEL_COLOR, type ModelPart } from './modelParts';
import { geometryThumbnail } from './modelThumbnail';
import { modelParts } from './partGeometry';

export interface CustomModelAnalysis {
  analysis: MeshAnalysis;
  /** Printable plates of a slicer project (all of them get printed); undefined for plain models. */
  plates?: number[];
  /** Color parts with their share of the material, as the storefront reported them to the customer. */
  parts: ModelPart[];
  /** PNG data URL of the model as printed, or null when the browser can't render one (no WebGL). */
  thumbnail: string | null;
}

/** Colors to draw the model in: the single color, and per-part overrides by part key. */
export interface ModelColors {
  color: string;
  partColors?: Record<string, string>;
}

function thumbnailOf(geometry: THREE.BufferGeometry, colors?: ModelColors): string | null {
  try {
    return geometryThumbnail(geometry, colors?.color ?? CUSTOM_MODEL_COLOR, colors?.partColors);
  } catch (err) {
    console.warn('Could not render a thumbnail of the customer model', err);
    return null;
  }
}

/**
 * Measures a customer's STL/3MF as it will be printed — a multi-plate slicer project as the whole
 * set of its non-empty plates, otherwise the model itself — and renders its thumbnail in the
 * chosen filament colors. Throws `MeshFileError` for unreadable files.
 */
export function analyzeCustomModel(data: ArrayBuffer, fileName?: string, colors?: ModelColors): CustomModelAnalysis {
  const geometries: THREE.BufferGeometry[] = [];
  const result = (geometry: THREE.BufferGeometry, plates?: number[]): CustomModelAnalysis => {
    const analysis = analyzeMesh(geometry);
    return { analysis, ...(plates && { plates }), parts: modelParts(geometry, analysis), thumbnail: thumbnailOf(geometry, colors) };
  };
  try {
    const first = parseMeshFile(data, { fileName });
    geometries.push(first);
    const plates = analyzeMesh(first).plates.filter((plate) => plate.objectCount > 0).map((plate) => plate.id);
    if (plates.length <= 1) return result(first);
    try {
      const set = parseMeshFile(data, { plates });
      geometries.push(set);
      return result(set, plates);
    } catch (err) {
      if (!(err instanceof MeshFileError)) throw err;
      return result(first);
    }
  } finally {
    geometries.forEach((geometry) => geometry.dispose());
  }
}
