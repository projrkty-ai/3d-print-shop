import type { ExternalProject, ModelSource, ProjectFile } from '../../shared/domain/types';

/** One model on an external site; customers open it there. */
export interface ModelSearchResult {
  source: ModelSource;
  id: string;
  title: string;
  /** Plain text; empty when the site provides none. */
  description: string;
  thumbnailUrl: string | null;
  url: string;
  author: string | null;
}

export interface ModelSearchSource {
  source: ModelSource;
  label: string;
  status: 'ok' | 'error' | 'unconfigured';
  /** Results from this source in this response (one page). */
  count: number;
  /** All matches the source reports, or null when it does not say. */
  total: number | null;
  /** Whether `nextCursor` continues this source. */
  hasMore: boolean;
  /** The same search (or the popular models) on the source's website. */
  searchUrl: string;
}

export interface ModelSearchResponse {
  /** Empty for the popular models. */
  query: string;
  results: ModelSearchResult[];
  /** Sources searched for this page (the first page lists every source). */
  sources: ModelSearchSource[];
  /** Pass back as `cursor` to load more; null when no source has more. */
  nextCursor: string | null;
}

/** `GET /model-search/project`: a project page with the files a customer can choose from. */
export interface ProjectDetails {
  project: ExternalProject;
  files: ProjectFile[];
  /** False when the site did not list files (the customer then describes what to print). */
  filesAvailable: boolean;
}
