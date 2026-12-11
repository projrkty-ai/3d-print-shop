import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import type { OrderSource, PlacedOrder } from '../types';

interface OrderCode {
  number: string;
  trackingToken: string;
}

/** What a customer needs after checkout; the server never reveals the tracking code again. */
export interface LastOrder extends OrderCode {
  /** Absent on orders kept before other sources than the cart existed. */
  source?: OrderSource;
  email: string;
  /** Null while the shop still has to quote a price. */
  total: number | null;
  /** Part of the total; charged once per order. */
  handlingFee?: number;
  /** The cart total it replaced, to explain any price change; null for orders that didn't come from the cart. */
  cartTotal: number | null;
  /** An earlier attempt had placed it; later changes are not included and the customer's choices were kept. */
  changesIgnored?: boolean;
  /** Orders placed before it whose codes the customer has not confirmed saving. */
  earlier?: OrderCode[];
}

interface LastOrderState {
  lastOrder: LastOrder | null;
  setLastOrder: (order: LastOrder | null) => void;
  /** Number of the order whose full confirmation the current page shows. */
  shownOnPage: string | null;
  setShownOnPage: (number: string | null) => void;
}

const KEY = 'printforge.lastOrder';
const LastOrderContext = createContext<LastOrderState | null>(null);

const isCode = (value: unknown): value is OrderCode => typeof value === 'object' && value !== null
  && 'number' in value && typeof value.number === 'string' && 'trackingToken' in value && typeof value.trackingToken === 'string';

function isLastOrder(value: unknown): value is LastOrder {
  if (typeof value !== 'object' || value === null) return false;
  const order = value as Record<string, unknown>;
  return isCode(value) && typeof order.email === 'string'
    && (order.total === null || Number.isFinite(order.total)) && (order.cartTotal === null || Number.isFinite(order.cartTotal))
    && (order.handlingFee === undefined || Number.isFinite(order.handlingFee))
    && (order.source === undefined || typeof order.source === 'string')
    && (order.earlier === undefined || (Array.isArray(order.earlier) && order.earlier.every(isCode)));
}

/** The part of a placed order worth keeping; `cartTotal` only for orders from the cart. */
export const toLastOrder = (order: PlacedOrder, cartTotal: number | null = null): LastOrder => ({
  number: order.number, trackingToken: order.trackingToken, source: order.source, email: order.customer.email,
  total: order.price.total, handlingFee: order.price.handlingFee, cartTotal, changesIgnored: order.changesIgnored,
});

/**
 * Keeps the placed order above the routes and in this tab's session, so leaving or reloading the page
 * can't lose its tracking code. Not in localStorage: a shared computer must not keep it.
 */
export function LastOrderProvider({ children }: { children: ReactNode }) {
  const [lastOrder, setValue] = useState<LastOrder | null>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
      return isLastOrder(saved) ? saved : null;
    } catch (error) {
      console.warn('Could not restore the last order', error);
      return null;
    }
  });
  const [shownOnPage, setShownOnPage] = useState<string | null>(null);
  const setLastOrder = useCallback((order: LastOrder | null) => {
    setValue((previous) => {
      if (!order || !previous) return order;
      const earlier = [{ number: previous.number, trackingToken: previous.trackingToken }, ...(previous.earlier ?? [])]
        .filter((code) => code.number !== order.number);
      return { ...order, ...(earlier.length > 0 && { earlier }) };
    });
  }, []);
  useLayoutEffect(() => {
    try {
      if (lastOrder) sessionStorage.setItem(KEY, JSON.stringify(lastOrder));
      else sessionStorage.removeItem(KEY);
    } catch (error) {
      console.warn('Could not keep the last order for this tab', error);
    }
  }, [lastOrder]);
  const value = useMemo(() => ({ lastOrder, setLastOrder, shownOnPage, setShownOnPage }), [lastOrder, setLastOrder, shownOnPage]);
  return <LastOrderContext.Provider value={value}>{children}</LastOrderContext.Provider>;
}

export function useLastOrder() {
  const context = useContext(LastOrderContext);
  if (!context) throw new Error('useLastOrder must be used within LastOrderProvider');
  return context;
}

/** For a page showing an order's confirmation with its code: the reminder on every page leaves it out meanwhile. */
export function useShownOnPage(number: string | null) {
  const { setShownOnPage } = useLastOrder();
  useLayoutEffect(() => {
    if (!number) return;
    setShownOnPage(number);
    return () => setShownOnPage(null);
  }, [number, setShownOnPage]);
}
