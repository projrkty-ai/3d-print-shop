import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createSeedProducts } from '../domain/data/seedProducts';
import { printerNameKey } from '../domain/printers';
import type { Printer, PrinterModel, PrinterProfiles, PrintPlate } from '../domain/types';
import { createSeedEmailTemplates, TEMPLATE_KEYS } from '../domain/emailTemplates';
import { upgradeEmailTemplates } from './legacyEmailTemplates';
import { createSeedPrintSettings, upgradePrintSettings } from '../domain/printSettings';
import { withCatalogMutation } from '../catalogMutation';
import type { FileStore, Storage } from './types';

export * from './types';

export type StorageConfig =
  | { kind: 'sqlite'; path: string }
  | { kind: 'mongodb'; uri: string };

export const DEFAULT_SQLITE_PATH = 'data/printforge.sqlite';
export const DEFAULT_MONGODB_URI = 'mongodb://localhost:27017/printforge';

/**
 * `DATABASE` selects the store explicitly. Without it, production (`npm start`) keeps using
 * MongoDB, so existing deployments never silently switch to an empty local file, while
 * development uses SQLite and needs no database server.
 */
export function storageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const kind = env.DATABASE ?? (env.NODE_ENV === 'production' ? 'mongodb' : 'sqlite');
  if (kind === 'sqlite') return { kind, path: resolve(env.SQLITE_PATH || DEFAULT_SQLITE_PATH) };
  if (kind === 'mongodb') return { kind, uri: env.MONGODB_URI || DEFAULT_MONGODB_URI };
  throw new Error(`DATABASE must be "sqlite" or "mongodb", not "${kind}".`);
}

/** Connects to the configured store; call `prepare()` before use. Drivers load only when selected. */
export async function openStorage(config: StorageConfig): Promise<Storage> {
  if (config.kind === 'mongodb') {
    const { connectMongo } = await import('./mongo');
    try {
      return await connectMongo(config.uri);
    } catch (err) {
      throw new Error(
        `Could not connect to MongoDB. Is it running (docker compose up -d)? For local development without it, set DATABASE=sqlite.`,
        { cause: err },
      );
    }
  }
  let sqlite: typeof import('./sqlite');
  try {
    sqlite = await import('./sqlite');
  } catch (err) {
    throw new Error(
      `SQLite storage needs Node.js 22.13 or newer (built-in node:sqlite); this is ${process.version}. Upgrade Node.js or set DATABASE=mongodb.`,
      { cause: err },
    );
  }
  return sqlite.sqliteStorage(config.path);
}

/** Loads the demo catalog into an empty store (or replaces all products when `reset`). Orders are kept. */
export async function seedProducts(storage: Storage, { reset = false } = {}): Promise<number> {
  return withCatalogMutation(storage, async () => {
    if (!reset && (await storage.products.count()) > 0) return 0;
    if (reset) await storage.products.deleteAll();
    const seed = createSeedProducts();
    await storage.products.insertMany(seed);
    if (reset) await pruneModelFiles(storage);
    return seed.length;
  });
}

/**
 * Stores the example nozzles, layer heights and filaments when none exist yet (or replaces them
 * when `reset`), and converts options saved in the first format (qualities, prices per gram).
 * Returns whether it wrote anything.
 */
export async function seedPrintSettings(storage: Storage, { reset = false } = {}): Promise<boolean> {
  const stored = reset ? null : await storage.printSettings.get();
  const current = upgradePrintSettings(stored);
  if (current && current === stored) return false;
  await storage.printSettings.put(current ?? createSeedPrintSettings());
  return true;
}

/**
 * Stores the default email templates (in APP_LANGUAGE) when none exist, or when `reset`. Templates of
 * the versions with separate order kinds become one template per status (edited ones are kept where
 * they fit); templates for statuses added later are filled in from the defaults.
 */
export async function seedEmailTemplates(storage: Storage, { reset = false } = {}): Promise<boolean> {
  const stored = reset ? null : await storage.emailTemplates.get();
  const seed = createSeedEmailTemplates();
  if (!stored) {
    await storage.emailTemplates.put(seed);
    return true;
  }
  const upgraded = upgradeEmailTemplates(stored as Parameters<typeof upgradeEmailTemplates>[0]);
  if (upgraded) {
    await storage.emailTemplates.put(upgraded);
    return true;
  }
  if (TEMPLATE_KEYS.every((key) => stored.templates[key])) return false;
  await storage.emailTemplates.put({ ...stored, templates: { ...seed.templates, ...stored.templates } });
  return true;
}

/** Uploaded model files are served from here; product meshes point at these URLs. */
export const MODEL_FILE_URL_PREFIX = '/api/model-files/';

/** The id of an uploaded model file (ids ignore case), or null for any other URL. */
export function modelFileId(url: string | undefined): string | null {
  return url?.match(/^\/api\/model-files\/([a-f0-9]{24})$/i)?.[1].toLowerCase() ?? null;
}

/** A stored file's whole content, or null when it doesn't exist. */
export async function readFile(store: FileStore, id: string): Promise<Buffer | null> {
  if (!await store.find(id)) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of store.openDownloadStream(id)) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

/**
 * Ids of the uploaded model files something besides the catalog products needs: Print on Demand
 * products (their print files) and orders, whose pinned copies name the file they were made from.
 */
async function otherModelFileIds({ projectProducts, orders }: Storage): Promise<Set<string | null>> {
  const [products, ordered] = await Promise.all([projectProducts.list(), orders.assetSourceUrls()]);
  return new Set([...products.map((product) => product.mesh?.url), ...ordered].map(modelFileId));
}

/** Deletes uploaded model files that no product (catalog or Print on Demand) and no order refers to. */
export async function pruneModelFiles(storage: Storage) {
  const { products, modelFiles } = storage;
  const referenced = await otherModelFileIds(storage);
  for (const url of await products.meshUrls()) referenced.add(modelFileId(url));
  for (const id of await modelFiles.ids()) {
    if (!referenced.has(id)) await modelFiles.delete(id);
  }
}

/** Deletes an uploaded model file once nothing uses it (duplicated products share one file). */
export async function releaseModelFile(storage: Storage, url: string | undefined) {
  const id = modelFileId(url);
  if (!id || (await storage.products.isMeshUrlUsed(`${MODEL_FILE_URL_PREFIX}${id}`)) || (await otherModelFileIds(storage)).has(id)) return;
  await storage.modelFiles.delete(id);
}

/** A printer saved before printer models: it carried its model's name, plate, colors and profiles itself. */
type LegacyPrinter = Omit<Printer, 'modelId'> & { modelId?: string; model?: string; plate?: PrintPlate; maxColors?: number; profiles?: PrinterProfiles | null };

/**
 * Gives printers saved before printer models a model: the model with the same name (ignoring case),
 * or a new one with the values of the most recently saved printer of that name. The model takes
 * over the archive of the most recently saved of those printers that had one; archives of other
 * printers of the model stay stored but unused. Returns the number of upgraded printers; safe to repeat.
 */
export async function upgradePrinters(storage: Storage): Promise<number> {
  const legacy = ((await storage.printers.list()) as LegacyPrinter[]).filter((printer) => !printer.modelId);
  if (legacy.length === 0) return 0;
  const models = new Map((await storage.printerModels.list()).map((model) => [printerNameKey(model.name), model]));
  for (const printer of legacy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const { model: name = '', plate, maxColors, profiles, modelId: _modelId, ...rest } = printer;
    const key = printerNameKey(name) || printerNameKey('Unknown model');
    let model = models.get(key);
    if (!model) {
      model = {
        id: randomUUID(), name: name.trim() || 'Unknown model', manufacturer: '',
        plate: plate ?? { widthMm: 200, depthMm: 200, heightMm: 200 }, maxColors: maxColors ?? 1, profiles: profiles ?? null,
        createdAt: printer.createdAt, updatedAt: printer.updatedAt,
      } satisfies PrinterModel;
      await storage.printerModels.insert(model);
    } else if (!model.profiles && profiles) {
      model = { ...model, profiles };
      await storage.printerModels.replace(model);
    }
    models.set(key, model);
    await storage.printers.replace({ ...rest, modelId: model.id });
  }
  return legacy.length;
}
