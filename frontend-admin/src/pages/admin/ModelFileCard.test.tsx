// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ModelFileCard } from './ModelFileCard';

const mesh = vi.hoisted(() => ({
  dispose: vi.fn(),
  analyze: vi.fn(),
}));
vi.mock('../../utils/mesh', () => ({
  parseMeshFile: () => ({ dispose: mesh.dispose }),
  detectMeshFormat: () => 'stl',
  analyzeMesh: mesh.analyze,
}));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('locks concurrent model reads, reports busy state and disposes failed analysis', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mesh.analyze.mockImplementation(() => { throw new Error('invalid geometry'); });
  let finish!: (buffer: ArrayBuffer) => void;
  const file = new File(['stl'], 'model.stl');
  Object.defineProperty(file, 'arrayBuffer', { value: vi.fn(() => new Promise<ArrayBuffer>((resolve) => { finish = resolve; })) });
  const loaded = vi.fn();
  const busy = vi.fn();
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <ModelFileCard mesh={null} currentVolumeCm3={10} onLoaded={loaded} onBusyChange={busy}
        onRemove={vi.fn()} onRenamePart={vi.fn()} onUseVolume={vi.fn()} onPlateChanged={vi.fn()} />,
    ));
    const field = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(field, 'files', { value: [file] });
    await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })));
    expect(busy).toHaveBeenCalledWith(true);
    expect(field.disabled).toBe(true);
    await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })));
    expect(file.arrayBuffer).toHaveBeenCalledOnce();
    await act(async () => finish(new ArrayBuffer(1)));
    expect(mesh.dispose).toHaveBeenCalledOnce();
    expect(loaded).not.toHaveBeenCalled();
    expect(busy).toHaveBeenLastCalledWith(false);
    expect(field.disabled).toBe(false);
  } finally { await act(async () => root.unmount()); }
});
