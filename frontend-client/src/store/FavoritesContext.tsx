import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { usePersistentState } from './usePersistentState';

interface Favorites {
  ids: string[];
  toggle: (id: string) => void;
  persistenceError: string | null;
}

const FavoritesContext = createContext<Favorites | null>(null);

function isFavorites(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 120);
}

export function FavoritesProvider({ children }: { children: ReactNode }) {
  const [ids, setIds, persistenceError] = usePersistentState<string[]>(
    'printforge.favorites', () => [], isFavorites, (stored) => [...new Set(stored)],
  );
  const toggle = useCallback((id: string) => {
    setIds((previous) => previous.includes(id) ? previous.filter((saved) => saved !== id) : [...previous, id]);
  }, [setIds]);
  const value = useMemo(() => ({ ids, toggle, persistenceError }), [ids, toggle, persistenceError]);
  return <FavoritesContext.Provider value={value}>{children}</FavoritesContext.Provider>;
}

export function useFavorites() {
  const context = useContext(FavoritesContext);
  if (!context) throw new Error('useFavorites must be used within FavoritesProvider');
  return context;
}
