// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { ModelSearchResponse, ModelSearchResult, ModelSearchSource } from '../types';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

const model = (source: ModelSearchResult['source'], id: string): ModelSearchResult => ({
  source, id, title: `${source} model ${id}`, description: '', thumbnailUrl: null, url: `https://example.com/${source}/${id}`, author: null,
});
const site = (source: ModelSearchSource['source'], label: string, overrides: Partial<ModelSearchSource> = {}): ModelSearchSource => ({
  source, label, status: 'ok', count: 1, total: null, hasMore: true, searchUrl: `https://example.com/${source}`, ...overrides,
});
const firstPage: ModelSearchResponse = {
  query: '',
  results: [model('printables', '1'), model('makerworld', '2')],
  sources: [
    site('thingiverse', 'Thingiverse', { status: 'unconfigured', count: 0, hasMore: false }),
    site('printables', 'Printables'),
    site('makerworld', 'MakerWorld', { total: 10000 }),
  ],
  nextCursor: 'page-2',
};

async function open(popular: (url: URL) => Response, path = '/popular') {
  const fetch = vi.fn(async (url: string) => {
    const parsed = new URL(url, 'http://shop.test');
    if (parsed.pathname === '/api/model-search/popular') return popular(parsed);
    if (parsed.pathname === '/api/model-search/project') {
      const project = model('makerworld', parsed.searchParams.get('id')!);
      return Response.json({ project: { ...project, license: 'CC BY' }, files: [], filesAvailable: false });
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetch);
  history.replaceState(null, '', path);
  await act(async () => root.render(<App />));
  return () => fetch.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/model-search'));
}
const titles = () => [...container.querySelectorAll('.model-result h2')].map((title) => title.textContent);
const button = (text: string) => [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === text);

describe('popular models of the week', () => {
  it('opens from the header and says how each site ranks its models', async () => {
    const calls = await open(() => Response.json(firstPage), '/cart');
    await act(async () => container.querySelector<HTMLAnchorElement>('.header__nav a[href="/popular"]')!.click());
    expect(container.querySelector('h1')?.textContent).toBe('Most popular models this week');
    expect(calls()).toEqual(['/api/model-search/popular']);
    expect(titles()).toEqual(['printables model 1', 'makerworld model 2']);

    const [thingiverse, printables, makerworld] = [...container.querySelectorAll('.model-sources__item')].map((item) => item.textContent);
    expect(thingiverse).toContain('not available');
    expect(printables).toContain('most liked in the last 7 days');
    expect(makerworld).toContain('new this week, most downloaded');
    expect(makerworld).not.toContain('10,000');
    expect(makerworld).toContain('Browse MakerWorld');
  });

  it('loads more models and puts the clicked one into the order box', async () => {
    const calls = await open((url) => Response.json(url.searchParams.get('cursor') === 'page-2'
      ? { query: '', results: [model('makerworld', '2'), model('makerworld', '3')], sources: [site('makerworld', 'MakerWorld', { hasMore: false })], nextCursor: null }
      : firstPage));
    await act(async () => button('Load more results')!.click());
    expect(calls()).toEqual(['/api/model-search/popular', '/api/model-search/popular?cursor=page-2']);
    expect(titles()).toEqual(['printables model 1', 'makerworld model 2', 'makerworld model 3']);
    expect(button('Load more results')).toBeUndefined();

    const card = [...container.querySelectorAll('.model-result')][2];
    await act(async () => [...card.querySelectorAll('button')].find((candidate) => candidate.textContent!.includes('Order this'))!.click());
    expect(calls()).toContain('/api/model-search/project?source=makerworld&id=3');
    expect(container.querySelector('.project-order')!.textContent).toContain('makerworld model 3');
  });

  it('names a site that failed, and retries after a server error', async () => {
    let failing = true;
    await open(() => (failing
      ? Response.json({ error: 'Something went wrong on our side.' }, { status: 500 })
      : Response.json({
        ...firstPage, results: [model('printables', '1')],
        sources: [site('printables', 'Printables'), site('makerworld', 'MakerWorld', { status: 'error', count: 0, hasMore: false })],
      })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong on our side.');
    failing = false;
    await act(async () => button('Try again')!.click());
    expect(titles()).toEqual(['printables model 1']);
    expect(container.querySelector('.model-sources__item--error')?.textContent).toContain("couldn't be loaded right now");
  });
});
