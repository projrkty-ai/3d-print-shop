import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { sendDownload } from './download';

it('destroys the download source when the HTTP client disconnects', async () => {
  const source = new PassThrough();
  const server = createServer((_request, response) => {
    sendDownload(source, response);
    source.write('first bytes');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server address');
  const sourceClosed = new Promise<void>((resolve) => source.once('close', resolve));
  try {
    await new Promise<void>((resolve, reject) => {
      const request = get(`http://127.0.0.1:${address.port}`, (response) => {
        response.once('data', () => {
          response.destroy();
          resolve();
        });
      });
      request.on('error', reject);
    });
    await sourceClosed;
    expect(source.destroyed).toBe(true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
