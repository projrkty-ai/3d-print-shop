import { Link } from 'react-router';
import { LoadState } from '../components/LoadState';
import { t } from '../i18n';
import { useFavorites } from '../store/FavoritesContext';
import { useProducts } from '../store/ProductsContext';

export function FavoritesPage() {
  const { ids, toggle, persistenceError } = useFavorites();
  const { products, load, reload } = useProducts();
  const available = new Map(products.filter((product) => product.published).map((product) => [product.id, product]));
  return (
    <div>
      <h1>{t('Favorites')}</h1>
      {persistenceError && <p className="banner banner--warning" role="alert">{persistenceError}</p>}
      {load.status !== 'ready' ? (
        <LoadState load={load} onRetry={() => void reload()} loadingText={t('Loading products…')} />
      ) : ids.length === 0 ? (
        <p>{t('You have no favorites yet.')}</p>
      ) : (
        <ul>
          {ids.map((id) => {
            const product = available.get(id);
            return (
              <li key={id}>
                {product ? <Link to={`/product/${encodeURIComponent(id)}`}>{product.name}</Link> : t('This product is no longer available.')}
                {' '}
                <button type="button" className="btn btn--ghost" onClick={() => toggle(id)}
                  aria-label={product ? t('Remove {value0} from favorites', { value0: product.name }) : t('Remove unavailable favorite')}>
                  {t('Remove')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Link to="/">{t('Browse products')}</Link>
    </div>
  );
}
