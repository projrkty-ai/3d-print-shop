import { loadModelBuffer } from '@app/api/client';
import { parseMeshFile, prepareMeshForPreview, type ParseOptions, type PreparedMesh } from '@app/utils/mesh';

export type PreparedMeshSelection = Pick<ParseOptions, 'plate' | 'plates'>;

/** Returns the caller-owned prepared geometry; the parsed source is always disposed here. */
export async function loadPreparedMesh(url: string, selection: PreparedMeshSelection = {}): Promise<PreparedMesh> {
  const buffer = await loadModelBuffer(url);
  const raw = parseMeshFile(buffer, selection);
  try {
    return prepareMeshForPreview(raw);
  } finally {
    raw.dispose();
  }
}
