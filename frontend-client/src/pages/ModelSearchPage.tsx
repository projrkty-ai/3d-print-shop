import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api/client';
import { ModelListing, type SourceProgress } from '../components/ModelListing';
import { MODEL_SEARCH_QUERY } from '../config';
import { t } from '../i18n';

/** The site's total number of matches, or what was loaded so far when it reports none. */
function matchCount({ total, hasMore, loaded }: SourceProgress): string {
  if (total !== null) return t('{count} results', { count: total });
  return hasMore ? t('{count}+ results', { count: loaded }) : t('{count} results', { count: loaded });
}

export function ModelSearchPage() {
  const [params] = useSearchParams();
  const query = (params.get('q') ?? '').trim().replace(/\s+/g, ' ');
  const valid = query.length >= MODEL_SEARCH_QUERY.min && query.length <= MODEL_SEARCH_QUERY.max;
  const load = useMemo(
    () => (valid ? (cursor: string | null, signal: AbortSignal) => api.searchModels(query, cursor, signal) : null),
    [query, valid],
  );

  return (
    <div className="model-search-page">
      {valid ? (
        <section className="hero">
          <h1>{t('Models matching “{query}”', { query })}</h1>
          <p>{t('Designs from Thingiverse, Printables and MakerWorld. Each result opens the original page on its website.')}</p>
        </section>
      ) : (
        <section className="hero">
          <h1>{t('Search 3D models')}</h1>
          <p>{t('Find designs on Thingiverse, Printables and MakerWorld using the search bar at the top of the page.')}</p>
          {query && <p className="banner banner--warning">{t('Enter {min} to {max} characters to search.', MODEL_SEARCH_QUERY)}</p>}
        </section>
      )}
      <ModelListing
        load={load}
        describeSource={matchCount}
        sourceError={t("couldn't be searched right now")}
        sourceLink={(site) => t('Search on {site}', { site })}
        loadingText={t('Searching Thingiverse, Printables and MakerWorld…')}
        emptyText={t('No models found for “{query}”.', { query })}
        errorText={t('Could not search for models.')}
      />
    </div>
  );
}
