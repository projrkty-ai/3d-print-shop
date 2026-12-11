import { t } from '../i18n';

export function logPreviewError(error: unknown) {
  console.warn(t("Could not load 3D model preview"), error);
}

export function logThumbnailError(error: unknown) {
  console.warn(t("Could not create product model thumbnail"), error);
}
