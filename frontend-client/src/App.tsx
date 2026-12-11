import { BrowserRouter, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { CartPage } from './pages/CartPage';
import { CatalogPage } from './pages/CatalogPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProductPage } from './pages/ProductPage';
import { TrackOrderPage } from './pages/TrackOrderPage';
import { CartProvider } from './store/CartContext';
import { ProductsProvider } from './store/ProductsContext';
import { FavoritesProvider } from './store/FavoritesContext';
import { LastOrderProvider } from './store/LastOrderContext';
import { ComparePage } from './pages/ComparePage';

export function App() {
  return (
    <ProductsProvider>
      <CartProvider>
        <FavoritesProvider>
        <LastOrderProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<CatalogPage />} />
              <Route path="product/:productId" element={<ProductPage />} />
              <Route path="cart" element={<CartPage />} />
              <Route path="favorites" element={<FavoritesPage />} />
              <Route path="compare" element={<ComparePage />} />
              <Route path="track-order" element={<TrackOrderPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
        </LastOrderProvider>
        </FavoritesProvider>
      </CartProvider>
    </ProductsProvider>
  );
}
