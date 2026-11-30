import { fileTypeFromBuffer } from 'file-type';
import type { Customization } from './domain/types';
import { HttpError } from './http';
import { t } from './i18n';

export async function decodeImageDataUrl(url: string, message = t('textureUrl')) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!match) throw new HttpError(400, message);
  const data = Buffer.from(match[2], 'base64');
  if (data.toString('base64') !== match[2]) throw new HttpError(400, message);
  let type: Awaited<ReturnType<typeof fileTypeFromBuffer>>;
  try {
    type = await fileTypeFromBuffer(data);
  } catch (error) {
    if (!(error instanceof Error && (error.name === 'EndOfStreamError' || error.message === 'End-Of-Stream'))) throw error;
    throw new HttpError(400, message);
  }
  if (type?.mime !== match[1]) throw new HttpError(400, message);
  return { data, mime: match[1] };
}

export async function validateTextureImages(customizations: Customization[]) {
  const urls = new Set(customizations.flatMap((customization) =>
    [customization, ...Object.values(customization.plates)].flatMap(({ textureDataUrl }) =>
      textureDataUrl ? [textureDataUrl] : [])));
  for (const url of urls) {
    await decodeImageDataUrl(url);
  }
}
