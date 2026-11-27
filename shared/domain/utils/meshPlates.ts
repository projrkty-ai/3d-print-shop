import type { MeshPlate, Product } from '../types';

export function includedProductPlates(product: Product): MeshPlate[] {
  if (!product.mesh) return [];
  return product.mesh.plates.filter((plate) => product.mesh?.selectedPlates.includes(plate.id));
}

export function plateParts(product: Product, plate: MeshPlate) {
  return plate.parts.map((part) => ({
    ...part, name: product.mesh?.parts.find((shared) => shared.key === part.key)?.name ?? part.name,
  }));
}
