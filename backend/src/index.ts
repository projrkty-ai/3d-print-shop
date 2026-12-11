import { randomBytes } from 'node:crypto';
import { createApp } from './app';
import { createMailer, mailConfigFromEnv, type Mailer } from './mail/mailer';
import { modelSearchFromEnv, parseModelSources } from './modelSearch';
import { pruneCustomerFiles } from './orders/upload';
import { serverConfig, shutdown } from './runtime';
import { openStorage, seedEmailTemplates, seedPrintSettings, seedProducts, storageConfig, upgradePrinters, type Storage } from './storage';

const production = process.env.NODE_ENV === 'production';
const { port, allowedOrigins } = serverConfig(process.env);

let adminToken = process.env.ADMIN_TOKEN ?? '';
if (!adminToken.trim()) {
  if (production) {
    console.error('ADMIN_TOKEN must be set in production.');
    process.exit(1);
  }
  adminToken = randomBytes(18).toString('base64url');
  console.warn(`ADMIN_TOKEN is not set — using a temporary admin token for this run:\n  ${adminToken}`);
}

// An invalid MODEL_SEARCH_SOURCES stops the start before anything is opened.
const modelSearch = (() => {
  try {
    const sources = parseModelSources(process.env.MODEL_SEARCH_SOURCES);
    console.log(sources.length ? `Model search: ${sources.join(', ')}.` : 'Model search is disabled.');
    if (sources.includes('thingiverse') && !process.env.THINGIVERSE_TOKEN?.trim()) {
      console.warn('THINGIVERSE_TOKEN is not set — model search skips Thingiverse.');
    }
    return modelSearchFromEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
})();

// So does an incomplete mail configuration.
let mailer: Mailer;
try {
  mailer = createMailer(mailConfigFromEnv());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
console.log(mailer.transport === 'smtp' ? `Emails to customers are sent by SMTP from ${mailer.from}.`
  : mailer.transport === 'outbox' ? 'Emails to customers are saved as .eml files in the outbox folder (no SMTP_HOST).'
    : 'Emails to customers are not configured (set SMTP_HOST and MAIL_FROM); sending will be logged as failed.');

let storage: Storage;
try {
  storage = await openStorage(storageConfig());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  // The message names the cause; driver errors can repeat the connection string with its password.
  if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.name);
  process.exit(1);
}

/** Customer uploads that never became part of an order are removed after a day. */
const pruneUploads = () => {
  pruneCustomerFiles(storage)
    .then((count) => count > 0 && console.log(`Deleted ${count} unconfirmed customer upload(s).`))
    .catch((error: unknown) => console.error('Could not clean up customer uploads:', error));
};

const server = await (async () => {
  try {
    await storage.prepare();
    console.log(`Using ${storage.description}.`);
    const seeded = await seedProducts(storage);
    if (seeded > 0) console.log(`Seeded ${seeded} demo products.`);
    if (await seedPrintSettings(storage)) console.log('Stored example (or upgraded) print options: nozzles, layer heights and filaments.');
    if (await seedEmailTemplates(storage)) console.log('Stored (or upgraded) the status email templates.');
    const upgradedPrinters = await upgradePrinters(storage);
    if (upgradedPrinters > 0) console.log(`Moved the model, plate size, colors and profiles of ${upgradedPrinters} printer(s) to printer models.`);
    const server = createApp({ db: storage, adminToken, allowedOrigins, mailer, modelSearch }).listen(port);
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
    await storage.close();
    throw error;
  }
})();
pruneUploads();
const pruning = setInterval(pruneUploads, 60 * 60 * 1000);
pruning.unref();

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pruning);
    void shutdown(server, () => storage.close()).then(
      () => process.exit(0),
      (error: unknown) => {
        console.error('Shutdown failed.', error);
        process.exit(1);
      },
    );
  });
}
