// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DimensionsInput } from './DimensionsInput';

it('accepts tenth-millimeter dimensions and associates each picker with its own help', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const model = { widthMm: 10, depthMm: 10, heightMm: 10, volumeCm3: 1 };
  const props = {
    model,
    value: { widthMm: 10.5, depthMm: 10.5, heightMm: 10.5 },
    error: null, range: { min: 0.5, max: 2 }, onChange: vi.fn(), priceLabel: () => '$1',
  };
  try {
    act(() => root.render(<><DimensionsInput {...props} /><DimensionsInput {...props} /></>));
    const pickers = [...container.querySelectorAll('fieldset')];
    const helpIds = pickers.map((picker) => picker.querySelector('p')!.id);
    expect(new Set(helpIds).size).toBe(2);
    pickers.forEach((picker, index) => {
      for (const input of picker.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
        expect(input.validity.stepMismatch).toBe(false);
        expect(input.getAttribute('aria-describedby')).toBe(helpIds[index]);
      }
    });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
