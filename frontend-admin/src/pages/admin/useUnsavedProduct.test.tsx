// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useUnsavedProduct } from './useUnsavedProduct';

const discarded = vi.fn();
const signedOut = vi.fn();
function Editor() {
  const [dirty, setDirty] = useState(false);
  const bypass = useRef(false);
  const navigate = useNavigate();
  useUnsavedProduct(dirty, discarded, bypass);
  return <div data-editor>
    <button onClick={() => setDirty(true)}>Edit</button>
    <button onClick={() => navigate(-1)}>Back</button>
    <Link to="/next">Leave</Link>
    <button className="admin-tabs__signout" onClick={signedOut}>Sign out</button>
  </div>;
}
function Pages() {
  return <Routes>
    <Route path="/previous" element={<Link to="/editor">Open editor</Link>} />
    <Route path="/editor" element={<Editor />} />
    <Route path="/next" element={<span>Next page</span>} />
  </Routes>;
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); discarded.mockClear(); signedOut.mockClear(); });

it('cancels memory-router back traversal and confirms an accepted navigation exactly once', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/previous', '/editor']} initialIndex={1}><Pages /></MemoryRouter>));
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => container.querySelectorAll<HTMLButtonElement>('button')[1].click());
    expect(container.querySelector('[data-editor]')).not.toBeNull();
    expect(discarded).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => container.querySelector<HTMLAnchorElement>('a')!.click());
    expect(container.textContent).toBe('Next page');
    expect(discarded).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally { await act(async () => root.unmount()); }
});

it('reverts a denied browser back without unmounting the dirty editor, then allows a confirmed back', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  window.history.replaceState({ idx: 0 }, '', '/previous');
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BrowserRouter><Pages /></BrowserRouter>));
    await act(async () => container.querySelector<HTMLAnchorElement>('a')!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(window.location.pathname).toBe('/editor');
    expect(container.querySelector('[data-editor]')).not.toBeNull();
    expect(discarded).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockReturnValue(true);
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(window.location.pathname).toBe('/previous');
    expect(container.querySelector('[data-editor]')).toBeNull();
    expect(discarded).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});

it('confirms explicit sign-out before discarding dirty edits but permits a clean sign-out', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/editor']}><Pages /></MemoryRouter>));
    await act(async () => container.querySelector<HTMLButtonElement>('.admin-tabs__signout')!.click());
    expect(signedOut).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    signedOut.mockClear();
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('.admin-tabs__signout')!.click());
    expect(signedOut).not.toHaveBeenCalled();
    expect(discarded).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => container.querySelector<HTMLButtonElement>('.admin-tabs__signout')!.click());
    expect(signedOut).toHaveBeenCalledOnce();
    expect(discarded).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); container.remove(); }
});
