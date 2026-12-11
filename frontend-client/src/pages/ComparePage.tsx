import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { t } from '../i18n';
import { useProducts } from '../store/ProductsContext';
import { LoadState } from '../components/LoadState';
import { defaultCustomization } from '../utils/customization';
import { calculatePrice, formatPrice } from '../utils/pricing';
import { productDimensionsError, scaleRange } from '../utils/scaling';
import { formatDimensions, scaleDimensions } from '../utils/sizing';
import { configurationFeatureErrors, uniformDimensions } from '../../../shared/domain/utils/productFeatures';
import { includedProductPlates } from '../utils/meshPlates';

export function ComparePage() {
  const { products, load, reload } = useProducts();
  const [search, setSearch] = useSearchParams();
  // Once products are known, ignore linked ones that are gone: they have no checkbox to free their slot.
  const ids = [...new Set((search.get('ids') ?? '').split(',').filter(Boolean))]
    .filter((id) => load.status !== 'ready' || products.some((product) => product.id === id && product.published)).slice(0, 3);
  const [dimensions, setDimensions] = useState({ widthMm: 100, depthMm: 100, heightMm: 100 });
  const [matchBox, setMatchBox] = useState(false);
  const selected = ids.flatMap((id) => {
    const product = products.find((entry) => entry.id === id && entry.published);
    return product ? [product] : [];
  });
  return <div>
    <h1>{t('Compare products')}</h1>
    <p>{t('Compare up to three published designs at the same width. Other axes preserve each design’s proportions; exact-size matching never stretches a model.')}</p>
    {load.status !== 'ready' && <LoadState load={load} onRetry={() => void reload()} loadingText={t('Loading products…')} />}
    <fieldset><legend>{t('Products')}</legend>
      {products.filter((product) => product.published).map((product) => <label key={product.id}>
        <input type="checkbox" checked={ids.includes(product.id)} disabled={ids.length >= 3 && !ids.includes(product.id)}
          onChange={() => setSearch({ ids: (ids.includes(product.id) ? ids.filter((id) => id !== product.id) : [...ids, product.id]).join(',') })} />{product.name}
      </label>)}
    </fieldset>
    <label>{t('Require all three dimensions')} <input type="checkbox" checked={matchBox} onChange={(event) => setMatchBox(event.target.checked)} /></label>
    {(Object.keys(dimensions) as (keyof typeof dimensions)[]).filter((axis) => matchBox || axis === 'widthMm').map((axis) =>
      <label key={axis}>{t(axis)} (mm) <input type="number" value={Number.isNaN(dimensions[axis]) ? '' : dimensions[axis]}
        onChange={(event) => setDimensions({ ...dimensions, [axis]: event.target.valueAsNumber })} /></label>)}
    <div className="catalog-grid">
      {selected.map((product) => {
        const desired = matchBox ? dimensions : scaleDimensions(product.model, dimensions.widthMm / product.model.widthMm);
        const configuration = { ...defaultCustomization(product), dimensions: desired };
        const scales = scaleRange(product);
        const error = productDimensionsError(product, desired) || (!uniformDimensions(product.model, desired) ? t('Requested dimensions do not preserve this model’s proportions.') : null)
          || configurationFeatureErrors(product, configuration, undefined, (message) => t(message))[0];
        const price = error ? null : calculatePrice(product, configuration);
        return <section className="card" key={product.id}>
          <h2><Link to={`/product/${product.id}`}>{product.name}</Link></h2>
          <dl>
            <dt>{t('Original dimensions')}</dt><dd>{formatDimensions(product.model)}</dd>
            <dt>{t('Supported size range')}</dt><dd>{formatDimensions(scaleDimensions(product.model, scales.min))} - {formatDimensions(scaleDimensions(product.model, scales.max))}</dd>
            <dt>{t('Material:')}</dt><dd>{product.material}</dd>
            <dt>{t('Included plates')}</dt><dd>{includedProductPlates(product).map((plate) => plate.name).join(', ') || t('Single model')}</dd>
            <dt>{t('Personalization')}</dt><dd>{[product.engraving.enabled && t('Engravable'), product.texture.enabled && t('Texture')].filter(Boolean).join(', ') || t('None')}</dd>
            <dt>{t('Compared dimensions')}</dt><dd>{error ?? formatDimensions(desired)}</dd>
            <dt>{t('Price')}</dt><dd>{price ? formatPrice(price.unitPrice) : t('No valid comparable price')}</dd>
          </dl>
          <p className="muted">{t('Price uses the default filament and no personalization; configure the product for a final quote.')}</p>
        </section>;
      })}
    </div>
  </div>;
}
