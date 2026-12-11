import { PROJECT_FILE_MAX_BYTES } from '../domain/config';
import type { ProjectFile } from '../domain/types';
import { TtlCache } from './cache';
import { makerWorldProvider } from './makerworld';
import { printablesProvider } from './printables';
import { thingiverseProvider } from './thingiverse';
import {
  MODEL_SOURCES, type DownloadedFile, type FetchFn, type ModelSearchPage, type ModelSearchProvider, type ModelSearchResult,
  type ModelSource, type ProjectDetails, type ProviderPage, type ProviderSearchOptions, type SearchCursor, type SourcePosition, type SourceSummary,
} from './types';

export const RESULTS_PER_SOURCE = 12;
const TIMEOUT_MS = 12_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
/** A weekly ranking changes slowly, and every visitor of the page asks for the same one. */
const POPULAR_CACHE_TTL_MS = 60 * 60 * 1000;
/** Model files can be large and the sites slow: downloads get longer than page requests. */
const DOWNLOAD_TIMEOUT_MS = 180_000;

export interface ProjectRef {
  source: ModelSource;
  id: string;
}

/** Thrown by `downloadFile` when the project (no longer) lists the file. */
export class FileNotListedError extends Error {
  constructor(readonly fileId: string) {
    super(`The project lists no file ${fileId}.`);
  }
}

/** Thrown by `project` for a source that is disabled or lacks credentials. */
export class SourceUnavailableError extends Error {
  constructor(readonly source: ModelSource) {
    super(`Model source ${source} is not available.`);
  }
}

export interface ModelSearch {
  /** First page without `cursor`; with it, the next page of every source named in it. */
  search(query: string, cursor?: SearchCursor): Promise<ModelSearchPage>;
  /** The most popular models of the last 7 days on every source; paged like `search`. */
  popular(cursor?: SearchCursor): Promise<ModelSearchPage>;
  /** Which project a link to one of the sites' model pages refers to; null for any other link. */
  projectFromUrl(url: string): ProjectRef | null;
  /** A project page with its files; rejects with SourceUnavailableError or the site's error. */
  project(ref: ProjectRef): Promise<ProjectDetails>;
  /**
   * Downloads one of a project's files for the shop. The file must be listed on the project's page
   * (so only the project's own files are fetched); rejects with SourceUnavailableError,
   * FileNotListedError, FileTooLargeError or the site's error.
   */
  downloadFile(ref: ProjectRef, fileId: string): Promise<DownloadedFile & { file: ProjectFile }>;
}

interface ModelSearchOptions {
  providers: ModelSearchProvider[];
  limit?: number;
  timeoutMs?: number;
  downloadTimeoutMs?: number;
  maxDownloadBytes?: number;
  cacheTtlMs?: number;
  popularCacheTtlMs?: number;
  log?: (message: string) => void;
}

/** Cache key: source, case- and whitespace-insensitive query, and page position. */
const cacheKey = (source: ModelSource, query: string, position: SourcePosition | null) =>
  `${source}\n${query.trim().toLowerCase().replace(/\s+/g, ' ')}\n${JSON.stringify(position)}`;

/** Round-robin merge so every source is visible at the top of each page. */
function interleave(lists: ModelSearchResult[][]): ModelSearchResult[] {
  const merged: ModelSearchResult[] = [];
  const seen = new Set<string>();
  for (let index = 0; lists.some((list) => index < list.length); index++) {
    for (const list of lists) {
      const result = list[index];
      if (!result || seen.has(`${result.source}:${result.id}`)) continue;
      seen.add(`${result.source}:${result.id}`);
      merged.push(result);
    }
  }
  return merged;
}

/** One kind of model list that every source can answer: a search or the popular models. */
interface Listing {
  query: string;
  /** For the log. */
  description: string;
  cache: TtlCache<ProviderPage>;
  cacheKey(source: ModelSource, position: SourcePosition | null): string;
  siteUrl(provider: ModelSearchProvider): string;
  load(provider: ModelSearchProvider, options: ProviderSearchOptions): Promise<ProviderPage>;
}

type SourceAnswer = SourceSummary & { results: ModelSearchResult[]; next: SourcePosition | null };

/**
 * Asks every source in parallel. A source that fails or times out is reported in `sources`
 * while the others still return results; only successful answers are cached. A failed source is
 * left out of the next page (customers can follow `searchUrl` or search again).
 */
export function createModelSearch({
  providers, limit = RESULTS_PER_SOURCE, timeoutMs = TIMEOUT_MS, cacheTtlMs = CACHE_TTL_MS,
  popularCacheTtlMs = POPULAR_CACHE_TTL_MS,
  downloadTimeoutMs = DOWNLOAD_TIMEOUT_MS, maxDownloadBytes = PROJECT_FILE_MAX_BYTES,
  log = (message) => console.warn(message),
}: ModelSearchOptions): ModelSearch {
  const cache = new TtlCache<ProviderPage>(500, cacheTtlMs);
  const popularCache = new TtlCache<ProviderPage>(200, popularCacheTtlMs);
  const projects = new TtlCache<ProjectDetails>(500, cacheTtlMs);

  async function listSource(provider: ModelSearchProvider, listing: Listing, position: SourcePosition | null): Promise<SourceAnswer> {
    const summary = { source: provider.source, label: provider.label, searchUrl: listing.siteUrl(provider) };
    const nothing = { count: 0, total: null, hasMore: false, results: [], next: null };
    if (!provider.configured) return { ...summary, ...nothing, status: 'unconfigured' };
    const key = listing.cacheKey(provider.source, position);
    let page = listing.cache.get(key);
    if (!page) {
      try {
        const answer = await listing.load(provider, { limit, signal: AbortSignal.timeout(timeoutMs), position });
        page = { ...answer, results: answer.results.slice(0, limit) };
      } catch (error) {
        const reason = error instanceof Error && error.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms`
          : error instanceof Error ? error.message : String(error);
        log(`Model search: ${provider.label} failed for ${listing.description}: ${reason}`);
        return { ...summary, ...nothing, status: 'error' };
      }
      listing.cache.set(key, page);
    }
    return {
      ...summary, status: 'ok', count: page.results.length, total: page.total, hasMore: page.next !== null,
      results: page.results, next: page.next,
    };
  }

  async function list(listing: Listing, cursor?: SearchCursor): Promise<ModelSearchPage> {
    const targets = cursor ? providers.filter((provider) => cursor[provider.source]) : providers;
    const answers = await Promise.all(targets.map((provider) => listSource(provider, listing, cursor?.[provider.source] ?? null)));
    const next: SearchCursor = {};
    for (const answer of answers) if (answer.next) next[answer.source] = answer.next;
    return {
      query: listing.query,
      results: interleave(answers.map((answer) => answer.results)),
      sources: answers.map(({ results: _results, next: _next, ...summary }) => summary),
      next: Object.keys(next).length > 0 ? next : null,
    };
  }

  async function project({ source, id }: ProjectRef): Promise<ProjectDetails> {
    const provider = providers.find((candidate) => candidate.source === source);
    if (!provider?.configured) throw new SourceUnavailableError(source);
    const key = `${source}:${id}`;
    const cached = projects.get(key);
    if (cached) return cached;
    try {
      const details = await provider.project(id, { signal: AbortSignal.timeout(timeoutMs) });
      projects.set(key, details);
      return details;
    } catch (error) {
      log(`Model search: ${provider.label} project ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  return {
    project,
    async downloadFile(ref, fileId) {
      const details = await project(ref);
      const file = details.files.find((candidate) => candidate.id === fileId);
      if (!file) throw new FileNotListedError(fileId);
      const provider = providers.find((candidate) => candidate.source === ref.source)!;
      try {
        const downloaded = await provider.downloadFile(ref.id, file, { signal: AbortSignal.timeout(downloadTimeoutMs), maxBytes: maxDownloadBytes });
        return { ...downloaded, file };
      } catch (error) {
        log(`Model search: ${provider.label} file ${fileId} of project ${ref.id} failed: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      }
    },
    search: (query, cursor) => list({
      query,
      description: `"${query}"`,
      cache,
      cacheKey: (source, position) => cacheKey(source, query, position),
      siteUrl: (provider) => provider.searchUrl(query),
      load: (provider, options) => provider.search(query, options),
    }, cursor),
    popular: (cursor) => list({
      query: '',
      description: 'popular models',
      cache: popularCache,
      cacheKey: (source, position) => cacheKey(source, '', position),
      siteUrl: (provider) => provider.popularUrl,
      load: (provider, options) => provider.popular(options),
    }, cursor),
    projectFromUrl(value) {
      let url: URL;
      try {
        url = new URL(value.trim());
      } catch {
        return null;
      }
      for (const provider of providers) {
        const id = provider.projectId(url);
        if (id) return { source: provider.source, id };
      }
      return null;
    },
  };
}

/** `MODEL_SEARCH_SOURCES`: comma-separated sources to search, default all; an empty value disables search. */
export function parseModelSources(value: string | undefined): ModelSource[] {
  if (value === undefined) return [...MODEL_SOURCES];
  const sources = value.split(',').map((source) => source.trim().toLowerCase()).filter(Boolean);
  for (const source of sources) {
    if (!(MODEL_SOURCES as readonly string[]).includes(source)) {
      throw new Error(`MODEL_SEARCH_SOURCES contains unknown source "${source}". Use: ${MODEL_SOURCES.join(', ')}.`);
    }
  }
  return [...new Set(sources)] as ModelSource[];
}

/** Builds the search from environment variables (`MODEL_SEARCH_SOURCES`, `THINGIVERSE_TOKEN`, `MAKERWORLD_TOKEN`). */
export function modelSearchFromEnv(env: NodeJS.ProcessEnv = process.env, fetchFn?: FetchFn): ModelSearch {
  const factories: Record<ModelSource, () => ModelSearchProvider> = {
    thingiverse: () => thingiverseProvider({ token: env.THINGIVERSE_TOKEN?.trim(), fetch: fetchFn }),
    printables: () => printablesProvider({ fetch: fetchFn }),
    makerworld: () => makerWorldProvider({ fetch: fetchFn, token: env.MAKERWORLD_TOKEN?.trim() || undefined }),
  };
  return createModelSearch({ providers: parseModelSources(env.MODEL_SEARCH_SOURCES).map((source) => factories[source]()) });
}
