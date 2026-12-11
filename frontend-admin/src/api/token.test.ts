// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { api, getAdminToken, setAdminToken } from './client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setAdminToken(null);
  sessionStorage.clear();
});

it('checks a typed key without the session cookie left in the browser', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetcher);
  expect(await api.isValidAdminToken('wrong')).toBe(false);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][1].credentials).toBe('omit');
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
