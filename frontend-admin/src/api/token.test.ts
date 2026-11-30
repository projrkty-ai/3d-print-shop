// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { api, getAdminToken, setAdminToken } from './client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setAdminToken(null);
  sessionStorage.clear();
});

it('uses the tab memory token when session storage is blocked', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  setAdminToken('test-key');
  expect(getAdminToken()).toBe('test-key');
  const fetcher = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  await api.listProducts();
  expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
  setAdminToken(null);
  expect(getAdminToken()).toBeNull();
});
