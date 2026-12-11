// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import { clearProductRecoveries, clearRecovery, makeRecovery, productDifferences, readRecovery, recoveryKey, writeRecovery } from './productRecovery';

beforeEach(() => sessionStorage.clear());

describe('tab-scoped product recovery', () => {
  it('round trips identity, version, base revision and local text/pricing independently of publication', () => {
    const base = { ...createSeedProducts()[0], revision: 7 };
    const draft = { ...base, name: 'Unsaved name', basePrice: 25 };
    writeRecovery(makeRecovery(base, draft));
    expect(readRecovery(base.id)).toMatchObject({
      version: 1, productId: base.id, baseRevision: 7,
      base: { name: base.name }, draft: { name: 'Unsaved name', basePrice: 25, published: base.published },
    });
    expect(readRecovery('different-product')).toBeNull();
    clearRecovery(base.id);
    expect(readRecovery(base.id)).toBeNull();
  });

  it('defaults legacy revisions to 1 and marks blob models for reselection without retaining the URL', () => {
    const base = createSeedProducts()[0];
    const draft = { ...base, mesh: {
      url: 'blob:expired', fileName: 'pending.stl', format: 'stl' as const,
      sizeBytes: 20, triangleCount: 2, plates: [], parts: [], selectedPlates: [],
    } };
    writeRecovery(makeRecovery(base, draft));
    expect(readRecovery(base.id)).toMatchObject({ baseRevision: 1, reselectModel: 'pending.stl', draft: { mesh: null } });
    expect(sessionStorage.getItem(recoveryKey(base.id))).not.toContain('blob:');
    expect(draft.mesh.url).toBe('blob:expired');
  });

  it('rejects corrupt, wrong-version, wrong-identity, expired or wrong-revision snapshots', () => {
    const base = createSeedProducts()[0];
    const recovery = makeRecovery(base, base);
    for (const invalid of [
      { ...recovery, version: 2 }, { ...recovery, productId: 'other' }, { ...recovery, baseRevision: 0 },
      { ...recovery, baseRevision: 2 }, { ...recovery, savedAt: 0 }, { ...recovery, draft: {} },
    ]) {
      sessionStorage.setItem(recoveryKey(base.id), JSON.stringify(invalid));
      expect(() => readRecovery(base.id)).toThrow();
    }
    sessionStorage.setItem(recoveryKey(base.id), '{');
    expect(() => readRecovery(base.id)).toThrow();
  });

  it('propagates unavailable/quota storage errors for the editor to surface without modifying edits', () => {
    const base = createSeedProducts()[0];
    const storage: Storage = {
      length: 0, clear() {}, key: () => null, removeItem() {},
      setItem() { throw new Error('quota'); }, getItem() { throw new Error('blocked'); },
    };
    expect(() => writeRecovery(makeRecovery(base, base), storage)).toThrow('quota');
    expect(() => readRecovery(base.id, storage)).toThrow('blocked');
    expect(base.name).toBe(createSeedProducts()[0].name);
  });

  it('recovers unfinished numeric inputs without turning NaN into a valid zero or null', () => {
    const base = createSeedProducts()[0];
    writeRecovery(makeRecovery(base, { ...base, basePrice: NaN }));
    expect(readRecovery(base.id)?.draft.basePrice).toBeNaN();
  });

  it('clears all recovery drafts on sign-out without clearing unrelated tab data', () => {
    const base = createSeedProducts()[0];
    writeRecovery(makeRecovery(base, base));
    writeRecovery(makeRecovery({ ...base, id: '' }, { ...base, id: '' }));
    sessionStorage.setItem('unrelated', 'retained');
    clearProductRecoveries();
    expect(sessionStorage.length).toBe(1);
    expect(sessionStorage.getItem('unrelated')).toBe('retained');
  });

  it('reports base/local/server differences, including HTML and metadata, without merging', () => {
    const base = createSeedProducts()[0];
    const local = { ...base, description: '<p>local</p>', revision: 7 };
    const server = { ...base, name: 'Server edit', revision: 8 };
    expect(productDifferences(base, local, server).map((entry) => entry.field)).toEqual(['name', 'description']);
    expect(local.revision).toBe(7);
  });
});
