const KEY = 'printforge.checkoutKey';
let memoryKey: string | null = null;

/**
 * Secret that stays the same until this tab's checkout succeeds. When a response is lost, repeating the
 * request with it returns the placed order and its tracking code instead of ordering twice.
 */
export function checkoutKey(): string {
  try {
    const saved = sessionStorage.getItem(KEY);
    if (saved && /^[A-Za-z0-9_-]{43}$/.test(saved)) return saved;
  } catch { /* Storage unavailable: the key lasts until the page is reloaded. */ }
  memoryKey ??= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  try { sessionStorage.setItem(KEY, memoryKey); } catch { /* As above. */ }
  return memoryKey;
}

/** Call once the order is confirmed, so the next checkout places a new one. */
export function finishCheckout() {
  memoryKey = null;
  try { sessionStorage.removeItem(KEY); } catch { /* Nothing was stored. */ }
}
