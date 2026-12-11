import { ApiError } from '../api/client';
import type { PlacedOrder } from '../types';

const KEY = 'printforge.checkoutKey';
const memoryKeys = new Map<string, string>();

/**
 * Which checkout a key belongs to: the cart (''), the customer's own models, or one project or Print on
 * Demand product. Separate keys keep one checkout's unconfirmed order from answering another's.
 */
export type CheckoutScope = '' | 'upload' | `project:${string}` | `printOnDemand:${string}`;

const storageKey = (scope: CheckoutScope) => (scope ? `${KEY}:${scope}` : KEY);

/**
 * Secret that stays the same until this tab's checkout succeeds. When a response is lost, repeating the
 * request with it returns the placed order and its tracking code instead of ordering twice.
 */
export function checkoutKey(scope: CheckoutScope = ''): string {
  const name = storageKey(scope);
  try {
    const saved = sessionStorage.getItem(name);
    if (saved && /^[A-Za-z0-9_-]{43}$/.test(saved)) return saved;
  } catch { /* Storage unavailable: the key lasts until the page is reloaded. */ }
  const key = memoryKeys.get(name) ?? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  memoryKeys.set(name, key);
  try { sessionStorage.setItem(name, key); } catch { /* As above. */ }
  return key;
}

/** Call once the order is confirmed, so the next checkout places a new one. */
export function finishCheckout(scope: CheckoutScope = '') {
  memoryKeys.delete(storageKey(scope));
  try { sessionStorage.removeItem(storageKey(scope)); } catch { /* Nothing was stored. */ }
}

/** The tracking code arrives only with this response, so closing the page before it would lose it. */
const warnBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();

/** Places an order with its checkout's key, warning customers who try to leave before it is confirmed. */
export async function placeOrder(scope: CheckoutScope, place: (checkoutKey: string) => Promise<PlacedOrder>): Promise<PlacedOrder> {
  window.addEventListener('beforeunload', warnBeforeLeaving);
  try {
    const order = await place(checkoutKey(scope));
    finishCheckout(scope);
    return order;
  } finally {
    window.removeEventListener('beforeunload', warnBeforeLeaving);
  }
}

/** Whether the order may have been placed although its confirmation never arrived. */
export const mayBePlaced = (error: unknown) => !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
