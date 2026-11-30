// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TextureUpload } from './TextureUpload';

const image = vi.hoisted(() => ({ resize: vi.fn() }));
vi.mock('../../utils/image', () => ({
  fileToResizedDataUrl: image.resize,
  ImageUploadError: class extends Error {},
}));

let container: HTMLDivElement;
let root: Root;
let finish: (value: string) => void;
const onChange = vi.fn();
const config = { enabled: true, price: 1 };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  onChange.mockReset();
  image.resize.mockReset().mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function chooseFile() {
  const input = container.querySelector('input')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['image'], 'texture.png', { type: 'image/png' })] });
  act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
}

it('does not restore a texture removed while its replacement is processing', async () => {
  act(() => root.render(<TextureUpload config={config} value="old-texture" onChange={onChange} />));
  chooseFile();
  act(() => container.querySelector<HTMLButtonElement>('.btn--danger')!.click());
  expect(onChange).toHaveBeenLastCalledWith(null);
  await act(async () => finish('replacement-texture'));
  expect(onChange).toHaveBeenCalledTimes(1);
});

it('does not apply an upload after the surface is unmounted', async () => {
  act(() => root.render(<TextureUpload config={config} value={null} onChange={onChange} />));
  chooseFile();
  act(() => root.unmount());
  await act(async () => finish('late-texture'));
  expect(onChange).not.toHaveBeenCalled();
});

it('keeps the latest selection when uploads complete out of order', async () => {
  act(() => root.render(<TextureUpload config={config} value={null} onChange={onChange} />));
  chooseFile();
  const finishFirst = finish;
  chooseFile();
  await act(async () => finish('latest-texture'));
  await act(async () => finishFirst('stale-texture'));
  expect(onChange).not.toHaveBeenCalled();
  expect(container.querySelector('img')?.getAttribute('src')).toBe('latest-texture');
  act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Apply prepared texture')!.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith('latest-texture');
});

it('cancel preserves the previous texture and reset restores the default preview', async () => {
  act(() => root.render(<TextureUpload config={config} value="old-texture" onChange={onChange} />));
  chooseFile();
  await act(async () => finish('prepared-texture'));
  act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Reset preparation')!.click());
  await act(async () => {});
  expect(container.querySelector('[alt="Prepared relief preview"]')?.getAttribute('src')).toBe('prepared-texture');
  act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Cancel preparation')!.click());
  expect(onChange).not.toHaveBeenCalled();
  expect(container.querySelector('[alt="Your uploaded texture"]')?.getAttribute('src')).toBe('old-texture');
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it('cancel invalidates an in-flight upload', async () => {
  act(() => root.render(<TextureUpload config={config} value={null} onChange={onChange} />));
  chooseFile();
  act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Cancel preparation')!.click());
  await act(async () => finish('late-texture'));
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});
