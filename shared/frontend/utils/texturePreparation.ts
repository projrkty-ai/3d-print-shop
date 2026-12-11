import { t } from '@app/i18n';

export interface TextureAdjustments {
  cropX: number; cropY: number; cropWidth: number; cropHeight: number;
  quarterTurns: number; brightness: number; contrast: number; invert: boolean;
}
export const DEFAULT_TEXTURE_ADJUSTMENTS: TextureAdjustments = {
  cropX: 0, cropY: 0, cropWidth: 100, cropHeight: 100, quarterTurns: 0,
  brightness: 0, contrast: 0, invert: false,
};
export function adjustReliefPixels(data: Uint8ClampedArray, brightness: number, contrast: number, invert: boolean) {
  const factor = (259 * (contrast + 255)) / (255 * (259 - contrast));
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const adjusted = Math.max(0, Math.min(255, factor * (gray - 128) + 128 + brightness));
    data[i] = data[i + 1] = data[i + 2] = invert ? 255 - adjusted : adjusted;
    data[i + 3] = 255;
  }
}

/** Runs only on the bounded, flattened upload, never on product photography. */
export async function prepareTexture(source: string, settings: TextureAdjustments): Promise<string> {
  if (source.length > 3_000_000) throw new Error(t('Prepared texture exceeds storage limits.'));
  if ((Object.keys(DEFAULT_TEXTURE_ADJUSTMENTS) as (keyof TextureAdjustments)[])
    .every((field) => settings[field] === DEFAULT_TEXTURE_ADJUSTMENTS[field])) return source;
  const finite = Object.values(settings).every((value) => typeof value !== 'number' || Number.isFinite(value));
  if (!finite || settings.cropX < 0 || settings.cropY < 0 || settings.cropWidth <= 0 || settings.cropHeight <= 0
    || settings.cropX + settings.cropWidth > 100 || settings.cropY + settings.cropHeight > 100
    || !Number.isInteger(settings.quarterTurns) || settings.quarterTurns < 0 || settings.quarterTurns > 3
    || Math.abs(settings.brightness) > 100 || Math.abs(settings.contrast) > 100) throw new Error(t('Invalid texture adjustments.'));
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(t('Could not prepare texture.')));
    img.src = source;
  });
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 4_194_304) {
    throw new Error(t('Texture dimensions exceed preparation limits.'));
  }
  const sx = image.naturalWidth * settings.cropX / 100, sy = image.naturalHeight * settings.cropY / 100;
  const width = Math.max(1, Math.round(image.naturalWidth * settings.cropWidth / 100));
  const height = Math.max(1, Math.round(image.naturalHeight * settings.cropHeight / 100));
  const canvas = document.createElement('canvas');
  canvas.width = settings.quarterTurns % 2 ? height : width;
  canvas.height = settings.quarterTurns % 2 ? width : height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(t('Your browser cannot process images.'));
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(settings.quarterTurns * Math.PI / 2);
  ctx.drawImage(image, sx, sy, width, height, -width / 2, -height / 2, width, height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  adjustReliefPixels(pixels.data, settings.brightness, settings.contrast, settings.invert);
  ctx.putImageData(pixels, 0, 0);
  const result = canvas.toDataURL('image/jpeg', 0.85);
  if (result.length > 3_000_000) throw new Error(t('Prepared texture exceeds storage limits.'));
  return result;
}
