import { LOCALE, t } from '../i18n';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { LoadState } from '../components/LoadState';
import { ProductThumbnail } from '../components/ProductThumbnail';
import { useProducts } from '../store/ProductsContext';
import { defaultPrice, formatPrice } from '../utils/pricing';
import { api } from '../api/client';
import type { Product, ProductRating } from '../types';

export function CatalogPage() {
  const { products, load, reload } = useProducts();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [capability, setCapability] = useState('');
  const [sort, setSort] = useState('featured');
  const [ratings, setRatings] = useState<ProductRating[]>([]);
  const [ratingError, setRatingError] = useState(false);
  useEffect(() => {
    if (load.status !== 'ready') return;
    let active = true;
    setRatingError(false);
    const productIds = products.filter((product) => product.published).map((product) => product.id);
    if (productIds.length === 0) {
      setRatings([]);
      return () => { active = false; };
    }
    api.listRatings(productIds)
      .then((result) => { if (active) setRatings(result); })
      .catch((error: unknown) => {
        console.warn('Could not load catalog ratings', error);
        if (active) { setRatings([]); setRatingError(true); }
      });
    return () => { active = false; };
  }, [products, load.status]);
  const ratingsByProduct = useMemo(() => new Map(ratings.map((rating) => [rating.productId, rating])), [ratings]);
  const categories = useMemo(() => [...new Set(products.map((p) => p.category))].sort(), [products]);
  /** As shown on the cards, so filters and sorting match what customers see. */
  const prices = useMemo(() => new Map(products.map((p) => [p.id, defaultPrice(p)])), [products]);
  const visible = useMemo(() => {
    const price = (p: Product) => prices.get(p.id) ?? 0;
    const query = search.trim().toLowerCase();
    const filtered = products.filter((p) => p.published
      && (!query || p.name.toLowerCase().includes(query) || p.category.toLowerCase().includes(query))
      && (!category || p.category === category)
      && (!minPrice || price(p) >= Number(minPrice))
      && (!maxPrice || price(p) <= Number(maxPrice))
      && (!capability || (capability === 'engraving' ? p.engraving.enabled : p.texture.enabled)));
    return [...filtered].sort((a, b) => sort === 'price-asc' ? price(a) - price(b)
      : sort === 'price-desc' ? price(b) - price(a)
      : sort === 'name' ? a.name.localeCompare(b.name) : 0);
  }, [products, prices, search, category, minPrice, maxPrice, capability, sort]);

  return (
    <div>
      <section className="hero">
        <h1>{t("Our design 3D prints")}</h1>
        <p>{t("Pick a design, choose its size and color, add your own engraving or picture texture — we print it just for you.")}</p>
        <Link to="/compare" className="btn btn--ghost">{t('Compare products')}</Link>
      </section>

      <div className="catalog-controls" aria-label={t("Catalog filters")}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Search products…")} aria-label={t("Search products…")} />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t("Filter by category")}>
          <option value="">{t("All categories")}</option>
          {categories.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
        <input type="number" min="0" value={minPrice} onChange={(e) => setMinPrice(e.target.value)} placeholder={t("Minimum price")} aria-label={t("Minimum price")} />
        <input type="number" min="0" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} placeholder={t("Maximum price")} aria-label={t("Maximum price")} />
        <select value={capability} onChange={(e) => setCapability(e.target.value)} aria-label={t("Filter by capability")}>
          <option value="">{t("Any capability")}</option>
          <option value="engraving">{t("Engravable")}</option>
          <option value="texture">{t("Texture")}</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t("Sort products")}>
          <option value="featured">{t("Featured")}</option>
          <option value="price-asc">{t("Price: low to high")}</option>
          <option value="price-desc">{t("Price: high to low")}</option>
          <option value="name">{t("Name")}</option>
        </select>
      </div>

      {ratingError && <p className="banner banner--warning" role="alert">{t("Could not load product ratings.")}</p>}
      {load.status !== 'ready' ? (
        <LoadState load={load} onRetry={() => void reload()} loadingText={t("Loading products…")} />
      ) : visible.length === 0 ? (
        <div className="empty-state">
          <p>{t("No products are available right now.")}</p>
        </div>
      ) : (
        <div className="catalog-grid">
          {visible.map((product) => {
            const rating = ratingsByProduct.get(product.id);
            return (
            <Link key={product.id} to={`/product/${product.id}`} className="product-card">
              <div className="product-card__media">
                <ProductThumbnail product={product} />
              </div>
              <div className="product-card__body">
                <span className="product-card__category">{product.category}</span>
                <h2>{product.name}</h2>
                {rating && <p>{t('Rating: {value0} out of 5 ({value1} reviews)', {
                  value0: new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(rating.average),
                  value1: rating.count,
                })}</p>}
                <div className="product-card__colors">
                  {product.colors.slice(0, 6).map((c) => (
                    <span key={c.id} style={{ background: c.hex }} title={c.name} />
                  ))}
                </div>
                <div className="product-card__footer">
                  <span title={t("Price at the original size")}>{formatPrice(prices.get(product.id) ?? 0)}</span>
                  <span className="product-card__tags">
                    {product.engraving.enabled && <em>{t("Engravable")}</em>}
                    {product.texture.enabled && <em>{t("Texture")}</em>}
                  </span>
                </div>
              </div>
            </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
