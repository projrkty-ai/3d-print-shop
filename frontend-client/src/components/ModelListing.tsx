import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { t } from '../i18n';
import { usePersistentState } from '../store/usePersistentState';
import type { ModelSearchResponse, ModelSearchResult, ModelSearchSource } from '../types';
import { emptyDraft, isDraftLike, normalizeDraft, resetOrder, sameRef, type ProjectOrderDraft } from '../utils/projectOrderDraft';
import { LoadState } from './LoadState';
import { MODEL_SOURCE_LABELS, ModelSearchCard } from './ModelSearchCard';
import { ProjectOrderPanel } from './ProjectOrderPanel';

const DRAFT_KEY = 'printforge.projectOrder';
/** A source's progress across every loaded page. */
export interface SourceProgress extends ModelSearchSource {
  /** Results loaded from this source so far. */
  loaded: number;
  /** A later page failed for this source; what was loaded stays. */
  moreFailed: boolean;
}

interface Results {
  results: ModelSearchResult[];
  sources: SourceProgress[];
  nextCursor: string | null;
  more: { status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string };
}

type Listing = { status: 'loading' } | { status: 'error'; message: string } | ({ status: 'ready' } & Results);

const resultKey = (model: ModelSearchResult) => `${model.source}:${model.id}`;

function firstPage(response: ModelSearchResponse): Results {
  return {
    results: response.results,
    sources: response.sources.map((source) => ({ ...source, loaded: source.count, moreFailed: false })),
    nextCursor: response.nextCursor,
    more: { status: 'idle' },
  };
}

/** Appends a "load more" page: new results go last, and only the sources in the page change. */
function addPage(current: Results, page: ModelSearchResponse): Results {
  const seen = new Set(current.results.map(resultKey));
  return {
    results: [...current.results, ...page.results.filter((model) => !seen.has(resultKey(model)))],
    sources: current.sources.map((source) => {
      const update = page.sources.find((candidate) => candidate.source === source.source);
      if (!update) return source;
      if (update.status !== 'ok') return { ...source, hasMore: false, moreFailed: true };
      return { ...source, total: update.total ?? source.total, hasMore: update.hasMore, loaded: source.loaded + update.count };
    }),
    nextCursor: page.nextCursor,
    more: { status: 'idle' },
  };
}

interface Props {
  /**
   * Loads one page (the first without a cursor); null shows only the order box. The list starts over
   * when this function changes, so keep it stable.
   */
  load: ((cursor: string | null, signal: AbortSignal) => Promise<ModelSearchResponse>) | null;
  /** What to say about a site that answered; unavailable sites are described here. */
  describeSource: (source: SourceProgress) => string;
  /** Shown for a site that failed. */
  sourceError: string;
  /** Text of the link to the same list on the site. */
  sourceLink: (site: string) => string;
  loadingText: string;
  emptyText: string;
  /** Shown when the request fails without a message from the server. */
  errorText: string;
}

/** Models from other websites as cards, page by page, beside the box for ordering one of them. */
export function ModelListing({ load, describeSource, sourceError, sourceLink, loadingText, emptyText, errorText }: Props) {
  const [listing, setListing] = useState<Listing>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = usePersistentState<ProjectOrderDraft>(DRAFT_KEY, emptyDraft, isDraftLike, normalizeDraft);
  const isChosen = (model: ModelSearchResult) => sameRef(draft.ref, model);
  /** The order box follows the last clicked result; a new project starts with fresh order settings. */
  const choose = (model: ModelSearchResult) => {
    if (!isChosen(model)) setDraft({ ...resetOrder(draft), ref: { source: model.source, id: model.id } });
  };
  const hint = load && listing.status === 'ready' ? listing.results.find(isChosen) : undefined;
  const errorMessage = (err: unknown) => (err instanceof ApiError ? err.message : errorText);
  /** Cancels the running request when the list changes or the page closes. */
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!load) return;
    request.current?.abort(); // including a "load more" of the previous list
    const controller = new AbortController();
    request.current = controller;
    setListing({ status: 'loading' });
    load(null, controller.signal).then(
      (response) => {
        if (!controller.signal.aborted) setListing({ status: 'ready', ...firstPage(response) });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setListing({ status: 'error', message: errorMessage(err) });
      },
    );
    return () => controller.abort();
  }, [load, attempt]);

  const loadMore = () => {
    if (!load || listing.status !== 'ready' || !listing.nextCursor || listing.more.status === 'loading') return;
    const controller = new AbortController();
    request.current = controller;
    const cursor = listing.nextCursor;
    setListing({ ...listing, more: { status: 'loading' } });
    load(cursor, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted) setListing((current) => (current.status === 'ready' ? { status: 'ready', ...addPage(current, page) } : current));
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        setListing((current) => (current.status === 'ready' ? { ...current, more: { status: 'error', message: errorMessage(err) } } : current));
      },
    );
  };
  useEffect(() => () => request.current?.abort(), []);

  const sourceItem = (source: SourceProgress) => {
    const site = source.label || MODEL_SOURCE_LABELS[source.source];
    return (
      <li key={source.source} className={`model-sources__item model-sources__item--${source.status}`}>
        <span className={`source-badge source-badge--${source.source}`}>{site}</span>
        <span>{source.status === 'unconfigured' ? t('not available') : source.status === 'error' ? sourceError : describeSource(source)}</span>
        {source.moreFailed && <span className="model-sources__warning">{t("couldn't load more")}</span>}
        <a href={source.searchUrl} target="_blank" rel="noopener noreferrer">
          {sourceLink(site)} <span aria-hidden="true">↗</span>
          <span className="visually-hidden"> {t('(opens in a new tab)')}</span>
        </a>
      </li>
    );
  };

  return (
    <div className="model-search-page__layout">
      <div className="model-search-page__results">
        {!load ? null : listing.status !== 'ready' ? (
          <LoadState load={listing} onRetry={() => setAttempt((n) => n + 1)} loadingText={loadingText} />
        ) : (
          <>
            {listing.sources.length > 0 && (
              <ul className="model-sources" aria-label={t('Searched websites')}>
                {listing.sources.map(sourceItem)}
              </ul>
            )}
            {listing.results.length === 0 ? (
              <div className="empty-state">
                <p>{listing.sources.length === 0 ? t('Model search is not available right now.') : emptyText}</p>
              </div>
            ) : (
              <>
                <p className="muted model-search-page__note">
                  {t('These models are published by their designers on other websites. Check each model’s license there.')}
                </p>
                <div className="catalog-grid model-results">
                  {listing.results.map((model) => (
                    <ModelSearchCard key={resultKey(model)} model={model} selected={isChosen(model)} onSelect={choose} />
                  ))}
                </div>
                <div className="model-search-page__more">
                  <p className="muted" aria-live="polite">{t('Showing {count} models', { count: listing.results.length })}</p>
                  {listing.more.status === 'error' && <p className="banner banner--error" role="alert">{listing.more.message}</p>}
                  {listing.nextCursor && (
                    <button type="button" className="btn btn--large" onClick={loadMore}
                      disabled={listing.more.status === 'loading'} aria-busy={listing.more.status === 'loading'}>
                      {listing.more.status === 'loading' ? t('Loading more models…') : t('Load more results')}
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
      <ProjectOrderPanel draft={draft} onChange={setDraft} hint={hint} />
    </div>
  );
}
