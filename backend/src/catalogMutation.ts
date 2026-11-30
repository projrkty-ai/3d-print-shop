import type { Collections } from './db';

const queues = new WeakMap<Collections, Promise<void>>();

/** Serialize reference changes and destructive cleanup within one backend process. */
export async function withCatalogMutation<T>(db: Collections, work: () => Promise<T>): Promise<T> {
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
}
