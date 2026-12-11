// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSeedProducts } from '../data/seedProducts';
import { createTranslator, localeFor } from './translator';
import type { Language } from './translator';

let language: Language = 'pl';
vi.mock('./index', () => ({
  get LANGUAGE() { return language; },
  get LOCALE() { return localeFor(language); },
  t: (...args: Parameters<ReturnType<typeof createTranslator>>) => createTranslator(language)(...args),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  language = 'pl';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('localized customer UI', () => {
  it('renders Polish carousel controls and keeps actual product text unchanged', async () => {
    const { ProductDescription } = await import('../components/ProductDescription');
    const product = {
      ...createSeedProducts()[0],
      imageUrl: '',
      name: 'English product name',
      description: 'Original English description.',
      gallery: [
        { type: 'image' as const, url: '/one.png', alt: 'Original image label' },
        { type: 'image' as const, url: '/two.png', alt: 'Second original label' },
      ],
    };
    await act(async () => root.render(<ProductDescription product={product} />));
    expect(container.querySelector('[aria-label="Zdjęcia i filmy produktu"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Poprzednie zdjęcie lub film"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Następne zdjęcie lub film"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="1 z 2"]')).not.toBeNull();
    expect(container.querySelector('img')?.alt).toBe('Original image label');
    expect(container.querySelector('.rich-description')?.textContent).toBe('Original English description.');
  });

  it('renders Polish checkout labels and has an independent English rendering', async () => {
    const { CheckoutForm } = await import('../pages/CheckoutForm');
    await act(async () => root.render(<MemoryRouter><CheckoutForm items={[]} onPlaced={vi.fn()} onCancel={vi.fn()} /></MemoryRouter>));
    expect(container.querySelector('h2')?.textContent).toBe('Zamówienie');
    expect(container.querySelector('button[type="submit"]')?.textContent).toBe('Sprawdź ceny');
    expect(container.textContent).toContain('Imię i nazwisko');
    expect(container.textContent).toContain('Kod pocztowy');
    expect(container.querySelector('option[value="PL"]')?.textContent).toBe('Polska');
    expect(container.textContent).not.toContain('Full name');
    language = 'en';
    await act(async () => root.render(<MemoryRouter><CheckoutForm items={[]} onPlaced={vi.fn()} onCancel={vi.fn()} /></MemoryRouter>));
    expect(container.querySelector('h2')?.textContent).toBe('Checkout');
    expect(container.querySelector('button[type="submit"]')?.textContent).toBe('Review prices');
  });

  it('renders the print-your-own-model steps in Polish, including plural forms', async () => {
    const { CustomPrintPage } = await import('../pages/CustomPrintPage');
    const { CustomPrintProvider } = await import('../store/CustomPrintContext');
    const { LastOrderProvider } = await import('../store/LastOrderContext');
    await act(async () => root.render(<MemoryRouter><LastOrderProvider><CustomPrintProvider><CustomPrintPage /></CustomPrintProvider></LastOrderProvider></MemoryRouter>));
    expect(container.querySelector('h1')?.textContent).toBe('Wydrukuj własny model');
    expect(container.querySelector('.steps')?.textContent).toContain('Podsumowanie i potwierdzenie');
    expect(container.querySelector('.btn--primary')?.textContent).toBe('Przejdź do podsumowania');
    expect(container.textContent).not.toContain('Upload files');
    const polish = createTranslator('pl');
    expect([1, 2, 5, 22].map((count) => polish('{count} files', { count }))).toEqual(['1 plik', '2 pliki', '5 plików', '22 pliki']);
    expect(polish('{count} prints in total', { count: 3 })).toBe('łącznie 3 wydruki');
    expect(createTranslator('en')('{count} copies', { count: 1 })).toBe('1 copy');
  });

  it('localizes configurator labels and accessible names without changing input behavior', async () => {
    const { DimensionsInput } = await import('../components/customization/DimensionsInput');
    await act(async () => root.render(
      <DimensionsInput model={createSeedProducts()[0].model} value={createSeedProducts()[0].model}
        error={null} onChange={vi.fn()} priceLabel={() => '10 USD'} range={{ min: 0.5, max: 1.5 }} />,
    ));
    expect(container.querySelector('[aria-label="Gotowe rozmiary"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Rozmiar jako procent oryginału"]')).not.toBeNull();
    expect(container.textContent).toContain('Szerokość');
    expect(container.textContent).toContain('Głębokość');
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(3);
  });

  it('localizes proof review and defect reporting without translating shop or customer text', async () => {
    vi.doMock('../store/CartContext', () => ({ useCart: () => ({ addItem: vi.fn() }) }));
    vi.doMock('../store/ProductsContext', () => ({ useProducts: () => ({ products: [], load: { status: 'ready' } }) }));
    const { api } = await import('../api/client');
    const { TrackOrderPage } = await import('../pages/TrackOrderPage');
    const deliveredAt = new Date(Date.now() - 86_400_000).toISOString();
    const track = vi.spyOn(api, 'trackOrder').mockResolvedValue({
      number: 'PF-123', source: 'catalog', priceMode: 'fixed', handlingFee: 0, status: 'delivered', createdAt: deliveredAt, currency: 'USD', total: 10,
      items: [{ productName: 'Original Vase', quantity: 2, lineTotal: 10 }],
      workflow: {
        revision: 3, proofRequired: true, defectWindowDays: 30, deliveredAt,
        defectDeadline: new Date(Date.now() + 86_400_000).toISOString(),
        proof: { version: 2, createdAt: deliveredAt, description: 'Shop proof notes',
          decision: { version: 2, at: deliveredAt, outcome: 'approved' } },
        defects: [{ id: 'defect-1', at: deliveredAt, line: 0, unit: 2, comment: 'Customer wording' }],
      },
    });
    try {
      await act(async () => root.render(<MemoryRouter><TrackOrderPage /></MemoryRouter>));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => container.querySelectorAll('input').forEach((input, index) => {
        setter.call(input, index === 0 ? 'PF-123' : 'A'.repeat(43));
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }));
      await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      const text = container.textContent ?? '';
      expect(text).toContain('Sprawdź projekt personalizacji — wersja 2');
      expect(text).toContain('Twoja decyzja dla tej wersji: zatwierdzono');
      expect(text).toContain('Zgłoś wadę');
      expect(text).toContain('liczba dni od doręczenia: 30');
      expect(text).toContain('Numer sztuki');
      expect(text).toContain('Wyślij prywatne zgłoszenie wady');
      expect(text).toContain('pozycja 1, sztuka 2 — Customer wording');
      expect(text).toContain('Shop proof notes');
      expect(text).toContain('Original Vase');
      for (const english of ['Report a defect', 'Unit number', 'Your decision', 'Review personalization proof']) {
        expect(text).not.toContain(english);
      }
    } finally {
      track.mockRestore();
      vi.doUnmock('../store/CartContext');
      vi.doUnmock('../store/ProductsContext');
    }
  });

  it('reports personalization CSV problems in Polish while keeping the customer identifiers verbatim', async () => {
    const { parsePersonalizationCsv } = await import('../utils/personalizationCsv');
    const { defaultCustomization } = await import('../utils/customization');
    const product = createSeedProducts()[0];
    const base = defaultCustomization(product);
    const rows = parsePersonalizationCsv('text,colorId\n,bogus-id', product, base);
    expect(rows[0].errors).toContain('Tekst jest wymagany.');
    expect(rows[0].errors).toContain('Identyfikator koloru „bogus-id” nie jest zatwierdzony.');
    expect(() => parsePersonalizationCsv('name\nAnna', product, base)).toThrow('Użyj nagłówka text,colorId');
    expect(() => parsePersonalizationCsv('text\n"Anna', product, base)).toThrow('Niezamknięte pole CSV w cudzysłowie.');
    language = 'en';
    expect(() => parsePersonalizationCsv('text\n"Anna', product, base)).toThrow('Unclosed quoted CSV field.');
  });

  it('renders external model search results in Polish without translating model content', async () => {
    const { ModelSearchCard } = await import('../components/ModelSearchCard');
    const model = {
      source: 'printables' as const, id: '1', title: 'Hook set', description: 'Original English description.',
      thumbnailUrl: null, url: 'https://www.printables.com/model/1-hook-set', author: 'maker_anna',
    };
    await act(async () => root.render(<ModelSearchCard model={model} />));
    expect(container.querySelector('h2')?.textContent).toBe('Hook set');
    expect(container.querySelector('.model-result__description')?.textContent).toBe('Original English description.');
    expect(container.querySelector('.model-result__author')?.textContent).toBe('autor: maker_anna');
    expect(container.querySelector('.model-result__link')?.textContent).toContain('Zobacz w Printables');
    const polish = createTranslator('pl');
    expect([1, 3, 12].map((count) => polish('{count} results', { count }))).toEqual(['1 wynik', '3 wyniki', '12 wyników']);
  });
  it('renders the popular models page in Polish', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      query: '', results: [], nextCursor: null,
      sources: [{ source: 'printables', label: 'Printables', status: 'ok', count: 0, total: null, hasMore: false, searchUrl: 'https://www.printables.com/model' }],
    })));
    const { PopularModelsPage } = await import('../pages/PopularModelsPage');
    const { LastOrderProvider } = await import('../store/LastOrderContext');
    await act(async () => root.render(<LastOrderProvider><PopularModelsPage /></LastOrderProvider>));
    expect(container.querySelector('h1')?.textContent).toBe('Najpopularniejsze modele tego tygodnia');
    expect(container.querySelector('.model-sources')?.textContent).toContain('najbardziej lubiane w ostatnich 7 dniach');
    expect(container.querySelector('.model-sources')?.textContent).toContain('Przeglądaj Printables');
    expect(container.textContent).toContain('Brak popularnych modeli do wyświetlenia.');
  });
});
