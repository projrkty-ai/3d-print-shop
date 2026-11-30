import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { MAX_QUANTITY } from '../config';
import type { CartItem } from '../types';
import { createId } from '../utils/ids';
import { usePersistentState } from './usePersistentState';

interface CartContextValue {
  items: CartItem[];
  itemCount: number;
  total: number;
  addItem: (item: Omit<CartItem, 'id' | 'addedAt'>) => void;
  addItems: (items: Omit<CartItem, 'id' | 'addedAt'>[]) => void;
  replaceItem: (id: string, item: Omit<CartItem, 'id' | 'addedAt'>) => void;
  updateQuantity: (id: string, quantity: number) => void;
  removeItem: (id: string) => void;
  clear: () => void;
  persistenceError: string | null;
}

const CartContext = createContext<CartContextValue | null>(null);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSurfaceCustomization = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  return typeof value.colorId === 'string'
    && isRecord(value.partColors) && Object.values(value.partColors).every((color) => typeof color === 'string')
    && typeof value.engravingText === 'string'
    && typeof value.engravingFont === 'string'
    && (typeof value.engravingColorId === 'string' || value.engravingColorId === null)
    && (value.textureDataUrl === null || (typeof value.textureDataUrl === 'string'
      && value.textureDataUrl.length <= 3_000_000
      && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(value.textureDataUrl)));
};

const isPercent = (value: unknown, min = 0): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= 100;
function isComponentSelection(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value) || !isRecord(value.dimensions)) return false;
  const dimensions = value.dimensions;
  return typeof value.productId === 'string' && typeof value.revision === 'number'
    && Number.isInteger(value.revision) && value.revision > 0
    && ['widthMm', 'depthMm', 'heightMm'].every((axis) => typeof dimensions[axis] === 'number' && Number.isFinite(dimensions[axis]));
}

function isDecorationLayout(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const { text, texture } = value;
  return (text === undefined || (isRecord(text)
    && isPercent(text.centerX) && isPercent(text.centerY)
    && typeof text.horizontalAlign === 'string' && ['left', 'center', 'right'].includes(text.horizontalAlign)
    && typeof text.verticalAlign === 'string' && ['top', 'middle', 'bottom'].includes(text.verticalAlign)))
    && (texture === undefined || (isRecord(texture)
      && isPercent(texture.centerX) && isPercent(texture.centerY)
      && isPercent(texture.width, 1) && isPercent(texture.height, 1)));
}

function isAppearance(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value.colorName === 'string' && typeof value.colorHex === 'string'
    && (value.engravingColor === undefined || (isRecord(value.engravingColor)
      && typeof value.engravingColor.name === 'string' && typeof value.engravingColor.hex === 'string'))
    && (value.parts === undefined || (Array.isArray(value.parts) && value.parts.every((part: unknown) =>
      isRecord(part) && typeof part.name === 'string'
      && typeof part.colorName === 'string' && typeof part.colorHex === 'string')))
    && isDecorationLayout(value.decorationLayout);
}

function isPlateSnapshot(value: unknown, choices: Record<string, unknown>): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const ids = new Set<number>();
  return value.every((plate: unknown) => {
    if (!isRecord(plate) || typeof plate.id !== 'number' || !Number.isInteger(plate.id) || plate.id < 0
      || ids.has(plate.id) || !Object.hasOwn(choices, String(plate.id))
      || typeof plate.name !== 'string' || typeof plate.objectCount !== 'number'
      || !Number.isInteger(plate.objectCount) || plate.objectCount < 0
      || (plate.appearance !== undefined && !isAppearance(plate.appearance))) return false;
    ids.add(plate.id);
    return true;
  });
}

export const isCart = (value: unknown): value is CartItem[] => Array.isArray(value) && value.every((item) => {
  if (!isRecord(item) || !isRecord(item.customization)) return false;
  const customization = item.customization;
  return typeof item.id === 'string'
    && typeof item.productId === 'string'
    && typeof item.productName === 'string'
    && typeof item.sizeLabel === 'string'
    && typeof item.colorName === 'string'
    && typeof item.colorHex === 'string'
    && typeof item.quantity === 'number' && Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= MAX_QUANTITY
    && typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice >= 0
    && typeof item.addedAt === 'string'
    && (item.batchId === undefined || (typeof item.batchId === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(item.batchId)))
    && isSurfaceCustomization(customization)
    && isRecord(customization.dimensions)
    && typeof customization.dimensions.widthMm === 'number' && Number.isFinite(customization.dimensions.widthMm)
    && typeof customization.dimensions.depthMm === 'number' && Number.isFinite(customization.dimensions.depthMm)
    && typeof customization.dimensions.heightMm === 'number' && Number.isFinite(customization.dimensions.heightMm)
    && (customization.template === undefined || (isRecord(customization.template)
      && typeof customization.template.version === 'number' && Number.isInteger(customization.template.version) && customization.template.version > 0
      && typeof customization.template.compartments === 'number' && Number.isInteger(customization.template.compartments) && customization.template.compartments > 0))
    && isComponentSelection(customization.fitWith)
    && isRecord(customization.plates)
    && Object.values(customization.plates).every(isSurfaceCustomization)
    && isAppearance(item)
    && isPlateSnapshot(item.plates, customization.plates);
});

const clampQuantity = (q: number) => Number.isFinite(q) ? Math.min(MAX_QUANTITY, Math.max(1, Math.round(q))) : 1;

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems, persistenceError] = usePersistentState<CartItem[]>('printforge.cart', () => [], isCart);

  const addItem = useCallback(
    (item: Omit<CartItem, 'id' | 'addedAt'>) =>
      setItems((prev) => prev.length >= 50 ? prev : [
        ...prev,
        { ...item, quantity: clampQuantity(item.quantity), id: createId('item'), addedAt: new Date().toISOString() },
      ]),
    [setItems],
  );

  const updateQuantity = useCallback(
    (id: string, quantity: number) =>
      setItems((prev) => prev.map((i) => (i.id === id ? { ...i, quantity: clampQuantity(quantity) } : i))),
    [setItems],
  );
  const addItems = useCallback((entries: Omit<CartItem, 'id' | 'addedAt'>[]) => setItems((previous) => previous.length + entries.length > 50 ? previous : [
    ...previous, ...entries.map((item) => ({
      ...item, quantity: clampQuantity(item.quantity), id: createId('item'), addedAt: new Date().toISOString(),
    })),
  ]), [setItems]);
  const replaceItem = useCallback((id: string, item: Omit<CartItem, 'id' | 'addedAt'>) => setItems((previous) =>
    previous.map((old) => old.id === id ? { ...old, ...item, id: old.id, addedAt: old.addedAt, quantity: clampQuantity(item.quantity) } : old),
  ), [setItems]);

  const removeItem = useCallback((id: string) => setItems((prev) => prev.filter((i) => i.id !== id)), [setItems]);
  const clear = useCallback(() => setItems([]), [setItems]);

  const value = useMemo(() => {
    const itemCount = items.reduce((n, i) => n + i.quantity, 0);
    const total = Math.round(items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0) * 100) / 100;
    return { items, itemCount, total, addItem, addItems, replaceItem, updateQuantity, removeItem, clear, persistenceError };
  }, [items, addItem, addItems, replaceItem, updateQuantity, removeItem, clear, persistenceError]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
  return ctx;
}
