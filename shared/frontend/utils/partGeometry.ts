import * as THREE from 'three';
import { t } from '@app/i18n';
import { PART_ATTRIBUTE, type FilePart, type MeshAnalysis } from '@app/utils/mesh';
import { SINGLE_PART_KEY, type ModelPart } from '@app/utils/modelParts';

/**
 * Each color part's share of the model's surface area: a proxy for its share of the material,
 * since painted regions of one shell have no volume of their own. Equal shares without geometry.
 */
export function partShares(geometry: THREE.BufferGeometry, parts: FilePart[]): number[] {
  const position = geometry.getAttribute('position');
  const partIndex = geometry.getAttribute(PART_ATTRIBUTE);
  const areas = parts.map(() => 0);
  if (partIndex && parts.length > 1) {
    const index = geometry.getIndex();
    const vertex = (i: number) => (index ? index.getX(i) : i);
    const count = index ? index.count : position.count;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(position, vertex(i));
      b.fromBufferAttribute(position, vertex(i + 1)).sub(a);
      c.fromBufferAttribute(position, vertex(i + 2)).sub(a);
      const part = partIndex.getX(vertex(i));
      if (part < areas.length) areas[part] += b.cross(c).length() / 2;
    }
  }
  const total = areas.reduce((sum, area) => sum + area, 0);
  return total > 0 ? areas.map((area) => area / total) : parts.map(() => 1 / parts.length);
}

/**
 * The parts customers choose filaments for; the storefront and the shop key them alike. Files without
 * (usable) colors are one `model` part; a single-material 3MF keeps its part key, which the 3D preview colors by.
 */
export function modelParts(geometry: THREE.BufferGeometry, analysis: MeshAnalysis): ModelPart[] {
  if (analysis.parts.length === 0) return [{ key: SINGLE_PART_KEY, name: t("Model"), fileColor: null, share: 1 }];
  const shares = partShares(geometry, analysis.parts);
  return analysis.parts.map((part, i) => ({ key: part.key, name: part.name, fileColor: part.color, share: shares[i] }));
}
