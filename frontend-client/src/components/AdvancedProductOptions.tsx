import { useState } from 'react';
import { Link } from 'react-router';
import type { Customization, Product } from '../types';
import { t } from '../i18n';
import { resolveAssetUrl } from '../api/urls';
import { useProducts } from '../store/ProductsContext';
import { componentFit, engravingFit, materialAdvice, uniformDimensions } from '../../../shared/domain/utils/productFeatures';
import { scaleDimensions } from '../../../shared/domain/utils/sizing';
import { TrueScaleAR } from './TrueScaleAR';

export function physicalAssetUrl(product: Product, customization: Customization, format: 'stl' | 'glb') {
  const query = new URLSearchParams(Object.entries(customization.dimensions).map(([key, value]) => [key, String(value)]));
  if (customization.template) query.set('compartments', String(customization.template.compartments));
  return resolveAssetUrl(`/api/product-assets/${encodeURIComponent(product.id)}/model.${format}?${query}`);
}

export function AdvancedProductOptions({ product, customization, onChange }: {
  product: Product; customization: Customization; onChange: (patch: Partial<Customization>) => void;
}) {
  const { products } = useProducts();
  const [temperature, setTemperature] = useState('');
  const [outdoor, setOutdoor] = useState(false);
  const [critical, setCritical] = useState(false);
  const [finish, setFinish] = useState('');
  const advice = materialAdvice(product, { temperatureC: temperature.trim() ? Number(temperature) : null, outdoor, finish, safetyCritical: critical });
  const compatible = products.filter((other) => other.published && other.id !== product.id && other.component);
  const validDimensions = uniformDimensions(product.model, customization.dimensions);
  const fits = engravingFit(product, customization);
  return <div>
    {product.template && <section className="card">
      <h2>{t('Parametric organizer')}</h2>
      <label>{t('Compartments')} <input type="number" min={product.template.minCompartments} max={product.template.maxCompartments}
        value={Number.isNaN(customization.template?.compartments) ? '' : customization.template?.compartments ?? product.template.minCompartments}
        onChange={(event) => onChange({ template: { version: product.template!.version, compartments: event.target.valueAsNumber } })} /></label>
      <p>{t('Geometry and material volume are generated from the shop-owned versioned template. Surface decoration requires manual workshop preparation.')}</p>
    </section>}
    {fits.length > 0 && <section className="card" aria-label={t('Lettering fit guidance')}>
      <h2>{t('Lettering fit guidance')}</h2>
      {fits.map((fit) => <p key={fit.plateId ?? 'root'} role={fit.tooSmall || fit.outside ? 'alert' : undefined}>
        {fit.name}: {t('estimated letter size')} {fit.letterMm.toFixed(2)} mm; {t('minimum')} {fit.minimumMm} mm;
        {t('region')} {fit.widthMm.toFixed(1)} x {fit.heightMm.toFixed(1)} mm.
        {(fit.tooSmall || fit.outside) && <> {t('Text is too small or outside the measured region.')}</>}
        {' '}{t('Approximate guidance, not a printability guarantee. Evidence:')} {fit.evidence}
      </p>)}
    </section>}
    {product.materialProfile && <section className="card">
      <h2>{t('Material suitability advisor')}</h2>
      <label>{t('Maximum use temperature (C)')} <input type="number" value={temperature} onChange={(event) => setTemperature(event.target.value)} /></label>
      <label><input type="checkbox" checked={outdoor} onChange={(event) => setOutdoor(event.target.checked)} />{t('Outdoor use')}</label>
      <label><input type="checkbox" checked={critical} onChange={(event) => setCritical(event.target.checked)} />{t('Medical, food-contact or load-bearing use')}</label>
      <label>{t('Finish')} <select value={finish} onChange={(event) => setFinish(event.target.value)}>
        <option value="">{t('No preference')}</option>
        {product.materialProfile.finishes.map((value) => <option key={value}>{value}</option>)}
      </select></label>
      <p>{t(advice.outcome)}: {t(advice.reason)}</p>
      <p>{t('Basis:')} {product.materialProfile.evidence} ({product.materialProfile.reviewedAt})</p>
      <p>{t('Limitations:')} {product.materialProfile.limitations}</p>
    </section>}
    {product.component && <section className="card">
      <h2>{t('Replacement component')}</h2>
      <p>{t('This is a separately priced component, not a fraction of a set. Matching interfaces do not guarantee universal real-world fit.')}</p>
      <label>{t('Check fit with')} <select value={customization.fitWith?.productId ?? ''} onChange={(event) => {
        const other = products.find((entry) => entry.id === event.target.value);
        onChange({ fitWith: other ? { productId: other.id, revision: other.revision ?? 1,
          dimensions: scaleDimensions(other.model, customization.dimensions.widthMm / product.model.widthMm) } : undefined });
      }}>
        <option value="">{t('No paired component')}</option>
        {compatible.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
      </select></label>
      {customization.fitWith && (() => {
        const other = products.find((entry) => entry.id === customization.fitWith?.productId);
        const errors = other ? componentFit(product, customization.dimensions, other, customization.fitWith.dimensions, (message) => t(message)) : [t('Component unavailable.')];
        return errors.length ? <ul role="alert">{errors.map((error) => <li key={error}>{error}</li>)}</ul>
          : <p>{t('Within the shop-reviewed interface constraints.')} <Link to={`/product/${other!.id}`}>{t('Buy paired component separately')}</Link></p>;
      })()}
      <p>{t('Basis:')} {product.component.evidence}</p>
    </section>}
    {validDimensions && (product.template || product.mesh?.format === 'stl') && <TrueScaleAR url={physicalAssetUrl(product, customization, 'glb')} />}
    {product.rights?.attribution && <section className="card">
      <h2>{t('Design attribution')}</h2><p>{product.rights.attribution}</p>
      <p>{product.rights.designer} - {product.rights.license} ({product.rights.version})</p>
      <p>{t('Rights review is a shop attestation, not an automatic legal determination.')}</p>
    </section>}
  </div>;
}
