import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { MAX_QUANTITY } from '../config';
import type { CartItem } from '../types';
import { createId } from '../utils/ids';
import { usePersistentState } from './usePersistentState';
import { isSurfaceCustomization, withSavedDefaults } from './useProductDraft';
import { useProducts } from './ProductsContext';
import { calculatePrice } from '../utils/pricing';
import { normalizeCustomizationWithReport } from '../utils/customization';
import { productDimensionsError } from '../utils/scaling';

interface CartContextValue {
  items: CartItem[];
  itemCount: number;
  /** Everything the customer pays: the items and the handling fee. */
  total: number;
  /** Charged once per order. */
  handlingFee: number;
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
  const { text, texture, extrudedText } = value;
  return (text === undefined || (isRecord(text)
    && isPercent(text.centerX) && isPercent(text.centerY)
    && typeof text.horizontalAlign === 'string' && ['left', 'center', 'right'].includes(text.horizontalAlign)
    && typeof text.verticalAlign === 'string' && ['top', 'middle', 'bottom'].includes(text.verticalAlign)))
    && (texture === undefined || (isRecord(texture)
      && isPercent(texture.centerX) && isPercent(texture.centerY)
      && isPercent(texture.width, 1) && isPercent(texture.height, 1)))
    && (extrudedText === undefined || (isRecord(extrudedText)
      && (['x', 'y', 'z', 'rotationDeg', 'tiltDeg', 'sizeMm', 'depthMm', 'lineSpacing'] as const).every((key) =>
        typeof extrudedText[key] === 'number' && Number.isFinite(extrudedText[key]))
      && typeof extrudedText.horizontalAlign === 'string' && ['left', 'center', 'right'].includes(extrudedText.horizontalAlign)
      && typeof extrudedText.verticalAlign === 'string' && ['top', 'middle', 'bottom'].includes(extrudedText.verticalAlign)
      && typeof extrudedText.defaultText === 'string'));
}

const isTextureSummary = (value: unknown): boolean => value === undefined || (isRecord(value)
  && (value.source === 'custom' || (value.source === 'library'
    && typeof value.id === 'string' && typeof value.name === 'string' && typeof value.url === 'string')));

const isPrintVariantSummary = (value: unknown): boolean => value === undefined || (isRecord(value)
  && typeof value.id === 'string' && typeof value.label === 'string' && typeof value.material === 'string'
  && typeof value.nozzleMm === 'number' && Number.isFinite(value.nozzleMm)
  && typeof value.layerHeightMm === 'number' && Number.isFinite(value.layerHeightMm));

function isAppearance(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value.colorName === 'string' && typeof value.colorHex === 'string'
    && (value.engravingColor === undefined || (isRecord(value.engravingColor)
      && typeof value.engravingColor.name === 'string' && typeof value.engravingColor.hex === 'string'))
    && (value.parts === undefined || (Array.isArray(value.parts) && value.parts.every((part: unknown) =>
      isRecord(part) && typeof part.name === 'string'
      && (part.key === undefined || typeof part.key === 'string')
      && typeof part.colorName === 'string' && typeof part.colorHex === 'string')))
    && isTextureSummary(value.texture) && isPrintVariantSummary(value.printVariant)
    && isDecorationLayout(value.decorationLayout);
}

function isPlateSnapshot(value: unknown, choices: Record<string, unknown>): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const ids = new Set<number>();
  // Without choices per plate, every plate looks like the item's own choices.
  const shared = Object.keys(choices).length === 0;
  return value.every((plate: unknown) => {
    if (!isRecord(plate) || typeof plate.id !== 'number' || !Number.isInteger(plate.id) || plate.id < 0
      || ids.has(plate.id) || (!shared && !Object.hasOwn(choices, String(plate.id)))
      || typeof plate.name !== 'string' || typeof plate.objectCount !== 'number'
      || !Number.isInteger(plate.objectCount) || plate.objectCount < 0
      || (plate.appearance !== undefined && !isAppearance(plate.appearance))) return false;
    ids.add(plate.id);
    return true;
  });
}

export const isCart = (value: unknown): value is CartItem[] => Array.isArray(value) && value.every((item) => {
  if (!isRecord(item) || !isRecord(item.customization)) return false;
  const customization = withSavedDefaults(item.customization);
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

/** Adds the choices older storefronts left out (see `withSavedDefaults`). */
const migrateCart = (items: CartItem[]) => items.map((item) => ({ ...item, customization: withSavedDefaults(item.customization) }));

const clampQuantity = (q: number) => Number.isFinite(q) ? Math.min(MAX_QUANTITY, Math.max(1, Math.round(q))) : 1;

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems, persistenceError] = usePersistentState<CartItem[]>('printforge.cart', () => [], isCart, migrateCart);
  const { products } = useProducts();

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
    // Items follow the shop's current rates; the server still has the last word at checkout.
    const pricedItems = items.map((item) => {
      const product = products.find((product) => product.id === item.productId);
      if (!product || product.colors.length === 0) return item;
      const { customization, changes } = normalizeCustomizationWithReport(product, item.customization);
      // Choices an older storefront left to the defaults are spelled out, so checkout sees no difference;
      // choices that would really change stay as they are for the customer to review.
      const current = changes.length === 0 ? { ...item, customization } : item;
      if (!product.catalogPricing || productDimensionsError(product, customization.dimensions)) return current;
      const { unitPrice } = calculatePrice(product, customization);
      return Number.isFinite(unitPrice) ? { ...current, unitPrice } : current;
    });
    const itemCount = pricedItems.reduce((n, i) => n + i.quantity, 0);
    const handlingFee = items.length > 0 ? products.find((product) => product.catalogPricing)?.catalogPricing?.handlingFee ?? 0 : 0;
    const total = Math.round((handlingFee + pricedItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0)) * 100) / 100;
    return { items: pricedItems, itemCount, total, handlingFee, addItem, addItems, replaceItem, updateQuantity, removeItem, clear, persistenceError };
  }, [items, products, addItem, addItems, replaceItem, updateQuantity, removeItem, clear, persistenceError]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
  return ctx;
}
