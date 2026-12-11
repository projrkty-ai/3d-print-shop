// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isCart } from './CartContext';
import { MAX_QUANTITY } from '../config';
import { defaultCustomization } from '../utils/customization';
import { createSeedProducts } from '../data/seedProducts';

describe('isCart', () => {
  it('validates optional appearance snapshots and requires choices for displayed plates', () => {
    const customization = defaultCustomization(createSeedProducts()[0]);
    const item = {
      id: 'item', productId: 'product', productName: 'Product', sizeLabel: 'Small',
      colorName: 'Black', colorHex: '#000000', unitPrice: 10, quantity: 1, addedAt: '2026-01-01',
      customization: { ...customization, plates: { '1': customization } },
    };
    const plate = { id: 1, name: 'Base', objectCount: 1 };
    expect(isCart([item])).toBe(true);
    expect(isCart([{ ...item, customization: { ...item.customization, template: { version: 1, compartments: 2 },
      fitWith: { productId: 'paired', revision: 1, dimensions: { widthMm: 10, depthMm: 20, heightMm: 30 } } } }])).toBe(true);
    expect(isCart([{ ...item, customization: { ...item.customization, template: { version: 1, compartments: null } } }])).toBe(false);
    expect(isCart([{ ...item, customization: { ...item.customization, fitWith: { productId: 'paired', revision: 1, dimensions: null } } }])).toBe(false);
    expect(isCart([{ ...item, plates: [plate] }])).toBe(true);
    expect(isCart([{ ...item, plates: [{ ...plate, appearance: { colorName: 'Black', colorHex: '#000000', parts: [] } }] }])).toBe(true);
    expect(isCart([{ ...item, parts: 'invalid' }])).toBe(false);
    expect(isCart([{ ...item, parts: [null] }])).toBe(false);
    expect(isCart([{ ...item, engravingColor: { name: {} } }])).toBe(false);
    expect(isCart([{ ...item, plates: [null] }])).toBe(false);
    expect(isCart([{ ...item, plates: [plate, plate] }])).toBe(false);
    expect(isCart([{ ...item, plates: [{ ...plate, id: 2 }] }])).toBe(false);
    expect(isCart([{ ...item, plates: [{ ...plate, appearance: { colorName: 'Black', colorHex: '#000000', parts: [null] } }] }])).toBe(false);
    expect(isCart([{ ...item, decorationLayout: { text: { centerX: 50, centerY: 50, horizontalAlign: 'invalid', verticalAlign: 'middle' } } }])).toBe(false);
    expect(isCart([{ ...item, decorationLayout: { texture: { centerX: 50, centerY: 50, width: null, height: 50 } } }])).toBe(false);
  });
  it('rejects quantities above the checkout limit and unsupported texture URLs', () => {
    const item = {
      id: 'item', productId: 'product', productName: 'Product', sizeLabel: 'Small',
      colorName: 'Black', colorHex: '#000000', unitPrice: 10, quantity: 1, addedAt: '2026-01-01',
      customization: defaultCustomization(createSeedProducts()[0]),
    };
    expect(isCart([item])).toBe(true);
    expect(isCart([{ ...item, quantity: MAX_QUANTITY + 1 }])).toBe(false);
    expect(isCart([{ ...item, customization: { ...item.customization, textureDataUrl: 'https://example.com/image.png' } }])).toBe(false);
    expect(isCart([{ ...item, customization: { ...item.customization, textureDataUrl: 'data:image/png;base64,AAAA' } }])).toBe(true);
  });
  it('rejects malformed stored cart items', () => {
    expect(isCart([{ id: 'item', unitPrice: 10 }])).toBe(false);
  });

  it('accepts a complete cart item', () => {
    expect(isCart([{
      id: 'item',
      productId: 'product',
      productName: 'Product',
      customization: {
        colorId: 'black',
        partColors: {},
        engravingText: '',
        engravingFont: 'sans',
        engravingColorId: null,
        textureDataUrl: null,
        dimensions: { widthMm: 10, depthMm: 20, heightMm: 30 },
        plates: {},
      },
      sizeLabel: 'Small',
      colorName: 'Black',
      colorHex: '#000000',
      unitPrice: 10,
      quantity: 1,
      addedAt: '2026-01-01T00:00:00.000Z',
    }])).toBe(true);
  });

  it('accepts items of older storefronts without choices per plate or part', () => {
    const { plates: _plates, partColors: _partColors, ...customization } = defaultCustomization(createSeedProducts()[0]);
    const item = {
      id: 'item', productId: 'product', productName: 'Product', sizeLabel: 'Small', colorName: 'Black', colorHex: '#000000',
      unitPrice: 10, quantity: 1, addedAt: '2026-01-01', customization, plates: [{ id: 1, name: 'Base', objectCount: 1 }],
    };
    expect(isCart([item])).toBe(true);
    expect(isCart([{ ...item, customization: { ...customization, plates: 'none' } }])).toBe(false);
  });
});
