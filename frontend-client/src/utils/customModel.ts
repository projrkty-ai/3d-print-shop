import { t } from '../i18n';
import type * as THREE from 'three';
import type { Dimensions, MeshFormat } from '../types';
import { analyzeMesh, detectMeshFormat, MeshFileError, parseMeshFile, type MeshAnalysis } from './mesh';
import { CUSTOM_MODEL_COLOR, type ModelPart } from './modelParts';
import { modelParts } from './partGeometry';
import type { ModelColors } from './printOptions';

/** What the storefront can tell about a customer's own model before it is sent. */
export interface CustomModelInfo extends Dimensions {
  format: MeshFormat;
  volumeCm3: number;
  triangleCount: number;
  /** Printable plates of a slicer project; 1 for plain STL/3MF models. */
  plateCount: number;
  /** Ids of the printable plates when a slicer project has several; shown side by side in 3D. */
  plates?: number[];
  /** PNG data URL, or null when the browser can't render one (e.g. no WebGL). */
  thumbnail: string | null;
  /** Color parts, each printed in its own filament; one `model` part for single-color files. */
  parts: ModelPart[];
}

/** Renders the model again in the customer's filament colors; null without WebGL. */
export async function coloredThumbnail(file: File, info: CustomModelInfo, colors: ModelColors): Promise<string | null> {
  const geometry = parseMeshFile(await file.arrayBuffer(), info.plates ? { plates: info.plates } : { fileName: file.name });
  try {
    const { geometryThumbnail } = await import('./modelThumbnail');
    return geometryThumbnail(geometry, colors.color, colors.partColors);
  } catch (err) {
    console.warn('Could not render a thumbnail of the uploaded model', err);
    return null;
  } finally {
    geometry.dispose();
  }
}

export const MODEL_EXTENSION = /\.(stl|3mf)$/i;

/**
 * Reads a model in the browser: checks that it really is the STL/3MF its name says, measures it
 * (a multi-plate project as the whole set) and renders a thumbnail. Throws `MeshFileError` for
 * files the shop could not print from.
 */
export async function readCustomModel(file: File): Promise<CustomModelInfo> {
  const extension = MODEL_EXTENSION.exec(file.name)?.[1]?.toLowerCase();
  const data = await file.arrayBuffer();
  const format = detectMeshFormat(data);
  if (extension && extension !== format) {
    throw new MeshFileError(t("The file's contents don't match its .{value0} extension.", { value0: extension }));
  }
  const geometries: THREE.BufferGeometry[] = [];
  try {
    let geometry = parseMeshFile(data, { fileName: file.name });
    geometries.push(geometry);
    let analysis: MeshAnalysis = analyzeMesh(geometry);
    const plates = analysis.plates.filter((plate) => plate.objectCount > 0).map((plate) => plate.id);
    let plateSet: number[] | undefined;
    if (plates.length > 1) {
      // Slicer projects: everything on every plate gets printed, so measure and show the whole set.
      try {
        const set = parseMeshFile(data, { plates });
        geometries.push(set);
        analysis = analyzeMesh(set);
        geometry = set;
        plateSet = plates;
      } catch (err) {
        if (!(err instanceof MeshFileError)) throw err;
      }
    }
    let thumbnail: string | null = null;
    try {
      const { geometryThumbnail } = await import('./modelThumbnail');
      thumbnail = geometryThumbnail(geometry, CUSTOM_MODEL_COLOR);
    } catch (err) {
      console.warn('Could not render a thumbnail of the uploaded model', err);
    }
    return {
      format,
      widthMm: analysis.widthMm,
      depthMm: analysis.depthMm,
      heightMm: analysis.heightMm,
      volumeCm3: analysis.volumeCm3,
      triangleCount: analysis.triangleCount,
      plateCount: Math.max(1, plates.length),
      ...(plateSet && { plates: plateSet }),
      thumbnail,
      parts: modelParts(geometry, analysis),
    };
  } finally {
    geometries.forEach((geometry) => geometry.dispose());
  }
}
