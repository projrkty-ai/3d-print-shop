import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { CartPage } from './pages/CartPage';
import { CatalogPage } from './pages/CatalogPage';
import { CustomPrintPage } from './pages/CustomPrintPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { ModelSearchPage } from './pages/ModelSearchPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PopularModelsPage } from './pages/PopularModelsPage';
import { ProductPage } from './pages/ProductPage';
import { ReadyToPrintPage } from './pages/ReadyToPrintPage';
import { TrackOrderPage } from './pages/TrackOrderPage';
import { CartProvider } from './store/CartContext';
import { CustomPrintProvider } from './store/CustomPrintContext';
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
        <CustomPrintProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<CatalogPage />} />
              <Route path="product/:productId" element={<ProductPage />} />
              <Route path="print-your-model" element={<CustomPrintPage />} />
              <Route path="cart" element={<CartPage />} />
              <Route path="search" element={<ModelSearchPage />} />
              <Route path="popular" element={<PopularModelsPage />} />
              <Route path="print-on-demand" element={<ReadyToPrintPage />} />
              {/* The tab's former address. */}
              <Route path="ready-to-print" element={<Navigate to="/print-on-demand" replace />} />
              <Route path="favorites" element={<FavoritesPage />} />
              <Route path="compare" element={<ComparePage />} />
              <Route path="track-order" element={<TrackOrderPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
        </CustomPrintProvider>
        </LastOrderProvider>
        </FavoritesProvider>
      </CartProvider>
    </ProductsProvider>
  );
}
