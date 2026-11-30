import { MongoClient } from 'mongodb';
import { expect, it } from 'vitest';
import { withCatalogMutation } from './catalogMutation';
import { openDatabase } from './db';

it('serializes catalog work and releases coordination after a failed mutation', async () => {
  const client = new MongoClient('mongodb://localhost:27017');
  const db = openDatabase(client.db('coordination'));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const events: string[] = [];
  try {
    const first = withCatalogMutation(db, async () => {
      events.push('first started');
      await gate;
      events.push('first finished');
    });
    const second = withCatalogMutation(db, async () => { events.push('second started'); });
    await Promise.resolve();
    expect(events).toEqual(['first started']);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(['first started', 'first finished', 'second started']);
    await expect(withCatalogMutation(db, async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    await expect(withCatalogMutation(db, async () => 'recovered')).resolves.toBe('recovered');
  } finally {
    release();
    await client.close();
  }
});
