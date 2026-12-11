import { t } from '../i18n';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type ProductBody } from '../api/client';
import type { Product } from '../types';
import { useAdminAuth } from './AdminAuthContext';
import { clearProductRecoveries } from '../utils/productRecovery';

type LoadState = { status: 'loading' } | { status: 'ready' } | { status: 'error'; message: string };

interface ProductsContextValue {
  products: Product[];
  load: LoadState;
  getProduct: (id: string) => Product | undefined;
  reload: () => Promise<void>;
  createProduct: (product: ProductBody) => Promise<Product>;
  updateProduct: (id: string, product: ProductBody) => Promise<Product>;
  deleteProduct: (id: string) => Promise<void>;
}

const ProductsContext = createContext<ProductsContextValue | null>(null);

/** Products come from the API: customers get published ones, signed-in admins get all. */
export function ProductsProvider({ children }: { children: ReactNode }) {
  const { token, signOut } = useAdminAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const requestVersion = useRef(0);
  const currentToken = useRef(token);
  currentToken.current = token;

  const reload = useCallback(async () => {
    const version = ++requestVersion.current;
    const requestedToken = token;
    if (requestedToken === null) {
      setProducts([]);
      setLoad({ status: 'ready' });
      return;
    }
    setLoad({ status: 'loading' });
    try {
      const result = await api.listProducts();
      if (version !== requestVersion.current || requestedToken !== currentToken.current) return;
      setProducts(result);
      setLoad({ status: 'ready' });
    } catch (err) {
      if (version !== requestVersion.current || requestedToken !== currentToken.current) return;
      if (err instanceof ApiError && err.status === 401) signOut();
      setLoad({ status: 'error', message: err instanceof ApiError ? err.message : t("Could not load products.") });
    }
  }, [token, signOut]);

  // Signing in or out changes which products the API returns.
  useEffect(() => {
    setProducts([]);
    if (token === null) {
      try { clearProductRecoveries(); } catch { /* Storage may be disabled; in-memory edits are not persisted. */ }
    }
    void reload();
    return () => { requestVersion.current++; };
  }, [reload, token]);

  const getProduct = useCallback((id: string) => products.find((p) => p.id === id), [products]);

  const createProduct = useCallback(async (body: ProductBody) => {
    const requestedToken = currentToken.current;
    const created = await api.createProduct(body);
    if (requestedToken === currentToken.current) setProducts((prev) => [...prev, created]);
    return created;
  }, []);

  const updateProduct = useCallback(async (id: string, body: ProductBody) => {
    const requestedToken = currentToken.current;
    const updated = await api.updateProduct(id, body);
    if (requestedToken === currentToken.current) setProducts((prev) => prev.map((p) => (p.id === id ? updated : p)));
    return updated;
  }, []);

  const deleteProduct = useCallback(async (id: string) => {
    const requestedToken = currentToken.current;
    await api.deleteProduct(id);
    if (requestedToken === currentToken.current) setProducts((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const value = useMemo(
    () => ({ products, load, getProduct, reload, createProduct, updateProduct, deleteProduct }),
    [products, load, getProduct, reload, createProduct, updateProduct, deleteProduct],
  );

  return <ProductsContext.Provider value={value}>{children}</ProductsContext.Provider>;
}

export function useProducts(): ProductsContextValue {
  const ctx = useContext(ProductsContext);
  if (!ctx) throw new Error('useProducts must be used inside <ProductsProvider>');
  return ctx;
}
