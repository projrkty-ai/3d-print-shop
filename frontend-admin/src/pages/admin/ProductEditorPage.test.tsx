// @vitest-environment jsdom
import { act, useEffect, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductPreview } from '../../components/ProductPreview';
import { createSeedProducts } from '../../data/seedProducts';
import type { Product } from '../../types';
import type { MeshAnalysis } from '../../utils/mesh';
import type { ModelFileCard } from './ModelFileCard';
import { ProductEditorPage } from './ProductEditorPage';
import { api, ApiError } from '../../api/client';
import * as imageUtils from '../../utils/image';
import { makeRecovery, readRecovery, recoveryKey, writeRecovery } from '../../utils/productRecovery';
import { templateVolumeCm3 } from '../../../../shared/domain/utils/productFeatures';

let product: Product;
let productLoad: { status: 'ready' } | { status: 'loading' } = { status: 'ready' };
let hideProduct = false;
const updateProduct = vi.fn(async (_id: string, body: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) => ({ ...product, ...body }));
const deleteProduct = vi.fn();
const createProduct = vi.fn(async (body: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) => {
  product = { ...product, ...body, id: 'created-product' };
  return product;
});
const analysis: MeshAnalysis = {
  widthMm: 110, depthMm: 110, heightMm: 200, volumeCm3: 100, triangleCount: 12, parts: [], plate: 1,
  plates: [{ id: 1, name: 'Base', objectCount: 1 }, { id: 2, name: 'Lid', objectCount: 1 }],
};

vi.mock('../../store/ProductsContext', () => ({
  useProducts: () => ({ getProduct: () => hideProduct ? undefined : product, load: productLoad, updateProduct, createProduct, deleteProduct }),
}));
const auth = vi.hoisted(() => ({ signOut: () => undefined }));
vi.mock('../../store/AdminAuthContext', () => ({ useAdminAuth: () => auth }));
vi.mock('../../components/LazyProductPreview', () => ({
  LazyProductPreview: (props: ComponentProps<typeof ProductPreview>) => (
    <div data-preview={props.meshPlate ?? 'root'} data-plates={JSON.stringify(props.meshPlates)} data-layout={JSON.stringify(props.decorationLayout)}
      data-texture={props.textureUrl ?? undefined}
      data-lettering={props.extrudedText ? JSON.stringify({ text: props.extrudedText.text, sizeMm: props.extrudedText.sizeMm }) : undefined} />
  ),
}));
const modelCard = vi.hoisted(() => ({ mounts: 0 }));
vi.mock('./ModelFileCard', () => ({
  ModelFileCard: ({ onPlateChanged, onLoaded }: ComponentProps<typeof ModelFileCard>) => {
    // The real card caches the bytes of the file it last read for as long as it stays mounted.
    useEffect(() => { modelCard.mounts++; }, []);
    return (
    <div>
      <button type="button" onClick={() => onPlateChanged([1, 2], analysis)}>Reanalyze plates</button>
      <button type="button" onClick={() => onLoaded(new File(['3mf'], 'replacement.3mf'), '3mf', analysis)}>Replace model</button>
    </div>
    );
  },
}));

let container: HTMLDivElement;
let root: Root;
function element<T extends Element>(selector: string): T {
  const found = container.querySelector<T>(selector);
  if (!found) throw new Error(`Missing element: ${selector}`);
  return found;
}
function control(label: string): HTMLInputElement | HTMLSelectElement {
  const wrapper = Array.from(container.querySelectorAll('label')).find((node) => node.textContent?.startsWith(label));
  const input = wrapper?.querySelector('input,select');
  if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) throw new Error(`Missing control: ${label}`);
  return input;
}
async function change(label: string, value: string) {
  const input = control(label);
  await act(async () => {
    if (input instanceof HTMLInputElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!setter) throw new Error('Input setter is unavailable.');
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => button.click());
}
function LocationProbe() {
  return <span data-path={useLocation().pathname} />;
}
async function renderEditor(path = `/admin/products/${product.id}`) {
  await import('../../components/DescriptionEditor');
  await act(async () => root.render(
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      <Routes>
        <Route path="/admin/products/new" element={<ProductEditorPage />} />
        <Route path="/admin/products/:productId" element={<ProductEditorPage />} />
        <Route path="/admin" element={<div>Saved products</div>} />
      </Routes>
    </MemoryRouter>,
  ));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:replacement');
    static revokeObjectURL = vi.fn();
  });

  updateProduct.mockClear();
  deleteProduct.mockReset();
  createProduct.mockClear();
  // An older product, saved before the scaling setting and print variants.
  const { scaling: _scaling, slicing: _slicing, ...older } = createSeedProducts()[0];
  product = older;
  productLoad = { status: 'ready' };
  hideProduct = false;
  sessionStorage.clear();
  vi.spyOn(api, 'getCatalogPricing').mockResolvedValue({
    ratesPerCm3: { PLA: 0.04875, PETG: 0.04992, ABS: 0.04914, ASA: 0.05148, TPU: 0.0546, resin: 0.0624 },
    handlingFee: 5, updatedAt: null,
  });
  product.engraving.enabled = true;
  product.texture.enabled = true;
  product.mesh = {
    url: '/model.3mf', fileName: 'model.3mf', format: '3mf', sizeBytes: 100, triangleCount: 12, parts: [],
    plates: analysis.plates.map((plate) => ({ ...structuredClone(plate), parts: plate.parts ?? [] })),
    selectedPlates: [1, 2],
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  vi.unstubAllGlobals();
});

describe('admin decoration placement', () => {
  it('preserves dirty edits and their base revision across background catalog reloads', async () => {
    product.revision = 7;
    await renderEditor();
    await change('Name', 'Unsaved local edit');
    hideProduct = true;
    productLoad = { status: 'loading' };
    await renderEditor();
    expect(control('Name').value).toBe('Unsaved local edit');
    hideProduct = false;
    productLoad = { status: 'ready' };
    product = { ...product, revision: 8, name: 'Concurrent server edit' };
    await renderEditor();
    expect(control('Name').value).toBe('Unsaved local edit');
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1]).toMatchObject({ name: 'Unsaved local edit', revision: 7 });
  });

  it('requires opt-in for recovery and warns before dirty navigation or reload', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await renderEditor();
    await change('Name', 'Local edits');
    expect(readRecovery(product.id)).toBeNull();
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await act(async () => container.querySelector<HTMLAnchorElement>('a.btn')!.click());
    expect(control('Name').value).toBe('Local edits');
    expect(window.confirm).toHaveBeenCalledWith('Discard unsaved product changes and leave?');
    const label = [...container.querySelectorAll('label')].find((node) => node.textContent?.includes('Keep a recovery draft'))!;
    await act(async () => label.querySelector<HTMLInputElement>('input')!.click());
    expect(readRecovery(product.id)?.draft.name).toBe('Local edits');
    vi.mocked(window.confirm).mockReturnValue(true);
    await act(async () => container.querySelector<HTMLAnchorElement>('a.btn')!.click());
    expect(container.textContent).toContain('Saved products');
    expect(readRecovery(product.id)).toBeNull();
  });

  it('restores text and prices deliberately without publishing, then clears on save', async () => {
    const local = { ...product, name: 'Recovered local', basePrice: 30 };
    writeRecovery(makeRecovery(product, local));
    await renderEditor();
    expect(control('Name').value).toBe(product.name);
    expect(updateProduct).not.toHaveBeenCalled();
    await click('Restore recovery draft');
    expect(control('Name').value).toBe('Recovered local');
    expect(updateProduct).not.toHaveBeenCalled();
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1]).toMatchObject({ name: 'Recovered local', basePrice: 30, revision: 1 });
    expect(readRecovery(product.id)).toBeNull();
  });

  it('keeps local edits after storage failures and clears recovery on explicit discard', async () => {
    await renderEditor();
    await change('Name', 'Preserved in memory');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const label = [...container.querySelectorAll('label')].find((node) => node.textContent?.includes('Keep a recovery draft'))!;
    await act(async () => label.querySelector<HTMLInputElement>('input')!.click());
    expect(container.textContent).toContain('Recovery storage is unavailable');
    expect(control('Name').value).toBe('Preserved in memory');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await click('Discard unsaved changes');
    expect(control('Name').value).toBe(product.name);
    expect(readRecovery(product.id)).toBeNull();
  });

  it('drops the cached replacement model when the draft is discarded, restored or reloaded', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderEditor();
    const initialMounts = modelCard.mounts;
    await click('Replace model');
    await change('Name', 'Edited while replacing');
    expect(modelCard.mounts).toBe(initialMounts);
    await click('Discard unsaved changes');
    expect(modelCard.mounts).toBe(initialMounts + 1);
    await click('Reanalyze plates');
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].mesh).toMatchObject({ url: '/model.3mf', fileName: 'model.3mf' });
    expect(modelCard.mounts).toBe(initialMounts + 1);
  });

  it('never treats a recovered blob model as a usable file or silently saves its omission', async () => {
    writeRecovery(makeRecovery(product, { ...product, mesh: { ...product.mesh!, url: 'blob:old', fileName: 'pending.3mf' } }));
    await renderEditor();
    await click('Restore recovery draft');
    expect(container.textContent).toContain('The pending file “pending.3mf” cannot be recovered');
    await click('Save product');
    expect(updateProduct).not.toHaveBeenCalled();
    await click('Remove pending model');
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].mesh).toBeNull();
  });

  it('retains the losing draft, displays all three versions and reapplies only with explicit confirmation', async () => {
    product.revision = 7;
    const server = { ...product, name: 'Server name', basePrice: 40, revision: 8 };
    vi.spyOn(api, 'getProduct').mockResolvedValue(server);
    updateProduct.mockRejectedValueOnce(new ApiError(409, 'Revision conflict'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderEditor();
    await change('Name', 'Local name');
    await click('Save product');
    expect(control('Name').value).toBe('Local name');
    expect(container.textContent).toContain('Base revision 7; server revision 8');
    expect(container.textContent).toContain('Local draft');
    expect(container.textContent).toContain('Server name');
    expect(updateProduct.mock.calls[0]?.[1].revision).toBe(7);
    await click('Save product');
    expect(updateProduct).toHaveBeenCalledTimes(1);
    await click('Reapply local draft');
    expect(updateProduct).toHaveBeenCalledTimes(1);
    expect(control('Name').value).toBe('Local name');
    await click('Save product');
    expect(updateProduct.mock.calls[1]?.[1]).toMatchObject({ name: 'Local name', basePrice: product.basePrice, revision: 8 });
  });

  it('reloads the server version only after confirmation and does not refresh recovered stale revisions', async () => {
    const old = { ...product, revision: 7 };
    const local = { ...old, name: 'Recovered stale' };
    product = { ...product, revision: 8, name: 'Latest server' };
    writeRecovery(makeRecovery(old, local));
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await renderEditor();
    await click('Restore recovery draft');
    expect(control('Name').value).toBe('Recovered stale');
    expect(container.textContent).toContain('Base revision 7; server revision 8');
    await click('Reload server version');
    expect(control('Name').value).toBe('Recovered stale');
    vi.mocked(window.confirm).mockReturnValue(true);
    await click('Reload server version');
    expect(control('Name').value).toBe('Latest server');
    expect(readRecovery(product.id)).toBeNull();
    expect(updateProduct).not.toHaveBeenCalled();
  });

  it('discards later edits back to the reloaded server version and drops blank finishes on save', async () => {
    product.revision = 7;
    product.materialProfile = { name: 'PLA', reviewedAt: '2026-11-28', evidence: 'datasheet', limitations: 'Decorative',
      maxTemperatureC: 50, outdoor: false, finishes: ['matte ', ''] };
    vi.spyOn(api, 'getProduct').mockResolvedValue({ ...product, name: 'Server name', revision: 8 });
    updateProduct.mockRejectedValueOnce(new ApiError(409, 'Revision conflict'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderEditor();
    await change('Name', 'Local name');
    await click('Save product');
    await click('Reload server version');
    await change('Name', 'Another edit');
    await click('Discard unsaved changes');
    expect(control('Name').value).toBe('Server name');
    await click('Save product');
    expect(updateProduct.mock.calls[1]?.[1]).toMatchObject({ name: 'Server name', revision: 8, materialProfile: { finishes: ['matte'] } });
  });

  it('preserves all structured metadata, including per-plate measurements, through reanalysis and save', async () => {
    product.engravingRegion = { widthMm: 50, heightMm: 20, minLetterMm: 2, evidence: 'Measured', blocking: false };
    product.mesh!.plates[0].engravingRegion = { ...product.engravingRegion, widthMm: 30 };
    product.materialProfile = {
      name: 'PLA tested', reviewedAt: '2026-11-28', evidence: 'Tests', limitations: 'Not load bearing',
      maxTemperatureC: 50, outdoor: false, finishes: ['matte'],
    };
    product.component = { family: 'Organizers', version: 1, role: 'base', compatibleRoles: ['lid'], minScale: 1, maxScale: 1, evidence: 'Fit test' };
    product.rights = {
      required: true, designer: 'Shop', source: 'https://example.com/design', license: 'Shop-owned', version: '1',
      attribution: 'By Shop', authorizationEvidence: 'Original design', reviewed: true,
    };
    await renderEditor();
    await change('Designer', 'New designer');
    const review = [...container.querySelectorAll('label')].find((label) => label.textContent?.includes('I have reviewed commercial authorization'))!;
    expect(review.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
    await act(async () => review.querySelector<HTMLInputElement>('input')!.click());
    await click('Reanalyze plates');
    await click('Save product');
    expect(container.querySelector('.banner--error')?.textContent).toBeUndefined();
    expect(updateProduct.mock.calls[0]?.[1]).toMatchObject({
      engravingRegion: product.engravingRegion,
      materialProfile: product.materialProfile, component: product.component,
      rights: { ...product.rights, designer: 'New designer' },
      mesh: { plates: [expect.objectContaining({ engravingRegion: product.mesh!.plates[0].engravingRegion }), expect.anything()] },
    });
    expect(sessionStorage.getItem(recoveryKey(product.id))).toBeNull();
  });

  it('edits bounded server-owned organizer template metadata without supplying a browser mesh', async () => {
    product.mesh = null;
    product.template = { kind: 'organizer', version: 1, minCompartments: 1, maxCompartments: 4, wallMm: 2 };
    await renderEditor();
    const volume = control('Volume (cm³)') as HTMLInputElement;
    expect(volume.readOnly).toBe(true);
    expect(Number(volume.value)).toBe(templateVolumeCm3(product, 1));
    expect(container.textContent).toContain('The server recalculates this volume.');
    await change('Maximum compartments', '5');
    await change('Minimum compartments', '2');
    expect(Number(volume.value)).toBe(templateVolumeCm3(product, 2));
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1]).toMatchObject({
      mesh: null, template: { kind: 'organizer', version: 1, minCompartments: 2, maxCompartments: 5, wallMm: 2 },
      model: { volumeCm3: templateVolumeCm3(product, 2) },
    });
  });

  it('locks product mutations during deletion and unlocks on failure', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let reject!: (error: Error) => void;
    deleteProduct.mockImplementation(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
    await renderEditor();
    await click('Delete');
    expect([...container.querySelectorAll('button')].find((button) => button.textContent === 'Saving…')?.disabled).toBe(true);
    await click('Delete');
    expect(deleteProduct).toHaveBeenCalledOnce();
    await act(async () => reject(new Error('offline')));
    expect(container.textContent).toContain('Could not delete the product.');
    expect([...container.querySelectorAll('button')].find((button) => button.textContent === 'Save product')?.disabled).toBe(false);
  });

  it('does not resurrect a photo removed from the media manager during processing', async () => {
    let finish!: (url: string) => void;
    vi.spyOn(imageUtils, 'fileToResizedDataUrl').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    product.imageUrl = 'https://example.com/old.png';
    await renderEditor();
    const field = container.querySelector<HTMLInputElement>('#product-photo input[type="file"]')!;
    Object.defineProperty(field, 'files', { value: [new File(['image'], 'photo.png', { type: 'image/png' })] });
    await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })));
    const remove = container.querySelector<HTMLButtonElement>('.product-media-manager__item button[aria-label="Remove media 1"]')!;
    await act(async () => remove.click());
    await act(async () => finish('data:image/png;base64,AAAA'));
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].imageUrl).toBe('');
  });
  it('blocks product saving until the product photo finishes processing', async () => {
    let finish!: (url: string) => void;
    vi.spyOn(imageUtils, 'fileToResizedDataUrl').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await renderEditor();
    const field = container.querySelector<HTMLInputElement>('#product-photo input[type="file"]')!;
    Object.defineProperty(field, 'files', { value: [new File(['image'], 'photo.png', { type: 'image/png' })] });
    await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })));
    const save = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save product')!;
    expect(save.disabled).toBe(true);
    await click('Save product');
    expect(updateProduct).not.toHaveBeenCalled();
    await act(async () => finish('data:image/png;base64,AAAA'));
    expect(save.disabled).toBe(false);
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].imageUrl).toBe('data:image/png;base64,AAAA');
  });
  it('saves in place, shows confirmation and allows further saves without losing the draft', async () => {
    await renderEditor();
    await change('Name', 'Updated name');
    await click('Save product');
    expect(element('[data-path]').getAttribute('data-path')).toBe(`/admin/products/${product.id}`);
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Saved “Updated name”.');
    expect(control('Name').value).toBe('Updated name');
    await change('Name', 'Another edit');
    expect(container.querySelector('.banner--success')).toBeNull();
    await click('Save product');
    expect(updateProduct).toHaveBeenCalledTimes(2);
    expect(updateProduct.mock.calls[1][1].name).toBe('Another edit');
  });
  it('saves and exits only after a successful API response', async () => {
    let finish: ((saved: Product) => void) | undefined;
    updateProduct.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await renderEditor();
    await click('Save and exit');
    expect(element('[data-path]').getAttribute('data-path')).toBe(`/admin/products/${product.id}`);
    expect(control('Name').matches(':disabled')).toBe(true);
    expect(element('[contenteditable]').getAttribute('contenteditable')).toBe('false');
    expect(element<HTMLButtonElement>('.admin__header-actions button:last-child').disabled).toBe(true);
    await act(async () => finish!(product));
    expect(element('[data-path]').getAttribute('data-path')).toBe('/admin');
    expect(container.textContent).toBe('Saved products');
  });
  it('keeps failed saves in the editor and shows the API error', async () => {
    updateProduct.mockRejectedValueOnce(new ApiError(500, 'Save failed'));
    await renderEditor();
    await click('Save and exit');
    expect(element('[data-path]').getAttribute('data-path')).toBe(`/admin/products/${product.id}`);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Save failed');
    expect(control('Name').matches(':disabled')).toBe(false);
    expect(container.querySelector('.banner--success')).toBeNull();
  });
  it('creates once and continues editing the newly created product on Save product', async () => {
    await renderEditor('/admin/products/new');
    await change('Name', 'Created name');
    await click('Save product');
    expect(createProduct).toHaveBeenCalledOnce();
    expect(element('[data-path]').getAttribute('data-path')).toBe('/admin/products/created-product');
    expect(control('Name').value).toBe('Created name');
    await change('Name', 'Edited after creation');
    await click('Save product');
    expect(createProduct).toHaveBeenCalledOnce();
    expect(updateProduct).toHaveBeenCalledOnce();
    expect(updateProduct.mock.calls[0][0]).toBe('created-product');
  });
  it('creates and exits with the separate action, and validates before either action', async () => {
    await renderEditor('/admin/products/new');
    await click('Save and exit');
    expect(createProduct).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Name is required');
    await change('Name', 'Created and closed');
    await click('Save and exit');
    expect(createProduct).toHaveBeenCalledOnce();
    expect(element('[data-path]').getAttribute('data-path')).toBe('/admin');
  });
  it('does not reupload a replacement model after saving in place or retrying failed metadata', async () => {
    const uploadModel = vi.spyOn(api, 'uploadModelFile').mockResolvedValue({ url: '/api/model-files/permanent' });
    updateProduct.mockRejectedValueOnce(new ApiError(500, 'Retry metadata'));
    await renderEditor();
    await click('Replace model');
    await click('Save product');
    expect(uploadModel).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Retry metadata');
    await click('Save product');
    await click('Save product');
    expect(uploadModel).toHaveBeenCalledOnce();
    expect(updateProduct).toHaveBeenCalledTimes(3);
    expect(updateProduct.mock.calls.every(([, body]) => body.mesh?.url === '/api/model-files/permanent')).toBe(true);
  });

  it('blocks saving during description upload and persists inline HTML with carousel-only media', async () => {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
    await import('../../components/DescriptionEditor');
    const finishes: ((value: { url: string }) => void)[] = [];
    vi.spyOn(api, 'uploadDescriptionImage').mockImplementation(() => new Promise((resolve) => { finishes.push(resolve); }));
    await renderEditor();
    await change('Add media to', 'carousel');
    await change('Media type', 'video');
    await change('Media URL', 'https://vimeo.com/123456');
    await click('Add media link');
    await change('Media type', 'image');
    await change('Add media to', 'description');
    const upload = element<HTMLInputElement>('[aria-label="Upload description image"]');
    Object.defineProperty(upload, 'files', { configurable: true, value: [
      new File(['image'], 'first.png', { type: 'image/png' }),
      new File(['image'], 'second.png', { type: 'image/png' }),
    ] });
    await act(async () => upload.dispatchEvent(new Event('change', { bubbles: true })));
    const save = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Save product')!;
    expect(save.disabled).toBe(true);
    expect(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Save and exit')?.disabled).toBe(true);
    await act(async () => save.click());
    expect(updateProduct).not.toHaveBeenCalled();
    await act(async () => finishes[0]({ url: '/api/media-files/123' }));
    expect(save.disabled).toBe(true);
    await act(async () => finishes[1]({ url: '/api/media-files/456' }));
    expect(save.disabled).toBe(false);
    await click('Save product');
    const body = updateProduct.mock.calls[0][1];
    expect(body.descriptionFormat).toBe('html');
    expect(body.description).toContain('src="/api/media-files/123"');
    expect(body.description).toContain('src="/api/media-files/456"');
    expect(body.description).not.toContain('vimeo.com');
    expect(body.gallery).toEqual([{ type: 'video', url: 'https://vimeo.com/123456', alt: '' }]);
    product = { ...product, ...body };
    await act(async () => root.render(<div />));
    await renderEditor();
    expect(container.querySelectorAll('.tiptap img')).toHaveLength(2);
    expect(container.querySelectorAll('.product-media-manager__item')).toHaveLength(3);
    const saveAgain = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Save product')!;
    await change('Media 2 description', 'Unapplied label');
    expect(saveAgain.disabled).toBe(true);
    await click('Cancel edits');
    expect(saveAgain.disabled).toBe(false);
    await change('Media 2 URL', 'https://example.com/updated.png');
    expect(saveAgain.disabled).toBe(true);
    const row = container.querySelectorAll('.product-media-manager__item')[1];
    const apply = Array.from(row.querySelectorAll('button')).find((button) => button.textContent === 'Update media')!;
    await act(async () => apply.click());
    expect(saveAgain.disabled).toBe(false);
    await click('Save product');
    expect(updateProduct.mock.calls[1][1].description).toContain('src="https://example.com/updated.png"');
    expect(updateProduct.mock.calls[1][1].description).toContain('src="/api/media-files/456"');
  });

  it('links texture axes by default, allows independent sizing and matches height to width when relinked', async () => {
    await renderEditor();
    expect(control('Scale both axes together').matches(':checked')).toBe(true);
    await change('Text horizontal anchor:', '20');
    await change('Texture horizontal center:', '70');
    await change('Texture width:', '40');
    expect(control('Texture height:').value).toBe('40');
    await change('Texture height:', '60');
    expect(control('Texture width:').value).toBe('60');
    await act(async () => control('Scale both axes together').click());
    await change('Texture width:', '25');
    expect(control('Texture height:').value).toBe('60');
    await change('Texture height:', '80');
    expect(control('Texture width:').value).toBe('25');
    await act(async () => control('Scale both axes together').click());
    expect(control('Texture height:').value).toBe('25');
    const first = JSON.parse(element('[data-preview]').getAttribute('data-layout')!);
    expect(first).toEqual({
      text: { centerX: 20, centerY: 50, horizontalAlign: 'center', verticalAlign: 'middle' },
      texture: { centerX: 70, centerY: 50, width: 25, height: 25 },
    });
    await change('Texture plate', '2');
    expect(element('[data-preview]').hasAttribute('data-layout')).toBe(false);
    await change('Texture plate', '1');
    expect(JSON.parse(element('[data-preview]').getAttribute('data-layout')!)).toEqual(first);
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].mesh?.plates[0].decorationLayout).toEqual(first);
  });

  it('does not overwrite saved independent dimensions on initial render', async () => {
    product.mesh!.plates[0].decorationLayout = {
      texture: { centerX: 50, centerY: 50, width: 35, height: 70 },
    };
    await renderEditor();
    expect(control('Scale both axes together').matches(':checked')).toBe(true);
    expect(control('Texture width:').value).toBe('35');
    expect(control('Texture height:').value).toBe('70');
    await change('Texture width:', '45');
    expect(control('Texture height:').value).toBe('45');
  });

  it('groups formatting in its corresponding section and keeps both plate selectors synchronized with the preview', async () => {
    await renderEditor();
    const engraving = element<HTMLElement>('[aria-label="Engraving settings"]');
    const texture = element<HTMLElement>('[aria-label="Picture texture settings"]');
    expect(container.textContent).not.toContain('Decoration placement');
    expect(engraving.textContent).toContain('Text placement');
    expect(engraving.textContent).not.toContain('Texture placement');
    expect(texture.textContent).toContain('Texture placement');
    expect(texture.textContent).not.toContain('Text placement');
    expect(control('Horizontal text alignment').closest('section')).toBe(engraving);
    expect(control('Texture width:').closest('section')).toBe(texture);
    await change('Texture plate', '2');
    expect(control('Engraving plate').value).toBe('2');
    expect(element('[data-preview]').getAttribute('data-preview')).toBe('2');
    await change('Engraving plate', '1');
    expect(control('Texture plate').value).toBe('1');
    expect(element('[data-preview]').getAttribute('data-preview')).toBe('1');
  });

  it('hides disabled formatting without losing settings or blocking the other section', async () => {
    await renderEditor();
    await change('Text horizontal anchor:', '30');
    await act(async () => element<HTMLInputElement>('[aria-label="Enable engraving"]').click());
    expect(element('[aria-label="Engraving settings"]').textContent).not.toContain('Text placement');
    expect(element('[aria-label="Picture texture settings"]').textContent).toContain('Texture placement');
    await change('Texture plate', '2');
    expect(element('[data-preview]').getAttribute('data-preview')).toBe('2');
    await act(async () => element<HTMLInputElement>('[aria-label="Enable engraving"]').click());
    await change('Engraving plate', '1');
    expect(control('Text horizontal anchor:').value).toBe('30');
    await act(async () => element<HTMLInputElement>('[aria-label="Enable picture texture"]').click());
    expect(element('[aria-label="Picture texture settings"]').textContent).not.toContain('Texture placement');
    expect(element('[aria-label="Engraving settings"]').textContent).toContain('Text placement');
  });

  it('edits, previews and saves independent plate layouts and preserves them across reanalysis', async () => {
    await renderEditor();
    expect(element('[data-preview]').getAttribute('data-preview')).toBe('1');
    expect(element('[data-preview]').hasAttribute('data-plates')).toBe(false);
    for (const slider of container.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
      expect(slider.labels?.[0]?.control).toBe(slider);
    }
    await change('Text horizontal anchor:', '20');
    await change('Horizontal text alignment', 'left');
    await change('Vertical text alignment', 'top');
    await change('Texture horizontal center:', '70');
    await change('Texture width:', '40');
    const first = JSON.parse(element('[data-preview]').getAttribute('data-layout')!);
    expect(first).toEqual({
      text: { centerX: 20, centerY: 50, horizontalAlign: 'left', verticalAlign: 'top' },
      texture: { centerX: 70, centerY: 50, width: 40, height: 40 },
    });
    await change('Engraving plate', '2');
    expect(element('[data-preview]').getAttribute('data-preview')).toBe('2');
    expect(element('[data-preview]').hasAttribute('data-layout')).toBe(false);
    await change('Text vertical anchor:', '80');
    const second = JSON.parse(element('[data-preview]').getAttribute('data-layout')!);
    await change('Engraving plate', '1');
    expect(JSON.parse(element('[data-preview]').getAttribute('data-layout')!)).toEqual(first);
    await click('Reanalyze plates');
    expect(JSON.parse(element('[data-preview]').getAttribute('data-layout')!)).toEqual(first);
    await click('Save product');
    expect(updateProduct).toHaveBeenCalledOnce();
    expect(updateProduct.mock.calls[0]?.[1].mesh?.plates.map((plate) => plate.decorationLayout)).toEqual([first, second]);
    expect(element('[data-path]').getAttribute('data-path')).toBe(`/admin/products/${product.id}`);
    expect(container.querySelector('.banner--success')?.textContent).toContain('Saved');
  });

  it('resets text and texture independently and clears old plate settings when replacing the file', async () => {
    await renderEditor();
    await change('Text horizontal anchor:', '30');
    await change('Texture height:', '25');
    await click('Reset text placement');
    expect(JSON.parse(element('[data-preview]').getAttribute('data-layout')!)).toEqual({
      texture: { centerX: 50, centerY: 50, width: 25, height: 25 },
    });
    await click('Reset to default placement');
    expect(element('[data-preview]').hasAttribute('data-layout')).toBe(false);
    await change('Text vertical anchor:', '75');
    await click('Replace model');
    expect(element('[data-preview]').hasAttribute('data-layout')).toBe(false);
  });

  it('edits product-level placement for products without plates', async () => {
    product.mesh = null;
    await renderEditor();
    expect(container.textContent).not.toContain('Engraving plate');
    expect(container.textContent).not.toContain('Texture plate');
    await change('Texture width:', '35');
    expect(element('[data-preview]').getAttribute('data-preview')).toBe('root');
    expect(JSON.parse(element('[data-preview]').getAttribute('data-layout')!)).toEqual({
      texture: { centerX: 50, centerY: 50, width: 35, height: 35 },
    });
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].decorationLayout?.texture?.width).toBe(35);
  });
});

describe('shop texture library', () => {
  function libraryUpload(): HTMLInputElement {
    return element<HTMLInputElement>('[aria-label="Shop textures"] input[type="file"]');
  }
  async function chooseFiles(files: File[]) {
    const input = libraryUpload();
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  }
  function button(label: string): HTMLButtonElement {
    const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  }
  const png = (name: string) => new File(['image'], name, { type: 'image/png' });

  it('uploads, names, orders and removes shop textures and saves them with the upload setting', async () => {
    const upload = vi.spyOn(api, 'uploadTextureImage')
      .mockResolvedValueOnce({ url: '/api/media-files/oak' })
      .mockResolvedValueOnce({ url: '/api/media-files/marble' })
      .mockResolvedValueOnce({ url: '/api/media-files/waves' });
    await renderEditor();
    expect(element('[data-preview="1"]').getAttribute('data-texture')).toMatch(/^data:image\/svg\+xml/);
    await chooseFiles([png('oak-wood_grain.png'), png('marble.png'), png('waves.png')]);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(control('Texture 1 name').value).toBe('oak wood grain');
    expect(control('Texture 2 name').value).toBe('marble');
    // The newest texture is previewed straight away.
    expect(element('[data-preview="1"]').getAttribute('data-texture')).toBe('/api/media-files/waves');
    await change('Texture 2 name', 'Carrara marble');
    await act(async () => button('Move texture Carrara marble earlier').click());
    await act(async () => button('Remove texture waves').click());
    expect(element('[data-preview="1"]').getAttribute('data-texture')).toMatch(/^data:image\/svg\+xml/);
    await change('Preview texture', 'none');
    expect(element('[data-preview="1"]').hasAttribute('data-texture')).toBe(false);
    await act(async () => control('Let customers upload their own picture').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].texture).toEqual({
      enabled: true, price: 0, allowCustom: false,
      options: [
        { id: expect.stringMatching(/^texture-/), name: 'Carrara marble', url: '/api/media-files/marble' },
        { id: expect.stringMatching(/^texture-/), name: 'oak wood grain', url: '/api/media-files/oak' },
      ],
    });
  });

  it('waits for uploads before saving and reports unusable files, failed uploads and missing texture sources', async () => {
    let finish: ((value: { url: string }) => void) | undefined;
    const upload = vi.spyOn(api, 'uploadTextureImage').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await renderEditor();
    await chooseFiles([png('slow.png')]);
    const save = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === 'Save product')!;
    expect(save.disabled).toBe(true);
    await act(async () => finish?.({ url: '/api/media-files/slow' }));
    expect(save.disabled).toBe(false);
    expect(control('Texture 1 name').value).toBe('slow');

    await chooseFiles([new File(['gif'], 'animated.gif', { type: 'image/gif' })]);
    expect(container.querySelector('[aria-label="Shop textures"] [role="alert"]')?.textContent).toContain('animated.gif: choose a PNG, JPEG or WebP image');
    upload.mockRejectedValueOnce(new ApiError(413, 'Request body is too large.'));
    await chooseFiles([png('huge.png')]);
    expect(container.querySelector('[aria-label="Shop textures"] [role="alert"]')?.textContent).toBe('Request body is too large.');
    expect(upload).toHaveBeenCalledTimes(2);

    await act(async () => button('Remove texture slow').click());
    await act(async () => control('Let customers upload their own picture').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await click('Save product');
    expect(updateProduct).not.toHaveBeenCalled();
    expect(element('[role="alert"]').textContent).toContain('Offer at least one shop texture or let customers upload their own picture.');
  });

});

describe('3D lettering editor', () => {
  function textarea(label: string): HTMLTextAreaElement {
    const wrapper = Array.from(container.querySelectorAll('label')).find((node) => node.textContent?.startsWith(label));
    const field = wrapper?.querySelector('textarea');
    if (!field) throw new Error(`Missing textarea: ${label}`);
    return field;
  }

  it('adds lettering per plate with point, direction, size and suggested text, then saves and removes it', async () => {
    await renderEditor();
    expect(element('[data-preview="1"]').hasAttribute('data-lettering')).toBe(false);
    await click('+ Add 3D lettering');
    // Suggested by the model: front face, half height, ~12% of the height as size.
    await act(async () => {
      const field = textarea('Suggested text');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(field, 'Dla Ani');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(element('[data-preview="1"]').getAttribute('data-lettering')).toBe(JSON.stringify({ text: 'Dla Ani', sizeMm: 22 }));
    await change('X (mm)', '10');
    await change('Z (mm)', '120');
    await change('Facing rotation', '90');
    await change('Tilt', '45');
    await change('Size (mm)', '15');
    await change('Line spacing', '1.5');
    await change('Vertical alignment', 'top');
    expect(element('[data-preview="1"]').getAttribute('data-lettering')).toBe(JSON.stringify({ text: 'Dla Ani', sizeMm: 15 }));
    await click('Save product');
    expect(updateProduct.mock.calls[0]?.[1].mesh?.plates[0].decorationLayout?.extrudedText).toEqual({
      x: 10, y: -47.9, z: 120, rotationDeg: 90, tiltDeg: 45, sizeMm: 15, depthMm: 1.5, lineSpacing: 1.5,
      horizontalAlign: 'center', verticalAlign: 'top', defaultText: 'Dla Ani',
    });
    expect(updateProduct.mock.calls[0]?.[1].mesh?.plates[1].decorationLayout).toBeUndefined();

    await click('Remove 3D lettering');
    expect(element('[data-preview="1"]').hasAttribute('data-lettering')).toBe(false);
    await click('Save product');
    expect(updateProduct.mock.calls[1]?.[1].mesh?.plates[0].decorationLayout).toBeUndefined();
  });

  it('keeps invalid lettering from being saved, with a clear message', async () => {
    await renderEditor();
    await click('+ Add 3D lettering');
    await change('Z (mm)', '900');
    await act(async () => {
      const field = textarea('Suggested text');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(field, '№');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Save product');
    expect(updateProduct).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Base: 3D lettering: the Z position must be between −500 and 500 mm.');
    expect(container.textContent).toContain('3D lettering suggested text:');
  });
});

describe('print variants in the product editor', () => {
  const variant = (id: string, printMinutes: number, grams: number) => ({
    id, label: `Variant ${id}`, nozzleMm: 0.4, layerHeightMm: 0.2, material: 'PLA' as const, enabled: true,
    presets: { printer: 'Snapmaker U1 (0.4 nozzle)', process: '0.20 Standard @Snapmaker U1 (0.4 nozzle)', filament: 'Generic PLA @U1 0.4 nozzle' },
    measurements: { printMinutes, filaments: [{ material: 'PLA' as const, grams }] },
    // sliced at the ends of the scale range too: time ∝ scale², filament ∝ scale³
    scaled: [0.5, 1.2].map((scale) => ({
      scale, measurements: { printMinutes: printMinutes * scale ** 2, filaments: [{ material: 'PLA' as const, grams: grams * scale ** 3 }] },
    })),
  });
  const entry = (plateId: number, variants: ReturnType<typeof variant>[]) => ({
    plateId, matrix: { printers: [], processes: [], filaments: [] }, support: false, overrides: {}, variants, defaultVariantId: variants[0].id,
  });

  beforeEach(() => {
    product.catalogPricing = {
      ratesPerCm3: { PLA: 0.04875, PETG: 0.04992, ABS: 0.04914, ASA: 0.05148, TPU: 0.0546, resin: 0.0624 }, handlingFee: 5, updatedAt: null,
      hourlyRate: 2, filamentPricePerKg: { PLA: 25, PETG: 28, ABS: 26, ASA: 32, TPU: 40, resin: 60 },
    };
    // 2 h + 100 g → $6.50 and 30 min + 20 g → $1.50 at the original size
    product.slicing = [entry(1, [variant('fine', 120, 100)]), entry(2, [variant('std', 30, 20)])];
    product.scaling = { enabled: true, minScale: 0.5, maxScale: 1.2 };
  });
  const exampleRow = (label: string) => Array.from(container.querySelectorAll('.price-examples tbody tr')).find((row) => row.textContent?.startsWith(label));

  it('prices the examples with the default variants and saves the variants with the product', async () => {
    await renderEditor();
    expect(container.textContent).toContain('Prices with the default print variants');
    expect(exampleRow('Original')?.textContent).toContain('$8.00');
    // 50%: 30 min + 12.5 g and 7.5 min + 2.5 g; 120%: 172.8 min + 172.8 g and 43.2 min + 34.56 g
    expect(exampleRow('Smallest')?.textContent).toMatch(/\(50%\).*\$1\.6[12]/);
    expect(exampleRow('Largest')?.textContent).toMatch(/\(120%\).*\$12\.3[789]/);
    expect(container.textContent).toContain('Variants of Base');
    expect(container.textContent).toContain('Each variant is sliced at 100%, 50%, 120%.');
    await click('Save product');
    expect(updateProduct.mock.calls[0][1].slicing?.map((slicing) => slicing.variants[0].id)).toEqual(['fine', 'std']);
    expect(updateProduct.mock.calls[0][1].scaling).toEqual({ enabled: true, minScale: 0.5, maxScale: 1.2 });
  });

  it('drops the variants of a replaced model file, which need slicing again', async () => {
    vi.spyOn(api, 'uploadModelFile').mockResolvedValue({ url: '/api/model-files/permanent' });
    await renderEditor();
    await click('Replace model');
    expect(container.textContent).toContain('No variants sliced for Base yet.');
    expect(container.textContent).not.toContain('Prices with the default print variants');
    await click('Save product');
    expect(updateProduct.mock.calls[0][1].slicing).toBeUndefined();
  });
});

describe('unsaved shop features', () => {
  const status = () => element('[aria-label="Unsaved edits"]').textContent;
  const extrudedText = {
    x: 0, y: -40, z: 90, rotationDeg: 0, tiltDeg: 0, sizeMm: 20, depthMm: 1.5, lineSpacing: 1.2,
    horizontalAlign: 'center' as const, verticalAlign: 'middle' as const, defaultText: 'Anna',
  };
  const slicing = [1, 2].map((plateId) => ({
    plateId, matrix: { printers: [], processes: [], filaments: [] }, support: false, overrides: {}, defaultVariantId: 'fine',
    variants: [{
      id: 'fine', label: 'Fine', nozzleMm: 0.4, layerHeightMm: 0.12, material: 'PLA' as const, enabled: true,
      presets: { printer: 'P', process: 'Q', filament: 'R' },
      measurements: { printMinutes: 60, filaments: [{ material: 'PLA' as const, grams: 10 }] },
    }],
  }));

  it('does not treat the scale range shown for an older product as an unsaved change', async () => {
    expect(product.scaling).toBeUndefined();
    await renderEditor();
    expect(status()).toContain('No unsaved changes.');
    await act(async () => (control('Customers can choose the print size') as HTMLInputElement).click());
    expect(status()).toContain('Unsaved changes');
  });

  it('marks texture, lettering and variant edits as unsaved and clears them on discard', async () => {
    product.slicing = slicing;
    product.scaling = { enabled: false, minScale: 0.5, maxScale: 1.5 };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderEditor();
    for (const edit of [
      () => click('+ Add 3D lettering'),
      async () => act(async () => (control('Let customers upload their own picture') as HTMLInputElement).click()),
      async () => act(async () => element<HTMLButtonElement>('button[aria-label="Remove Fine"]').click()),
    ]) {
      expect(status()).toContain('No unsaved changes.');
      await edit();
      expect(status()).toContain('Unsaved changes');
      await click('Discard unsaved changes');
    }
    expect(status()).toContain('No unsaved changes.');
    expect(container.textContent).toContain('Variants of Base');
  });

  it('restores them from a recovery draft with the current shop rates, and never saves the rates', async () => {
    const rates = (PLA: number) => ({ ratesPerCm3: { PLA, PETG: 1, ABS: 1, ASA: 1, TPU: 1, resin: 1 }, handlingFee: 5, updatedAt: null });
    product.catalogPricing = rates(2);
    const texture = { enabled: true, price: 4, allowCustom: false, options: [{ id: 'oak', name: 'Oak', url: '/api/media-files/oak' }] };
    const scaling = { enabled: false, minScale: 0.5, maxScale: 1.5 };
    const mesh = { ...product.mesh!, plates: product.mesh!.plates.map((plate) => plate.id === 1 ? { ...plate, decorationLayout: { extrudedText } } : plate) };
    writeRecovery(makeRecovery({ ...product, catalogPricing: rates(1) }, { ...product, catalogPricing: rates(1), texture, scaling, slicing, mesh }));
    await renderEditor();
    await click('Restore recovery draft');
    expect(control('Texture 1 name').value).toBe('Oak');
    expect(element('[data-preview="1"]').getAttribute('data-lettering')).toContain('Anna');
    await click('Save product');
    const body = updateProduct.mock.calls[0][1];
    expect(body).toMatchObject({ texture, scaling, slicing, mesh: { plates: [{ decorationLayout: { extrudedText } }, {}] } });
    expect(body).not.toHaveProperty('catalogPricing');
  });
});

describe('scaling', () => {
  const number = (label: string) => control(label) as HTMLInputElement;

  it('offers older products in every printable size and saves the range the admin sets', async () => {
    await renderEditor();
    expect(container.textContent).not.toContain('Base model & pricing');
    // 95.9 × 95.9 × 180 mm: 5 mm … 270 mm per side
    expect((control('Customers can choose the print size') as HTMLInputElement).checked).toBe(true);
    expect(number('Smallest scale (%)').value).toBe('6');
    expect(number('Largest scale (%)').value).toBe('150');
    await change('Smallest scale (%)', '40');
    await change('Largest scale (%)', '160');
    await click('Save product');
    expect(updateProduct).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('At the largest scale the model must fit 270 mm: use at most 150%.');
    await change('Largest scale (%)', '125');
    await click('Save product');
    expect(updateProduct.mock.calls[0][1].scaling).toEqual({ enabled: true, minScale: 0.4, maxScale: 1.25 });
  });

  it('sells fixed-size products at the original size only and keeps the range printable for a new model', async () => {
    product.scaling = { enabled: false, minScale: 0.5, maxScale: 1.5 };
    await renderEditor();
    expect(container.textContent).toContain('Customers order the original size only.');
    expect(container.querySelectorAll('.price-examples tbody tr')).toHaveLength(1);
    await act(async () => (control('Customers can choose the print size') as HTMLInputElement).click());
    expect(number('Largest scale (%)').value).toBe('150');
    // the replacement is 110 × 110 × 200 mm: at most 135%
    await click('Replace model');
    expect(number('Largest scale (%)').value).toBe('135');
  });

  it('creates new products at their original size only', async () => {
    await renderEditor('/admin/products/new');
    expect((control('Customers can choose the print size') as HTMLInputElement).checked).toBe(false);
    expect(container.querySelectorAll('.scaling input[type="number"]')).toHaveLength(4);
  });
});
