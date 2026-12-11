// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_TEXTURE_ADJUSTMENTS, prepareTexture } from '../../../shared/frontend/utils/texturePreparation';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(width = 200, height = 100) {
  vi.stubGlobal('Image', class {
    naturalWidth = width; naturalHeight = height; onload: (() => void) | null = null;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
  });
  const pixels: ImageData = { data: new Uint8ClampedArray([10, 20, 30, 255]), width: 1, height: 1, colorSpace: 'srgb' };
  // A typed double of exactly the canvas operations that texture preparation uses.
  const context: Pick<CanvasRenderingContext2D,
    'fillStyle' | 'fillRect' | 'translate' | 'rotate' | 'drawImage' | 'getImageData' | 'putImageData'> = {
    fillStyle: '', fillRect: vi.fn(), translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn(),
    getImageData: vi.fn(() => pixels), putImageData: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as CanvasRenderingContext2D);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA==');
  return { context, encode };
}
it('crops before rotating quarter turns and stores the exact processed preview', async () => {
  const { context, encode } = setup();
  const result = await prepareTexture('source', {
    ...DEFAULT_TEXTURE_ADJUSTMENTS, cropX: 25, cropWidth: 50, cropHeight: 50, quarterTurns: 1, invert: true,
  });
  expect(context.translate).toHaveBeenCalledWith(25, 50);
  expect(context.rotate).toHaveBeenCalledWith(Math.PI / 2);
  expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 50, 0, 100, 50, -50, -25, 100, 50);
  expect(context.putImageData).toHaveBeenCalled();
  expect(encode).toHaveBeenCalledWith('image/jpeg', 0.85);
  expect(result).toBe('data:image/jpeg;base64,AA==');
});
it('rejects excessive decoded dimensions and generated storage sizes', async () => {
  const { encode } = setup(3000, 3000);
  await expect(prepareTexture('source', { ...DEFAULT_TEXTURE_ADJUSTMENTS, invert: true })).rejects.toThrow('dimensions');
  setup();
  encode.mockReturnValue('x'.repeat(3_000_001));
  await expect(prepareTexture('source', { ...DEFAULT_TEXTURE_ADJUSTMENTS, invert: true })).rejects.toThrow('storage');
});
