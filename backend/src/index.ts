import { randomBytes } from 'node:crypto';
import { createApp } from './app';
import { connect, ensureIndexes, openDatabase, seedProducts } from './db';
import { serverConfig, shutdown } from './runtime';

const production = process.env.NODE_ENV === 'production';
const { port, allowedOrigins } = serverConfig(process.env);
const mongoUri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/printforge';

let adminToken = process.env.ADMIN_TOKEN ?? '';
if (!adminToken.trim()) {
  if (production) {
    console.error('ADMIN_TOKEN must be set in production.');
    process.exit(1);
  }
  adminToken = randomBytes(18).toString('base64url');
  console.warn(`ADMIN_TOKEN is not set — using a temporary admin token for this run:\n  ${adminToken}`);
}

const { client, db } = await connect(mongoUri).catch(() => {
  console.error('Could not connect to MongoDB. Check MONGODB_URI and that MongoDB is running.');
  process.exit(1);
});
const collections = openDatabase(db);
const server = await (async () => {
  try {
    await ensureIndexes(collections);
    const seeded = await seedProducts(collections);
    if (seeded > 0) console.log(`Seeded ${seeded} demo products.`);
    const server = createApp({ db: collections, adminToken, allowedOrigins }).listen(port);
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('listening', () => {
        server.off('error', onError);
        resolve();
      });
      server.once('error', onError);
    });
    console.log(`API listening on http://localhost:${port}/api`);
    return server;
  } catch (error) {
    await client.close();
    throw error;
  }
})();

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void shutdown(server, () => client.close()).then(
      () => process.exit(0),
      (error: unknown) => {
        console.error('Shutdown failed.', error);
        process.exit(1);
      },
    );
  });
}
