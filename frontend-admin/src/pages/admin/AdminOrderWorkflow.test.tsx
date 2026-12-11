// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order, OrderItem } from '../../types';
import { AdminOrderPage } from './AdminOrderPage';
import { api, ApiError } from '../../api/client';

vi.mock('../../store/ProductsContext', () => ({ useProducts: () => ({ getProduct: () => undefined }) }));
// A stable sign-out, as the real context provides; useAdminData reloads when it changes.
const auth = vi.hoisted(() => ({ signOut: () => undefined }));
vi.mock('../../store/AdminAuthContext', () => ({ useAdminAuth: () => auth }));

const order: Order = {
  id: 'order-1', number: 'PF-1', status: 'paid', source: 'catalog', customerNote: '',
  customer: { name: 'Customer', email: 'customer@example.com', address: { line1: 'Street', city: 'City', postalCode: '12345', country: 'US' } },
  items: [], price: { mode: 'fixed', handlingFee: 5, estimated: null, reviewed: null, total: 12.34 }, currency: 'USD', adminNote: '',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'getPricing').mockRejectedValue(new ApiError(503, 'Unavailable'));
  vi.spyOn(api, 'getLog').mockResolvedValue([]);
  vi.spyOn(api, 'getMailDelivery').mockResolvedValue({ transport: 'smtp', from: 'shop@example.com' });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(shown: Order) {
  vi.spyOn(api, 'getOrder').mockResolvedValue(shown);
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/admin/orders/order-1']}>
      <Routes><Route path="/admin/orders/:orderId" element={<AdminOrderPage />} /></Routes>
    </MemoryRouter>,
  ));
}
const button = (text: string) => [...container.querySelectorAll('button')].find((entry) => entry.textContent === text)!;
const processing = () => container.querySelector<HTMLElement>('.order-processing')!;
const banner = () => processing().querySelector('.banner')?.textContent;
function type(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

it('saves an administrator-provided shipment tracking URL', async () => {
  await open(order);
  let finish!: (updated: Order) => void;
  const update = vi.spyOn(api, 'updateOrder').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const input = container.querySelector<HTMLInputElement>('input[type="url"]')!;
  await act(async () => type(input, 'https://carrier.example/123'));
  await act(async () => button('Save changes').click());
  expect(input.disabled).toBe(true);
  expect(container.querySelector<HTMLTextAreaElement>('textarea[name="adminNote"]')?.disabled).toBe(true);
  expect(container.querySelector('select')?.disabled).toBe(true);
  expect(update).toHaveBeenCalledWith(order.id, {
    status: 'paid', adminNote: '', trackingUrl: 'https://carrier.example/123', revision: 0,
  });
  await act(async () => finish({ ...order, trackingUrl: 'https://carrier.example/123' }));
  expect(container.textContent).toContain('Changes saved.');
  expect(input.disabled).toBe(false);
});

describe('order payment placeholder', () => {
  it.each([
    [{ status: 'not_tracked', provider: null, amountMinor: 1234, currency: 'USD', createdAt: order.createdAt } as const,
      'Online payment is unavailable. Offline payment is not tracked here.'],
    [undefined, 'Payment information is unavailable for this older order.'],
  ])('shows the payment information without inferring it from fulfilment status', async (payment, message) => {
      await open({ ...order, payment });
    expect(container.textContent).toContain(message);
  });

  it('shows only valid transitions until explicit correction is enabled', async () => {
      await open(order);
    const select = container.querySelector('select')!;
    expect([...select.options].map((o) => o.value)).toEqual(['paid', 'queued', 'printing', 'rejected', 'cancelled']);
    expect(container.textContent).toContain('Earlier transition history is unavailable');
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect([...select.options].map((o) => o.value)).toContain('received');
    expect([...select.options].map((o) => o.value)).toContain('delivered');
  });
});

it('adopts another administrator\'s note with the latest workflow and clears entries once recorded', async () => {
  await open(order);
  vi.spyOn(api, 'getOrder').mockResolvedValue({ ...order, adminNote: 'Written elsewhere', trackingUrl: 'https://carrier.example/9' });
  const workflow = vi.spyOn(api, 'orderWorkflow').mockResolvedValue({ ...order, adminNote: 'Written elsewhere' });
  await act(async () => button('Reload latest workflow').click());
  expect(container.querySelector<HTMLTextAreaElement>('textarea[name="adminNote"]')!.value).toBe('Written elsewhere');
  expect(container.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe('https://carrier.example/9');
  expect(button('Save changes').disabled).toBe(true);
  const evidence = [...container.querySelectorAll('label')].find((label) => label.textContent?.startsWith('Internal evidence'))!.querySelector('textarea')!;
  await act(async () => type(evidence, 'Unit 1 only'));
  await act(async () => button('Record inspection').click());
  expect(workflow).toHaveBeenCalledWith(order.id, expect.objectContaining({ evidence: 'Unit 1 only' }));
  expect(evidence.value).toBe('');
});

it('lists everything the workshop needs to print an item: variant, lettering, shop texture and the handling fee', async () => {
  const lettering = {
    x: 0, y: -40, z: 90, rotationDeg: 0, tiltDeg: 0, sizeMm: 20, depthMm: 1.5, lineSpacing: 1.2,
    horizontalAlign: 'center', verticalAlign: 'middle', defaultText: 'Anna',
  } as const;
  const item: OrderItem = {
    quantity: 2, unitPrice: 10, lineTotal: 20,
    model: {
    source: 'catalog', productId: 'deleted', productName: 'Gift box', sizeLabel: '50 × 50 × 50 mm',
    colorName: 'White', colorHex: '#ffffff', priceLines: [{ label: 'Print', amount: 10 }],
    texture: { source: 'library', id: 'oak', name: 'Oak', url: '/api/media-files/oak' },
    decorationLayout: { extrudedText: lettering },
    printVariant: {
      id: 'fine', label: 'Fine', nozzleMm: 0.4, layerHeightMm: 0.12, material: 'PLA', support: true,
      presets: { printer: 'Workshop printer', process: '0.12 Fine', filament: 'Generic PLA' }, overrides: { wall_loops: '3' },
    },
    customization: {
      dimensions: { widthMm: 50, depthMm: 50, heightMm: 50 }, colorId: 'white', partColors: {}, engravingText: '', engravingFont: 'Arial',
      engravingColorId: null, textureDataUrl: null, textureId: 'oak', variantId: 'fine', extrudedText: 'Ewa', extrudedSizeMm: 24, plates: {},
    },
    },
  };
  await open({ ...order, items: [item], price: { ...order.price, total: 25 } });
  const text = () => container.querySelector('.order-detail__layout')!.textContent!;
  for (const fact of ['Handling fee$5.00', 'Price$25.00', '2 × $10.00', '$20.00', 'Fine', 'Workshop printer · 0.12 Fine · Generic PLA', 'With supports', 'wall_loops = 3', '“Ewa” · 24 mm', 'Shop texture: Oak']) {
    expect(text()).toContain(fact);
  }
  expect([...container.querySelectorAll('a')].find((link) => link.textContent === 'Open original')?.getAttribute('href')).toContain('/api/media-files/oak');
  await act(async () => container.querySelector<HTMLButtonElement>('.item-thumbnail__open')!.click());
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain('This product no longer exists');
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it('keeps what was typed when someone else changed the order, and saves it on the latest revision', async () => {
  const workflow = { revision: 4 } as Order['workflow'];
  await open({ ...order, adminNote: 'Old note' });
  const update = vi.spyOn(api, 'updateOrder').mockRejectedValueOnce(new ApiError(409, 'This order changed.'));
  await act(async () => type(container.querySelector<HTMLInputElement>('input[type="url"]')!, 'https://carrier.example/5'));
  await act(async () => button('Save changes').click());
  expect(banner()).toBe('This order changed.');
  const latest: Order = {
    ...order, adminNote: 'Written elsewhere',
    workflow: { ...workflow!, historyAvailable: true, history: [], proofRequired: false, proofs: [], inspectionRequired: false, checklist: ['Fit'], inspections: [], defectWindowDays: 30, defects: [], remakes: [] },
  };
  vi.spyOn(api, 'getOrder').mockResolvedValue(latest);
  await act(async () => button('Load the latest order').click());
  expect(container.querySelector<HTMLTextAreaElement>('textarea[name="adminNote"]')!.value).toBe('Written elsewhere');
  expect(container.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe('https://carrier.example/5');
  update.mockResolvedValue({ ...latest, trackingUrl: 'https://carrier.example/5' });
  await act(async () => button('Save changes').click());
  expect(update).toHaveBeenLastCalledWith(order.id, { status: 'paid', adminNote: 'Written elsewhere', trackingUrl: 'https://carrier.example/5', revision: 4 });
});

it('asks before changing a status and sends the internal reason apart from the message for the customer', async () => {
  await open(order);
  vi.spyOn(api, 'previewStatusEmail').mockResolvedValue({ to: order.customer.email, template: 'received', subject: 'Received', body: 'Sorry', required: [], missing: [] });
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue({ ...order, status: 'received' });
  await act(async () => processing().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => type(processing().querySelector('select')!, 'received'));
  const [reason, note] = [...processing().querySelectorAll<HTMLTextAreaElement>('.status-email textarea')];
  await act(async () => type(note, 'We checked your payment again.'));
  for (let i = 0; i < 100 && !processing().querySelector('.email-preview'); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(button('Save and send email').disabled).toBe(true);
  await act(async () => type(reason, 'Transfer bounced'));
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await act(async () => button('Save and send email').click());
  expect(window.confirm).toHaveBeenCalledWith('Change the status from Paid to Received? This is an explicit correction.');
  expect(update).not.toHaveBeenCalled();
  await act(async () => button('Save and send email').click());
  expect(update).toHaveBeenCalledWith(order.id, {
    status: 'received', adminNote: '', revision: 0, correction: true, reason: 'Transfer bounced', notify: true, note: 'We checked your payment again.',
  });
});

it('offers proofs, inspections and remakes for orders of every source, and manufacturing packages for catalog orders only', async () => {
  const upload: OrderItem = {
    model: { source: 'upload', fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa', fileName: 'bracket.stl', format: 'stl', sizeBytes: 100 }, quantity: 2, unitPrice: null, lineTotal: null,
  };
  vi.spyOn(api, 'downloadOrderFile').mockReturnValue(new Promise(() => undefined));
  await open({ ...order, source: 'upload', items: [upload], price: { ...order.price, mode: 'quote', total: null } });
  const workflow = vi.spyOn(api, 'orderWorkflow').mockResolvedValue(order);
  expect(container.textContent).toContain('There is nothing to pay until the order has a price.');
  expect([...container.querySelectorAll('option')].map((option) => option.textContent)).toContain('1: bracket.stl');
  expect(button('Download pinned manufacturing package')).toBeUndefined();
  await act(async () => button('Record inspection').click());
  expect(workflow).toHaveBeenCalledWith(order.id, expect.objectContaining({ action: 'inspection', line: 0, unit: 1, outcome: 'pass', revision: 0 }));
  // The answer is a catalog order here, whose pinned files can be downloaded.
  expect(button('Download pinned manufacturing package')).toBeDefined();
});
