// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { PlateAppearanceCopy } from '../components/PlateAppearanceCopy';
import { SavedConfigurations } from '../components/SavedConfigurations';
import { ShareConfiguration } from '../components/ShareConfiguration';
import { createSeedProducts } from '../data/seedProducts';
import { publishedSlicing, testVariant } from '../testing';
import type { CartItem, Customization, ExtrudedTextLayout, Product } from '../types';
import { defaultCustomization, normalizeCustomization, normalizeCustomizationWithReport } from '../utils/customization';
import { summarizeConfiguration } from '../utils/orderLines';
import { calculatePrice } from '../utils/pricing';
import { repairFieldLabel, repairValueLabel } from '../utils/repairLabels';
import { prepareReorder } from '../utils/reorder';
import { isCart } from './CartContext';
import { useConfigurationHistory } from './useConfigurationHistory';
import { isProductDraft, saveCustomization, restoreCustomization, useProductDraft } from './useProductDraft';

const lettering: ExtrudedTextLayout = {
  x: 0, y: -40, z: 60, rotationDeg: 0, tiltDeg: 0, sizeMm: 14, depthMm: 1.5, lineSpacing: 1.2,
  horizontalAlign: 'center', verticalAlign: 'middle', defaultText: 'Hello',
};

/** A two-plate set offering everything: shop textures, 3D lettering on both plates and print variants. */
function fullProduct(): Product {
  const product = createSeedProducts().find(({ id }) => id === 'star-vase-set')!;
  product.published = true;
  product.texture = { enabled: true, price: 7, allowCustom: true, options: [{ id: 'marble', name: 'Marble', url: '/api/media-files/marble' }] };
  product.mesh = { ...product.mesh!, plates: product.mesh!.plates.map((plate) => ({ ...plate, decorationLayout: { extrudedText: lettering } })) };
  product.slicing = publishedSlicing(product, [
    { plateId: 1, variants: [testVariant('fine', 'Fine'), testVariant('fast', 'Fast')], defaultVariantId: 'fast' },
    { plateId: 2, variants: [testVariant('std', 'Standard')], defaultVariantId: 'std' },
  ]);
  product.catalogPricing = {
    ratesPerCm3: { PLA: 0.2, PETG: 0.2, ABS: 0.2, ASA: 0.2, TPU: 0.2, resin: 0.3 }, handlingFee: 5, updatedAt: null,
    variantPrices: { '1:fine': 6.5, '1:fast': 3, '2:std': 1.5 },
  };
  return product;
}
const choices = { textureId: 'marble', extrudedText: 'Anna', extrudedSizeMm: 16, variantId: 'fine' };
function configured(product: Product): Customization {
  const defaults = defaultCustomization(product);
  return normalizeCustomization(product, { ...defaults, plates: { ...defaults.plates, 1: { ...defaults.plates[1], ...choices } } });
}

let container: HTMLDivElement;
let root: Root;
let product: Product;
let customization: Customization;
const render = (node: ReactNode) => act(async () => root.render(node));
const click = (text: string) => act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === text)!.click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  product = fullProduct();
  customization = configured(product);
  expect(customization.plates[1]).toMatchObject(choices);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shop textures, 3D lettering and print variants', () => {
  it('are kept in the cart with their snapshots, which are validated when restored', () => {
    const item: CartItem = {
      id: 'line', addedAt: '2026-01-01', productId: product.id, productName: product.name, customization,
      ...summarizeConfiguration(product, customization), quantity: 1, unitPrice: calculatePrice(product, customization).unitPrice,
    };
    const restored: unknown = JSON.parse(JSON.stringify([item]));
    expect(isCart(restored)).toBe(true);
    expect(restored).toMatchObject([{ customization: { plates: { 1: choices } }, plates: [
      { appearance: { texture: { source: 'library', name: 'Marble' }, printVariant: { label: 'Fine' }, decorationLayout: { extrudedText: lettering } } },
      { appearance: { printVariant: { label: 'Standard' } } },
    ] }]);
    const withChoice = (patch: object) => [{ ...item, customization: { ...customization, ...patch } }];
    for (const invalid of [{ textureId: 1 }, { extrudedText: null }, { extrudedSizeMm: '16' }, { variantId: 7 }]) {
      expect(isCart(withChoice(invalid))).toBe(false);
    }
    for (const invalid of [
      { texture: { source: 'library' } }, { printVariant: { id: 'x' } }, { decorationLayout: { extrudedText: { ...lettering, x: 'left' } } },
    ]) expect(isCart([{ ...item, ...invalid }])).toBe(false);
  });

  it('survive the browser draft and reject malformed saved choices', async () => {
    const draft = { version: 1, quantity: 1, customization: saveCustomization(customization) };
    expect(isProductDraft(JSON.parse(JSON.stringify(draft)))).toBe(true);
    expect(restoreCustomization(saveCustomization(customization))).toEqual(customization);
    expect(isProductDraft({ ...draft, customization: { ...draft.customization, variantId: 7 } })).toBe(false);
    localStorage.setItem(`printforge.productDraft:${product.id}`, JSON.stringify(draft));
    let restored!: ReturnType<typeof useProductDraft>;
    function Probe() { restored = useProductDraft(product); return null; }
    await render(<Probe />);
    expect(restored.draft.plates[1]).toMatchObject(choices);
    expect(restored.repairs).toEqual([]);
  });

  it('are undone and redone', async () => {
    let history!: ReturnType<typeof useConfigurationHistory>;
    let value!: Customization;
    function Probe() {
      const [current, setCurrent] = useState(defaultCustomization(product));
      value = current;
      history = useConfigurationHistory(current, setCurrent);
      return null;
    }
    await render(<Probe />);
    act(() => history.change(customization));
    act(() => history.undo());
    expect(value.plates[1]).not.toHaveProperty('textureId');
    act(() => history.redo());
    expect(value.plates[1]).toMatchObject(choices);
  });

  it('are reordered at the current price, and only while still offered', () => {
    const order = [{ productId: product.id, customization, quantity: 1 }];
    const [line] = prepareReorder(order, [product])!;
    expect(line.customization.plates[1]).toMatchObject(choices);
    expect(line.plates?.[0].appearance).toMatchObject({ texture: { name: 'Marble' }, printVariant: { label: 'Fine' } });
    expect(line.unitPrice).toBe(calculatePrice(product, customization).unitPrice);
    expect(prepareReorder(order, [{ ...product, texture: { ...product.texture, options: [] } }])).toBeNull();
    const withoutFine = product.slicing!.map((plate) => ({ ...plate, variants: plate.variants.filter(({ id }) => id !== 'fine') }));
    expect(prepareReorder(order, [{ ...product, slicing: withoutFine }])).toBeNull();
    // A size outside the range the shop now offers.
    expect(prepareReorder([{ ...order[0], customization: { ...customization, dimensions: { widthMm: 19.2, depthMm: 19.2, heightMm: 36 } } }], [product])).toBeNull();
  });

  it('are shared and saved with the configuration', async () => {
    const create = vi.spyOn(api, 'createSharedConfiguration').mockResolvedValue({ id: 'A'.repeat(43), expiresAt: '2026-01-01' });
    const restore = vi.fn();
    await render(<MemoryRouter>
      <ShareConfiguration productId={product.id} customization={customization} quantity={1} canShare onRestore={restore} />
      <SavedConfigurations productId={product.id} customization={customization} quantity={2} onRestore={restore} />
    </MemoryRouter>);
    await click('Create share link');
    expect(create.mock.calls[0][0].customization.plates[1]).toMatchObject(choices);
    const name = container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'For Anna');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Save configuration');
    await click('Restore');
    expect(restore).toHaveBeenCalledWith(customization, 2);
  });

  it('are copied to another plate, except the plate’s own print variant', async () => {
    const apply = vi.fn<(value: Customization) => void>();
    await render(<PlateAppearanceCopy product={product} value={customization} onApply={apply} />);
    const boxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await act(async () => boxes[0].click()); // the other plate
    await act(async () => boxes.at(-1)!.click()); // texture, next to the preselected lettering
    await click('Apply selected fields');
    expect(apply.mock.calls[0][0].plates[2]).toMatchObject({ textureId: 'marble', extrudedText: 'Anna', extrudedSizeMm: 16, variantId: 'std' });
  });

  it('are named in the repair report when the shop withdraws them', () => {
    const changed: Product = {
      ...product, texture: { ...product.texture, options: [] },
      slicing: product.slicing!.map((plate) => ({ ...plate, variants: plate.variants.filter(({ id }) => id !== 'fine') })),
      mesh: { ...product.mesh!, plates: product.mesh!.plates.map((plate) => ({ ...plate, decorationLayout: undefined })) },
    };
    const report = normalizeCustomizationWithReport(changed, customization).changes.map((change) =>
      `${repairFieldLabel(change)}: ${repairValueLabel(changed, change, change.before)} → ${repairValueLabel(changed, change, change.after)}`);
    expect(report).toEqual([
      'Shop texture: marble → —', 'Print quality: fine → Fast', '3D lettering text: Anna → —', 'Lettering size: 16 mm → —',
    ]);
  });
});
