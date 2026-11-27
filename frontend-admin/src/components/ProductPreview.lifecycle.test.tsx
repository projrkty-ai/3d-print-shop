// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as THREE from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PreparedMesh } from '../utils/mesh';
import { ProductPreview } from './ProductPreview';

const loader = vi.hoisted(() => ({ load: vi.fn() }));

vi.mock('../utils/loadPreparedMesh', () => ({ loadPreparedMesh: loader.load }));
vi.mock('@react-three/fiber', () => ({ Canvas: () => null }));
vi.mock('@react-three/drei', () => ({ ContactShadows: () => null, OrbitControls: () => null }));

let container: HTMLDivElement;
let root: Root;

function preview() {
  return (
    <ProductPreview
      shape="box"
      meshUrl="/model.stl"
      color="#123456"
      scale={[1, 1, 1]}
      engravingText=""
      engravingFont="Arial"
      textureDataUrl={null}
    />
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  loader.load.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('disposes prepared geometry when the preview is cancelled before loading completes', async () => {
  let resolve!: (mesh: PreparedMesh) => void;
  const pending = new Promise<PreparedMesh>((done) => { resolve = done; });
  loader.load.mockReturnValue(pending);
  const geometry = new THREE.BufferGeometry();
  const disposed = vi.fn();
  geometry.addEventListener('dispose', disposed);

  act(() => root.render(preview()));
  expect(loader.load).toHaveBeenCalledWith('/model.stl', { plate: null, plates: undefined });
  act(() => root.unmount());

  const prepared = {
    geometry,
    surface: { rotationY: 0, surfaceAspect: 1, textWidthFraction: 1, bottomY: 0 },
    parts: [],
  };
  await act(async () => {
    resolve(prepared);
    await pending;
  });
  expect(disposed).toHaveBeenCalledOnce();
});
