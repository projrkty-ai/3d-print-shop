import type { Storage } from './storage';

/** Runs the work of one store one after another within this backend process. */
function serialized() {
  const queues = new WeakMap<Storage, Promise<void>>();
  return async function run<T>(db: Storage, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(db) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    queues.set(db, current);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (queues.get(db) === current) queues.delete(db);
    }
  };
}

/** Serializes reference changes (products, orders pinning their files) and destructive cleanup. */
export const withCatalogMutation = serialized();

/** Serializes changes of orders: joining a printer's queue or starting a print depends on the other orders. */
export const withOrderMutation = serialized();
