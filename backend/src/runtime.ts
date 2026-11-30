import type { Server } from 'node:http';

const DEFAULT_ORIGINS = 'http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174,http://localhost:4173,http://localhost:4174,http://127.0.0.1:4173,http://127.0.0.1:4174';

export function serverConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const allowedOrigins = (env.CORS_ORIGINS ?? DEFAULT_ORIGINS)
    .split(',').map((origin) => origin.trim()).filter(Boolean);
  for (const origin of allowedOrigins) {
    if (!URL.canParse(origin)) throw new Error('CORS_ORIGINS must contain exact HTTP(S) origins without paths.');
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
      throw new Error('CORS_ORIGINS must contain exact HTTP(S) origins without paths.');
    }
  }
  return { port, allowedOrigins };
}

/** Drain active HTTP requests before closing their database; bound stalled connections. */
export async function shutdown(server: Server, closeDatabase: () => Promise<void>, timeoutMs = 10_000) {
  const timeout = setTimeout(() => server.closeAllConnections(), timeoutMs);
  timeout.unref();
  try {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  } finally {
    clearTimeout(timeout);
    await closeDatabase();
  }
}
