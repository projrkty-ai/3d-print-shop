// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LazyProductPreview } from './LazyProductPreview';

vi.mock('@react-three/fiber', () => ({
  Canvas: () => { throw new Error('Error creating WebGL context.'); },
}));
vi.mock('@react-three/drei', () => ({ ContactShadows: () => null, OrbitControls: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the page and follows the chosen color when the browser cannot draw 3D', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (color: string) => act(async () => root.render(
    <main>
      <LazyProductPreview shape="vase" color={color} scale={[1, 1, 1]} caption="10 × 10 × 20 mm"
        engravingText="" engravingFont="Arial" textureUrl={null} />
      <button type="button">Add to cart</button>
    </main>,
  ));

  await render('#123456');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector('.preview--unavailable')).not.toBeNull();
  }, { timeout: 10_000 });
  expect(container.querySelector('[role="status"]')?.textContent).toContain('3D preview can’t be shown');
  expect(container.querySelector('.preview__caption')?.textContent).toBe('10 × 10 × 20 mm');
  expect(container.querySelector('button')?.textContent).toBe('Add to cart');
  expect(log).toHaveBeenCalledWith('Could not load 3D model preview', expect.any(Error));

  await render('#abcdef');
  expect(container.querySelector('.shape-icon path')?.getAttribute('fill')).toBe('#abcdef');
  await act(async () => root.unmount());
});
