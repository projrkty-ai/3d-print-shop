import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { serverConfig, shutdown } from './runtime';

describe('server runtime', () => {
  it('validates configuration before opening runtime resources', () => {
    expect(serverConfig({}).port).toBe(3001);
    expect(serverConfig({ PORT: '1234', CORS_ORIGINS: ' https://shop.example,https://admin.example ' }))
      .toEqual({ port: 1234, allowedOrigins: ['https://shop.example', 'https://admin.example'] });
    for (const PORT of ['', '0', '65536', '-1', '1.5', 'NaN']) expect(() => serverConfig({ PORT })).toThrow('PORT');
    for (const CORS_ORIGINS of ['https://example.com/path', 'https://%', 'ftp://example.com', 'https://example.com/']) {
      expect(() => serverConfig({ CORS_ORIGINS })).toThrow('CORS_ORIGINS');
    }
  });

  it('finishes active HTTP requests before closing their database', async () => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    const incoming = once(server, 'request');
    const completed = new Promise<string>((resolve, reject) => {
      get(`http://127.0.0.1:${address.port}`, (response) => {
        let body = '';
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve(body));
      }).on('error', reject);
    });
    const [, response] = await incoming;
    const closeDatabase = vi.fn(async () => {});
    const closing = shutdown(server, closeDatabase);
    expect(closeDatabase).not.toHaveBeenCalled();
    response.end('completed');
    expect(await completed).toBe('completed');
    await closing;
    expect(closeDatabase).toHaveBeenCalledOnce();
  });

  it('bounds stalled requests and still closes the database', async () => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    const incoming = once(server, 'request');
    const failed = new Promise<void>((resolve) => {
      get(`http://127.0.0.1:${address.port}`).on('error', () => resolve());
    });
    await incoming;
    const closeDatabase = vi.fn(async () => {});
    await shutdown(server, closeDatabase, 20);
    await failed;
    expect(closeDatabase).toHaveBeenCalledOnce();
  });
});
