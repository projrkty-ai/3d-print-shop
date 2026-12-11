import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Storage } from './storage';
import { openTestStorage } from './storage/testStorage';
import type { OrderInput } from './domain/types';

let db: Storage;
let stop: (() => Promise<void>) | undefined;

beforeAll(async () => {
  ({ storage: db, stop } = await openTestStorage('localization'));
}, 120_000);

afterAll(async () => {
  await stop?.();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const messages = {
  en: {
    auth: 'Admin access required.',
    missing: 'Endpoint not found.',
    invalid: 'Invalid request.',
    required: 'Name is required.',
    email: 'Enter a valid email address.',
    builtin: 'Invalid input: expected number, received string',
    dimension: 'Width must be at least 5 mm.',
    engraving: 'Engraving must fit on a single line.',
    position: 'Text horizontal position must be between 0 and 100%.',
    print: 'Print ',
    color: 'Color: ',
    original: 'Original',
    multiColor: 'Multi-color',
    unavailable: 'Item 1: this product is no longer available.',
    duplicateColorIds: 'Color IDs must be unique.',
    duplicatePlateIds: 'Plate IDs must be unique.',
    duplicatePartKeys: 'Color part keys must be unique within each surface.',
    negativeConfigurationPrice: 'Color discounts must not make a configuration price negative.',
    invalidPlateMeasurements: 'Selected plate measurements must have positive dimensions, fit the printer, and have a valid solid volume.',
    fixedFee: 'fixed fee',
  },
  pl: {
    auth: 'Wymagany jest dostęp administratora.',
    missing: 'Nie znaleziono punktu końcowego.',
    invalid: 'Nieprawidłowe żądanie.',
    required: 'Nazwa jest wymagana.',
    email: 'Podaj prawidłowy adres e-mail.',
    builtin: 'Nieprawidłowe dane wejściowe: oczekiwano liczba, otrzymano string',
    dimension: 'Szerokość musi wynosić co najmniej 5 mm.',
    engraving: 'Grawer musi mieścić się w jednym wierszu.',
    position: 'Tekst: pozycja pozioma musi wynosić od 0 do 100%.',
    print: 'Wydruk ',
    color: 'Kolor: ',
    original: 'Oryginalny',
    multiColor: 'Wielokolorowy',
    unavailable: 'Pozycja 1: ten produkt nie jest już dostępny.',
    duplicateColorIds: 'Identyfikatory kolorów nie mogą się powtarzać.',
    duplicatePlateIds: 'Identyfikatory płyt nie mogą się powtarzać.',
    duplicatePartKeys: 'Klucze części kolorystycznych nie mogą się powtarzać na tej samej powierzchni.',
    negativeConfigurationPrice: 'Rabaty na kolory nie mogą powodować ujemnej ceny konfiguracji.',
    invalidPlateMeasurements: 'Wymiary wybranych płyt muszą być dodatnie, mieścić się w drukarce i mieć prawidłową objętość bryły.',
    fixedFee: 'opłaty stałej',
  },
};

describe.each(['en', 'pl'] as const)('%s localization', (language) => {
  it('localizes API errors, custom and built-in Zod issues while preserving paths and statuses', async () => {
    vi.stubEnv('APP_LANGUAGE', language);
    vi.resetModules();
    const { createApp } = await import('./app');
    const app = createApp({ db, adminToken: 'localization-test' });
    const expected = messages[language];
    expect((await request(app).get('/api/orders').expect(401)).body).toEqual({ error: expected.auth });
    expect((await request(app).get('/api/missing').expect(404)).body).toEqual({ error: expected.missing });
    const { body } = await request(app).post('/api/orders').send({
      customer: { name: '', email: 'invalid', address: {} },
      items: [{ productId: 'unchanged-id', quantity: 'bad', customization: {} }],
    }).expect(400);
    expect(body.error).toBe(expected.invalid);
    expect(body.details).toContain(`customer.name: ${expected.required}`);
    expect(body.details).toContain(`customer.email: ${expected.email}`);
    expect(body.details).toContain(`items.0.quantity: ${expected.builtin}`);
    const invalidStatus = await request(app).get('/api/orders?status=wrong')
      .set('Authorization', 'Bearer localization-test').expect(400);
    expect(invalidStatus.body.error).toContain('received, quoted, accepted, paid, queued, printing, done, shipped, delivered, rejected, cancelled');
    const { t, tText } = await import('./i18n');
    expect(tText('Order changed. Reload before retrying.')).toBe(language === 'pl'
      ? 'Zamówienie zostało zmienione. Wczytaj je ponownie i spróbuj jeszcze raz.' : 'Order changed. Reload before retrying.');
    for (const key of ['duplicateColorIds', 'duplicatePlateIds', 'duplicatePartKeys', 'negativeConfigurationPrice', 'invalidPlateMeasurements'] as const) {
      expect(t(key)).toBe(expected[key]);
    }
  });

  it('localizes domain validation and new snapshots without translating product or customer data', async () => {
    vi.stubEnv('APP_LANGUAGE', language);
    vi.resetModules();
    const { createSeedProducts } = await import('./domain/data/seedProducts');
    const { defaultCustomization } = await import('./domain/utils/customization');
    const { validateDimensions } = await import('./domain/utils/sizing');
    const { validateProduct, validateEngraving } = await import('./domain/utils/validation');
    const { decorationLayoutErrors, DEFAULT_TEXT_LAYOUT } = await import('./domain/utils/decorationLayout');
    const { summarizeConfiguration } = await import('./domain/utils/orderLines');
    const { priceCatalogItems } = await import('./orders/catalog');
    const { createApp } = await import('./app');
    const expected = messages[language];
    const product = createSeedProducts().find((p) => p.id === 'spiral-vase')!;
    product.name = 'Original product Name';
    product.colors[0] = { ...product.colors[0], name: 'Original Color', priceDelta: 3 };
    const customization = defaultCustomization(product);
    expect(validateDimensions({ ...customization.dimensions, widthMm: 4 })).toBe(expected.dimension);
    expect(validateEngraving('One\nTwo', { maxLength: 50, maxLines: 1 })).toBe(expected.engraving);
    expect(validateProduct({ ...product, name: '' })).toContain(expected.required);
    expect(decorationLayoutErrors({ text: { ...DEFAULT_TEXT_LAYOUT, centerX: -1 } })).toContain(expected.position);
    const input: Extract<OrderInput, { items: { productId: string }[] }> = {
      customer: {
        name: 'Customer Name', email: 'customer@example.com',
        address: { line1: 'Address', city: 'City', postalCode: '00-001', country: 'Country' },
      },
      items: [{ productId: product.id, customization, quantity: 1 }],
      customerNote: 'Original customer content',
    };
    if (!(await db.products.replace(product))) await db.products.insert(product);
    const app = createApp({ db, adminToken: 'localization-test' });
    const preview = await request(app).post('/api/orders/preview').send(input).expect(200);
    const { body } = await request(app).post('/api/orders').send({ ...input, pricingDigest: preview.body.digest }).expect(201);
    expect(body.currency).toBe('USD');
    expect(body.status).toBe('received');
    expect(body.customer).toEqual(input.customer);
    expect(body.customerNote).toBe(input.customerNote);
    const { model } = body.items[0];
    expect(model.productName).toBe(product.name);
    expect(model.colorName).toBe('Original Color');
    expect(model.priceLines[0].label).toMatch(new RegExp(`^${expected.print}`));
    expect(model.priceLines[0].note).not.toContain(expected.fixedFee);
    expect(model.priceLines[1]).toEqual({ label: `${expected.color}Original Color`, amount: 3 });
    expect(body.price).toEqual({ mode: 'fixed', handlingFee: 5, estimated: null, reviewed: null, total: 12.63 });
    const stored = await db.orders.get(body.id);
    expect(stored?.items[0].model).toEqual(model);
    expect(preview.body).toMatchObject({ total: 12.63, items: [{ model: { priceLines: model.priceLines } }] });
    vi.stubEnv('APP_LANGUAGE', language === 'pl' ? 'en' : 'pl');
    vi.resetModules();
    const { createApp: createOtherLanguageApp } = await import('./app');
    const otherApp = createOtherLanguageApp({ db, adminToken: 'localization-test' });
    const existing = await request(otherApp).get(`/api/orders/${body.id}`)
      .set('Authorization', 'Bearer localization-test').expect(200);
    const { trackingToken: _trackingToken, ...persistedOrder } = body;
    expect(existing.body).toEqual(persistedOrder);

    product.mesh = {
      url: '/models/test.3mf', format: '3mf', fileName: 'test.3mf',
      sizeBytes: 1, triangleCount: 1, plates: [], selectedPlates: [],
      parts: [{ key: 'body', name: 'Original Part', fileColor: '#ffffff' }],
    };
    const summary = summarizeConfiguration(product, defaultCustomization(product));
    expect(summary.colorName).toBe(expected.multiColor);
    expect(summary.parts?.[0]).toEqual({ key: 'body', name: 'Original Part', colorName: expected.original, colorHex: '#ffffff' });
    try {
      priceCatalogItems(input.items, new Map());
      expect.fail('Missing product must fail checkout');
    } catch (error) {
      expect(error).toMatchObject({ status: 400, details: [expected.unavailable] });
    }
  });
});

it('defaults only an unset language to English and fails explicitly for unsupported values', async () => {
  vi.stubEnv('APP_LANGUAGE', undefined);
  vi.resetModules();
  const { language, parseLanguage, t } = await import('./i18n');
  expect(language).toBe('en');
  expect(t('adminRequired')).toBe(messages.en.auth);
  expect(parseLanguage('pl')).toBe('pl');
  for (const value of ['', 'de', 'PL', ' pl ']) {
    expect(() => parseLanguage(value)).toThrow('APP_LANGUAGE must be "en" or "pl".');
  }
  vi.stubEnv('APP_LANGUAGE', 'de');
  vi.resetModules();
  await expect(import('./app')).rejects.toThrow('APP_LANGUAGE must be "en" or "pl".');
});
