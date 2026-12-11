import { api } from '../api/client';
import { ModelListing, type SourceProgress } from '../components/ModelListing';
import { t } from '../i18n';

/** Each site ranks by its own measure, so the page says which one. */
function ranking({ source }: SourceProgress): string {
  switch (source) {
    case 'printables': return t('most liked in the last 7 days');
    case 'makerworld': return t('new this week, most downloaded');
    case 'thingiverse': return t('new this week, most popular');
  }
}

/** This week's most popular models on the searched websites, ordered like search results. */
export function PopularModelsPage() {
  return (
    <div className="model-search-page">
      <section className="hero">
        <h1>{t('Most popular models this week')}</h1>
        <p>{t('What makers like and download most on Thingiverse, Printables and MakerWorld right now. Pick a model and we’ll print it for you.')}</p>
      </section>
      <ModelListing
        load={api.popularModels}
        describeSource={ranking}
        sourceError={t("couldn't be loaded right now")}
        sourceLink={(site) => t('Browse {site}', { site })}
        loadingText={t('Loading this week’s popular models…')}
        emptyText={t('No popular models to show right now.')}
        errorText={t('Could not load the popular models.')}
      />
    </div>
  );
}
