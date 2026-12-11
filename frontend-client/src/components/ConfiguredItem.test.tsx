// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemSwatch, ConfigurationDetails } from './ConfiguredItem';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from '../utils/customization';

let container: HTMLDivElement;
let root: Root;

function render(node: ReactNode) {
  act(() => root.render(node));
}

function configuredProduct(plates: NonNullable<ReturnType<typeof itemPlates>> = []) {
  const product = createSeedProducts()[0];
  if (!product.mesh) throw new Error('Expected the seed product to have a model file.');
  product.mesh.selectedPlates = plates.map(({ id }) => id);
  product.mesh.plates = plates.map(({ id, name, objectCount }) => ({ id, name, objectCount, parts: [] }));
  const customization = defaultCustomization(product);
  return {
    item: {
      customization,
      sizeLabel: '100%',
      colorName: 'Root color',
      colorHex: '#123456',
      parts: undefined,
      plates,
    },
    product,
  };
}

function itemPlates() {
  return [
    { id: 1, name: 'Base', objectCount: 1, appearance: { colorName: 'Gold', colorHex: '#c9a227' } },
    { id: 2, name: 'Lid', objectCount: 1, appearance: { colorName: 'Teal', colorHex: '#1f8a8a' } },
  ];
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('configured item display', () => {
  it('shows a non-plate item root texture and color', () => {
    const { item } = configuredProduct();
    item.customization.textureDataUrl = 'data:image/png;base64,root';
    item.colorHex = '#123456';
    render(<ItemSwatch item={item} />);

    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,root');
    expect(container.querySelector('.cart-item__swatch')?.getAttribute('style')).toContain('rgb(18, 52, 86)');
  });

  it('uses each plate appearance for color bands and the textured plate for its overlay', () => {
    const plates = itemPlates();
    const { item } = configuredProduct(plates);
    item.customization.textureDataUrl = 'data:image/png;base64,root';
    item.customization.plates['1'] = {
      ...item.customization.plates['1'],
      textureDataUrl: 'data:image/png;base64,base',
    };
    render(<ItemSwatch item={item} />);

    const swatch = container.querySelector('.cart-item__swatch');
    expect(swatch?.getAttribute('style')).toContain('#c9a227');
    expect(swatch?.getAttribute('style')).toContain('#1f8a8a');
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,base');
  });

  it('does not use a root texture as an overlay for untextured plates', () => {
    const { item } = configuredProduct(itemPlates());
    item.customization.textureDataUrl = 'data:image/png;base64,root';
    render(<ItemSwatch item={item} />);

    expect(container.querySelector('img')).toBeNull();
  });

  it('shows plate-specific configuration details without requiring textures', () => {
    const plates = itemPlates();
    const { item } = configuredProduct(plates);
    item.customization.engravingText = 'Root fallback';
    item.customization.plates['1'] = { ...item.customization.plates['1'], engravingText: 'Base engraving' };
    item.customization.plates['2'] = { ...item.customization.plates['2'], engravingText: 'Lid engraving' };
    render(<ConfigurationDetails item={item} />);

    expect(container.textContent).toContain('Gold');
    expect(container.textContent).toContain('Teal');
    expect(container.textContent).toContain('Base engraving');
    expect(container.textContent).toContain('Lid engraving');
    expect(container.textContent).not.toContain('Root fallback');
    expect(container.textContent).not.toContain('Custom picture');
  });
});
