import { t } from '../i18n';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { LoadState } from '../components/LoadState';
import { ProductThumbnail } from '../components/ProductThumbnail';
import { useProducts } from '../store/ProductsContext';
import { formatPrice, startingPrice } from '../utils/pricing';

export function CatalogPage() {
  const { products, load, reload } = useProducts();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [capability, setCapability] = useState('');
  const [sort, setSort] = useState('featured');
  const categories = useMemo(() => [...new Set(products.map((p) => p.category))].sort(), [products]);
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = products.filter((p) => p.published
      && (!query || p.name.toLowerCase().includes(query) || p.category.toLowerCase().includes(query))
      && (!category || p.category === category)
      && (!maxPrice || startingPrice(p) <= Number(maxPrice))
      && (!capability || (capability === 'engraving' ? p.engraving.enabled : p.texture.enabled)));
    return [...filtered].sort((a, b) => sort === 'price-asc' ? startingPrice(a) - startingPrice(b)
      : sort === 'price-desc' ? startingPrice(b) - startingPrice(a)
      : sort === 'name' ? a.name.localeCompare(b.name) : 0);
  }, [products, search, category, maxPrice, capability, sort]);

  return (
    <div>
      <section className="hero">
        <h1>{t("Made-to-order 3D prints")}</h1>
        <p>{t("Pick a design, choose its size and color, add your own engraving or picture texture — we print it just for you.")}</p>
      </section>

      <div className="catalog-controls" aria-label={t("Catalog filters")}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Search products…")} />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t("Filter by category")}>
          <option value="">{t("All categories")}</option>
          {categories.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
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

      {load.status !== 'ready' ? (
        <LoadState load={load} onRetry={() => void reload()} loadingText={t("Loading products…")} />
      ) : visible.length === 0 ? (
        <div className="empty-state">
          <p>{t("No products are available right now.")}</p>
        </div>
      ) : (
        <div className="catalog-grid">
          {visible.map((product) => (
            <Link key={product.id} to={`/product/${product.id}`} className="product-card">
              <div className="product-card__media">
                <ProductThumbnail product={product} />
              </div>
              <div className="product-card__body">
                <span className="product-card__category">{product.category}</span>
                <h2>{product.name}</h2>
                <div className="product-card__colors">
                  {product.colors.slice(0, 6).map((c) => (
                    <span key={c.id} style={{ background: c.hex }} title={c.name} />
                  ))}
                </div>
                <div className="product-card__footer">
                  <span>{t("from")} {formatPrice(startingPrice(product))}</span>
                  <span className="product-card__tags">
                    {product.engraving.enabled && <em>{t("Engravable")}</em>}
                    {product.texture.enabled && <em>{t("Texture")}</em>}
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
