import { LANGUAGE, setStoredLanguage, t } from '../i18n';
import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { SHOP_NAME } from '../config';
import { useCart } from '../store/CartContext';
import { useLastOrder } from '../store/LastOrderContext';

export function Layout() {
  const { itemCount, persistenceError } = useCart();
  const { lastOrder, setLastOrder } = useLastOrder();
  const { pathname } = useLocation();
  // An empty cart page shows the full confirmation itself.
  const showLastOrder = lastOrder && !(pathname === '/cart' && itemCount === 0);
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
        <nav className="header__nav">
          <NavLink to="/" end>
            {t("Shop")}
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
        {languageError && <p className="banner banner--warning" role="alert">{t("Could not save the language preference in this browser.")}</p>}
        {showLastOrder && <div className="banner banner--success" role="status">
          <p>{t("Your order number is")} <strong className="mono">{lastOrder.number}</strong>.{' '}
            {t("Save this tracking code before closing this tab:")} <strong className="mono">{lastOrder.trackingToken}</strong></p>
          {lastOrder.changesIgnored && <p>{t("This order was placed by your earlier attempt. Later changes are not part of it and your cart was kept: remove what you have already ordered, or contact us to change the order.")}</p>}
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
