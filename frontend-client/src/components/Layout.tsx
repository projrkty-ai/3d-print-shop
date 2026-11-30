import { LANGUAGE, setStoredLanguage, t } from '../i18n';
import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { SHOP_NAME } from '../config';
import { useCart } from '../store/CartContext';

export function Layout() {
  const { itemCount, persistenceError } = useCart();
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
        <Outlet />
      </main>
      <footer className="footer">
        © {new Date().getFullYear()} {SHOP_NAME} {t("· Printed to order")}
      </footer>
    </div>
  );
}
