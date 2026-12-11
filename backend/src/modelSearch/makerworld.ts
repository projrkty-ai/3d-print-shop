import type { ProjectFile } from '../domain/types';
import {
  countOf, fetchBinary, fetchJson, firstString, hasMoreResults, idString, imageUrl, isNsfw, isRecord, onDomain, plainText, siteLink,
  UpstreamError,
} from './normalize';
import type { FetchFn, ModelSearchProvider, ModelSearchResult, ProviderPage, ProviderSearchOptions } from './types';

/**
 * MakerWorld has no documented public API; these are the JSON search endpoints used by its website,
 * tried in order. Field names vary between them, so several spellings are accepted.
 */
const ENDPOINTS = [
  'https://makerworld.com/api/v1/search-service/select/design2',
  'https://makerworld.com/api/v1/search-service/select/design',
];

/** Designs published in the last 7 days, most downloaded first (the website's own filter and order). */
const POPULAR = { orderBy: 'downloadCount', designCreateSince: '7' };

/** The hit list and the reported total, wherever this endpoint puts them. */
function pageOf(body: unknown): { hits: unknown[]; total: number | null } | null {
  if (!isRecord(body)) return null;
  for (const container of [body, body.data]) {
    if (!isRecord(container)) continue;
    for (const key of ['hits', 'items', 'list']) {
      if (Array.isArray(container[key])) {
        return { hits: container[key] as unknown[], total: countOf(container.total, container.totalCount, container.count) };
      }
    }
  }
  return null;
}

const DOMAINS = ['makerworld.com'];
const DESIGN_URL = 'https://makerworld.com/api/v1/design-service/design/';
/** A print profile's 3MF: answers its name and a link on MakerWorld's storage. Requires a signed-in user. */
const INSTANCE_DOWNLOAD_URL = (id: string) => `https://makerworld.com/api/v1/design-service/instance/${encodeURIComponent(id)}/f3mf?type=download`;
/** Where MakerWorld keeps the files (download links point there). */
const FILE_DOMAINS = ['makerworld.com', 'bblmw.com'];

/**
 * A design's selectable items: its model files when listed, otherwise its print profiles
 * ("instances"), which is how MakerWorld groups what can be printed.
 */
function designFiles(design: Record<string, unknown>): { files: ProjectFile[]; available: boolean } {
  const model = isRecord(design.model) ? design.model : {};
  for (const list of [design.modelFiles, design.files, model.files, design.instances]) {
    if (!Array.isArray(list)) continue;
    return {
      available: true,
      files: list.flatMap((item): ProjectFile[] => {
        if (!isRecord(item)) return [];
        const id = idString(item.id ?? item.fileId);
        const name = firstString(item.name, item.fileName, item.title);
        return id && name ? [{ id, name, sizeBytes: countOf(item.size, item.fileSize), thumbnailUrl: imageUrl(firstString(item.cover, item.thumbnail)) }] : [];
      }),
    };
  }
  return { files: [], available: false };
}

function toResult(hit: unknown): ModelSearchResult | null {
  if (!isRecord(hit) || isNsfw(hit)) return null;
  const id = idString(hit.id ?? hit.designId);
  const title = firstString(hit.title, hit.name);
  if (!id || !/^\d+$/.test(id) || !title) return null;
  const creator = [hit.designCreator, hit.creator, hit.user].find(isRecord);
  return {
    source: 'makerworld',
    id,
    title,
    description: plainText(firstString(hit.summary, hit.description, hit.details)),
    thumbnailUrl: imageUrl(firstString(hit.cover, hit.coverUrl, hit.thumbnail)),
    url: `https://makerworld.com/en/models/${id}`,
    author: creator ? firstString(creator.name, creator.handle) : null,
  };
}

interface Options {
  fetch?: FetchFn;
  /**
   * A signed-in MakerWorld user's token (the `token` cookie of makerworld.com); MakerWorld lets only
   * signed-in users download. Search and project pages work without it.
   */
  token?: string;
}

export function makerWorldProvider({ fetch: fetchFn = fetch, token }: Options = {}): ModelSearchProvider {
  /**
   * One page of designs matching the filter. New lists always start with the first endpoint: the fallback
   * can answer every request with an empty list, so it must not replace the first one for good.
   */
  async function list(filter: Record<string, string>, { limit, signal, position }: ProviderSearchOptions): Promise<ProviderPage> {
    const offset = position?.offset ?? 0;
    const params = new URLSearchParams({ ...filter, limit: String(limit), offset: String(offset) });
    // Later pages continue with the endpoint that answered the first one.
    const order = position ? [position.variant ?? 0] : [...ENDPOINTS.keys()];
    let lastError: unknown = new UpstreamError('Unexpected MakerWorld search response');
    for (const index of order) {
      const endpoint = ENDPOINTS[index];
      if (!endpoint) break;
      try {
        const page = pageOf(await fetchJson(fetchFn, `${endpoint}?${params}`, { signal }));
        // "Nothing found" from the fallback proves nothing: report why the first endpoint failed instead.
        if (page && !position && index > 0 && page.hits.length === 0) continue;
        if (page) {
          const loaded = offset + page.hits.length;
          return {
            results: page.hits.map(toResult).filter((result): result is ModelSearchResult => result !== null).slice(0, limit),
            total: page.total,
            next: hasMoreResults(loaded, page.hits.length, limit, page.total) ? { variant: index, offset: loaded } : null,
          };
        }
        lastError = new UpstreamError(`Unexpected MakerWorld search response from ${endpoint}`);
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }

  return {
    source: 'makerworld',
    label: 'MakerWorld',
    configured: true,
    searchUrl: (query) => `https://makerworld.com/en/search/models?${new URLSearchParams({ keyword: query })}`,
    /** https://makerworld.com/en/models/12345-slug (the language segment is optional). */
    projectId: (url) => (onDomain(url, DOMAINS) ? /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/models\/(\d{1,12})(?:[-/]|$)/.exec(url.pathname)?.[1] ?? null : null),
    async project(id, { signal }) {
      const body = await fetchJson(fetchFn, `${DESIGN_URL}${id}`, { signal });
      const design = isRecord(body) && isRecord(body.data) && !firstString(body.title) ? body.data : body;
      const base = toResult(isRecord(design) ? { ...design, id } : null);
      if (!base || !isRecord(design)) throw new UpstreamError('Unexpected MakerWorld design response');
      const { files, available } = designFiles(design);
      return {
        project: { ...base, license: firstString(design.license, isRecord(design.license) ? design.license.name : null) },
        files,
        filesAvailable: available,
      };
    },
    async downloadFile(_projectId, file, { signal, maxBytes }) {
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}`, Cookie: `token=${token}` } : {};
      let body: unknown;
      try {
        body = await fetchJson(fetchFn, INSTANCE_DOWNLOAD_URL(file.id), { headers, signal });
      } catch (error) {
        if (error instanceof UpstreamError && (error.status === 401 || error.status === 403)) {
          throw new UpstreamError(token
            ? 'MakerWorld refused the download: the MAKERWORLD_TOKEN may have expired'
            : 'MakerWorld lets only signed-in users download: set MAKERWORLD_TOKEN', error.status);
        }
        throw error;
      }
      const answer = isRecord(body) && isRecord(body.data) ? body.data : body;
      const link = isRecord(answer) ? siteLink(firstString(answer.url, answer.downloadUrl), FILE_DOMAINS) : null;
      if (!link || !isRecord(answer)) throw new UpstreamError('MakerWorld gave no download link');
      const downloaded = await fetchBinary(fetchFn, link, { signal, maxBytes });
      return { ...downloaded, fileName: firstString(answer.name, answer.fileName) ?? downloaded.fileName };
    },
    search: (query, options) => list({ keyword: query }, options),
    popularUrl: `https://makerworld.com/en/3d-models?${new URLSearchParams(POPULAR)}`,
    popular: (options) => list(POPULAR, options),
  };
}
