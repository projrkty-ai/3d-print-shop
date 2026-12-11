import type { ServerResponse } from 'node:http';
import { pipeline, type Readable } from 'node:stream';

export function sendDownload(download: Readable, response: ServerResponse) {
  pipeline(download, response, (error) => {
    if (error && !response.destroyed) response.destroy(error);
  });
}
