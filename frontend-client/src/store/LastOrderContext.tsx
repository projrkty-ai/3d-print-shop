import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/** What a customer needs after checkout; the server never reveals the tracking code again. */
export interface LastOrder {
  number: string;
  trackingToken: string;
  email: string;
  total: number;
  /** The cart total it replaced, to explain any price change. */
  cartTotal: number;
  /** An earlier attempt had placed it; later changes are not included and the cart was kept. */
  changesIgnored?: boolean;
}

interface LastOrderState {
  lastOrder: LastOrder | null;
  setLastOrder: (order: LastOrder | null) => void;
}

const KEY = 'printforge.lastOrder';
const LastOrderContext = createContext<LastOrderState | null>(null);

function isLastOrder(value: unknown): value is LastOrder {
  if (typeof value !== 'object' || value === null) return false;
  const order = value as Record<string, unknown>;
  return ['number', 'trackingToken', 'email'].every((key) => typeof order[key] === 'string')
    && Number.isFinite(order.total) && Number.isFinite(order.cartTotal);
}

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
  const setLastOrder = useCallback((order: LastOrder | null) => {
    setValue(order);
    try {
      if (order) sessionStorage.setItem(KEY, JSON.stringify(order));
      else sessionStorage.removeItem(KEY);
    } catch (error) {
      console.warn('Could not keep the last order for this tab', error);
    }
  }, []);
  const value = useMemo(() => ({ lastOrder, setLastOrder }), [lastOrder, setLastOrder]);
  return <LastOrderContext.Provider value={value}>{children}</LastOrderContext.Provider>;
}

export function useLastOrder() {
  const context = useContext(LastOrderContext);
  if (!context) throw new Error('useLastOrder must be used within LastOrderProvider');
  return context;
}
