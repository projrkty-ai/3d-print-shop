import { LANGUAGE, setStoredLanguage, t } from '../i18n';
import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { SHOP_NAME } from '../config';
import { useCart } from '../store/CartContext';
import { useLastOrder } from '../store/LastOrderContext';
import { useProducts } from '../store/ProductsContext';
import { ModelSearchForm } from './ModelSearchForm';

export function Layout() {
  const { itemCount, persistenceError } = useCart();
  const { lastOrder, setLastOrder, shownOnPage } = useLastOrder();
  const { refreshError } = useProducts();
  /** Codes the customer may still need to save, unless the page itself is showing them. */
  const codes = lastOrder ? [lastOrder, ...(lastOrder.earlier ?? [])].filter((order) => order.number !== shownOnPage) : [];
  const [languageError, setLanguageError] = useState(false);

  function changeLanguage(value: string) {
    if ((value !== 'en' && value !== 'pl') || value === LANGUAGE) return;
    if (!window.confirm(t('Changing language reloads the page. Unsaved checkout details will be lost. Continue?'))) return;
    try {
      setStoredLanguage(value);
    } catch (error) {
      console.warn('Could not save language preference', error);
      setLanguageError(true);
      return;
    }
    window.location.reload();
  }
  return (
    <div className="app">
      <header className="header">
        <Link to="/" className="header__brand">
          <span className="header__logo" aria-hidden="true">◆</span> {SHOP_NAME}
        </Link>
        <ModelSearchForm />
        <nav className="header__nav">
          <NavLink to="/" end>
            {t("Shop")}
          </NavLink>
          <NavLink to="/popular">
            {t("Popular")}
          </NavLink>
          <NavLink to="/print-your-model">
            {t("Print your model")}
          </NavLink>
          <NavLink to="/print-on-demand">
            {t("Print on Demand")}
          </NavLink>
          <NavLink to="/cart">
            {t("Cart")}{itemCount > 0 && <span className="badge">{itemCount}</span>}
          </NavLink>
          <NavLink to="/favorites">{t("Favorites")}</NavLink>
          <NavLink to="/track-order">{t("Track order")}</NavLink>
          <label>
            <select aria-label={t("Language")} value={LANGUAGE} onChange={(event) => changeLanguage(event.target.value)}>
              <option value="en">English</option>
              <option value="pl">Polski</option>
            </select>
          </label>
        </nav>
      </header>
      <main className="main">
        {persistenceError && <p className="banner banner--warning" role="alert">{persistenceError}</p>}
        {refreshError && <p className="banner banner--warning" role="status">{t("Prices could not be updated:")} {refreshError}</p>}
        {languageError && <p className="banner banner--warning" role="alert">{t("Could not save the language preference in this browser.")}</p>}
        {lastOrder && codes.length > 0 && <div className="banner banner--success" role="status">
          {codes.map((order) => <p key={order.number}>{t("Your order number is")} <strong className="mono">{order.number}</strong>.{' '}
            {t("Save this tracking code before closing this tab:")} <strong className="mono">{order.trackingToken}</strong></p>)}
          {lastOrder.changesIgnored && codes.includes(lastOrder) && <p>{lastOrder.source && lastOrder.source !== 'catalog'
            ? t("This order was placed by your earlier attempt. Later changes are not part of it; contact us to change the order, or order again.")
            : t("This order was placed by your earlier attempt. Later changes are not part of it and your cart was kept: remove what you have already ordered, or contact us to change the order.")}</p>}
          <button type="button" className="btn btn--small" onClick={() => setLastOrder(null)}>{t("I saved the code")}</button>
        </div>}
        <Outlet />
      </main>
      <footer className="footer">
        © {new Date().getFullYear()} {SHOP_NAME} {t("· Printed to order")}
      </footer>
    </div>
  );
}
