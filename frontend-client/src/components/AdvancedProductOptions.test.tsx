// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import { defaultCustomization } from '../utils/customization';
import { AdvancedProductOptions, physicalAssetUrl } from './AdvancedProductOptions';

const products = createSeedProducts();
vi.mock('../store/ProductsContext', () => ({ useProducts: () => ({ products }) }));

it('shows evidence-backed physical guidance and an ordinary preview fallback when AR is unsupported', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const product = structuredClone(products[0]);
  product.template = { kind: 'organizer', version: 1, minCompartments: 1, maxCompartments: 4, wallMm: 2 };
  product.mesh = null;
  product.materialProfile = { name: 'PLA', reviewedAt: '2026-11-28', evidence: 'datasheet 12', limitations: 'Decorative only',
    maxTemperatureC: 40, outdoor: false, finishes: ['matte'] };
  product.rights = { required: true, reviewed: true, designer: 'Maker', source: 'shop', license: 'License', version: '1',
    attribution: 'Designed by Maker', authorizationEvidence: 'private approval' };
  const c = defaultCustomization(product);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter><AdvancedProductOptions product={product} customization={c} onChange={vi.fn()} /></MemoryRouter>));
    expect(container.textContent).toContain('needs review');
    expect(container.textContent).toContain('datasheet 12');
    expect(container.textContent).toContain('Designed by Maker');
    expect(container.textContent).not.toContain('private approval');
    expect(container.textContent).toContain('AR is unavailable. Use the dimensioned preview.');
    expect(physicalAssetUrl(product, { ...c, engravingText: 'private name' }, 'glb')).not.toContain('private');
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});
