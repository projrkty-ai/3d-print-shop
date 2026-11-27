import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadModelBuffer } from '../api/client';

const meshMocks = vi.hoisted(() => ({
  parse: vi.fn(),
  prepare: vi.fn(),
}));

vi.mock('../api/client', () => ({ loadModelBuffer: vi.fn() }));
vi.mock('./mesh', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./mesh')>()),
  parseMeshFile: meshMocks.parse,
  prepareMeshForPreview: meshMocks.prepare,
}));

const buffer = new ArrayBuffer(4);
const surface = { rotationY: 0, surfaceAspect: 1, textWidthFraction: 1, bottomY: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadModelBuffer).mockResolvedValue(buffer);
});

describe('loadPreparedMesh', () => {
  it('passes plate selection through and returns ownership of prepared geometry', async () => {
    const raw = new THREE.BufferGeometry();
    const preparedGeometry = new THREE.BufferGeometry();
    const rawDisposed = vi.fn();
    const preparedDisposed = vi.fn();
    raw.addEventListener('dispose', rawDisposed);
    preparedGeometry.addEventListener('dispose', preparedDisposed);
    const prepared = { geometry: preparedGeometry, surface, parts: [] };
    meshMocks.parse.mockReturnValue(raw);
    meshMocks.prepare.mockReturnValue(prepared);

    const { loadPreparedMesh } = await import('./loadPreparedMesh');
    await expect(loadPreparedMesh('/model.3mf', { plate: 2, plates: [1, 2] })).resolves.toBe(prepared);

    expect(meshMocks.parse).toHaveBeenCalledWith(buffer, { plate: 2, plates: [1, 2] });
    expect(rawDisposed).toHaveBeenCalledOnce();
    expect(preparedDisposed).not.toHaveBeenCalled();
  });

  it('disposes raw geometry when preview preparation fails', async () => {
    const raw = new THREE.BufferGeometry();
    const rawDisposed = vi.fn();
    raw.addEventListener('dispose', rawDisposed);
    meshMocks.parse.mockReturnValue(raw);
    meshMocks.prepare.mockImplementation(() => { throw new Error('Preparation failed.'); });

    const { loadPreparedMesh } = await import('./loadPreparedMesh');
    await expect(loadPreparedMesh('/model.stl')).rejects.toThrow('Preparation failed.');
    expect(rawDisposed).toHaveBeenCalledOnce();
  });

  it('propagates fetch and parse failures', async () => {
    const { loadPreparedMesh } = await import('./loadPreparedMesh');
    vi.mocked(loadModelBuffer).mockRejectedValueOnce(new Error('Fetch failed.'));
    await expect(loadPreparedMesh('/missing.stl')).rejects.toThrow('Fetch failed.');

    meshMocks.parse.mockImplementationOnce(() => { throw new Error('Parse failed.'); });
    await expect(loadPreparedMesh('/invalid.stl')).rejects.toThrow('Parse failed.');
    expect(meshMocks.prepare).not.toHaveBeenCalled();
  });
});
