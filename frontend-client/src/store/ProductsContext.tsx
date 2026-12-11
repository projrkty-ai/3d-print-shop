import { t } from '../i18n';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import type { Product } from '../types';

type LoadState = { status: 'loading' } | { status: 'ready' } | { status: 'error'; message: string };
interface ProductsContextValue {
  products: Product[];
  load: LoadState;
  getProduct: (id: string) => Product | undefined;
  reload: () => Promise<void>;
  /** Why the last background refresh failed; the products shown may be out of date. */
  refreshError: string | null;
}
const REFRESH_INTERVAL_MS = 15_000;
const ProductsContext = createContext<ProductsContextValue | null>(null);

export function ProductsProvider({ children }: { children: ReactNode }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  /** Background refreshes keep the page as it is: they only replace products that changed. */
  const refresh = useCallback(async (background: boolean) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (!background) setLoad({ status: 'loading' });
    try {
      const result = await api.listProducts(controller.signal);
      if (controller.signal.aborted) return;
      setProducts((previous) => JSON.stringify(previous) === JSON.stringify(result) ? previous : result);
      setLoad({ status: 'ready' });
      setRefreshError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof ApiError ? err.message : t("Could not load products.");
      // Losing the last products would close an open configuration or checkout form.
      setLoad((current) => background && current.status === 'ready' ? current : { status: 'error', message });
      setRefreshError(background ? message : null);
    }
  }, []);
  const reload = useCallback(() => refresh(false), [refresh]);
  const ready = load.status === 'ready';
  useEffect(() => {
    void reload();
    return () => request.current?.abort();
  }, [reload]);
  // Prices follow the shop's current rates; checkout still confirms them with the server.
  useEffect(() => {
    if (!ready) return;
    const update = () => { if (document.visibilityState !== 'hidden') void refresh(true); };
    const timer = window.setInterval(update, REFRESH_INTERVAL_MS);
    window.addEventListener('focus', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', update);
    };
  }, [ready, refresh]);
  const getProduct = useCallback((id: string) => products.find((product) => product.id === id), [products]);
  const value = useMemo(() => ({ products, load, getProduct, reload, refreshError }), [products, load, getProduct, reload, refreshError]);
  return <ProductsContext.Provider value={value}>{children}</ProductsContext.Provider>;
}

export function useProducts(): ProductsContextValue {
  const context = useContext(ProductsContext);
  if (!context) throw new Error('useProducts must be used inside <ProductsProvider>');
  return context;
}
