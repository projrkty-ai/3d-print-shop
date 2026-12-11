import { t } from '../i18n';
import { useState } from 'react';
import { Link } from 'react-router';
import { ConfigurationDetails, ItemThumbnail } from '../components/ConfiguredItem';
import { MAX_QUANTITY } from '../config';
import { useCart } from '../store/CartContext';
import { toLastOrder, useLastOrder, useShownOnPage, type LastOrder } from '../store/LastOrderContext';
import { useProducts } from '../store/ProductsContext';
import type { CartItem } from '../types';
import { customizationTextureErrors } from '../utils/validation';
import { formatPrice } from '../utils/pricing';
import { CheckoutForm } from './CheckoutForm';
import { LoadState } from '../components/LoadState';

export function CartPage() {
  const { items, total, handlingFee, updateQuantity, removeItem, clear } = useCart();
  const { getProduct, load, reload } = useProducts();
  /** Texture choices the shop has withdrawn since the item was added; checkout would reject them. */
  const textureProblems = (item: CartItem) => {
    const product = getProduct(item.productId);
    return product ? customizationTextureErrors(product, item.customization) : [];
  };
  const [checkingOut, setCheckingOut] = useState(false);
  const { lastOrder, setLastOrder } = useLastOrder();

  // Orders from other pages are confirmed there; the reminder above the page has their codes.
  if (lastOrder && (lastOrder.source ?? 'catalog') === 'catalog' && items.length === 0) return <OrderConfirmation order={lastOrder} />;

  if (items.length === 0) {
    return (
      <div className="empty-state">
        <h1>{t("Your cart is empty")}</h1>
        <Link to="/" className="btn btn--primary">
          {t("Browse products")}
        </Link>
      </div>
    );
  }

  // Never during checkout: that would discard the form and the order's confirmation.
  if (load.status !== 'ready' && !checkingOut) return <LoadState load={load} onRetry={() => void reload()} loadingText={t("Loading products…")} />;

  return (
    <div className="cart">
      <h1>{t("Your cart")}</h1>
      <ul className="cart__items">
        {items.map((item) => (
          <li key={item.id} className="cart-item">
            <ItemThumbnail item={item} product={getProduct(item.productId)} />
            <div className="cart-item__info">
              <Link to={`/product/${item.productId}`} className="cart-item__name">
                {item.productName}
              </Link>
              <ConfigurationDetails item={item} />
              {textureProblems(item).map(({ message }) => (
                <p key={message} className="cart-item__problem" role="alert">{message}</p>
              ))}
              {!checkingOut && <Link to={`/product/${item.productId}?edit=${encodeURIComponent(item.id)}`} className="btn btn--ghost">
                {t("Edit configuration")}
              </Link>}
              {item.batchId && <p className="muted">{t("Batch")}: <span className="mono">{item.batchId}</span></p>}
            </div>
            <div className="cart-item__controls">
              <input
                type="number"
                min={1}
                max={MAX_QUANTITY}
                value={item.quantity}
                aria-label={t("Quantity of {value0}", { value0: item.productName })}
                onChange={(e) => Number.isFinite(e.target.valueAsNumber) && updateQuantity(item.id, e.target.valueAsNumber)}
                disabled={checkingOut}
              />
              <span className="cart-item__price">{formatPrice(item.unitPrice * item.quantity)}</span>
              <button
                type="button"
                className="btn btn--ghost btn--danger"
                onClick={() => removeItem(item.id)}
                disabled={checkingOut}
              >
                {t("Remove")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="cart__footer">
        <button type="button" className="btn btn--ghost" onClick={clear} disabled={checkingOut}>
          {t("Clear cart")}
        </button>
        <div className="cart__total">
          {handlingFee > 0 && <p className="muted">{t("Handling fee per order")}: {formatPrice(handlingFee)}</p>}
          {t("Total")} <strong>{formatPrice(total)}</strong>
        </div>
        {!checkingOut && (
          <button type="button" className="btn btn--primary btn--large" onClick={() => setCheckingOut(true)}>
            {t("Checkout")}
          </button>
        )}
      </div>
      {checkingOut && (
        <CheckoutForm
          items={items}
          onCancel={() => setCheckingOut(false)}
          onPlaced={(order) => {
            setLastOrder(toLastOrder(order, order.changesIgnored ? order.price.total : total));
            // The customer may have left and added products meanwhile; only the ordered lines are done.
            // After a recovered earlier attempt it's unknown which lines those were, so the customer decides.
            if (!order.changesIgnored) items.forEach((item) => removeItem(item.id));
            setCheckingOut(false);
          }}
        />
      )}
    </div>
  );
}

function OrderConfirmation({ order }: { order: LastOrder }) {
  useShownOnPage(order.number);
  return (
    <div className="card order-confirmation" role="status">
      <h1>{t("Thank you for your order!")}</h1>
      <p>
        {t("Your order number is")} <strong className="mono">{order.number}</strong>{t(". Keep it for any questions about your order.")}
      </p>
      <p>{t("Save this tracking code before closing this tab:")} <strong className="mono">{order.trackingToken}</strong></p>
      <p><Link to="/track-order">{t("Track your order")}</Link></p>
      <p>
        {t("Total:")} <strong>{order.total === null ? t("Waiting for a quote") : formatPrice(order.total)}</strong>
        {order.cartTotal !== null && order.total !== order.cartTotal && (
          <span className="muted"> {t("(prices changed since the items were added to your cart: was")} {formatPrice(order.cartTotal)})</span>
        )}
      </p>
      {!!order.handlingFee && <p className="muted">{t("Handling fee per order")}: {formatPrice(order.handlingFee)}</p>}
      <p className="muted">
        {t("We'll contact you at")} {order.email} {t("to confirm the order and arrange payment.")}
      </p>
      <Link to="/" className="btn btn--primary">
        {t("Continue shopping")}
      </Link>
    </div>
  );
}
