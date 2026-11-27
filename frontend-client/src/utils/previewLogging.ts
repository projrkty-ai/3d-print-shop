export function logPreviewError(error: unknown) {
  console.warn('Could not load 3D model preview', error);
}

export function logThumbnailError(error: unknown) {
  console.warn('Could not create product model thumbnail', error);
}
